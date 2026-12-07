import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { formatCompetency } from "@/lib/dates/calendar";
import { isValidDocument, normalizeCnpj } from "@/lib/clients/cnpj";
import type { ClientDetail, SettingsRow } from "../api/types";
import { ErrorMsg, Loading, Section, StatusBadge } from "../components";
import { useAction, useApp, useIsAdmin, useLoad } from "../ctx";
import { fmtCnpj, fmtDateTime, previousMonth } from "../format";

export default function Client() {
  const { id = "" } = useParams();
  const { api } = useApp();
  const { data, error, loading, reload } = useLoad(() => api.getClient(id), [id]);
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorMsg text={error} />;
  return <ClientView d={data} reload={reload} />;
}

function ClientView({ d, reload }: { d: ClientDetail; reload: () => void }) {
  const { client: c } = d;
  const admin = useIsAdmin();
  return (
    <>
      <p><Link to="/clientes">← Clientes</Link></p>
      <h1>{c.name} {!c.active && <small className="muted">(inativo)</small>}</h1>
      <p className="muted">{c.cnpj.length === 11 ? "CPF" : "CNPJ"} {fmtCnpj(c.cnpj)} · {c.system_url}</p>
      <Recipient d={d} />
      <Credentials d={d} reload={reload} />
      {admin && <RunNow d={d} reload={reload} />}
      <DataForm d={d} reload={reload} />
      <SettingsForm d={d} reload={reload} />
      <Section title="Últimas execuções">
        <div className="table-wrap"><table><thead><tr><th>Competência</th><th>Status</th><th>XMLs enviados</th><th>Criada em</th></tr></thead><tbody>
          {d.executions.map((e) => (
            <tr key={e.id}><td><Link to={`/execucoes/${e.id}`}>{formatCompetency({ year: e.competency_year, month: e.competency_month })}</Link></td>
              <td><StatusBadge status={e.status} stage={e.stage} totalFiles={e.total_files} /></td><td>{e.sent_files}/{e.total_files}</td><td>{fmtDateTime(e.created_at)}</td></tr>
          ))}
          {d.executions.length === 0 && <tr><td colSpan={4} className="muted">Nenhuma execução ainda.</td></tr>}
        </tbody></table></div>
      </Section>
    </>
  );
}

/** "Onde pega o e-mail correto": mostra o do sistema do cliente, o cadastrado, e qual está valendo. */
function Recipient({ d }: { d: ClientDetail }) {
  const c = d.client;
  const usingRemote = c.recipient_source === "REMOTE_PREFERRED" && !!c.remote_accountant_email;
  const inUse = usingRemote ? c.remote_accountant_email : c.accounting_email;
  const differs = usingRemote && !!c.accounting_email && c.accounting_email.toLowerCase() !== c.remote_accountant_email!.toLowerCase();
  return (
    <Section title="E-mail de envio">
      <dl className="kv">
        <dt>Em uso agora</dt><dd><strong>{inUse ?? "— nenhum —"}</strong> {inUse && <small className="muted">({usingRemote ? "lido do sistema do cliente · Dados do contador" : "cadastrado aqui"})</small>}</dd>
        <dt>Lido no sistema do cliente</dt><dd>{c.remote_accountant_email ?? "ainda não lido"} {c.remote_accountant_checked_at && <small className="muted">em {fmtDateTime(c.remote_accountant_checked_at)}</small>}</dd>
        <dt>Cadastrado aqui</dt><dd>{c.accounting_email ?? "—"}</dd>
        <dt>Política</dt><dd>{c.recipient_source === "REMOTE_PREFERRED" ? "Preferir o do sistema do cliente" : "Sempre o cadastrado aqui"}</dd>
      </dl>
      {differs && <div className="msg warn" role="status">⚠ O e-mail do sistema do cliente é diferente do cadastrado. Está valendo o do sistema do cliente.</div>}
      {!inUse && <div className="msg err" role="alert">Sem e-mail da contabilidade: o envio falhará até que um seja cadastrado ou lido do sistema.</div>}
    </Section>
  );
}

