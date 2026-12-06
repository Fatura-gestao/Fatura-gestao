import { useState, type FormEvent } from "react";
import { ShieldCheck, UserPlus, Users2 } from "lucide-react";
import type { Role } from "../api/types";
import { Alert, Avatar, Badge, EmptyRow, ErrorMsg, Loading, PageHeader, Section } from "../components";
import { useAction, useApp, useIsAdmin, useLoad } from "../ctx";

export default function Users() {
  const { api, session } = useApp();
  const admin = useIsAdmin();
  const { data, error, loading, reload } = useLoad(() => api.listUsers(), []);
  const act = useAction();
  const [email, setEmail] = useState(""), [role, setRole] = useState<Role>("viewer");
  if (!admin) return <Alert kind="err">Somente administradores gerenciam usuários.</Alert>;
  async function add(e: FormEvent) { e.preventDefault(); await act.run(() => api.setUser(email.trim(), role, true), "Usuário autorizado.", () => { setEmail(""); reload(); }); }
  return (
    <>
      <PageHeader title="Usuários" description="Quem pode entrar no painel. O login (e-mail e senha) é criado no Supabase → Authentication → Users; aqui você autoriza e define o papel." />
      {act.banner}
      <div className="split">
        <Section title="Pessoas com acesso" icon={Users2} count={data?.length} flush>
          {loading && !data ? <Loading /> : error ? <div className="panel-body"><ErrorMsg text={error} /></div> : (
            <div className="table-wrap stack"><table><thead><tr><th>Usuário</th><th>Papel</th><th>Situação</th><th><span className="sr-only">Ações</span></th></tr></thead><tbody>
              {(data ?? []).map((u) => (
                <tr key={u.id} className={u.active ? "" : "inactive"}>
                  <td className="primary"><div className="entity"><Avatar name={u.email} /><div className="entity-text"><span className="cell-title">{u.email}</span>{u.email === session.email && <span className="cell-sub">(você)</span>}</div></div></td>
                  <td data-label="Papel">{u.role === "admin" ? <Badge tone="info">Administrador</Badge> : <Badge>Somente leitura</Badge>}</td>
                  <td data-label="Situação">{u.active ? <span className="ok-text">Ativo</span> : <span className="muted">Desativado</span>}</td>
                  <td className="actions-cell"><div className="row-actions"><button className="secondary sm" disabled={act.busy} onClick={() => act.run(() => api.setUser(u.email, u.role, !u.active), u.active ? "Usuário desativado." : "Usuário ativado.", reload)}>{u.active ? "Desativar" : "Ativar"}</button></div></td>
                </tr>
              ))}
              {data?.length === 0 && <EmptyRow cols={4} icon={Users2} title="Nenhum usuário autorizado." />}
            </tbody></table></div>
          )}
        </Section>
        <Section title="Autorizar usuário" icon={UserPlus} description="A pessoa precisa já ter login criado no Supabase.">
          <form onSubmit={add} className="stack" style={{ gap: 14 }} aria-label="Autorizar usuário">
            <label>E-mail<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="pessoa@empresa.com.br" /></label>
            <label>Papel<select value={role} onChange={(e) => setRole(e.target.value as Role)}><option value="viewer">Somente leitura</option><option value="admin">Administrador</option></select></label>
            <p className="hint"><ShieldCheck size={13} aria-hidden style={{ verticalAlign: -2 }} /> Somente leitura vê tudo, mas não envia, não coleta e não altera cadastros.</p>
            <button disabled={act.busy}>Autorizar</button>
          </form>
        </Section>
      </div>
    </>
  );
}
