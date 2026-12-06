import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { HashRouter, Link, NavLink, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Activity, AlertOctagon, Building2, FileStack, LayoutDashboard, LogOut, Menu, Monitor, Moon, Send, Sun, UserCog, X, type LucideIcon } from "lucide-react";
import type { PanelApi, Session } from "./api/types";
import { Loading } from "./components";
import { Ctx } from "./ctx";
import Client from "./pages/Client";
import Clients from "./pages/Clients";
import Dashboard from "./pages/Dashboard";
import Envios from "./pages/Envios";
import Executions, { ExecutionPage } from "./pages/Executions";
import { Login } from "./pages/Login";
import Users from "./pages/Users";
import { useTheme, type ThemePref } from "./theme";

type Props = { api: PanelApi; Router?: ComponentType<{ children?: ReactNode }> };

export function App({ api, Router = HashRouter }: Props) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => { api.getSession().then(setSession, () => setSession(null)); }, [api]);
  if (session === undefined) return <div className="boot"><Loading /></div>;
  if (session === null) return <Login api={api} onSignedIn={setSession} />;
  return (
    <Ctx.Provider value={{ api, session }}>
      <Router>
        <Shell session={session} onSignOut={async () => { await api.signOut(); setSession(null); }}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/clientes" element={<Clients />} />
            <Route path="/clientes/:id" element={<Client />} />
            <Route path="/envios" element={<Envios />} />
            <Route path="/execucoes" element={<Executions />} />
            <Route path="/execucoes/:id" element={<ExecutionPage />} />
            <Route path="/erros" element={<Executions errorsOnly />} />
            <Route path="/usuarios" element={<Users />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Shell>
      </Router>
    </Ctx.Provider>
  );
}

type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean };
const NAV: { title: string; items: NavItem[]; adminOnly?: boolean }[] = [
  { title: "Operação", items: [
    { to: "/", label: "Painel", icon: LayoutDashboard, end: true },
    { to: "/envios", label: "Envios", icon: Send },
    { to: "/execucoes", label: "Execuções", icon: Activity },
    { to: "/erros", label: "Erros", icon: AlertOctagon },
  ] },
  { title: "Cadastros", items: [{ to: "/clientes", label: "Clientes", icon: Building2 }] },
  { title: "Administração", adminOnly: true, items: [{ to: "/usuarios", label: "Usuários", icon: UserCog }] },
];

const THEME: Record<ThemePref, { icon: LucideIcon; label: string; next: ThemePref }> = {
  system: { icon: Monitor, label: "Tema: automático (segue o sistema)", next: "light" },
  light: { icon: Sun, label: "Tema: claro", next: "dark" },
  dark: { icon: Moon, label: "Tema: escuro", next: "system" },
};

const Brand = () => (
  <span className="brand">
    <span className="brand-mark"><FileStack size={18} aria-hidden /></span>
    <span><span className="brand-name">Painel de XMLs</span><span className="brand-sub">Coleta e envio fiscal</span></span>
  </span>
);

function Shell({ session, onSignOut, children }: { session: Session; onSignOut: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const [theme, setTheme] = useTheme();
  useEffect(() => { setOpen(false); window.scrollTo?.(0, 0); }, [pathname]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  const admin = session.role === "admin";
  const t = THEME[theme];
  return (
    <div className={`shell${open ? " nav-open" : ""}`}>
      <aside className="sidebar" id="menu-lateral" aria-label="Menu principal">
        <Link to="/" style={{ textDecoration: "none" }}><Brand /></Link>
        <nav>
          {NAV.filter((g) => !g.adminOnly || admin).map((g) => (
            <div className="nav-group" key={g.title}>
              <div className="nav-title">{g.title}</div>
              {g.items.map(({ to, label, icon: Icon, end }) => (
                <NavLink key={to} to={to} end={end} className="nav-link"><Icon size={18} aria-hidden />{label}</NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="user-chip">
            <span className="avatar">{session.email.slice(0, 2)}</span>
            <span className="user-meta"><span className="user-email" title={session.email}>{session.email}</span><span className="user-role">{admin ? "Administrador" : "Somente leitura"}</span></span>
          </div>
          <div className="sidebar-actions">
            <button type="button" className="icon-only" title={t.label} aria-label={t.label} onClick={() => setTheme(t.next)}><t.icon size={16} aria-hidden /></button>
            <button type="button" onClick={onSignOut}><LogOut size={16} aria-hidden />Sair</button>
          </div>
        </div>
      </aside>
      <div className="backdrop" aria-hidden onClick={() => setOpen(false)} />
      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-only" aria-label={open ? "Fechar menu" : "Abrir menu"} aria-expanded={open} aria-controls="menu-lateral" onClick={() => setOpen((v) => !v)}>
            {open ? <X size={20} aria-hidden /> : <Menu size={20} aria-hidden />}
          </button>
          <Brand />
        </header>
        <main className="page">{children}</main>
      </div>
    </div>
  );
}
