import { useState } from "react";
import { Link } from "react-router-dom";
import { formatCompetency } from "@/lib/dates/calendar";
import { parseRecipients, resolveRecipient } from "@/lib/domain/recipient";
import type { PendingSend } from "../api/types";
import { ErrorMsg, Loading, Section } from "../components";
import { useAction, useApp, useIsAdmin, useLoad } from "../ctx";
import { fmtBytes, fmtCnpj, fmtDateTime } from "../format";

/** Quem vai receber, do mesmo jeito que o worker decide (e-mail lido do sistema do cliente ou o cadastrado). */
function recipientOf(p: PendingSend): { to: string | null; note: string } {
  try {
    const r = resolveRecipient({ policy: p.recipient_source, remote: p.remote_accountant_email, registered: p.accounting_email, extraCc: p.extra_emails });
    return { to: r.to, note: r.source === "REMOTE" ? "lido no sistema do cliente" : "cadastrado no painel" };
  } catch {
    return { to: null, note: "sem e-mail — informe um para enviar" };
  }
}

function Row({ p, onSend, busy, admin }: { p: PendingSend; onSend: (p: PendingSend, other?: string) => void; busy: boolean; admin: boolean }) {
  const r = recipientOf(p);
  const [other, setOther] = useState(false);
  const [email, setEmail] = useState(r.to ?? "");
  const valid = parseRecipients(email).length > 0;
  return (
    <tr>
      <td><Link to={`/clientes/${p.client_id}`}>{p.client_name}</Link><br /><small className="muted">{fmtCnpj(p.cnpj)}</small></td>
      <td>{formatCompetency({ year: p.year, month: p.month })}</td>
      <td>{p.xml_count} XML · {p.zip_count} ZIP{p.pdf_count ? ` + ${p.pdf_count} PDF` : ""}<br /><small className="muted">{fmtBytes(Number(p.total_bytes))} · coletado {fmtDateTime(p.collected_at)}</small></td>
      <td>{r.to ?? <em>—</em>}<br /><small className="muted">{r.note}</small>
        {p.last_send_error && <div role="alert" className="msg err">Último envio falhou: {p.last_send_error}</div>}</td>
      <td>
        {p.send_queued ? <span className="badge st-RUNNING">Na fila de envio…</span> : admin ? (
          <>
            <button disabled={busy || !r.to} onClick={() => onSend(p)} title={r.to ? `Enviar para ${r.to}` : "Informe um e-mail"}>Enviar</button>{" "}
            <button className="secondary" disabled={busy} onClick={() => setOther((o) => !o)}>{other ? "Fechar" : "Outro e-mail…"}</button>
            {other && (
              <div className="inline-form">
                <input aria-label={`E-mail de destino para ${p.client_name}`} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="contador@exemplo.com.br" />
                <button disabled={busy || !valid} onClick={() => onSend(p, email)}>Enviar para este e-mail</button>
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
    act.run(() => api.requestSend(p.client_id, p.year, p.month, other), `Envio de ${p.client_name} colocado na fila. Sai no próximo ciclo (até ~1 hora) — ou na hora, se você rodar o "worker" no GitHub.`, reload);
  const sendAll = () => {
    if (!window.confirm(`Enviar AGORA os arquivos de ${sendable.length} cliente(s) às respectivas contabilidades?\n\nCada um vai para o e-mail mostrado na tabela.`)) return;
    act.run(() => api.requestSendAll(), "Envio de todos colocado na fila. Sai no próximo ciclo (até ~1 hora).", reload);
  };
  return (
    <>
      <h1>Envios</h1>
      <p className="muted">Os arquivos coletados ficam guardados aqui até você mandar. Envie todos de uma vez ou um por vez (pode trocar o e-mail do destinatário se algo estiver errado).</p>
      {act.banner}
      <Section title={`Aguardando envio (${data.length})`} right={admin && sendable.length > 0 ? <button disabled={act.busy} onClick={sendAll}>Enviar todos ({sendable.length})</button> : null}>
        {data.length === 0 ? <p className="muted">Nada aguardando envio. ✓</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Cliente</th><th>Competência</th><th>Arquivos</th><th>Destinatário</th><th></th></tr></thead>
            <tbody>{data.map((p) => <Row key={`${p.client_id}-${p.year}-${p.month}`} p={p} onSend={send} busy={act.busy} admin={admin} />)}</tbody>
          </table></div>
        )}
      </Section>
    </>
  );
}
