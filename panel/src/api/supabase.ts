import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { encryptPasswordForWorker } from "@/lib/crypto/rsa-web";
import type {
  ArtifactRow, ClientDetail, ClientRow, CredentialsView, DashboardData, ExecutionDetail, ExecutionFilters, ExecutionRow, PanelApi, PendingSend, Role, SettingsRow, Session, UserRow,
} from "./types";

export type PanelConfig = { supabaseUrl: string; anonKey: string; passwordPublicKey: string; bucket?: string };

export function configFromEnv(env: Record<string, string | undefined>): PanelConfig | null {
  const supabaseUrl = env.VITE_SUPABASE_URL, anonKey = env.VITE_SUPABASE_ANON_KEY, passwordPublicKey = env.VITE_PASSWORD_PUBLIC_KEY;
  return supabaseUrl && anonKey && passwordPublicKey ? { supabaseUrl, anonKey, passwordPublicKey, bucket: env.VITE_STORAGE_BUCKET } : null;
}

const must = <T>(r: { data: T | null; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
};

const EXEC_SELECT = "*, clients(name, cnpj)";
type RawExec = Omit<ExecutionRow, "client_name" | "cnpj"> & { clients: { name: string; cnpj: string } | null };
const flat = (r: RawExec): ExecutionRow => { const { clients, ...rest } = r; return { ...rest, client_name: clients?.name ?? "—", cnpj: clients?.cnpj ?? "" }; };

/**
 * Implementação real. ⚠ Escrita pela documentação do supabase-js/PostgREST e testada só contra uma implementação em memória;
 * as regras de segurança (RLS e funções panel_*) é que foram testadas contra PostgreSQL de verdade.
 */
export function createSupabaseApi(cfg: PanelConfig): PanelApi {
  const sb: SupabaseClient = createClient(cfg.supabaseUrl, cfg.anonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  const bucket = cfg.bucket ?? "xmls";

  async function sessionFromAuth(): Promise<Session | null> {
    const { data } = await sb.auth.getSession();
    const user = data.session?.user;
    if (!user) return null;
    // só entra quem tem linha ativa em `users` (RLS devolve a própria linha)
    const row = must(await sb.from("users").select("email, role, active").eq("auth_user_id", user.id).maybeSingle());
    if (!row || !(row as { active: boolean }).active) return null;
    return { email: (row as { email: string }).email, role: (row as { role: Role }).role };
  }

  const rpc = async <T>(fn: string, args: Record<string, unknown>) => must(await sb.rpc(fn, args)) as T;

  return {
    getSession: sessionFromAuth,
    async signIn(email, password) {
      const r = await sb.auth.signInWithPassword({ email, password });
      if (r.error) throw new Error(r.error.message);
      const s = await sessionFromAuth();
      if (!s) { await sb.auth.signOut(); throw new Error("Seu login existe, mas ainda não foi autorizado a usar o painel. Peça a um administrador."); }
      return s;
    },
    async signOut() { await sb.auth.signOut(); },

    async dashboard() {
      const stats = await rpc<DashboardData>("panel_dashboard", {});
      const q = must(await sb.from("executions").select(EXEC_SELECT).in("status", ["PENDING", "RUNNING", "RETRY"]).order("created_at", { ascending: false }).limit(50)) as unknown as RawExec[];
      const e = must(await sb.from("executions").select(EXEC_SELECT).in("status", ["FAILED", "PARTIAL"]).order("created_at", { ascending: false }).limit(20)) as unknown as RawExec[];
      return { stats, queue: q.map(flat), attention: e.map(flat) };
    },

    async listClients() {
      const rows = must(await sb.from("clients").select("*, client_settings(send_month_offset)").order("name")) as unknown as (Omit<ClientRow, "send_month_offset" | "last_execution"> & { client_settings: { send_month_offset: number | null } | { send_month_offset: number | null }[] | null })[];
      const last = must(await sb.from("executions").select("client_id, status, stage, competency_month, competency_year, created_at, total_files").order("created_at", { ascending: false }).limit(1000)) as unknown as (NonNullable<ClientRow["last_execution"]> & { client_id: string })[];
      return rows.map((r) => {
        const cs = Array.isArray(r.client_settings) ? r.client_settings[0] : r.client_settings;
        const { client_settings: _, ...rest } = r;
        return { ...rest, send_month_offset: cs?.send_month_offset ?? null, last_execution: last.find((x) => x.client_id === r.id) ?? null } as ClientRow;
      });
    },
    async getClient(id): Promise<ClientDetail> {
      const client = must(await sb.from("clients").select("*").eq("id", id).single()) as unknown as ClientRow;
      const settings = must(await sb.from("client_settings").select("*").eq("client_id", id).single()) as unknown as SettingsRow;
      const credentials = must(await sb.from("client_credentials_public").select("*").eq("client_id", id).maybeSingle()) as unknown as CredentialsView;
      const ex = must(await sb.from("executions").select(EXEC_SELECT).eq("client_id", id).order("created_at", { ascending: false }).limit(20)) as unknown as RawExec[];
      return { client: { ...client, send_month_offset: settings.send_month_offset, last_execution: null }, settings, credentials, executions: ex.map(flat) };
    },
    async saveClient(input) { return rpc<string>("panel_save_client", { p: input }); },
    async saveSettings(clientId, patch) { await rpc("panel_save_settings", { p_client: clientId, p: patch }); },
    async setCredentials(clientId, username, password) {
      const enc = await encryptPasswordForWorker(password, cfg.passwordPublicKey); // texto puro nunca sai do navegador
      await rpc("panel_set_credentials", { p_client: clientId, p_username: username, p_encrypted: enc });
    },
    async testAccess(clientId) { await rpc("panel_request_test", { p_client: clientId }); },
    async runNow(clientId, year, month, force) {
      const r = await rpc<{ id: string; code: string }[]>("panel_enqueue", { p_client: clientId, p_year: year, p_month: month, p_force: force });
      return r[0]!;
    },

    async listExecutions(f: ExecutionFilters) {
      let q = sb.from("executions").select(EXEC_SELECT).order("created_at", { ascending: false }).limit(f.limit ?? 200);
      if (f.status?.length) q = q.in("status", f.status);
      if (f.clientId) q = q.eq("client_id", f.clientId);
      if (f.year) q = q.eq("competency_year", f.year);
      if (f.month) q = q.eq("competency_month", f.month);
      const rows = (must(await q) as unknown as RawExec[]).map(flat);
      const s = f.search?.trim().toLowerCase();
      return s ? rows.filter((r) => r.client_name.toLowerCase().includes(s) || r.cnpj.includes(s.replace(/\D/g, "") || "§") || (r.recipient_email ?? "").includes(s)) : rows;
    },
    async getExecution(id): Promise<ExecutionDetail> {
      const execution = flat(must(await sb.from("executions").select(EXEC_SELECT).eq("id", id).single()) as unknown as RawExec);
      const steps = must(await sb.from("execution_steps").select("*").eq("execution_id", id).order("created_at")) as unknown as ExecutionDetail["steps"];
      const artifacts = must(await sb.from("artifacts").select("*").eq("execution_id", id).order("document_state").order("kind").order("part_number")) as unknown as ArtifactRow[];
      const deliveries = must(await sb.from("email_deliveries").select("*").eq("execution_id", id).order("part_number")) as unknown as ExecutionDetail["deliveries"];
      const logsR = await sb.from("logs").select("id, ts, level, event, stage, message").eq("execution_id", id).order("ts").limit(300); // só admin (RLS); viewer recebe []
      return { execution, steps, artifacts, deliveries, logs: (logsR.data ?? []) as ExecutionDetail["logs"] };
    },
    async pendingSends() { return (await rpc<PendingSend[] | null>("panel_pending_sends", {})) ?? []; },
    async requestSend(clientId, year, month, recipient) { await rpc("panel_request_send", { p_client: clientId, p_year: year, p_month: month, p_recipient: recipient?.trim() || null }); },
    async requestSendAll() { return Number(await rpc<number>("panel_request_send_all", {})); },
    async retry(id) { const r = await rpc<{ id: string; code: string }[]>("panel_retry", { p_execution: id }); return r[0]!; },
    async cancel(id) { return rpc<"CANCELLED" | "REQUESTED" | "NOOP">("panel_cancel", { p_execution: id }); },
    async downloadUrl(a) {
      if (!a.storage_path) throw new Error("Arquivo já excluído pela retenção.");
      const r = await sb.storage.from(bucket).createSignedUrl(a.storage_path, 60, { download: a.display_name }); // 60 s, só para quem tem acesso
      if (r.error) throw new Error(r.error.message);
      return r.data.signedUrl;
    },

    async listUsers() { return must(await sb.from("users").select("id, email, role, active").order("email")) as unknown as UserRow[]; },
    async setUser(email, role, active) { await rpc("panel_set_user", { p_email: email, p_role: role, p_active: active }); },
  };
}
