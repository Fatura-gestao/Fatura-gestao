import { useEffect, useState } from "react";

export type ThemePref = "system" | "light" | "dark";
const KEY = "painel-xml-tema";

/** Preferência só deste navegador (conveniência). Sem acesso ao armazenamento, segue o sistema. */
function read(): ThemePref {
  try { const v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : "system"; } catch { return "system"; }
}

export function applyTheme(t: ThemePref = read()) {
  const el = document.documentElement;
  if (t === "system") el.removeAttribute("data-theme"); else el.setAttribute("data-theme", t);
}

export function useTheme(): [ThemePref, (t: ThemePref) => void] {
  const [t, setT] = useState<ThemePref>(read);
  useEffect(() => {
    applyTheme(t);
    try { if (t === "system") localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch { /* sem armazenamento: só nesta sessão */ }
  }, [t]);
  return [t, setT];
}
