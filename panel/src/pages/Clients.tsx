import { useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { isValidDocument, normalizeCnpj } from "@/lib/clients/cnpj";
import { formatCompetency } from "@/lib/dates/calendar";
import { previousMonth } from "../format";
import { ErrorMsg, Loading, StatusBadge } from "../components";
import { useAction, useApp, useIsAdmin, useLoad } from "../ctx";
import ImportClients from "./ImportClients";
import { fmtCnpj } from "../format";

export default function Clients() {
  const { api } = useApp();
  const admin = useIsAdmin();
  const { data, error, loading, reload } = useLoad(() => api.listClients(), []);
  const [q, setQ] = useState(""), [showNew, setShowNew] = useState(false), [showImport, setShowImport] = useState(false);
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
  const existing = useMemo(() => new Set((data ?? []).map((c) => c.cnpj)), [data]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase(), d = q.replace(/\D/g, "");
    return (data ?? []).filter((c) => !s || c.name.toLowerCase().includes(s) || (d && c.cnpj.includes(d)) || (c.accounting_email ?? "").includes(s) || (c.remote_accountant_email ?? "").includes(s));
  }, [data, q]);
  return (
    <>
      <div className="sec-head"><h1>Clientes</h1>{admin && <span className="glass-actions"><button className="secondary" disabled={act.busy} title="Coloca na fila a coleta do mês anterior de todos os clientes que ainda não têm esse mês coletado" onClick={collectAll}>Coletar todos (mês anterior)</button> <button className="secondary" disabled={act.busy} title="Entra no sistema de cada cliente e lê o e-mail em Dados do contador" onClick={() => act.run(() => api.requestTestAll(), "Leitura colocada na fila: rode o worker no GitHub (ou aguarde o próximo ciclo). O e-mail do contador aparece na lista quando terminar.", reload)}>Buscar dados do contador</button> <button className="secondary" onClick={() => setShowImport((v) => !v)}>{showImport ? "Fechar importação" : "Importar planilha"}</button> <button className="teal" onClick={() => setShowNew((v) => !v)}>{showNew ? "Fechar" : "+ Novo cliente"}</button></span>}</div>
      {act.banner}
      {showImport && admin && <ImportClients existing={existing} onDone={reload} />}
      {showNew && admin && <NewClient />}
      <input className="search glass-field" placeholder="Pesquisar cliente (nome, CNPJ ou e-mail)…" aria-label="Pesquisar cliente" value={q} onChange={(e) => setQ(e.target.value)} />
      {loading && !data ? <Loading /> : <ErrorMsg text={error} />}
      {data && (
        <div className="table-wrap"><table><thead><tr><th>Nome</th><th>CPF/CNPJ</th><th>E-mail da contabilidade</th><th>Status</th><th>Última execução</th><th>Regra de envio</th></tr></thead><tbody>
          {list.map((c) => (
            <tr key={c.id} className={c.active ? "" : "inactive"}>
              <td><Link to={`/clientes/${c.id}`}>{c.name}</Link></td>
              <td className="cnpj-cell">{fmtCnpj(c.cnpj)}</td>
              <td>{c.recipient_source === "REMOTE_PREFERRED" && c.remote_accountant_email ? <>{c.remote_accountant_email}<small className="muted sub-note">(do sistema do cliente)</small></> : c.accounting_email ?? <span className="muted">—</span>}</td>
              <td>{c.active ? "Ativo" : "Inativo"}</td>
              <td>{c.last_execution ? <><StatusBadge status={c.last_execution.status} stage={c.last_execution.stage} totalFiles={c.last_execution.total_files} /> <small>{formatCompetency({ year: c.last_execution.competency_year, month: c.last_execution.competency_month })}</small></> : <span className="muted">nunca</span>}</td>
              <td className="rule-cell">{c.send_month_offset === null ? <span className="warn-text">não definida</span> : "definida"}</td>
            </tr>
          ))}
          {list.length === 0 && <tr><td colSpan={6} className="muted">Nenhum cliente encontrado.</td></tr>}
        </tbody></table></div>
      )}
    </>
  );
}

function NewClient() {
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
    <form onSubmit={submit} className="panel-box grid" aria-label="Novo cliente">
      <label>Nome<input required value={f.name} onChange={set("name")} /></label>
      <label>Razão social<input value={f.legal_name} onChange={set("legal_name")} /></label>
      <label>CPF/CNPJ<input required inputMode="numeric" value={f.cnpj} onChange={set("cnpj")} /></label>
      <label>Usuário no sistema Fatura<input required autoComplete="off" value={f.username} onChange={set("username")} /></label>
      <label>Senha no sistema Fatura<input required type="password" autoComplete="new-password" value={f.password} onChange={set("password")} /></label>
      <label>E-mail da contabilidade (opcional)<input type="email" value={f.accounting_email} onChange={set("accounting_email")} /></label>
      <label>Origem do e-mail de envio
        <select value={f.recipient_source} onChange={set("recipient_source")}>
          <option value="REMOTE_PREFERRED">Ler do sistema do cliente (Dados do contador); se falhar, usar o cadastrado</option>
          <option value="MANUAL_ONLY">Usar sempre o cadastrado aqui</option>
        </select></label>
      <p className="muted full">A senha é cifrada no seu navegador antes de ser enviada; ninguém — nem o painel — consegue vê-la depois.</p>
      {(localErr || act.banner) && <div className="full">{localErr && <div role="alert" className="msg err">{localErr}</div>}{act.banner}</div>}
      <button disabled={act.busy}>Cadastrar cliente</button>
    </form>
  );
}
