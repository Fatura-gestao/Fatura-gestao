import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { strToU8, zipSync } from "fflate";

/**
 * Réplica LOCAL do fluxo visto nos prints/vídeo: login → cabeçalho (+ pop-up do plano) → /enviarXml → busca →
 * "Baixar todos os arquivos" (zip-<CNPJ>.zip) e "Gerar PDF" (abre "Relatório de XMLs" em nova aba).
 * Baseada só no que aparece nas gravações: o HTML real pode diferir — por isso existe a pendência
 * "validar seletores no site real".
 */
export type MockOptions = {
  user?: string;
  pass?: string;
  environment?: "Produção" | "Homologação";
  company?: string;
  cnpj?: string; // vai no nome do ZIP: zip-<cnpj>.zip
  dateInput?: "text" | "date" | "broken" | "datepicker"; // broken: trunca o valor (reproduz "31/10/202"); datepicker: <input name=data_inicial readonly> dentro de um grupo, rótulo SEM associação (como widgets de calendário)
  files?: { APROVADO?: string[]; CANCELADO?: string[] }; // chaves de acesso por estado
  section?: "NFe" | "NFCe" | "NFSe" | "Compra fiscal"; // rótulo "Total de arquivos de …" (quando `sections` não é usado)
  /** Várias seções por estado ("Total de arquivos de NFCe/NFe/Compra fiscal"), cada uma com seu botão "Baixar Arquivos de XML …". */
  sections?: { APROVADO?: Partial<Record<"NFCe" | "NFe" | "NFSe" | "Compra fiscal", string[]>>; CANCELADO?: Partial<Record<"NFCe" | "NFe" | "NFSe" | "Compra fiscal", string[]>> };
  legacyOnly?: boolean; // tela antiga: sem os botões por tipo (só "Baixar todos os arquivos")
  truncateRowsAt?: number; // mostra só N linhas e o banner "Exibindo os primeiros N registros de um total de T"
  modal?: boolean; // pop-up "Atenção — Realize o pagamento do plano, faltam 2 dia(s) para expirar"
  download?: "zip" | "empty" | "html" | "none";
  zipOmit?: number; // devolve N arquivos a menos no ZIP (simula download incompleto)
  report?: "ok" | "none"; // "none": Gerar PDF não abre relatório
  /** Tela Relatórios → card "Relatório de Vendas" → "Gerar Relatório" (nova aba). "none": a tela não existe (404). */
  salesReport?: "ok" | "none";
  accountantEmail?: string | null; // e-mail em "Dados do contador" (/escritorio); null = a tela não existe (404)
  autoSend?: boolean; // chave "Envio Xml automático" ligada
  captcha?: boolean;
  padding?: number; // bytes extras em cada XML (testar divisão de ZIP/e-mails)
};

export type MockSite = {
  url: string;
  searches: { from: string; to: string; state: string }[];
  clicks: { sendAll: number; report: number; download: number; modalLater: number; typed: Record<string, number> };
  reports: string[]; // estados para os quais o relatório foi aberto
  salesReports: { from: string; to: string }[]; // relatórios de vendas gerados (datas digitadas)
  close: () => Promise<void>;
};

const key = (n: number) => String(n).padStart(44, "0");
/** Enchimento determinístico e pouco compressível (cadeia de sha256) — para testar ZIPs grandes. */
function pad(seed: string, n: number): string { let out = "", h = seed; while (out.length < n) { h = createHash("sha256").update(h).digest("hex"); out += h; } return out.slice(0, n); }
export const keys = (from: number, n: number) => Array.from({ length: n }, (_, i) => key(from + i));

