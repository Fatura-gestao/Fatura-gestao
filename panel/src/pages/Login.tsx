import { useState, type FormEvent } from "react";
import { FileStack, LockKeyhole } from "lucide-react";
import { friendlyError } from "../api/errors";
import type { PanelApi, Session } from "../api/types";
import { Alert } from "../components";

export function Login({ api, onSignedIn }: { api: PanelApi; onSignedIn: (s: Session) => void }) {
  const [email, setEmail] = useState(""), [password, setPassword] = useState("");
  const [err, setErr] = useState<string>(), [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(undefined);
    try { onSignedIn(await api.signIn(email.trim(), password)); } catch (x) { setErr(friendlyError(x)); } finally { setBusy(false); }
  }
  return (
    <main className="login">
      <form onSubmit={submit} className="panel-box login-card">
        <div className="login-brand">
          <span className="brand-mark"><FileStack size={22} aria-hidden /></span>
          <div>
            <h1>Painel de XMLs</h1>
            <p>Entre para acompanhar coletas e envios.</p>
          </div>
        </div>
        <label>E-mail<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="voce@empresa.com.br" /></label>
        <label>Senha<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {err && <Alert kind="err">{err}</Alert>}
        <button disabled={busy}>{busy ? "Entrando…" : "Entrar"}</button>
        <p className="login-foot"><LockKeyhole size={13} aria-hidden />Acesso restrito a usuários autorizados.</p>
      </form>
    </main>
  );
}
