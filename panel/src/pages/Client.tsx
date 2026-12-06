import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { History, KeyRound, Mail, PlayCircle, Power, Settings2, ShieldCheck, ShieldX, SlidersHorizontal, Building2, Globe } from "lucide-react";
import { formatCompetency } from "@/lib/dates/calendar";
import { isValidDocument, normalizeCnpj } from "@/lib/clients/cnpj";
import type { ClientDetail, SettingsRow } from "../api/types";
import { Alert, Badge, EmptyRow, ErrorMsg, Loading, PageHeader, Section, StatusBadge } from "../components";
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
  const { api } = useApp();
  const admin = useIsAdmin();
  const act = useAction();
  return (
    <>
      <PageHeader
        back={{ to: "/clientes", label: "Clientes" }}
        title={c.name}
        badge={<>{c.active ? <Badge tone="success">Ativo</Badge> : <Badge>Inativo</Badge>}<Badge tone={d.settings.send_mode === "AUTO" ? "warning" : "info"}>Envio {d.settings.send_mode === "AUTO" ? "automático" : "manual"}</Badge></>}
        meta={<>
          <span className="tnum"><Building2 size={14} aria-hidden />{c.cnpj.length === 11 ? "CPF" : "CNPJ"} {fmtCnpj(c.cnpj)}</span>
          <span><Globe size={14} aria-hidden />{c.system_url}</span>
          {c.legal_name && <span>{c.legal_name}</span>}
        </>}
        actions={admin && <button className={c.active ? "danger" : "secondary"} disabled={act.busy} onClick={() => act.run(() => api.saveClient({ id: c.id, active: !c.active }), c.active ? "Cliente desativado." : "Cliente ativado.", reload)}><Power size={16} aria-hidden />{c.active ? "Desativar" : "Ativar"}</button>}
      />
      {act.banner}
      <div className="split">
        <div className="stack">
          <Section title="Últimas execuções" icon={History} count={d.executions.length} flush>
            <div className="table-wrap stack"><table><thead><tr><th>Competência</th><th>Status</th><th className="num">XMLs enviados</th><th>Criada em</th></tr></thead><tbody>
              {d.executions.map((e) => (
                <tr key={e.id}>
                  <td className="primary" data-label="Competência"><Link className="cell-title" to={`/execucoes/${e.id}`}>{formatCompetency({ year: e.competency_year, month: e.competency_month })}</Link></td>
                  <td data-label="Status"><StatusBadge status={e.status} stage={e.stage} totalFiles={e.total_files} /></td>
                  <td data-label="Enviados" className="num">{e.sent_files}/{e.total_files}</td>
                  <td data-label="Criada em" className="tnum">{fmtDateTime(e.created_at)}</td>
                </tr>
              ))}
              {d.executions.length === 0 && <EmptyRow cols={4} icon={History} title="Nenhuma execução ainda." text="Use “Executar agora” para fazer a primeira coleta." />}
            </tbody></table></div>
          </Section>
          <DataForm d={d} reload={reload} />
          <SettingsForm d={d} reload={reload} />
        </div>
        <div className="stack">
          <Recipient d={d} />
          <Credentials d={d} reload={reload} />
          {admin && <RunNow d={d} reload={reload} />}
        </div>
      </div>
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
    <Section title="E-mail de envio" icon={Mail}>
      <dl className="kv">
        <dt>Em uso agora</dt><dd><strong>{inUse ?? "— nenhum —"}</strong> {inUse && <small className="muted">({usingRemote ? "lido do sistema do cliente · Dados do contador" : "cadastrado aqui"})</small>}</dd>
        <dt>Lido no sistema do cliente</dt><dd>{c.remote_accountant_email ?? <span className="muted">ainda não lido</span>} {c.remote_accountant_checked_at && <small className="muted">em {fmtDateTime(c.remote_accountant_checked_at)}</small>}</dd>
        <dt>Cadastrado aqui</dt><dd>{c.accounting_email ?? "—"}</dd>
        <dt>Política</dt><dd>{c.recipient_source === "REMOTE_PREFERRED" ? "Preferir o do sistema do cliente" : "Sempre o cadastrado aqui"}</dd>
      </dl>
      {differs && <Alert kind="warn">O e-mail do sistema do cliente é diferente do cadastrado. Está valendo o do sistema do cliente.</Alert>}
      {!inUse && <Alert kind="err">Sem e-mail da contabilidade: o envio falhará até que um seja cadastrado ou lido do sistema.</Alert>}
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
  const ok = cr?.last_test_status === "OK";
  return (
    <Section title="Credenciais do sistema do cliente" icon={KeyRound}>
      <dl className="kv">
        <dt>Usuário</dt><dd>{cr?.username ?? <span className="warn-text">não cadastrado</span>}</dd>
        <dt>Senha</dt><dd aria-label="senha oculta">{cr ? "************" : "—"}</dd>
        <dt>Último teste</dt><dd>{cr?.last_test_status
          ? <span className={ok ? "ok-text" : "bad-text"} style={{ display: "inline-flex", gap: 6, alignItems: "flex-start" }}>{ok ? <ShieldCheck size={16} aria-hidden style={{ flex: "none", marginTop: 2 }} /> : <ShieldX size={16} aria-hidden style={{ flex: "none", marginTop: 2 }} />}<span>{cr.last_test_message}</span></span>
          : <span className="muted">nunca testado</span>} {cr?.last_test_at && <small className="muted" style={{ display: "block" }}>{fmtDateTime(cr.last_test_at)}</small>}</dd>
      </dl>
      {act.banner}
      {admin && (
        <div className="row-actions" style={{ justifyContent: "flex-start" }}>
          <button disabled={act.busy || !cr} onClick={() => act.run(() => api.testAccess(d.client.id), "Teste solicitado: o resultado aparece aqui quando o robô rodar.", reload)}>Testar acesso</button>
          <button className="secondary" onClick={() => setOpen((v) => !v)}>{cr ? "Alterar usuário/senha" : "Cadastrar credenciais"}</button>
        </div>
      )}
      {open && admin && (
        <form onSubmit={save} className="panel-box grid" style={{ background: "var(--surface-2)", boxShadow: "none" }} aria-label="Credenciais">
          <label>Usuário<input required autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} /></label>
          <label>Nova senha<input required type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} /></label>
          <p className="hint full">A senha é cifrada no navegador. Depois de salva, ninguém consegue vê-la.</p>
          <div className="form-actions"><button disabled={act.busy}>Salvar credenciais</button></div>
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
    <Section title="Executar agora" icon={PlayCircle} description="A coleta entra na fila e é processada na próxima rodada do robô.">
      <div className="form-grid" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
        <label>Mês<select value={month} onChange={(e) => setMonth(+e.target.value)}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{String(i + 1).padStart(2, "0")}</option>)}</select></label>
        <label>Ano<input type="number" value={year} min={2020} max={2100} onChange={(e) => setYear(+e.target.value)} /></label>
      </div>
      <label className="inline"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Reenviar mesmo que já tenha sido enviado</label>
      <button disabled={act.busy || !d.client.active} onClick={() => act.run(() => api.runNow(d.client.id, year, month, force), "Execução colocada na fila.", reload)}><PlayCircle size={16} aria-hidden />Executar agora</button>
      {!d.client.active && <p className="hint">Cliente inativo.</p>}
      {act.banner}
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
    <Section title="Dados cadastrais" icon={Building2}>
      <form onSubmit={save} className="grid" aria-label="Dados cadastrais">
        <div className="form-group">
          <div className="form-grid">
            <label>Nome<input disabled={!admin} value={f.name} onChange={set("name")} /></label>
            <label>Razão social<input disabled={!admin} value={f.legal_name} onChange={set("legal_name")} /></label>
            <label>CPF/CNPJ<input disabled={!admin} value={f.cnpj} onChange={set("cnpj")} /></label>
            <label>Endereço do sistema<input disabled={!admin} value={f.system_url} onChange={set("system_url")} /></label>
          </div>
        </div>
        <div className="form-group">
          <span className="form-group-title">Destinatários</span>
          <div className="form-grid">
            <label>E-mail da contabilidade (cadastrado)<input disabled={!admin} type="email" value={f.accounting_email} onChange={set("accounting_email")} /></label>
            <label>Origem do e-mail de envio
              <select disabled={!admin} value={f.recipient_source} onChange={set("recipient_source")}>
                <option value="REMOTE_PREFERRED">Ler do sistema do cliente (e cair no cadastrado)</option>
                <option value="MANUAL_ONLY">Usar sempre o cadastrado</option>
              </select></label>
          </div>
          <label>Outros e-mails que também recebem (cópia; separe por vírgula)<input disabled={!admin} value={f.extra_emails} onChange={set("extra_emails")} /></label>
        </div>
        {localErr && <div className="full"><Alert kind="err">{localErr}</Alert></div>}
        {act.banner && <div className="full">{act.banner}</div>}
        {admin && <div className="form-actions"><button disabled={act.busy}>Salvar dados</button></div>}
      </form>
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
    <Section title="Configurações do cliente" icon={Settings2} description="Quando o robô coleta sozinho, como envia e o que guarda.">
      <form onSubmit={save} className="grid" aria-label="Configurações">
        <div className="form-group">
          <span className="form-group-title">Agendamento</span>
          <label>Mês do envio em relação à competência<select disabled={off} value={f.send_month_offset ?? ""} onChange={num("send_month_offset", true)}>
            <option value="">Não definido (não agenda sozinho)</option><option value={1}>Mês seguinte (ex.: coleta em dezembro traz novembro)</option><option value={0}>Mesmo mês</option><option value={-1}>Mês anterior</option></select></label>
          <div className="form-grid">
            <label>Dia inicial da coleta<input disabled={off} type="number" min={1} max={31} value={f.send_day_start} onChange={num("send_day_start")} /></label>
            <label>Dia final da coleta (nova tentativa)<input disabled={off} type="number" min={1} max={31} value={f.send_day_end} onChange={num("send_day_end")} /></label>
            <label>Horário<input disabled={off} type="time" value={f.process_time.slice(0, 5)} onChange={(e) => setF((x) => ({ ...x, process_time: e.target.value }))} /></label>
          </div>
        </div>
        <div className="form-group">
          <span className="form-group-title">Envio e tentativas</span>
          <div className="form-grid">
            <label>Envio ao contador<select disabled={off} value={f.send_mode} onChange={(e) => setF((x) => ({ ...x, send_mode: e.target.value as "MANUAL" | "AUTO" }))}>
              <option value="MANUAL">Manual — guarda no painel e espera o meu comando (recomendado)</option><option value="AUTO">Automático — coleta e já envia</option></select></label>
            <label>Tentativas máximas<input disabled={off} type="number" min={1} max={10} value={f.max_attempts} onChange={num("max_attempts")} /></label>
          </div>
        </div>
        <div className="form-group">
          <span className="form-group-title">Retenção</span>
          <div className="form-grid">
            <label>Retenção dos arquivos (dias)<input disabled={off} type="number" min={0} value={f.retention_days} onChange={num("retention_days")} /></label>
            <label>Retenção quando há erro (dias)<input disabled={off} type="number" min={0} value={f.error_retention_days} onChange={num("error_retention_days")} /></label>
          </div>
        </div>
        <div className="form-group">
          <span className="form-group-title"><SlidersHorizontal size={13} aria-hidden />Coleta e opções</span>
          <div className="check-grid">
            <fieldset><legend>Coletar</legend>
              <label className="inline"><input disabled={off} type="checkbox" checked={f.states_to_collect.includes("APROVADO")} onChange={states("APROVADO")} /> Autorizados</label>
              <label className="inline"><input disabled={off} type="checkbox" checked={f.states_to_collect.includes("CANCELADO")} onChange={states("CANCELADO")} /> Cancelados</label></fieldset>
            <fieldset><legend>Opções</legend>
              <label className="inline"><input disabled={off} type="checkbox" checked={f.attach_report_pdf} onChange={chk("attach_report_pdf")} /> Anexar o relatório PDF</label>
              <label className="inline"><input disabled={off} type="checkbox" checked={f.notify_when_empty} onChange={chk("notify_when_empty")} /> Avisar a contabilidade quando não houver XML</label>
              <label className="inline"><input disabled={off} type="checkbox" checked={f.process_holidays} onChange={chk("process_holidays")} /> Rodar também em feriados</label>
              <label className="inline"><input disabled={off} type="checkbox" checked={f.process_weekends} onChange={chk("process_weekends")} /> Rodar também em fins de semana</label>
              <label className="inline"><input disabled={off} type="checkbox" checked={f.allow_homologation} onChange={chk("allow_homologation")} /> Permitir ambiente de Homologação (teste)</label></fieldset>
          </div>
        </div>
        {act.banner && <div className="full">{act.banner}</div>}
        {admin && <div className="form-actions"><button disabled={act.busy}>Salvar configurações</button></div>}
      </form>
    </Section>
  );
}
