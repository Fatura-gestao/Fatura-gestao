import { useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CalendarClock, Download, FileSpreadsheet, MailSearch, Search, UserPlus, Users2, X } from "lucide-react";
import { isValidDocument, normalizeCnpj } from "@/lib/clients/cnpj";
import { formatCompetency } from "@/lib/dates/calendar";
import type { ClientRow } from "../api/types";
import { Alert, Avatar, Badge, EmptyRow, ErrorMsg, Loading, PageHeader, StatusBadge } from "../components";
import { useAction, useApp, useIsAdmin, useLoad } from "../ctx";
import { fmtCnpj, previousMonth } from "../format";
import ImportClients from "./ImportClients";

type Filter = "all" | "active" | "inactive" | "no-email" | "no-rule";
const emailInUse = (c: ClientRow) => (c.recipient_source === "REMOTE_PREFERRED" && c.remote_accountant_email ? c.remote_accountant_email : c.accounting_email);

export default function Clients() {
  const { api } = useApp();
  const admin = useIsAdmin();
  const { data, error, loading, reload } = useLoad(() => api.listClients(), []);
  const [q, setQ] = useState(""), [filter, setFilter] = useState<Filter>("all");
  const [panel, setPanel] = useState<"new" | "import" | null>(null);
  const toggle = (p: "new" | "import") => setPanel((v) => (v === p ? null : p));
  const act = useAction();
  function collectAll() {
    const p = previousMonth();
    const label = `${String(p.month).padStart(2, "0")}/${p.year}`;
    if (!window.confirm(`Coletar ${label} de todos os clientes ativos que ainda não têm esse mês?`)) return;
    void act.run(() => api.enqueueAll(p.year, p.month), "Coleta colocada na fila.", (r) => {
      act.setMsg({ kind: "ok", text: `${r.queued} cliente(s) na fila para ${label}; ${r.skipped} pulado(s) (já coletados, em andamento ou sem credenciais). Rode o worker no GitHub (ou aguarde o próximo ciclo).` });
      reload();
    });
  }
  const all = data ?? [];
  const existing = useMemo(() => new Set(all.map((c) => c.cnpj)), [all]);
  const counts = useMemo(() => ({
    all: all.length,
    active: all.filter((c) => c.active).length,
    inactive: all.filter((c) => !c.active).length,
    "no-email": all.filter((c) => c.active && !emailInUse(c)).length,
    "no-rule": all.filter((c) => c.active && c.send_month_offset === null).length,
  }), [all]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase(), d = q.replace(/\D/g, "");
    return all
      .filter((c) => filter === "all" || (filter === "active" ? c.active : filter === "inactive" ? !c.active : filter === "no-email" ? c.active && !emailInUse(c) : c.active && c.send_month_offset === null))
      .filter((c) => !s || c.name.toLowerCase().includes(s) || (d && c.cnpj.includes(d)) || (c.accounting_email ?? "").includes(s) || (c.remote_accountant_email ?? "").includes(s));
  }, [all, q, filter]);
  const prev = previousMonth();
  return (
    <>
      <PageHeader
        title="Clientes"
        description="Empresas (CNPJ) e pessoas físicas (CPF) cujos XMLs o robô coleta no sistema Fatura."
        actions={admin && <>
          <button className="secondary" onClick={() => toggle("import")}>{panel === "import" ? <><X size={16} aria-hidden />Fechar importação</> : <><FileSpreadsheet size={16} aria-hidden />Importar planilha</>}</button>
          <button onClick={() => toggle("new")}>{panel === "new" ? "Fechar" : "+ Novo cliente"}</button>
        </>}
      />
      {act.banner}
      {panel === "import" && admin && <ImportClients existing={existing} onDone={reload} />}
      {panel === "new" && admin && <NewClient onClose={() => setPanel(null)} />}

      <section className="panel">
        <div className="panel-head">
          <div className="panel-head-text">
            <h2><Users2 size={17} aria-hidden />Cadastro<span className="count">{all.length}</span></h2>
            <p>Clique no nome para ver credenciais, configurações e histórico.</p>
          </div>
          {admin && (
            <div className="row-actions">
              <button className="secondary sm" disabled={act.busy} title="Coloca na fila a coleta do mês anterior de todos os clientes que ainda não têm esse mês coletado" onClick={collectAll}><Download size={14} aria-hidden />Coletar todos (mês anterior)</button>
              <button className="secondary sm" disabled={act.busy} title="Entra no sistema de cada cliente e lê o e-mail em Dados do contador" onClick={() => act.run(() => api.requestTestAll(), "Leitura colocada na fila: rode o worker no GitHub (ou aguarde o próximo ciclo). O e-mail do contador aparece na lista quando terminar.", reload)}><MailSearch size={14} aria-hidden />Buscar dados do contador</button>
            </div>
          )}
        </div>
        <div className="toolbar">
          <div className="search-box"><Search size={16} aria-hidden /><input placeholder="Pesquisar por nome, CPF/CNPJ ou e-mail…" aria-label="Pesquisar cliente" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <div className="chips" role="group" aria-label="Filtrar clientes">
            {([["all", "Todos"], ["active", "Ativos"], ["inactive", "Inativos"], ["no-email", "Sem e-mail"], ["no-rule", "Sem regra"]] as [Filter, string][]).map(([k, l]) => (
              <FilterChip key={k} on={filter === k} warn={(k === "no-email" || k === "no-rule") && counts[k] > 0} onClick={() => setFilter(k)} label={l} n={counts[k]} />
            ))}
          </div>
        </div>
        {loading && !data ? <Loading /> : error ? <div className="panel-body"><ErrorMsg text={error} /></div> : (
          <div className="panel-body flush">
            <div className="table-wrap stack"><table><thead><tr><th>Cliente</th><th>E-mail da contabilidade</th><th>Última execução</th><th>Regra de envio</th><th>Status</th></tr></thead><tbody>
              {list.map((c) => (
                <tr key={c.id} className={c.active ? "" : "inactive"}>
                  <td className="primary">
                    <div className="entity"><Avatar name={c.name} /><div className="entity-text"><Link className="cell-title" to={`/clientes/${c.id}`}>{c.name}</Link><span className="cell-sub tnum">{c.cnpj.length === 11 ? "CPF" : "CNPJ"} {fmtCnpj(c.cnpj)}</span></div></div>
                  </td>
                  <td data-label="E-mail">
                    {c.recipient_source === "REMOTE_PREFERRED" && c.remote_accountant_email
                      ? <>{c.remote_accountant_email}<span className="cell-sub">do sistema do cliente</span></>
                      : c.accounting_email ? <>{c.accounting_email}<span className="cell-sub">cadastrado no painel</span></> : <span className="warn-text">sem e-mail</span>}
                  </td>
                  <td data-label="Última">{c.last_execution ? <><StatusBadge status={c.last_execution.status} stage={c.last_execution.stage} totalFiles={c.last_execution.total_files} /><span className="cell-sub">{formatCompetency({ year: c.last_execution.competency_year, month: c.last_execution.competency_month })}</span></> : <span className="muted">nunca</span>}</td>
                  <td data-label="Regra">{c.send_month_offset === null ? <span className="warn-text">não definida</span> : <span className="ok-text">definida</span>}</td>
                  <td data-label="Status">{c.active ? <Badge tone="success">Ativo</Badge> : <Badge>Inativo</Badge>}</td>
                </tr>
              ))}
              {list.length === 0 && <EmptyRow cols={5} icon={Search} title="Nenhum cliente encontrado." text={all.length ? "Ajuste a pesquisa ou o filtro." : "Cadastre um cliente ou importe uma planilha para começar."} />}
            </tbody></table></div>
          </div>
        )}
      </section>
      {admin && <p className="hint"><CalendarClock size={13} aria-hidden style={{ verticalAlign: -2 }} /> "Coletar todos" usa a competência {String(prev.month).padStart(2, "0")}/{prev.year} e pula quem já tem esse mês coletado, enviado ou sem XML.</p>}
    </>
  );
}

