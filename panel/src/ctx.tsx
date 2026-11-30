import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { friendlyError } from "./api/errors";
import type { PanelApi, Session } from "./api/types";

export const Ctx = createContext<{ api: PanelApi; session: Session } | null>(null);
export const useApp = () => { const c = useContext(Ctx); if (!c) throw new Error("fora do provider"); return c; };
export const useIsAdmin = () => useApp().session.role === "admin";

/** Carrega dados; `reload()` recarrega depois de uma ação. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, set] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const alive = useRef(true);
  const run = useCallback(() => {
    set((s) => ({ ...s, loading: true }));
    fn().then((data) => alive.current && set({ data, loading: false }), (e) => alive.current && set({ error: friendlyError(e), loading: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { alive.current = true; run(); return () => { alive.current = false; }; }, [run]);
  return { ...state, reload: run };
}

/** Executa uma ação com aviso de sucesso/erro. */
export function useAction() {
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async <T,>(fn: () => Promise<T>, okText: string, after?: (r: T) => void) => {
    setBusy(true); setMsg(null);
    try { const r = await fn(); setMsg({ kind: "ok", text: okText }); after?.(r); }
    catch (e) { setMsg({ kind: "err", text: friendlyError(e) }); }
    finally { setBusy(false); }
  };
  const banner: ReactNode = msg ? <div role={msg.kind === "err" ? "alert" : "status"} className={`msg ${msg.kind}`}>{msg.text}</div> : null;
  return { run, busy, banner, setMsg };
}
