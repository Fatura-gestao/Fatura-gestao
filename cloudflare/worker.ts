/**
 * Cloudflare Worker do painel: serve o site estático e expõe UMA rota de API, POST /api/run-worker,
 * que dispara o workflow do GitHub ("worker") na hora — usada pelos botões Enviar / Enviar todos.
 *
 * Segurança:
 *  - o token do GitHub (GITHUB_DISPATCH_TOKEN) é um SEGREDO do Cloudflare; nunca vai para o navegador nem para o repositório;
 *  - só dispara quem estiver logado no painel (token do Supabase conferido no servidor) e for administrador ativo;
 *  - só aceita requisições vindas do próprio site (cabeçalho Origin).
 */
type Fetcher = { fetch(req: Request): Promise<Response> };
interface Env {
  ASSETS: Fetcher;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  GITHUB_REPO: string;
  GITHUB_WORKFLOW: string;
  GITHUB_REF: string;
  GITHUB_DISPATCH_TOKEN?: string;
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function isActiveAdmin(env: Env, accessToken: string): Promise<boolean> {
  const headers = { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${accessToken}` };
  const u = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers });
  if (!u.ok) return false;
  const id = ((await u.json()) as { id?: string }).id;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return false;
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/users?select=role,active&auth_user_id=eq.${id}`, { headers });
  if (!r.ok) return false;
  const rows = (await r.json()) as { role: string; active: boolean }[];
  const row = rows[0];
  return rows.length === 1 && row?.active === true && row.role === "admin";
}

async function runWorker(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json(405, { ok: false, error: "method_not_allowed" });
  if (req.headers.get("origin") !== new URL(req.url).origin) return json(403, { ok: false, error: "origin" });
  const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return json(401, { ok: false, error: "unauthenticated" });
  if (!env.GITHUB_DISPATCH_TOKEN) return json(503, { ok: false, error: "not_configured" });
  if (!(await isActiveAdmin(env, token))) return json(403, { ok: false, error: "forbidden" });
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.GITHUB_WORKFLOW}/dispatches`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "painel-xmls",
      "content-type": "application/json",
    },
    body: JSON.stringify({ ref: env.GITHUB_REF }),
  });
  return r.status === 204 ? json(200, { ok: true }) : json(502, { ok: false, error: "github", status: r.status });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (new URL(req.url).pathname === "/api/run-worker") return runWorker(req, env);
    return env.ASSETS.fetch(req);
  },
};
