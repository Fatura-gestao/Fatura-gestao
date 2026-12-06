import { Link } from "react-router-dom";
import { Activity, AlertOctagon, Building2, CheckCircle2, CircleDashed, Clock, FileX2, Inbox, ListOrdered, PieChart, RotateCcw, ShieldAlert, XCircle, type LucideIcon } from "lucide-react";
import { formatCompetency } from "@/lib/dates/calendar";
import type { ClientRow } from "../api/types";
import { Alert, Card, EmptyRow, EmptyState, ErrorMsg, Loading, PageHeader, Section, StatusBadge } from "../components";
import { useAction, useApp, useIsAdmin, useLoad } from "../ctx";
import { clientSituation, fmtDateTime, todayLong, type Situation } from "../format";

export default function Dashboard() {
  const { api } = useApp();
  const admin = useIsAdmin();
  const { data, error, loading, reload } = useLoad(() => api.dashboard(), []);
  const clients = useLoad(() => api.listClients(), []);
  const act = useAction();
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorMsg text={error} />;
  const { stats: s, queue, attention } = data;
  const active = (clients.data ?? []).filter((c) => c.active);
  const empty = active.filter((c) => clientSituation(c.last_execution) === "empty");
  return (
    <>
      <PageHeader title="Painel" description={`Visão geral das coletas e envios · ${todayLong()}`} />
      {act.banner}
      {(s.clients_without_rule > 0 || s.pending_send > 0) && (
        <div className="alerts">
          {s.clients_without_rule > 0 && <Alert kind="warn">{s.clients_without_rule} cliente(s) ativo(s) sem regra de envio definida: não serão agendados automaticamente.</Alert>}
          {s.pending_send > 0 && <Alert kind="info"><div>{s.pending_send} cliente(s) com arquivos coletados aguardando o seu comando de envio. <Link to="/envios">Ir para Envios</Link></div></Alert>}
        </div>
      )}
      <div className="cards">
        <Card label="Clientes ativos" value={s.clients_active} icon={Building2} hint="com coleta habilitada" />
        <Card label="Processando" value={s.running} icon={Activity} tone={s.running ? "info" : undefined} hint="coletas em andamento" />
        <Card label="Na fila" value={s.queued} icon={Clock} hint="aguardando o robô" />
        <Card label="Aguardando envio" value={s.pending_send} icon={Inbox} tone={s.pending_send ? "warn" : undefined} hint="esperando o seu comando" />
        <Card label="Enviados hoje" value={s.sent_today} icon={CheckCircle2} tone="good" hint="e-mails entregues" />
        <Card label="Com erro" value={s.errors} icon={AlertOctagon} tone={s.errors ? "bad" : undefined} hint={s.errors ? "veja abaixo" : "tudo certo"} />
      </div>

      <div className="split">
        <Section title="Precisa de atenção" icon={ShieldAlert} count={attention.length} description="Coletas e envios que falharam e podem ser repetidos." flush>
          <div className="table-wrap stack"><table><thead><tr><th>Cliente</th><th>Competência</th><th>Erro</th><th>Tentativas</th><th><span className="sr-only">Ações</span></th></tr></thead><tbody>
            {attention.map((e) => (
              <tr key={e.id}>
                <td className="primary" data-label="Cliente"><Link className="cell-title" to={`/execucoes/${e.id}`}>{e.client_name}</Link></td>
                <td data-label="Competência">{formatCompetency({ year: e.competency_year, month: e.competency_month })}</td>
                <td data-label="Erro"><StatusBadge status={e.status} stage={e.stage} />{e.error_message && <span className="cell-sub">{e.error_message}</span>}</td>
                <td data-label="Tentativas" className="tnum">{e.attempt}/{e.max_attempts}</td>
                <td className="actions-cell">{admin && <div className="row-actions"><button className="secondary sm" disabled={act.busy} onClick={() => act.run(() => api.retry(e.id), "Nova tentativa colocada na fila.", reload)}><RotateCcw size={14} aria-hidden />Tentar novamente</button></div>}</td>
              </tr>
            ))}
            {attention.length === 0 && <EmptyRow cols={5} icon={CheckCircle2} tone="good" title="Nada com erro" text="Todas as coletas e envios recentes terminaram bem." />}
          </tbody></table></div>
        </Section>
        <Section title="Situação dos clientes" icon={PieChart} description="Pela última execução de cada cliente ativo.">
          {clients.data ? <ClientHealth clients={active} /> : clients.error ? <ErrorMsg text={clients.error} /> : <Loading />}
        </Section>
      </div>

      <div className="split-even">
        <Section title="Fila de processamento" icon={ListOrdered} count={queue.length} flush>
          <div className="table-wrap stack"><table><thead><tr><th>Cliente</th><th>Competência</th><th>Status</th><th>Criada em</th></tr></thead><tbody>
            {queue.map((e) => (
              <tr key={e.id}>
                <td className="primary" data-label="Cliente"><Link className="cell-title" to={`/execucoes/${e.id}`}>{e.client_name}</Link></td>
                <td data-label="Competência">{formatCompetency({ year: e.competency_year, month: e.competency_month })}</td>
                <td data-label="Status"><StatusBadge status={e.status} stage={e.stage} /></td>
                <td data-label="Criada em" className="tnum">{fmtDateTime(e.created_at)}</td>
              </tr>
            ))}
            {queue.length === 0 && <EmptyRow cols={4} icon={Inbox} title="Fila vazia." text="Nenhuma coleta aguardando o robô agora." />}
          </tbody></table></div>
        </Section>
        <Section title="Sem XML no mês (nenhum e-mail será enviado)" icon={FileX2} count={empty.length}>
          {empty.length === 0 ? <EmptyState icon={FileX2} title="Nenhum cliente sem XML" text="Clientes cuja última coleta não encontrou arquivos aparecem aqui." /> : (
            <ul className="plain-list">{empty.map((c) => (
              <li key={c.id}><Link to={`/clientes/${c.id}`}>{c.name}</Link><span className="muted tnum">{formatCompetency({ year: c.last_execution!.competency_year, month: c.last_execution!.competency_month })}</span></li>
            ))}</ul>
          )}
        </Section>
      </div>
      {s.notices > 0 && <Alert kind="info" role="none"><div>{s.notices} execução(ões) recente(s) com aviso do sistema do cliente (plano expirando, "Envio Xml automático" ligado…). Veja em <Link to="/execucoes">Execuções</Link>.</div></Alert>}
    </>
  );
}

