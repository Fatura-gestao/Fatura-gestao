import { useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, FileArchive, HardDrive, Inbox, Mail, Paperclip, Plus, Send, Users2 } from "lucide-react";
import { formatCompetency } from "@/lib/dates/calendar";
import { parseRecipients, resolveRecipient } from "@/lib/domain/recipient";
import type { PendingSend } from "../api/types";
import { Alert, Avatar, Badge, Card, EmptyRow, ErrorMsg, Loading, PageHeader, Section } from "../components";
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
      <td className="primary">
        <div className="entity"><Avatar name={p.client_name} /><div className="entity-text"><Link className="cell-title" to={`/clientes/${p.client_id}`}>{p.client_name}</Link><span className="cell-sub tnum">{fmtCnpj(p.cnpj)} · {formatCompetency({ year: p.year, month: p.month })}</span></div></div>
      </td>
      <td data-label="Arquivos"><span className="tnum">{p.xml_count} XML · {p.zip_count} ZIP{p.pdf_count ? ` + ${p.pdf_count} relatório${p.pdf_count > 1 ? "s" : ""}` : ""}</span><span className="cell-sub tnum">{fmtBytes(Number(p.total_bytes))} · coletado {fmtDateTime(p.collected_at)}</span></td>
      <td data-label="Anexos">
        {p.extras.length === 0 && <span className="muted">nenhum</span>}
        {p.extras.map((x) => (
          <div className="attach" key={x.id}><Paperclip size={14} aria-hidden />{x.name} <small className="muted">({fmtBytes(Number(x.size))})</small>
            {admin && !p.send_queued && <button className="link" disabled={busy} onClick={() => onRemove(p, x.id)} aria-label={`Remover anexo ${x.name}`}>remover</button>}</div>
        ))}
        {admin && !p.send_queued && (
          <label className="file-btn"><Plus size={14} aria-hidden />Anexar arquivo (ex.: SPED Fiscal)
            <input type="file" multiple disabled={busy} aria-label={`Anexar arquivo para ${p.client_name}`}
              onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) onAttach(p, f); }} />
          </label>
        )}
      </td>
      <td data-label="Para">
        {r.to ? <span className="cell-title" style={{ fontWeight: 500 }}>{r.to}</span> : <em className="muted">—</em>}
        {r.cc.length > 0 && <span className="cell-sub">Cópia: {r.cc.join(", ")}</span>}
        <span className={`cell-sub${r.to ? "" : " warn-text"}`}>{r.note}</span>
        {p.last_send_error && <div style={{ marginTop: 8 }}><Alert kind="err">Último envio falhou: {p.last_send_error}</Alert></div>}
      </td>
      <td className="actions-cell">
        {p.send_queued ? <Badge tone="info">Na fila de envio…</Badge> : admin ? (
          <div className="send-actions-wrap">
            <div className="send-actions">
              <button className="secondary sm" disabled={busy} onClick={() => setOther((o) => !o)}>{other ? "Fechar" : "Outro e-mail…"}</button>
              <button className="sm" disabled={busy || !r.to} onClick={() => onSend(p)} title={r.to ? `Enviar para ${r.to}` : "Informe um e-mail"}><Send size={14} aria-hidden />Enviar</button>
            </div>
            {other && (
              <div className="inline-form">
                <input aria-label={`E-mail de destino para ${p.client_name}`} type="text" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="contador@exemplo.com.br, outro@exemplo.com.br" />
                <button className="sm" disabled={busy || !valid} onClick={() => onSend(p, list.join(", "))}>{list.length > 1 ? `Enviar para estes ${list.length} e-mails` : "Enviar para este e-mail"}</button>
                <small className={bad ? "msg err" : "hint"}>{bad ? "Há e-mail inválido ou repetido (máx. 10)." : "Vários e-mails: separe por vírgula. O 1º recebe e os demais vão em cópia. Vale só para este envio."}</small>
              </div>
            )}
          </div>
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
  const xmls = data.reduce((n, p) => n + p.xml_count, 0), bytes = data.reduce((n, p) => n + Number(p.total_bytes), 0);
  const noEmail = data.filter((p) => !recipientOf(p).to).length;
  const send = (p: PendingSend, other?: string) =>
    act.run(() => api.requestSend(p.client_id, p.year, p.month, other), `Envio de ${p.client_name} colocado na fila. Sai no próximo ciclo (até ~1 hora) — ou na hora, se você rodar o "worker" no GitHub.`, reload);
  const attach = (p: PendingSend, files: File[]) =>
    act.run(async () => { for (const f of files) await api.addAttachment(p.client_id, p.year, p.month, f); }, `${files.length} arquivo(s) anexado(s) ao envio de ${p.client_name}.`, reload);
  const remove = (p: PendingSend, id: string) => act.run(() => api.removeAttachment(id), "Anexo removido.", reload);
  const sendAll = () => {
    if (!window.confirm(`Enviar AGORA os arquivos de ${sendable.length} cliente(s) às respectivas contabilidades?\n\nCada um vai para o e-mail mostrado na tabela.`)) return;
    act.run(() => api.requestSendAll(), "Envio de todos colocado na fila. Sai no próximo ciclo (até ~1 hora).", reload);
  };
  return (
    <>
      <PageHeader
        title="Envios"
        description="Os arquivos coletados ficam guardados aqui até você mandar. Envie todos de uma vez ou um por vez — dá para trocar o destinatário se algo estiver errado."
        actions={admin && sendable.length > 0 ? <button disabled={act.busy} onClick={sendAll}><Send size={16} aria-hidden />Enviar todos ({sendable.length})</button> : null}
      />
      {act.banner}
      {data.length > 0 && (
        <div className="cards">
          <Card label="Clientes aguardando" value={data.length} icon={Users2} tone="info" hint={`${sendable.length} pronto(s) para enviar`} />
          <Card label="XMLs a enviar" value={xmls.toLocaleString("pt-BR")} icon={FileArchive} hint="soma de todos os clientes" />
          <Card label="Tamanho total" value={fmtBytes(bytes)} icon={HardDrive} hint="dividido em partes se passar do limite" />
          <Card label="Sem destinatário" value={noEmail} icon={Mail} tone={noEmail ? "warn" : "good"} hint={noEmail ? "use “Outro e-mail…”" : "todos com e-mail"} />
        </div>
      )}
      <Section title="Aguardando envio" icon={Inbox} count={data.length} flush>
        <div className="table-wrap stack"><table>
          <thead><tr><th>Cliente · competência</th><th>Arquivos</th><th>Anexos extras</th><th>Destinatário</th><th><span className="sr-only">Ações</span></th></tr></thead>
          <tbody>
            {data.map((p) => <Row key={`${p.client_id}-${p.year}-${p.month}`} p={p} onSend={send} onAttach={attach} onRemove={remove} busy={act.busy} admin={admin} />)}
            {data.length === 0 && <EmptyRow cols={5} icon={CheckCircle2} tone="good" title="Nada aguardando envio. ✓" text="Quando uma coleta terminar, os arquivos aparecem aqui esperando o seu comando." />}
          </tbody>
        </table></div>
      </Section>
      {admin && data.length > 0 && <p className="hint">Cada pedido de envio sai no próximo ciclo do robô (até ~1 hora). Clientes sem XML no mês não aparecem aqui e não recebem e-mail.</p>}
    </>
  );
}