function Credentials({ d, reload }: { d: ClientDetail; reload: () => void }) {
  const { api } = useApp();
  const admin = useIsAdmin();
  const act = useAction();
  const cr = d.credentials;
  const [open, setOpen] = useState(false), [user, setUser] = useState(cr?.username ?? ""), [pass, setPass] = useState("");
  async function save(e: FormEvent) {
    e.preventDefault();
    await act.run(() => api.setCredentials(d.client.id, user.trim(), pass), "Credenciais salvas (senha cifrada).", () => { setPass(""); setOpen(false); reload(); });
  }
  return (
    <Section title="Credenciais do sistema do cliente">
      <dl className="kv">
        <dt>Usuário</dt><dd>{cr?.username ?? <span className="warn-text">não cadastrado</span>}</dd>
        <dt>Senha</dt><dd aria-label="senha oculta">{cr ? "************" : "—"}</dd>
        <dt>Último teste</dt><dd>{cr?.last_test_status ? <span className={cr.last_test_status === "OK" ? "ok-text" : "bad-text"}>{cr.last_test_status === "OK" ? "✓ " : "✗ "}{cr.last_test_message}</span> : "nunca testado"} {cr?.last_test_at && <small className="muted">{fmtDateTime(cr.last_test_at)}</small>}</dd>
      </dl>
      {act.banner}
      {admin && (
        <div className="actions">
          <button disabled={act.busy || !cr} onClick={() => act.run(() => api.testAccess(d.client.id), "Teste solicitado: o resultado aparece aqui quando o robô rodar.", reload)}>Testar acesso</button>
          <button className="secondary" onClick={() => setOpen((v) => !v)}>{cr ? "Alterar usuário/senha" : "Cadastrar credenciais"}</button>
        </div>
      )}
      {open && admin && (
        <form onSubmit={save} className="panel-box grid" aria-label="Credenciais">
          <label>Usuário<input required autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} /></label>
          <label>Nova senha<input required type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} /></label>
          <p className="muted full">A senha é cifrada no navegador. Depois de salva, ninguém consegue vê-la.</p>
          <button disabled={act.busy}>Salvar credenciais</button>
        </form>
      )}
    </Section>
  );
}

function RunNow({ d, reload }: { d: ClientDetail; reload: () => void }) {
  const { api } = useApp();
  const act = useAction();
  const prev = previousMonth();
  const [year, setYear] = useState(prev.year), [month, setMonth] = useState(prev.month), [force, setForce] = useState(false);
  return (
    <Section title="Executar agora">
      <div className="actions">
        <label>Mês<select value={month} onChange={(e) => setMonth(+e.target.value)}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{String(i + 1).padStart(2, "0")}</option>)}</select></label>
        <label>Ano<input type="number" value={year} min={2020} max={2100} onChange={(e) => setYear(+e.target.value)} /></label>
        <label className="inline"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Reenviar mesmo que já tenha sido enviado</label>
        <button disabled={act.busy || !d.client.active} onClick={() => act.run(() => api.runNow(d.client.id, year, month, force), "Execução colocada na fila.", reload)}>Executar agora</button>
      </div>
      {!d.client.active && <p className="muted">Cliente inativo.</p>}
      {act.banner}
      <p className="muted">A execução entra na fila e é processada na próxima rodada do robô.</p>
    </Section>
  );
}

function DataForm({ d, reload }: { d: ClientDetail; reload: () => void }) {
  const { api } = useApp();
  const admin = useIsAdmin();
  const act = useAction();
  const c = d.client;
  const [f, setF] = useState({ name: c.name, legal_name: c.legal_name ?? "", cnpj: c.cnpj, system_url: c.system_url, accounting_email: c.accounting_email ?? "", extra_emails: c.extra_emails.join(", "), recipient_source: c.recipient_source });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));
  const [localErr, setLocalErr] = useState<string>();
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!isValidDocument(f.cnpj)) return setLocalErr("CPF/CNPJ inválido.");
    setLocalErr(undefined);
    await act.run(() => api.saveClient({ id: c.id, ...f, cnpj: normalizeCnpj(f.cnpj), extra_emails: f.extra_emails.split(/[;,\s]+/).filter(Boolean) }), "Dados salvos.", reload);
  }
  return (
    <Section title="Dados cadastrais" right={admin && <button className="secondary" disabled={act.busy} onClick={() => act.run(() => api.saveClient({ id: c.id, active: !c.active }), c.active ? "Cliente desativado." : "Cliente ativado.", reload)}>{c.active ? "Desativar" : "Ativar"}</button>}>
      <form onSubmit={save} className="grid" aria-label="Dados cadastrais">
        <label>Nome<input disabled={!admin} value={f.name} onChange={set("name")} /></label>
        <label>Razão social<input disabled={!admin} value={f.legal_name} onChange={set("legal_name")} /></label>
        <label>CPF/CNPJ<input disabled={!admin} value={f.cnpj} onChange={set("cnpj")} /></label>
        <label>Endereço do sistema<input disabled={!admin} value={f.system_url} onChange={set("system_url")} /></label>
        <label>E-mail da contabilidade (cadastrado)<input disabled={!admin} type="email" value={f.accounting_email} onChange={set("accounting_email")} /></label>
        <label>Outros e-mails que também recebem (cópia; separe por vírgula)<input disabled={!admin} value={f.extra_emails} onChange={set("extra_emails")} /></label>
        <label>Origem do e-mail de envio
          <select disabled={!admin} value={f.recipient_source} onChange={set("recipient_source")}>
            <option value="REMOTE_PREFERRED">Ler do sistema do cliente (e cair no cadastrado)</option>
            <option value="MANUAL_ONLY">Usar sempre o cadastrado</option>
          </select></label>
        {localErr && <div role="alert" className="msg err full">{localErr}</div>}
        {admin && <button disabled={act.busy}>Salvar dados</button>}
      </form>
      {act.banner}
    </Section>
  );
}

