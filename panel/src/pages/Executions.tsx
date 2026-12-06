import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Activity, AlertOctagon, Ban, CalendarDays, CheckCircle2, Download, FileArchive, FileSpreadsheet, FileText, Hash, Mail, Paperclip, RotateCcw, ScrollText, Search, Timer } from "lucide-react";
import { formatCompetency } from "@/lib/dates/calendar";
import type { ArtifactRow } from "../api/types";
import { Alert, Card, EmptyRow, ErrorMsg, Loading, PageHeader, Section, StatusBadge } from "../components";
import { useAction, useApp, useIsAdmin, useLoad } from "../ctx";
import { STATE_PT, fmtBytes, fmtDateTime, fmtDuration, fmtTime, stepLabel } from "../format";

const STATUSES = [["", "Todos"], ["PENDING", "Aguardando"], ["RUNNING", "Processando"], ["SUCCESS", "Enviado"], ["PARTIAL", "Parcial"], ["FAILED", "Erro"], ["RETRY", "Retentativa"], ["CANCELLED", "Cancelado"]] as const;

export default function Executions({ errorsOnly = false }: { errorsOnly?: boolean }) {
  const { api } = useApp();
  const admin = useIsAdmin();
  const [status, setStatus] = useState(""), [search, setSearch] = useState(""), [code, setCode] = useState("");
  const statuses = errorsOnly ? ["FAILED", "PARTIAL", "RETRY"] : status ? [status] : undefined;
  const { data, error, loading, reload } = useLoad(() => api.listExecutions({ status: statuses, search }), [status, search, errorsOnly]);
  const act = useAction();
  const rows = useMemo(() => (data ?? []).filter((e) => !code || e.error_code === code), [data, code]);
  const codes = useMemo(() => [...new Set((data ?? []).map((e) => e.error_code).filter(Boolean))] as string[], [data]);
  const cols = errorsOnly ? 8 : 7;
  return (
    <>
      <PageHeader
        title={errorsOnly ? "Erros" : "Execuções"}
        description={errorsOnly ? "Coletas e envios que falharam. Abra a execução para ver a etapa e a mensagem, ou tente de novo." : "Histórico de coletas e envios de todos os clientes. Clique no cliente para ver a linha do tempo."}
      />
      {act.banner}
      <section className="panel">
        <div className="toolbar">
          <div className="search-box"><Search size={16} aria-hidden /><input aria-label="Pesquisar cliente" placeholder="Pesquisar cliente, CNPJ ou e-mail…" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
          {!errorsOnly && <label>Status<select value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
          {errorsOnly && <label>Tipo de erro<select value={code} onChange={(e) => setCode(e.target.value)}><option value="">Todos</option>{codes.map((c) => <option key={c}>{c}</option>)}</select></label>}
        </div>
        {loading && !data ? <Loading /> : error ? <div className="panel-body"><ErrorMsg text={error} /></div> : (
          <div className="panel-body flush">
            <div className="table-wrap stack"><table>
              <thead><tr><th>Cliente</th><th>Data</th><th className="num" title="encontrados / baixados / enviados">XMLs enc./baix./env.</th><th>Status</th>{errorsOnly && <th>Erro</th>}<th>E-mail</th><th className="num">Tentativas</th><th><span className="sr-only">Ações</span></th></tr></thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td className="primary"><Link className="cell-title" to={`/execucoes/${e.id}`}>{e.client_name}</Link><span className="cell-sub">{formatCompetency({ year: e.competency_year, month: e.competency_month })}</span></td>
                    <td data-label="Data" className="tnum">{fmtDateTime(e.created_at)}</td>
                    <td data-label="XMLs" className="num" title="encontrados / baixados / enviados">{e.expected_files ?? "—"} / {e.downloaded_files} / {e.sent_files}</td>
                    <td data-label="Status"><StatusBadge status={e.status} stage={e.stage} totalFiles={e.total_files} /></td>
                    {errorsOnly && <td data-label="Erro"><small className="muted">{e.error_stage} · {e.error_code}</small><span className="cell-sub" style={{ color: "var(--text)" }}>{e.error_message}</span></td>}
                    <td data-label="E-mail">{e.recipient_email ?? <span className="muted">—</span>}</td>
                    <td data-label="Tentativas" className="num">{e.attempt}/{e.max_attempts}</td>
                    <td className="actions-cell">{admin && ["FAILED", "PARTIAL", "CANCELLED"].includes(e.status) && <div className="row-actions"><button className="secondary sm" disabled={act.busy} onClick={() => act.run(() => api.retry(e.id), "Nova tentativa colocada na fila.", reload)}><RotateCcw size={14} aria-hidden />Tentar novamente</button></div>}</td>
                  </tr>
                ))}
                {rows.length === 0 && (errorsOnly
                  ? <EmptyRow cols={cols} icon={CheckCircle2} tone="good" title="Nenhum erro. ✓" text="Nenhuma coleta ou envio com falha." />
                  : <EmptyRow cols={cols} icon={Activity} title="Nenhuma execução encontrada." text="Ajuste a pesquisa ou o filtro de status." />)}
              </tbody></table></div>
          </div>
        )}
      </section>
    </>
  );
}

