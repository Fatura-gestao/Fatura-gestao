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

/** Tabela larga: barra de rolagem lateral em cima e embaixo, sombras nas bordas e 1ª coluna fixa. */
export function ScrollTable({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const [sh, setSh] = useState({ l: false, r: false, w: 0 });
  const syncing = useRef(false);
  const update = useCallback(() => {
    const el = inner.current;
    if (!el) return;
    const l = el.scrollLeft > 2, r = el.scrollLeft + el.clientWidth < el.scrollWidth - 2, w = el.scrollWidth;
    setSh((s) => (s.l === l && s.r === r && s.w === w ? s : { l, r, w }));
  }, []);
  useEffect(() => {
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  });
  const from = (a: HTMLDivElement | null, b: HTMLDivElement | null) => {
    if (!a || !b) return;
    if (syncing.current) { syncing.current = false; return; }
    if (b.scrollLeft !== a.scrollLeft) { syncing.current = true; b.scrollLeft = a.scrollLeft; }
    update();
  };
  const scrollable = sh.l || sh.r;
  return (
    <>
      <div ref={top} className="scroll-top" hidden={!scrollable} aria-hidden="true" onScroll={() => from(top.current, inner.current)}><div style={{ width: sh.w, height: 1 }} /></div>
      <div className={`table-wrap scroll-wrap${sh.l ? " sh-l" : ""}${sh.r ? " sh-r" : ""}`}>
        <div ref={inner} className="scroll-inner" onScroll={() => from(inner.current, top.current)}>{children}</div>
      </div>
    </>
  );
}
