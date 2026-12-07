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
export const Section = ({ title, children, right, className, icon }: { title: string; children: ReactNode; right?: ReactNode; className?: string; icon?: ReactNode }) => (
  <section className={className}><div className="sec-head"><h2>{icon}{title}</h2>{right}</div>{children}</section>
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

/** Ícone de atenção (triângulo com exclamação), traço fino, sem emoji. */
export const AlertIcon = () => (
  <svg className="h-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
    <path d="M12 9v4" />
    <path d="M12 17h.01" />
  </svg>
);

/** Contagem rápida de 0 até o valor, toda vez que o componente aparece. Sem animação se o usuário reduz movimento. */
export function CountUp({ to, ms = 1900 }: { to: number; ms?: number }) {
  const canAnimate = typeof window !== "undefined" && typeof window.matchMedia === "function" && typeof window.requestAnimationFrame === "function"
    && !window.matchMedia("(prefers-reduced-motion: reduce)").matches && to > 0;
  const [n, setN] = useState(canAnimate ? 0 : to);
  useEffect(() => {
    if (!canAnimate) { setN(to); return; }
    const t0 = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      const p = Math.min(1, (now - t0) / ms);
      setN(Math.round(to * (1 - Math.pow(1 - p, 4))));
      if (p < 1) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [to, ms, canAnimate]);
  return <span style={{ fontVariantNumeric: "tabular-nums" }}>{n}</span>;
}
