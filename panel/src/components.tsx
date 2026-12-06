import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowLeft, CheckCircle2, Info, Loader2, XCircle, type LucideIcon } from "lucide-react";
import { statusLabel } from "@/lib/domain/labels";
import type { ExecutionStatus, Stage } from "@/lib/domain/state-machine";

// ───────────────────────── status ─────────────────────────

type Tone = "success" | "info" | "warning" | "danger" | "neutral";

/** Cor do status. O texto continua vindo da regra do domínio (statusLabel). */
function toneOf(status: string, label: string): Tone {
  if (label === "AGUARDANDO ENVIO") return "info";
  if (label === "SEM ARQUIVOS NO PERÍODO") return "neutral";
  switch (status) {
    case "SUCCESS": return "success";
    case "FAILED": return "danger";
    case "PARTIAL": case "RETRY": return "warning";
    case "RUNNING": return "info";
    default: return "neutral";
  }
}

export function StatusBadge({ status, stage, totalFiles }: { status: string; stage: string; totalFiles?: number }) {
  const label = statusLabel(status as ExecutionStatus, stage as Stage, { totalFiles });
  return <span className={`badge st-${status} tone-${toneOf(status, label)}${status === "RUNNING" ? " live" : ""}`}>{label}</span>;
}

export const Badge = ({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) => <span className={`badge tone-${tone}`}>{children}</span>;

// ───────────────────────── feedback ─────────────────────────

export const Loading = ({ text = "Carregando…" }: { text?: string }) => (
  <div className="loading" aria-busy="true"><Loader2 size={18} className="spin" aria-hidden />{text}</div>
);

type AlertKind = "ok" | "err" | "warn" | "info";
const ALERT_ICON: Record<AlertKind, LucideIcon> = { ok: CheckCircle2, err: XCircle, warn: AlertTriangle, info: Info };

/** Mensagem com ícone. `err` é anunciada como alerta; as demais como status. */
export function Alert({ kind, children, role }: { kind: AlertKind; children: ReactNode; role?: "alert" | "status" | "none" }) {
  const Icon = ALERT_ICON[kind];
  const r = role ?? (kind === "err" ? "alert" : "status");
  return (
    <div role={r === "none" ? undefined : r} className={`msg ${kind}`}>
      <Icon size={18} aria-hidden />
      <div className="msg-body">{children}</div>
    </div>
  );
}

export const ErrorMsg = ({ text }: { text?: string }) => (text ? <Alert kind="err">{text}</Alert> : null);

export function EmptyState({ icon: Icon = Info, title, text, tone }: { icon?: LucideIcon; title: string; text?: ReactNode; tone?: "good" }) {
  return (
    <div className={`empty ${tone ?? ""}`}>
      <div className="empty-icon"><Icon size={22} aria-hidden /></div>
      <div className="empty-title">{title}</div>
      {text && <p>{text}</p>}
    </div>
  );
}

/** Linha de tabela vazia, ocupando todas as colunas. */
export const EmptyRow = ({ cols, ...p }: { cols: number } & Parameters<typeof EmptyState>[0]) => (
  <tr className="empty-row"><td colSpan={cols} className="empty-cell"><EmptyState {...p} /></td></tr>
);

// ───────────────────────── estrutura ─────────────────────────

export function PageHeader({ title, description, actions, back, meta, badge }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; back?: { to: string; label: string }; meta?: ReactNode; badge?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="page-head-text">
        {back && <Link className="back" to={back.to}><ArrowLeft size={14} aria-hidden />{back.label}</Link>}
        <div className="title-row"><h1>{title}</h1>{badge}</div>
        {description && <p>{description}</p>}
        {meta && <div className="meta-row">{meta}</div>}
      </div>
      {actions && <div className="page-head-actions">{actions}</div>}
    </header>
  );
}

/** Indicador numérico. */
export function Card({ label, value, tone, icon: Icon, hint }: { label: string; value: ReactNode; tone?: "warn" | "bad" | "good" | "info"; icon?: LucideIcon; hint?: ReactNode }) {
  return (
    <div className={`card ${tone ?? ""}`}>
      <div className="card-top"><span className="card-label">{label}</span>{Icon && <span className="card-icon"><Icon size={18} aria-hidden /></span>}</div>
      <div className="card-value">{value}</div>
      {hint && <div className="card-hint">{hint}</div>}
    </div>
  );
}

/** Bloco com título. `flush` tira o espaçamento interno (tabelas encostadas na borda). */
export function Section({ title, children, right, description, icon: Icon, count, flush }: {
  title: string; children: ReactNode; right?: ReactNode; description?: ReactNode; icon?: LucideIcon; count?: number; flush?: boolean;
}) {
  return (
    <section className="panel">
      <div className="panel-head">
        <div className="panel-head-text">
          <h2>{Icon && <Icon size={17} aria-hidden />}{title}{count !== undefined && <span className="count">{count}</span>}</h2>
          {description && <p>{description}</p>}
        </div>
        {right}
      </div>
      <div className={`panel-body${flush ? " flush" : ""}`}>{children}</div>
    </section>
  );
}

/** Iniciais para o avatar (empresa ou usuário). */
export function initials(name: string): string {
  const w = name.replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter((x) => x && !/^(de|da|do|das|dos|e|ltda|me|epp|sa)$/i.test(x));
  return ((w[0]?.[0] ?? "?") + (w[1]?.[0] ?? "")).toUpperCase();
}

export const Avatar = ({ name }: { name: string }) => <span className="avatar" aria-hidden>{initials(name)}</span>;