function FilterChip({ on, warn, onClick, label, n }: { on: boolean; warn: boolean; onClick: () => void; label: string; n: number }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`sm ${on ? "" : "secondary"}`} style={warn && !on ? { color: "var(--warning)", borderColor: "var(--warning-border)" } : undefined}>
      {label}<span className="count" style={on ? { background: "rgba(255,255,255,.2)", color: "#fff" } : undefined}>{n}</span>
    </button>
  );
}

function NewClient({ onClose }: { onClose: () => void }) {
  const { api } = useApp();
  const nav = useNavigate();
  const act = useAction();
  const [f, setF] = useState({ name: "", legal_name: "", cnpj: "", username: "", password: "", accounting_email: "", recipient_source: "REMOTE_PREFERRED" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  const [localErr, setLocalErr] = useState<string>();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!isValidDocument(f.cnpj)) return setLocalErr("CPF/CNPJ inválido.");
    if (f.recipient_source === "MANUAL_ONLY" && !f.accounting_email.trim()) return setLocalErr("Informe o e-mail da contabilidade (ou escolha ler do sistema do cliente).");
    setLocalErr(undefined);
    await act.run(async () => {
      const id = await api.saveClient({ name: f.name.trim(), legal_name: f.legal_name.trim(), cnpj: normalizeCnpj(f.cnpj), accounting_email: f.accounting_email.trim(), recipient_source: f.recipient_source });
      await api.setCredentials(id, f.username.trim(), f.password);
      return id;
    }, "Cliente cadastrado.", (id) => nav(`/clientes/${id}`));
  }
  return (
    <section className="panel">
      <div className="panel-head"><div className="panel-head-text"><h2><UserPlus size={17} aria-hidden />Novo cliente</h2><p>O robô usa o usuário e a senha do sistema Fatura do cliente para coletar os XMLs.</p></div></div>
      <form onSubmit={submit} className="panel-body grid" aria-label="Novo cliente">
        <div className="form-group">
          <span className="form-group-title">Identificação</span>
          <div className="form-grid">
            <label>Nome<input required value={f.name} onChange={set("name")} /></label>
            <label>Razão social<input value={f.legal_name} onChange={set("legal_name")} /></label>
            <label>CPF/CNPJ<input required inputMode="numeric" value={f.cnpj} onChange={set("cnpj")} placeholder="00.000.000/0000-00" /></label>
          </div>
        </div>
        <div className="form-group">
          <span className="form-group-title">Acesso ao sistema Fatura</span>
          <div className="form-grid">
            <label>Usuário no sistema Fatura<input required autoComplete="off" value={f.username} onChange={set("username")} /></label>
            <label>Senha no sistema Fatura<input required type="password" autoComplete="new-password" value={f.password} onChange={set("password")} /></label>
          </div>
          <p className="hint">A senha é cifrada no seu navegador antes de ser enviada; ninguém — nem o painel — consegue vê-la depois.</p>
        </div>
        <div className="form-group">
          <span className="form-group-title">Contabilidade</span>
          <div className="form-grid">
            <label>E-mail da contabilidade (opcional)<input type="email" value={f.accounting_email} onChange={set("accounting_email")} /></label>
            <label>Origem do e-mail de envio
              <select value={f.recipient_source} onChange={set("recipient_source")}>
                <option value="REMOTE_PREFERRED">Ler do sistema do cliente (Dados do contador); se falhar, usar o cadastrado</option>
                <option value="MANUAL_ONLY">Usar sempre o cadastrado aqui</option>
              </select></label>
          </div>
        </div>
        {(localErr || act.banner) && <div className="full">{localErr && <Alert kind="err">{localErr}</Alert>}{act.banner}</div>}
        <div className="form-actions">
          <button type="button" className="ghost" onClick={onClose}>Cancelar</button>
          <button disabled={act.busy}>Cadastrar cliente</button>
        </div>
      </form>
    </section>
  );
}
