import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { statusLabel } from "@/lib/domain/labels";
import type { ExecutionStatus, Stage } from "@/lib/domain/state-machine";

export function StatusBadge({ status, stage, totalFiles }: { status: string; stage: string; totalFiles?: number }) {
  return <span className={`badge st-${status}`}>{statusLabel(status as ExecutionStatus, stage as Stage, { totalFiles })}</span>;
}
export const Loading = () => <p className="muted">Carregando…</p>;
export const ErrorMsg = ({ text }: { text?: string }) => (text ? <div role="alert" className="msg err">{text}</div> : null);
export const Card = ({ label, value, tone }: { label: string; value: ReactNode; tone?: "warn" | "bad" | "good" | "highlight" }) => (
  <div className={`card ${tone ?? ""}`}><div className="card-value">{value}</div><div className="card-label">{label}</div></div>
);
export const Section = ({ title, children, right, className }: { title: string; children: ReactNode; right?: ReactNode; className?: string }) => (
  <section className={className}><div className="sec-head"><h2>{title}</h2>{right}</div>{children}</section>
);

/** Tabela larga: rolagem lateral visível, sombras nas bordas que indicam mais conteúdo e 1ª coluna fixa. */
export function ScrollTable({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [sh, setSh] = useState({ l: false, r: false });
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const l = el.scrollLeft > 2, r = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setSh((s) => (s.l === l && s.r === r ? s : { l, r }));
  }, []);
  useEffect(() => {
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  });
  return <div ref={ref} onScroll={update} className={`table-wrap scroll-wrap${sh.l ? " sh-l" : ""}${sh.r ? " sh-r" : ""}`}>{children}</div>;
}
