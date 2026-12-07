import { Link } from "react-router-dom";
import { formatCompetency } from "@/lib/dates/calendar";
import { AlertIcon, Card, CountUp, ErrorMsg, Loading, Section, StatusBadge } from "../components";
import { useAction, useApp, useIsAdmin, useLoad } from "../ctx";
import { fmtDateTime } from "../format";

export default function Dashboard() {
  const { api } = useApp();
  const admin = useIsAdmin();
  const { data, error, loading, reload } = useLoad(() => api.dashboard(), []);
  const clients = useLoad(() => api.listClients(), []);
  const act = useAction();
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorMsg text={error} />;
  const { stats: s, queue, attention } = data;
  return (
    <>
      <h1>Painel</h1>
      {act.banner}
      {s.clients_without_rule > 0 && <div className="msg warn" role="status">⚠ {s.clients_without_rule} cliente(s) ativo(s) sem regra de envio definida: não serão agendados automaticamente.</div>}
      {s.pending_send > 0 && <div className="msg warn pending" role="status">📬 {s.pending_send} cliente(s) com arquivos coletados aguardando o seu comando de envio. <Link to="/envios">Ir para Envios</Link></div>}
      <div className="cards">
        <Card label="Clientes ativos" value={<CountUp to={s.clients_active} />} tone="highlight" />
        <Card label="Processando" value={s.running} />
        <Card label="Na fila" value={s.queued} />
        <Card label="Aguardando envio" value={s.pending_send} tone={s.pending_send ? "warn" : undefined} />
        <Card label="Enviados hoje" value={s.sent_today} tone="good" />
        <Card label="Com erro" value={s.errors} tone={s.errors ? "bad" : undefined} />
      </div>
      <Section title="Precisa de atenção" className="band-head" icon={<AlertIcon />}>
        {attention.length === 0 ? <p className="muted">Nada com erro. ✓</p> : (
          <div className="table-wrap"><table className="attn"><thead><tr><th>Cliente</th><th>Competência</th><th>Erro</th><th>Tentativas</th><th></th></tr></thead><tbody>
            {attention.map((e) => (
              <tr key={e.id}>
                <td><Link to={`/execucoes/${e.id}`}>{e.client_name}</Link></td>
                <td>{formatCompetency({ year: e.competency_year, month: e.competency_month })}</td>
                <td className="err-cell"><StatusBadge status={e.status} stage={e.stage} /> {e.error_message}</td>
                <td>{e.attempt}/{e.max_attempts}</td>
                <td>{admin && <button className="secondary retry" disabled={act.busy} onClick={() => act.run(() => api.retry(e.id), "Nova tentativa colocada na fila.", reload)}>Tentar novamente</button>}</td>
              </tr>
            ))}
          </tbody></table></div>
        )}
      </Section>
      {(() => {
        const empty = (clients.data ?? []).filter((c) => c.active && c.last_execution && c.last_execution.total_files === 0 && c.last_execution.status === "SUCCESS");
        return empty.length === 0 ? null : (
          <Section title="Sem XML no mês (nenhum e-mail será enviado)">
            <ul>{empty.map((c) => <li key={c.id}><Link to={`/clientes/${c.id}`}>{c.name}</Link> — {formatCompetency({ year: c.last_execution!.competency_year, month: c.last_execution!.competency_month })}</li>)}</ul>
          </Section>
        );
      })()}
      <Section title="Fila de processamento">
        {queue.length === 0 ? <p className="muted">Fila vazia.</p> : (
          <div className="table-wrap"><table><thead><tr><th>Cliente</th><th>Competência</th><th>Status</th><th>Criada em</th></tr></thead><tbody>
            {queue.map((e) => (
              <tr key={e.id}><td><Link to={`/execucoes/${e.id}`}>{e.client_name}</Link></td><td>{formatCompetency({ year: e.competency_year, month: e.competency_month })}</td>
                <td><StatusBadge status={e.status} stage={e.stage} /></td><td>{fmtDateTime(e.created_at)}</td></tr>
            ))}
          </tbody></table></div>
        )}
      </Section>
      {s.notices > 0 && <p className="muted">ℹ {s.notices} execução(ões) recente(s) com aviso do sistema do cliente (plano expirando, "Envio Xml automático" ligado…). Veja em <Link to="/execucoes">Execuções</Link>.</p>}
    </>
  );
}