function SettingsForm({ d, reload }: { d: ClientDetail; reload: () => void }) {
  const { api } = useApp();
  const admin = useIsAdmin();
  const act = useAction();
  const s = d.settings;
  const [f, setF] = useState<SettingsRow>(s);
  const num = (k: keyof SettingsRow, nullable = false) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value === "" && nullable ? null : Number(e.target.value) }));
  const chk = (k: keyof SettingsRow) => (e: { target: { checked: boolean } }) => setF((x) => ({ ...x, [k]: e.target.checked }));
  const states = (st: "APROVADO" | "CANCELADO") => (e: { target: { checked: boolean } }) => setF((x) => ({ ...x, states_to_collect: e.target.checked ? [...new Set([...x.states_to_collect, st])] : x.states_to_collect.filter((y) => y !== st) }));
  async function save(e: FormEvent) {
    e.preventDefault();
    if (f.states_to_collect.length === 0) return act.setMsg({ kind: "err", text: "Escolha ao menos um estado (Autorizado/Cancelado)." });
    await act.run(() => api.saveSettings(d.client.id, f), "Configurações salvas.", reload);
  }
  const off = !admin;
  return (
    <Section title="Configurações do cliente">
      <form onSubmit={save} className="grid" aria-label="Configurações">
        <label>Mês do envio em relação à competência<select disabled={off} value={f.send_month_offset ?? ""} onChange={num("send_month_offset", true)}>
          <option value="">Não definido (não agenda sozinho)</option><option value={1}>Mês seguinte (ex.: coleta em dezembro traz novembro)</option><option value={0}>Mesmo mês</option><option value={-1}>Mês anterior</option></select></label>
        <label>Envio ao contador<select disabled={off} value={f.send_mode} onChange={(e) => setF((x) => ({ ...x, send_mode: e.target.value as "MANUAL" | "AUTO" }))}>
          <option value="MANUAL">Manual — guarda no painel e espera o meu comando (recomendado)</option><option value="AUTO">Automático — coleta e já envia</option></select></label>
        <label>Dia inicial da coleta<input disabled={off} type="number" min={1} max={31} value={f.send_day_start} onChange={num("send_day_start")} /></label>
        <label>Dia final da coleta (nova tentativa)<input disabled={off} type="number" min={1} max={31} value={f.send_day_end} onChange={num("send_day_end")} /></label>
        <label>Horário<input disabled={off} type="time" value={f.process_time.slice(0, 5)} onChange={(e) => setF((x) => ({ ...x, process_time: e.target.value }))} /></label>
        <label>Tentativas máximas<input disabled={off} type="number" min={1} max={10} value={f.max_attempts} onChange={num("max_attempts")} /></label>
        <label>Retenção dos arquivos (dias)<input disabled={off} type="number" min={0} value={f.retention_days} onChange={num("retention_days")} /></label>
        <label>Retenção quando há erro (dias)<input disabled={off} type="number" min={0} value={f.error_retention_days} onChange={num("error_retention_days")} /></label>
        <fieldset><legend>Coletar</legend>
          <label className="inline"><input disabled={off} type="checkbox" checked={f.states_to_collect.includes("APROVADO")} onChange={states("APROVADO")} /> Autorizados</label>
          <label className="inline"><input disabled={off} type="checkbox" checked={f.states_to_collect.includes("CANCELADO")} onChange={states("CANCELADO")} /> Cancelados</label></fieldset>
        <fieldset><legend>Opções</legend>
          <label className="inline"><input disabled={off} type="checkbox" checked={f.attach_report_pdf} onChange={chk("attach_report_pdf")} /> Anexar o relatório PDF</label>
          <label className="inline"><input disabled={off} type="checkbox" checked={f.notify_when_empty} onChange={chk("notify_when_empty")} /> Avisar a contabilidade quando não houver XML</label>
          <label className="inline"><input disabled={off} type="checkbox" checked={f.process_holidays} onChange={chk("process_holidays")} /> Rodar também em feriados</label>
          <label className="inline"><input disabled={off} type="checkbox" checked={f.process_weekends} onChange={chk("process_weekends")} /> Rodar também em fins de semana</label>
          <label className="inline"><input disabled={off} type="checkbox" checked={f.allow_homologation} onChange={chk("allow_homologation")} /> Permitir ambiente de Homologação (teste)</label></fieldset>
        {admin && <button disabled={act.busy}>Salvar configurações</button>}
      </form>
      {act.banner}
    </Section>
  );
}
