import { useState, type FormEvent } from "react";
import { friendlyError } from "../api/errors";
import type { PanelApi, Session } from "../api/types";

export function Login({ api, onSignedIn }: { api: PanelApi; onSignedIn: (s: Session) => void }) {
  const [email, setEmail] = useState(""), [password, setPassword] = useState("");
  const [err, setErr] = useState<string>(), [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(undefined);
    try { onSignedIn(await api.signIn(email.trim(), password)); } catch (x) { setErr(friendlyError(x)); } finally { setBusy(false); }
  }
  return (
    <main className="login">
      <form onSubmit={submit} className="panel-box">
        <h1 className="brand-title">Painel de XMLs</h1>
        <label>E-mail<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Senha<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {err && <div role="alert" className="msg err">{err}</div>}
        <button disabled={busy}>{busy ? "Entrando…" : "Entrar"}</button>
      </form>
    </main>
  );
}