const STEP_ICON: Record<string, string> = { SUCCESS: "✓", FAILED: "✗", SKIPPED: "↷" };

export function ExecutionPage() {
  const { id = "" } = useParams();
  const { api } = useApp();
  const admin = useIsAdmin();
  const { data, error, loading, reload } = useLoad(() => api.getExecution(id), [id]);
  const act = useAction();
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorMsg text={error} />;
  const { execution: e, steps, artifacts, deliveries, logs } = data;
  const canRetry = ["FAILED", "PARTIAL", "CANCELLED"].includes(e.status), canCancel = ["PENDING", "RETRY", "RUNNING"].includes(e.status);
  return (
    <>
      <PageHeader
        back={{ to: "/execucoes", label: "Execuções" }}
        title={<>{e.client_name} · {formatCompetency({ year: e.competency_year, month: e.competency_month })}</>}
        badge={<StatusBadge status={e.status} stage={e.stage} totalFiles={e.total_files} />}
        meta={<>
          <span className="tnum"><Hash size={14} aria-hidden />{e.code}</span>
          <span><CalendarDays size={14} aria-hidden />{fmtDateTime(e.created_at)}</span>
          {e.parent_execution_id && <span>nova tentativa de <Link to={`/execucoes/${e.parent_execution_id}`}>execução anterior</Link></span>}
        </>}
        actions={admin && canCancel ? <button className="danger" disabled={act.busy} onClick={() => act.run(() => api.cancel(e.id), "Cancelamento registrado.", reload)}><Ban size={16} aria-hidden />Cancelar execução</button> : undefined}
      />
      {act.banner}
      {e.remote_notice && <Alert kind="warn">{e.remote_notice}</Alert>}
      {e.error_message && (
        <Alert kind="err">
          <div><strong>Erro ({e.error_stage}):</strong> {e.error_message}</div>
          <div className="muted">Tentativas: {e.attempt}/{e.max_attempts}</div>
          {admin && canRetry && <div><button disabled={act.busy} onClick={() => act.run(() => api.retry(e.id), "Nova tentativa colocada na fila.", reload)}><RotateCcw size={16} aria-hidden />Tentar novamente</button></div>}
        </Alert>
      )}
      <div className="cards">
        <Card label="XMLs encontrados" value={e.expected_files ?? "—"} icon={Search} />
        <Card label="Baixados" value={e.downloaded_files} icon={Download} tone="info" />
        <Card label="Enviados" value={e.sent_files} icon={Mail} tone={e.sent_files ? "good" : undefined} />
        <Card label="Duração" value={fmtDuration(e.started_at, e.finished_at)} icon={Timer} hint={e.started_at ? `início ${fmtTime(e.started_at)}` : "ainda não começou"} />
      </div>
      <div className="split">
        <Section title="Linha do tempo" icon={Activity} count={steps.length}>
          <ol className="timeline">{steps.map((s) => (
            <li key={s.id} className={`tl-${s.status}`}>
              <span className="tl-ico" aria-hidden>{STEP_ICON[s.status] ?? "…"}</span>
              <div className="tl-body">
                <div className="tl-head"><span className="tl-label">{stepLabel(s.step)}</span><span className="tl-time">{fmtTime(s.started_at)}</span></div>
                {s.message && <span className="tl-msg">{s.message}</span>}
              </div>
            </li>
          ))}{steps.length === 0 && <li className="muted" style={{ display: "block" }}>Sem etapas registradas.</li>}</ol>
        </Section>
        <Section title="Detalhes" icon={FileText}>
          <dl className="kv">
            <dt>Início</dt><dd className="tnum">{fmtDateTime(e.started_at)}</dd>
            <dt>Fim</dt><dd className="tnum">{fmtDateTime(e.finished_at)}</dd>
            <dt>Duração</dt><dd>{fmtDuration(e.started_at, e.finished_at)}</dd>
            <dt>XMLs</dt><dd>encontrados {e.expected_files ?? "—"} · baixados {e.downloaded_files} · enviados {e.sent_files}</dd>
            <dt>E-mail de destino</dt><dd>{e.recipient_email ? <>{e.recipient_email} <small className="muted">({e.recipient_source === "REMOTE" ? "lido do sistema do cliente" : "cadastrado no painel"})</small></> : "—"}</dd>
            <dt>Origem</dt><dd>{e.trigger === "manual" ? "Pedido no painel" : e.trigger === "scheduled" ? "Agendamento automático" : e.trigger}</dd>
          </dl>
        </Section>
      </div>
      <Section title="Arquivos" icon={FileArchive} count={artifacts.length} flush>
        <div className="table-wrap stack"><table><thead><tr><th>Arquivo</th><th>Tipo</th><th className="num" title="encontrados / baixados / enviados">XMLs enc./baix./env.</th><th className="num">Tamanho</th><th>Situação</th><th><span className="sr-only">Ações</span></th></tr></thead><tbody>
          {artifacts.map((a) => <ArtifactLine key={a.id} a={a} />)}
          {artifacts.length === 0 && <EmptyRow cols={6} icon={FileArchive} title="Nenhum arquivo guardado nesta execução." />}
        </tbody></table></div>
      </Section>
      <Section title="Envios por e-mail" icon={Mail} count={deliveries.length} flush>
        <div className="table-wrap stack"><table><thead><tr><th>Parte</th><th>Destinatário</th><th className="num">Anexos</th><th>Status</th><th>Enviado em</th><th>ID do provedor</th></tr></thead><tbody>
          {deliveries.map((d) => (
            <tr key={d.id}>
              <td data-label="Parte" className="tnum">{d.part_number}/{d.part_total}</td>
              <td data-label="Para">{d.recipient}</td>
              <td data-label="Anexos" className="num">{d.attachment_count}</td>
              <td data-label="Status">{d.status === "SENT" ? <span className="ok-text">Enviado</span> : d.status === "FAILED" ? <span className="bad-text">Falhou: {d.error_message ?? ""}</span> : d.status}</td>
              <td data-label="Enviado em" className="tnum">{fmtDateTime(d.sent_at)}</td>
              <td data-label="ID"><small className="muted">{d.provider_message_id ?? "—"}</small></td>
            </tr>
          ))}
          {deliveries.length === 0 && <EmptyRow cols={6} icon={Mail} title="Nenhum e-mail enviado." text="Os envios aparecem aqui quando você mandar pela tela Envios." />}
        </tbody></table></div>
      </Section>
      {admin && <Section title="Logs" icon={ScrollText}><pre className="logs">{logs.map((l) => `${fmtTime(l.ts)} ${l.level} ${l.event}${l.message ? ` — ${l.message}` : ""}`).join("\n") || "Sem logs."}</pre></Section>}
    </>
  );
}

