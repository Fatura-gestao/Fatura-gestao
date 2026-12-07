import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { HashRouter, NavLink, Navigate, Route, Routes } from "react-router-dom";
import type { PanelApi, Session } from "./api/types";
import { Ctx } from "./ctx";
import Client from "./pages/Client";
import Clients from "./pages/Clients";
import Dashboard from "./pages/Dashboard";
import Envios from "./pages/Envios";
import Executions, { ExecutionPage } from "./pages/Executions";
import { Login } from "./pages/Login";
import Users from "./pages/Users";

type Props = { api: PanelApi; Router?: ComponentType<{ children?: ReactNode }> };

export function App({ api, Router = HashRouter }: Props) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { api.getSession().then(setSession, () => setSession(null)); }, [api]);
  if (session === undefined) return <p className="muted center">Carregando…</p>;
  if (session === null) return <Login api={api} onSignedIn={setSession} />;
  return (
    <Ctx.Provider value={{ api, session }}>
      <Router>
        <header className={`top${menuOpen ? " open" : ""}`}>
          <strong>Painel de XMLs</strong>
          <button type="button" className="menu-btn" aria-label={menuOpen ? "Fechar menu" : "Abrir menu"} aria-expanded={menuOpen} aria-controls="menu-topo" onClick={() => setMenuOpen((v) => !v)}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              {menuOpen ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 6h16M4 12h16M4 18h16" />}
            </svg>
          </button>
          <nav id="menu-topo" onClick={() => setMenuOpen(false)}>
            <NavLink to="/" end>Painel</NavLink><NavLink to="/clientes">Clientes</NavLink><NavLink to="/envios">Envios</NavLink><NavLink to="/execucoes">Execuções</NavLink><NavLink to="/erros">Erros</NavLink>
            {session.role === "admin" && <NavLink to="/usuarios">Usuários</NavLink>}
          </nav>
          <span className="who">{session.email} <small>({session.role === "admin" ? "administrador" : "somente leitura"})</small>
            <button className="secondary" onClick={async () => { await api.signOut(); setSession(null); }}>Sair</button></span>
        </header>
        <main className="page">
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
        </main>
      </Router>
    </Ctx.Provider>
  );
}
