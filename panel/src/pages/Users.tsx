import { useState, type FormEvent } from "react";
import type { Role } from "../api/types";
import { ErrorMsg, Loading } from "../components";
import { useAction, useApp, useIsAdmin, useLoad } from "../ctx";

export default function Users() {
  const { api, session } = useApp();
  const admin = useIsAdmin();
  const { data, error, loading, reload } = useLoad(() => api.listUsers(), []);
  const act = useAction();
  const [email, setEmail] = useState(""), [role, setRole] = useState<Role>("viewer");
  if (!admin) return <div className="msg err" role="alert">Somente administradores gerenciam usuários.</div>;
  async function add(e: FormEvent) { e.preventDefault(); await act.run(() => api.setUser(email.trim(), role, true), "Usuário autorizado.", () => { setEmail(""); reload(); }); }
  return (
    <>
      <h1>Usuários</h1>
      <p className="muted">Quem pode entrar no painel. O login (e-mail e senha) é criado no Supabase → Authentication → Users; aqui você autoriza e define o papel.</p>
      {act.banner}
      <form onSubmit={add} className="actions" aria-label="Autorizar usuário">
        <label>E-mail<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Papel<select value={role} onChange={(e) => setRole(e.target.value as Role)}><option value="viewer">Somente leitura</option><option value="admin">Administrador</option></select></label>
        <button disabled={act.busy}>Autorizar</button>
      </form>
      {loading && !data ? <Loading /> : <ErrorMsg text={error} />}
      {data && <div className="table-wrap"><table><thead><tr><th>E-mail</th><th>Papel</th><th>Situação</th><th></th></tr></thead><tbody>
        {data.map((u) => (
          <tr key={u.id}><td>{u.email}{u.email === session.email && <small className="muted"> (você)</small>}</td><td>{u.role === "admin" ? "Administrador" : "Somente leitura"}</td><td>{u.active ? "Ativo" : "Desativado"}</td>
            <td><button className="secondary" disabled={act.busy} onClick={() => act.run(() => api.setUser(u.email, u.role, !u.active), u.active ? "Usuário desativado." : "Usuário ativado.", reload)}>{u.active ? "Desativar" : "Ativar"}</button></td></tr>
        ))}
      </tbody></table></div>}
    </>
  );
}