function ArtifactLine({ a }: { a: ArtifactRow }) {
  const { api } = useApp();
  const act = useAction();
  const gone = !!a.deleted_at || !a.storage_path;
  const excel = /\.xlsx?$/i.test(a.display_name);
  const Icon = a.kind === "ZIP" ? FileArchive : a.kind === "EXTRA" ? Paperclip : excel ? FileSpreadsheet : FileText;
  return (
    <tr>
      <td className="primary"><span className="file-name"><Icon size={16} aria-hidden /><span>{a.display_name}</span></span></td>
      <td data-label="Tipo">{a.kind === "ZIP" ? "ZIP de XMLs" : a.kind === "EXTRA" ? "Anexo extra" : excel ? "Relatório Excel" : "Relatório PDF"}{a.document_state ? ` · ${STATE_PT[a.document_state]}` : ""}</td>
      <td data-label="XMLs" className="num">{a.kind === "ZIP" ? a.xml_count : "—"}</td>
      <td data-label="Tamanho" className="num">{fmtBytes(a.file_size)}</td>
      <td data-label="Situação">{gone ? <span className="muted">Arquivo excluído (retenção) — histórico mantido</span> : a.status === "SENT" ? <span className="ok-text">Enviado</span> : "Guardado, aguardando envio"}</td>
      <td className="actions-cell">{!gone && <div className="row-actions"><button className="secondary sm" disabled={act.busy} onClick={() => act.run(async () => { window.open(await api.downloadUrl(a), "_blank", "noopener"); }, "Download iniciado.")}><Download size={14} aria-hidden />Baixar</button></div>}{act.banner}</td>
    </tr>
  );
}
