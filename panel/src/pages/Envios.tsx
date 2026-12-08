import { useState } from "react";
import { Link } from "react-router-dom";
import { formatCompetency } from "@/lib/dates/calendar";
import { parseRecipients, resolveRecipient } from "@/lib/domain/recipient";
import type { PendingSend } from "../api/types";
import { ErrorMsg, Loading, Section } from "../components";
import { useAction, useApp, useIsAdmin, useLoad } from "../ctx";
import { fmtBytes, fmtCnpj, fmtDateTime } from "../format";

/** Quem vai receber, do mesmo jeito que o worker decide (e-mail lido do sistema do cliente ou o cadastrado). */
function recipientOf(p: PendingSend): { to: string | null; cc: string[]; note: string } {
  try {
    const r = resolveRecipient({ policy: p.recipient_source, remote: p.remote_accountant_email, registered: p.accounting_email, extraCc: p.extra_emails });
    return { to: r.to, cc: r.cc, note: r.source === "REMOTE" ? "lido no sistema do cliente" : "cadastrado no painel" };
  } catch {
    return { to: null, cc: [], note: "sem e-mail — informe um para enviar" };
  }
}

function Row({ p, onSend, onAttach, onRemove, busy, admin }: { p: PendingSend; onSend: (p: PendingSend, other?: string) => void; onAttach: (p: PendingSend, files: File[]) => void; onRemove: (p: PendingSend, id: string) => void; busy: boolean; admin: boolean }) {
  const r = recipientOf(p);
  const [other, setOther] = useState(false);
  const [email, setEmail] = useState(r.to ? [r.to, ...r.cc].join(", ") : "");
  const list = parseRecipients(email);
  const tokens = email.split(/[;,\s]+/).filter(Boolean);
  const valid = list.length > 0 && list.length <= 10 && tokens.length === list.length; // todos válidos, sem repetir
  const bad = tokens.length > 0 && !valid;
  return (
    <tr>
      <td><Link to={`/clientes/${p.client_id}`}>{p.client_name}</Link><br /><small className="muted">{fmtCnpj(p.cnpj)}</small></td>
      <td>{formatCompetency({ year: p.year, month: p.month })}</td>
      <td>{p.xml_count} XML · {p.zip_count} ZIP{p.pdf_count ? ` + ${p.pdf_count} relatório${p.pdf_count > 1 ? "s" : ""}` : ""}<br /><small className="muted">{fmtBytes(Number(p.total_bytes))} · coletado {fmtDateTime(p.collected_at)}</small></td>
      <td>
        {p.extras.length === 0 && <small className="muted">nenhum</small>}
        {p.extras.map((x) => (
          <div key={x.id}>📎 {x.name} <small className="muted">({fmtBytes(Number(x.size))})</small>
            {admin && !p.send_queued && <button className="link" disabled={busy} onClick={() => onRemove(p, x.id)} aria-label={`Remover anexo ${x.name}`}>remover</button>}</div>
        ))}
        {admin && !p.send_queued && (
          <label className="file-btn">＋ Anexar arquivo (ex.: SPED Fiscal)
            <input type="file" multiple disabled={busy} aria-label={`Anexar arquivo para ${p.client_name}`}
              onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) onAttach(p, f); }} />
          </label>
        )}
      </td>
      <td>{r.to ?? <em>—</em>}{r.cc.length > 0 && <><br /><small>Cópia: {r.cc.join(", ")}</small></>}<br /><small className="muted">{r.note}</small>
        {p.last_send_error && <div role="alert" className="msg err">Último envio falhou: {p.last_send_error}</div>}</td>
      <td>
        {p.send_queued ? <span className="badge st-RUNNING">Na fila de envio…</span> : admin ? (
          <>
            <button disabled={busy || !r.to} onClick={() => onSend(p)} title={r.to ? `Enviar para ${r.to}` : "Informe um e-mail"}>Enviar</button>{" "}
            <button className="secondary" disabled={busy} onClick={() => setOther((o) => !o)}>{other ? "Fechar" : "Outro e-mail…"}</button>
            {other && (
              <div className="inline-form">
                <input aria-label={`E-mail de destino para ${p.client_name}`} type="text" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="contador@exemplo.com.br, outro@exemplo.com.br" />
                <button disabled={busy || !valid} onClick={() => onSend(p, list.join(", "))}>{list.length > 1 ? `Enviar para estes ${list.length} e-mails` : "Enviar para este e-mail"}</button>
                <small className={bad ? "msg err" : "muted"}>{bad ? "Há e-mail inválido ou repetido (máx. 10)." : "Vários e-mails: separe por vírgula. O 1º recebe e os demais vão em cópia. Vale só para este envio."}</small>
              </div>
            )}
          </>
        ) : <small className="muted">somente administrador</small>}
      </td>
    </tr>
  );
}

export default function Envios() {
  const { api } = useApp();
  const admin = useIsAdmin();
  const { data, error, loading, reload } = useLoad(() => api.pendingSends(), []);
  const act = useAction();
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorMsg text={error} />;
  const sendable = data.filter((p) => !p.send_queued);
  const send = (p: PendingSend, other?: string) =>
    act.run(async () => { await api.requestSend(p.client_id, p.year, p.month, other); return (await api.triggerWorker?.()) ?? false; },
      `Envio de ${p.client_name} colocado na fila. Sai no próximo ciclo (até ~1 hora) — ou na hora, se você rodar o "worker" no GitHub.`,
      (fired) => { if (fired) act.setMsg({ kind: "ok", text: `Envio de ${p.client_name} colocado na fila e disparado agora: deve sair em poucos minutos.` }); reload(); });
  const attach = (p: PendingSend, files: File[]) =>
    act.run(async () => { for (const f of files) await api.addAttachment(p.client_id, p.year, p.month, f); }, `${files.length} arquivo(s) anexado(s) ao envio de ${p.client_name}.`, reload);
  const remove = (p: PendingSend, id: string) => act.run(() => api.removeAttachment(id), "Anexo removido.", reload);
  const sendAll = () => {
    if (!window.confirm(`Enviar AGORA os arquivos de ${sendable.length} cliente(s) às respectivas contabilidades?\n\nCada um vai para o e-mail mostrado na tabela.`)) return;
    act.run(async () => { await api.requestSendAll(); return (await api.triggerWorker?.()) ?? false; }, "Envio de todos colocado na fila. Sai no próximo ciclo (até ~1 hora).",
      (fired) => { if (fired) act.setMsg({ kind: "ok", text: "Envio de todos colocado na fila e disparado agora: deve sair em poucos minutos." }); reload(); });
  };
  return (
    <>
      <h1>Envios</h1>
      <p className="muted">Os arquivos coletados ficam guardados aqui até você mandar. Envie todos de uma vez ou um por vez (pode trocar o e-mail do destinatário se algo estiver errado).</p>
      {act.banner}
      <Section title={`Aguardando envio (${data.length})`} right={admin && sendable.length > 0 ? <button className="teal" disabled={act.busy} onClick={sendAll}>Enviar todos ({sendable.length})</button> : null}>
        {data.length === 0 ? <p className="muted">Nada aguardando envio. ✓</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Cliente</th><th>Competência</th><th>Arquivos</th><th>Anexos extras</th><th>Destinatário</th><th></th></tr></thead>
            <tbody>{data.map((p) => <Row key={`${p.client_id}-${p.year}-${p.month}`} p={p} onSend={send} onAttach={attach} onRemove={remove} busy={act.busy} admin={admin} />)}</tbody>
          </table></div>
        )}
      </Section>
    </>
  );
}