// ───────────── gráfico: situação dos clientes (barra segmentada + legenda com números) ─────────────

const SITUATIONS: { key: Situation; label: string; color: string; icon: LucideIcon }[] = [
  { key: "sent", label: "Enviado", color: "var(--chart-good)", icon: CheckCircle2 },
  { key: "ready", label: "Aguardando envio", color: "var(--chart-info)", icon: Inbox },
  { key: "running", label: "Em andamento", color: "var(--chart-warn)", icon: Clock },
  { key: "error", label: "Com erro", color: "var(--chart-bad)", icon: XCircle },
  { key: "empty", label: "Sem XML", color: "var(--chart-neutral)", icon: FileX2 },
  { key: "never", label: "Sem execução", color: "var(--chart-empty)", icon: CircleDashed },
];

function ClientHealth({ clients }: { clients: ClientRow[] }) {
  const total = clients.length;
  if (total === 0) return <EmptyState icon={Building2} title="Nenhum cliente ativo" text="Cadastre ou importe clientes em Clientes." />;
  const counts = new Map<Situation, number>();
  for (const c of clients) { const k = clientSituation(c.last_execution); counts.set(k, (counts.get(k) ?? 0) + 1); }
  const pct = (n: number) => Math.round((n / total) * 100);
  const summary = SITUATIONS.filter((x) => counts.get(x.key)).map((x) => `${x.label}: ${counts.get(x.key)}`).join(", ");
  return (
    <>
      <div className="big-total"><strong>{total}</strong><span>clientes ativos</span></div>
      <div className="status-bar" role="img" aria-label={`Situação dos clientes — ${summary}`}>
        {SITUATIONS.filter((x) => counts.get(x.key)).map((x) => (
          <span key={x.key} style={{ flexGrow: counts.get(x.key), background: x.color }} title={`${x.label}: ${counts.get(x.key)} (${pct(counts.get(x.key)!)}%)`} />
        ))}
      </div>
      <ul className="legend">
        {SITUATIONS.map(({ key, label, color, icon: Icon }) => (
          <li key={key}><span className="sw" style={{ background: color }} aria-hidden /><Icon size={14} className="lg-ico" aria-hidden />{label}<strong>{counts.get(key) ?? 0}</strong></li>
        ))}
      </ul>
    </>
  );
}
