import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { configFromEnv, createSupabaseApi } from "./api/supabase";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/700.css";
import "./styles.css";

const cfg = configFromEnv(import.meta.env as Record<string, string | undefined>);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {cfg ? <App api={createSupabaseApi(cfg)} /> : (
      <main className="login"><div className="panel-box">
        <h1>Painel de XMLs</h1>
        <div role="alert" className="msg err">Configuração ausente. Defina <code>VITE_SUPABASE_URL</code>, <code>VITE_SUPABASE_ANON_KEY</code> e <code>VITE_PASSWORD_PUBLIC_KEY</code> no ambiente do build (veja docs/05-CRIAR-CONTAS.md).</div>
      </div></main>
    )}
  </StrictMode>,
);
