import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { formatCompetency } from "@/lib/dates/calendar";
import type { ArtifactRow } from "../api/types";
import { ErrorMsg, Loading, ScrollTable, Section, StatusBadge } from "../components";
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
  return (
    <>
      <h1>{errorsOnly ? "Erros" : "Execuções"}</h1>
      <div className="filters">
        <input aria-label="Pesquisar cliente" placeholder="Pesquisar cliente, CNPJ ou e-mail…" value={search} onChange={(e) => setSearch(e.target.value)} />
        {!errorsOnly && <label>Status<select value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
        {errorsOnly && <label>Tipo de erro<select value={code} onChange={(e) => setCode(e.target.value)}><option value="">Todos</option>{codes.map((c) => <option key={c}>{c}</option>)}</select></label>}
      </div>
      {act.banner}
      {loading && !data ? <Loading /> : <ErrorMsg text={error} />}
      {data && (
        <ScrollTable><table>
          <thead><tr><th>Cliente</th><th>Competência</th><th>Data</th><th>XMLs encontrados</th><th>Baixados</th><th>Enviados</th><th>Status</th>{errorsOnly && <th>Erro</th>}<th>E-mail</th><th>Tentativas</th><th></th></tr></thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id}>
                <td><Link to={`/execucoes/${e.id}`}>{e.client_name}</Link></td>
                <td>{formatCompetency({ year: e.competency_year, month: e.competency_month })}</td>
                <td>{fmtDateTime(e.created_at)}</td>
                <td>{e.expected_files ?? "—"}</td><td>{e.downloaded_files}</td><td>{e.sent_files}</td>
                <td><StatusBadge status={e.status} stage={e.stage} totalFiles={e.total_files} /></td>
                {errorsOnly && <td><small>{e.error_stage} · {e.error_code}</small><br />{e.error_message}</td>}
                <td>{e.recipient_email ?? "—"}</td>
                <td>{e.attempt}/{e.max_attempts}</td>
                <td>{admin && ["FAILED", "PARTIAL", "CANCELLED"].includes(e.status) && <button disabled={act.busy} onClick={() => act.run(() => api.retry(e.id), "Nova tentativa colocada na fila.", reload)}>Tentar novamente</button>}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={11} className="muted">{errorsOnly ? "Nenhum erro. ✓" : "Nenhuma execução encontrada."}</td></tr>}
          </tbody></table></ScrollTable>
      )}
    </>
  );
}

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
      <p><Link to="/execucoes">← Execuções</Link></p>
      <h1>{e.client_name} · {formatCompetency({ year: e.competency_year, month: e.competency_month })} <StatusBadge status={e.status} stage={e.stage} totalFiles={e.total_files} /></h1>
      <p className="muted">{e.code}{e.parent_execution_id && <> · nova tentativa de <Link to={`/execucoes/${e.parent_execution_id}`}>execução anterior</Link></>}</p>
      {act.banner}
      {e.remote_notice && <div className="msg warn" role="status">⚠ {e.remote_notice}</div>}
      {e.error_message && (
        <div className="msg err" role="alert"><strong>Erro ({e.error_stage}):</strong> {e.error_message}<br />Tentativas: {e.attempt}/{e.max_attempts}
          {admin && canRetry && <div><button disabled={act.busy} onClick={() => act.run(() => api.retry(e.id), "Nova tentativa colocada na fila.", reload)}>Tentar novamente</button></div>}</div>
      )}
      {admin && canCancel && <p><button className="secondary" disabled={act.busy} onClick={() => act.run(() => api.cancel(e.id), "Cancelamento registrado.", reload)}>Cancelar execução</button></p>}
      <dl className="kv">
        <dt>Início</dt><dd>{fmtDateTime(e.started_at)}</dd><dt>Fim</dt><dd>{fmtDateTime(e.finished_at)}</dd><dt>Duração</dt><dd>{fmtDuration(e.started_at, e.finished_at)}</dd>
        <dt>XMLs</dt><dd>encontrados {e.expected_files ?? "—"} · baixados {e.downloaded_files} · enviados {e.sent_files}</dd>
        <dt>E-mail de destino</dt><dd>{e.recipient_email ? <>{e.recipient_email} <small className="muted">({e.recipient_source === "REMOTE" ? "lido do sistema do cliente" : "cadastrado no painel"})</small></> : "—"}</dd>
      </dl>
      <Section title="Linha do tempo">
        <ol className="timeline">{steps.map((s) => (
          <li key={s.id} className={`tl-${s.status}`}><span className="tl-ico">{s.status === "SUCCESS" ? "✓" : s.status === "FAILED" ? "✗" : s.status === "SKIPPED" ? "↷" : "…"}</span> {fmtTime(s.started_at)} <span className="tl-label">{stepLabel(s.step)}</span>{s.message && <small className="muted"> — {s.message}</small>}</li>
        ))}{steps.length === 0 && <li className="muted">Sem etapas registradas.</li>}</ol>
      </Section>
      <Section title="Arquivos">
        <div className="table-wrap"><table><thead><tr><th>Arquivo</th><th>Tipo</th><th>XMLs</th><th>Tamanho</th><th>Situação</th><th></th></tr></thead><tbody>
          {artifacts.map((a) => <ArtifactLine key={a.id} a={a} />)}
          {artifacts.length === 0 && <tr><td colSpan={6} className="muted">Nenhum arquivo guardado nesta execução.</td></tr>}
        </tbody></table></div>
      </Section>
      <Section title="Envios por e-mail">
        <div className="table-wrap"><table><thead><tr><th>Parte</th><th>Destinatário</th><th>Anexos</th><th>Status</th><th>Enviado em</th><th>ID do provedor</th></tr></thead><tbody>
          {deliveries.map((d) => <tr key={d.id}><td>{d.part_number}/{d.part_total}</td><td>{d.recipient}</td><td>{d.attachment_count}</td><td>{d.status === "SENT" ? "Enviado" : d.status === "FAILED" ? `Falhou: ${d.error_message ?? ""}` : d.status}</td><td>{fmtDateTime(d.sent_at)}</td><td><small>{d.provider_message_id ?? "—"}</small></td></tr>)}
          {deliveries.length === 0 && <tr><td colSpan={6} className="muted">Nenhum e-mail enviado.</td></tr>}
        </tbody></table></div>
      </Section>
      {admin && <Section title="Logs"><pre className="logs">{logs.map((l) => `${fmtTime(l.ts)} ${l.level} ${l.event}${l.message ? ` — ${l.message}` : ""}`).join("\n") || "Sem logs."}</pre></Section>}
    </>
  );
}

function ArtifactLine({ a }: { a: ArtifactRow }) {
  const { api } = useApp();
  const act = useAction();
  const gone = !!a.deleted_at || !a.storage_path;
  return (
    <tr>
      <td>{a.display_name}</td><td>{a.kind === "ZIP" ? "ZIP de XMLs" : a.kind === "EXTRA" ? "Anexo extra" : /\.xlsx?$/i.test(a.display_name) ? "Relatório Excel" : "Relatório PDF"}{a.document_state ? ` · ${STATE_PT[a.document_state]}` : ""}</td><td>{a.kind === "ZIP" ? a.xml_count : "—"}</td><td>{fmtBytes(a.file_size)}</td>
      <td>{gone ? "Arquivo excluído (retenção) — histórico mantido" : a.status === "SENT" ? "Enviado" : "Guardado, aguardando envio"}</td>
      <td>{!gone && <button className="secondary" disabled={act.busy} onClick={() => act.run(async () => { window.open(await api.downloadUrl(a), "_blank", "noopener"); }, "Download iniciado.")}>Baixar</button>}{act.banner}</td>
    </tr>
  );
}