export async function startMockSite(o: MockOptions = {}): Promise<MockSite> {
  const opt = {
    user: "cliente", pass: "S3nha!Secreta", environment: "Produção", company: "EMPRESA EXEMPLO LTDA", cnpj: "12345678000195",
    dateInput: "text", section: "NFe", download: "zip", report: "ok", accountantEmail: "contab-mock@exemplo.test" as string | null, files: { APROVADO: keys(1, 5), CANCELADO: [] }, ...o,
  } as Required<Pick<MockOptions, "user" | "pass" | "environment" | "company" | "cnpj" | "dateInput" | "section" | "download" | "report" | "files" | "accountantEmail">> & MockOptions;
  const state = { searches: [] as MockSite["searches"], clicks: { sendAll: 0, report: 0, download: 0, modalLater: 0, typed: {} as Record<string, number> }, reports: [] as string[], salesReports: [] as { from: string; to: string }[] };
  const sectionsOf = (st: "APROVADO" | "CANCELADO"): Record<string, string[]> => opt.sections?.[st] ?? (opt.files[st]?.length ? { [opt.section]: opt.files[st]! } : {});
  const xmlOf = (k: string) => strToU8(`<?xml version="1.0"?><NFe><chave>${k}</chave>${opt.padding ? "<!--" + pad(k, opt.padding) + "-->" : ""}</NFe>`);
  const COOKIE = "sess=ok123";
  const authed = (req: IncomingMessage) => (req.headers.cookie ?? "").includes(COOKIE);
  const html = (res: ServerResponse, body: string, status = 200) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8" }); res.end(body); };

  const loginPage = `<!doctype html><meta charset=utf-8><title>Login</title><body>
  <h1>Que bom ter você no time!</h1>
  <label for=u>Login</label><input id=u name=login type=text>
  <label for=p>Senha</label><a href="#">Esqueceu a senha?</a><input id=p name=senha type=password>
  <label><input id=r type=checkbox> Lembrar-me</label>
  <div id=err style="color:red;display:none">Credencial(s) incorreta(s)!</div>
  ${opt.captcha ? '<div class="g-recaptcha">captcha</div>' : ""}
  <button id=go>Login</button><button>Quero cadastrar minha empresa</button><a href="#">Suporte</a>
  <script>document.getElementById('go').onclick=async()=>{const r=await fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({u:u.value,p:p.value})});
  if(r.ok)location='/dashboard';else document.getElementById('err').style.display='block'}</script></body>`;

  const header = `<header><span>Empresa: ${opt.company}</span> <span>Ambiente: ${opt.environment}</span> <span>Olá, ${opt.user}</span></header>`;
  const modalHtml = (req: IncomingMessage) => opt.modal && !(req.headers.cookie ?? "").includes("modal=ok")
    ? `<div id=ovl style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center">
        <div style="background:#fff;padding:24px"><h2>Atenção</h2><p>Realize o pagamento do plano, faltam 2 dia(s) para expirar.</p>
        <button id=later>Ver depois</button><button id=pay>Ir para pagamento</button></div></div>
        <script>later.onclick=()=>{document.cookie='modal=ok; Path=/';fetch('/api/modal-later',{method:'POST'});ovl.remove()}</script>` : "";
  const dateAttr = opt.dateInput === "date" ? 'type="date"' : 'type="text"';
  const xmlPage = (req: IncomingMessage) => `<!doctype html><meta charset=utf-8><title>Enviar XML</title><body>${header}${modalHtml(req)}
  <nav><a href="/enviarXml">Enviar XML</a></nav>
  <h2>ENVIAR XML PARA O ESCRITÓRIO</h2><a href="#" role=button>Filtrar por cfop</a>
  <div id=banner style="display:none">&gt;&gt;Filtrando os documentos cancelados</div>
  ${opt.dateInput === "datepicker"
    ? `<label class=lbl>Data Inicial</label><div class="input-group date"><input id=di name=data_inicial type=text readonly placeholder="dd/mm/aaaa"><span>📅</span></div>
  <label class=lbl>Data Final</label><div class="input-group date"><input id=df name=data_final type=text readonly placeholder="dd/mm/aaaa"><span>📅</span></div>`
    : `<label for=di>Data Inicial</label><input id=di ${dateAttr}>
  <label for=df>Data Final</label><input id=df ${dateAttr}>`}
  <label for=st>Estado</label><select id=st><option>APROVADO</option><option>CANCELADO</option></select>
  <button id=busca>Buscar Arquivos</button>
  <div id=res></div>
  <script>
  const broken=${opt.dateInput === "broken"};
  for(const el of [di,df]) el.addEventListener('input',()=>{ if(broken && el.value.length>9) el.value=el.value.slice(0,9) });
  st.onchange=()=>{banner.style.display=st.value==='CANCELADO'?'block':'none'};
  busca.onclick=async()=>{
    const q=new URLSearchParams({from:di.value,to:df.value,state:st.value});
    const r=await (await fetch('/api/search?'+q)).json();
    if(!r.keys.length){res.innerHTML='<p style="color:red">Nenhum arquivo encontrado</p>';return}
    const shown=r.keys.slice(0,${opt.truncateRowsAt ?? 100000});
    const section=(label,ks)=>(label==='Compra fiscal'?'<div style="height:2500px"></div>':'')
     +'<h3>Total de arquivos de '+label+': <span style="color:blue">'+ks.length+'</span></h3>'
     +${opt.legacyOnly ? "''" : "'<button class=dlt data-t=\"'+label+'\">Baixar Arquivos de XML '+label+'</button>'"}+'<button>Enviar Arquivos de XML '+label+'</button>';
    res.innerHTML='<button id=env>Enviar todos os arquivos</button><button id=baixar>Baixar todos os arquivos</button><button id=pdf1>Gerar PDF</button>'
     +(shown.length<r.keys.length?'<div>NFCe: Exibindo os primeiros '+shown.length+' registros de um total de '+r.keys.length+'. Todos os arquivos XML válidos desses registros foram processados no ZIP para download.</div>':'')
     +Object.entries(r.sections).map(([l,ks])=>section(l,ks)).join('')
     +'<table><tr><th>ORIGEM/ID</th><th>CLIENTE</th><th>VALOR</th><th>CHAVE</th><th>DATA</th></tr>'
     +shown.map((k,i)=>'<tr><td>PDV #'+(100+i)+'</td><td>--</td><td>R$ 1,00</td><td>'+k.slice(0,20)+'<br>'+k.slice(20,39)+'<br>'+k.slice(39)+'</td><td>01/10/2026</td></tr>').join('')+'</table>';
    for(const b of document.querySelectorAll('.dlt')) b.onclick=()=>{
      if(${opt.download === "none"}) return;
      const a=document.createElement('a');a.href='/enviarXml/downloadType?'+q+'&type='+encodeURIComponent(b.dataset.t);a.download='';document.body.appendChild(a);a.click();a.remove();
    };
    env.onclick=()=>fetch('/api/send-all',{method:'POST'});
    pdf1.onclick=()=>{ if(${opt.report !== "none"}) window.open('/enviarXml/relatorio-html?'+q,'_blank') };
    baixar.onclick=()=>{
      if(${opt.download === "none"}) return;
      const a=document.createElement('a');a.href='/enviarXml/downloadAll?'+q;a.download='';document.body.appendChild(a);a.click();a.remove();
    };
  };</script></body>`;

  const srv: Server = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const body = async () => { let s = ""; for await (const c of req) s += c; return s; };
    if (u.pathname === "/login") return html(res, loginPage);
    if (u.pathname === "/api/login" && req.method === "POST") {
      const b = JSON.parse(await body());
      if (b.u === opt.user && b.p === opt.pass) { res.writeHead(200, { "set-cookie": `${COOKIE}; Path=/` }); return res.end("{}"); }
      res.writeHead(401); return res.end("{}");
    }
    if (u.pathname === "/dashboard") return authed(req) ? html(res, `<!doctype html><body>${header}<h1>Dashboard</h1>${modalHtml(req)}</body>`) : (res.writeHead(302, { location: "/login" }), res.end());
    if (u.pathname.startsWith("/relatorios") && (opt.salesReport ?? "ok") === "none") return html(res, "<h1>404</h1>", 404);
    if (u.pathname === "/relatorios") {
      if (!authed(req)) return (res.writeHead(302, { location: "/login" }), res.end());
      // como no site real: cards com h3, botão "VENDAS", setinha (só ícone) e estrela; o título do card também é "Relatório de Vendas"
      const card = (id: string, title: string) => `<div class="report-card" id="${id}"><div class="report-card-header"><div><h3>${title}</h3><p>Visão detalhada</p></div>
<button class="badge">VENDAS</button><button class="btn-chevron" data-target="${id}"><svg width="10" height="10"><path d="M0 0L5 5L10 0"/></svg></button><button class="btn-star"><svg width="10" height="10"><circle cx="5" cy="5" r="4"/></svg></button></div></div>`;
      return html(res, `<!doctype html><meta charset=utf-8><body>${header}
<div><h4>Filtro relatórios</h4><input placeholder="Ex.: vendas, compras, comissão, estoque, fiscal..."></div>
${card("somatorio", "Relatório de Somatório de Vendas")}
<div id="vendas-wrap">${card("vendas", "Relatório de Vendas")}</div>
<div id="toast" style="display:none">Informe o período (máximo de 1 mês) para gerar o relatório.</div>
<script>
document.querySelectorAll('.btn-chevron').forEach(b=>b.onclick=()=>{
  if (b.dataset.target!=='vendas'||document.getElementById('form')) return;
  const f=document.createElement('div'); f.id='form';
  f.innerHTML='<label>Data Inicial</label><div><input type="text" id="di" readonly><span>cal</span></div><label>Data Final</label><div><input type="text" id="df" readonly><span>cal</span></div><button id="gerar">Gerar Relatório</button>';
  document.getElementById('vendas').appendChild(f);
  document.getElementById('gerar').onclick=()=>{const di=document.getElementById('di').value, df=document.getElementById('df').value;
    if(!di||!df){document.getElementById('toast').style.display='block';return;}
    window.open('/relatorios/filtroVendas2?data_inicial='+encodeURIComponent(di)+'&data_final='+encodeURIComponent(df),'_blank')};
});
</script></body>`);
    }
    if (u.pathname === "/relatorios/filtroVendas2") {
      state.salesReports.push({ from: u.searchParams.get("data_inicial") ?? "", to: u.searchParams.get("data_final") ?? "" });
      return html(res, `<!doctype html><meta charset=utf-8><body><div>Relatório de vendas</div><button onclick="location.href='/relatorios/vendas.xlsx'">Exportar Excel</button><table><tr><td>${u.searchParams.get("data_inicial")}</td><td>R$ 1,00</td></tr></table></body>`);
    }
    if (u.pathname === "/relatorios/vendas.xlsx") {
      const xlsx = Buffer.from(zipSync({ "[Content_Types].xml": new TextEncoder().encode("<Types/>"), "xl/workbook.xml": new TextEncoder().encode("<workbook/>") }));
      res.writeHead(200, { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": 'attachment; filename="relatorio-vendas.xlsx"' });
      return res.end(xlsx);
    }
    if (u.pathname === "/enviarXml") return authed(req) ? html(res, xmlPage(req)) : (res.writeHead(302, { location: "/login" }), res.end());
    if (u.pathname === "/escritorio") {
      if (!authed(req)) return (res.writeHead(302, { location: "/login" }), res.end());
      if (opt.accountantEmail === null) { res.writeHead(404); return res.end("não existe"); }
      return html(res, `<!doctype html><meta charset=utf-8><title>Dados do contador</title><body>${header}${modalHtml(req)}
        <!-- como no site real (print 05/12/2026): rótulos SEM ligação com os campos, chave em switch -->
        <div><label>CNPJ</label><input value="000.000.000-00"></div>
        <div><label>Nome Fantasia</label><input value="CONTADOR FICTICIO"></div>
        <div><label>Telefone</label><input value="(00) 0000-0000"></div>
        <div><label>Email</label><input value="${opt.accountantEmail}"></div>
        <div><label>CRC</label><input value="000000"></div>
        <div><label>Envio Xml automático</label><div class="switch"><input type=checkbox ${opt.autoSend ? "checked" : ""}></div></div></body>`);
    }
    if (u.pathname === "/api/modal-later") { state.clicks.modalLater++; res.writeHead(200); return res.end(); }
    if (u.pathname === "/api/search") {
      const st = u.searchParams.get("state") as "APROVADO" | "CANCELADO";
      state.searches.push({ from: u.searchParams.get("from")!, to: u.searchParams.get("to")!, state: st });
      res.writeHead(200, { "content-type": "application/json" });
      const secs = sectionsOf(st);
      return res.end(JSON.stringify({ keys: Object.values(secs).flat(), sections: secs }));
    }
    if (u.pathname === "/enviarXml/relatorio-html") {
      state.clicks.report++;
      const st = u.searchParams.get("state") as "APROVADO" | "CANCELADO";
      state.reports.push(st);
      const rows = Object.values(sectionsOf(st)).flat().map((k, i) => `<tr><td>PDV #${i}</td><td>${k}</td><td>R$ 1,00</td></tr>`).join("");
      return html(res, `<!doctype html><meta charset=utf-8><title>Relatório</title><button onclick="print()">Imprimir / Salvar como PDF</button><h1>Relatório de XMLs</h1><h2>Arquivos de ${opt.section}</h2><table>${rows}</table>`);
    }
    if (u.pathname === "/api/send-all") { state.clicks.sendAll++; res.writeHead(200); return res.end(); }
    if (u.pathname === "/enviarXml/downloadAll") {
      state.clicks.download++;
      const st = u.searchParams.get("state") as "APROVADO" | "CANCELADO";
      const all = Object.values(sectionsOf(st)).flat();
      const ks = all.slice(0, Math.max(0, all.length - (opt.zipOmit ?? 0)));
      const xml = xmlOf;
      let data: Uint8Array;
      if (opt.download === "empty") data = new Uint8Array(0);
      else if (opt.download === "html") data = strToU8("<html>erro interno</html>");
      else data = zipSync(Object.fromEntries(ks.map((k) => [`${k}-nfe.xml`, xml(k)])), { level: 6 });
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="zip-${opt.cnpj}.zip"` });
      return res.end(Buffer.from(data));
    }
    if (u.pathname === "/enviarXml/downloadType") {
      const st = u.searchParams.get("state") as "APROVADO" | "CANCELADO";
      const label = u.searchParams.get("type") ?? "";
      state.clicks.typed[`${st}:${label}`] = (state.clicks.typed[`${st}:${label}`] ?? 0) + 1;
      const all = sectionsOf(st)[label] ?? [];
      const ks = all.slice(0, Math.max(0, all.length - (opt.zipOmit ?? 0)));
      const base = label === "NFCe" ? "xmlnfce" : label === "NFe" ? "xmlnfe" : label === "NFSe" ? "xmlnfse" : "xmlCompraFiscal";
      let data: Uint8Array;
      if (opt.download === "empty") data = new Uint8Array(0);
      else if (opt.download === "html") data = strToU8("<html>erro interno</html>");
      else data = zipSync(Object.fromEntries(ks.map((k) => [`${k}-nfe.xml`, xmlOf(k)])), { level: 6 });
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${base}-${opt.cnpj}.zip"` });
      return res.end(Buffer.from(data));
    }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, ...state, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(() => r()); }) };
}
