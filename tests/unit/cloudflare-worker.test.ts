import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../cloudflare/worker";

const env = {
  ASSETS: { fetch: async () => new Response("asset") },
  SUPABASE_URL: "https://proj.supabase.co", SUPABASE_ANON_KEY: "anon",
  GITHUB_REPO: "dono/repo", GITHUB_WORKFLOW: "worker.yml", GITHUB_REF: "main", GITHUB_DISPATCH_TOKEN: "segredo-de-teste",
};
const ID = "11111111-2222-3333-4444-555555555555";
const call = (init: RequestInit & { origin?: string } = {}, e = env) =>
  worker.fetch(new Request("https://painel.test/api/run-worker", { method: "POST", ...init, headers: { origin: "https://painel.test", authorization: "Bearer tk", ...(init.headers as Record<string, string>) } }), e);

function mockFetch(role: { role: string; active: boolean }[] | null, github = 204) {
  const f = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith("/auth/v1/user")) return role === null ? new Response("{}", { status: 401 }) : Response.json({ id: ID });
    if (url.includes("/rest/v1/users")) return Response.json(role ?? []);
    if (url.startsWith("https://api.github.com/")) return new Response(null, { status: github });
    throw new Error("url inesperada " + url);
  });
  vi.stubGlobal("fetch", f);
  return f;
}
afterEach(() => vi.unstubAllGlobals());

describe("worker do Cloudflare: POST /api/run-worker", () => {
  it("administrador ativo dispara o workflow do GitHub com o token secreto", async () => {
    const f = mockFetch([{ role: "admin", active: true }]);
    const r = await call();
    expect(r.status).toBe(200);
    const gh = f.mock.calls.find((c) => String(c[0]).startsWith("https://api.github.com/"))!;
    expect(String(gh[0])).toBe("https://api.github.com/repos/dono/repo/actions/workflows/worker.yml/dispatches");
    expect((gh[1] as RequestInit).body).toBe(JSON.stringify({ ref: "main" }));
    expect(((gh[1] as RequestInit).headers as Record<string, string>).authorization).toBe("Bearer segredo-de-teste");
  });
  it("leitor (viewer) ou usuário inativo não dispara", async () => {
    for (const row of [{ role: "viewer", active: true }, { role: "admin", active: false }]) {
      const f = mockFetch([row]);
      expect((await call()).status).toBe(403);
      expect(f.mock.calls.some((c) => String(c[0]).startsWith("https://api.github.com/"))).toBe(false);
    }
  });
  it("sem login, token inválido, origem estranha, método errado ou sem token configurado: não dispara", async () => {
    const f = mockFetch(null);
    expect((await call({ headers: { authorization: "" } })).status).toBe(401);
    expect((await call()).status).toBe(403);
    mockFetch([{ role: "admin", active: true }]);
    expect((await call({ headers: { origin: "https://outro.site" } })).status).toBe(403);
    expect((await call({ method: "GET" })).status).toBe(405);
    expect((await call({}, { ...env, GITHUB_DISPATCH_TOKEN: undefined } as never)).status).toBe(503);
    expect(f).toBeDefined();
  });
  it("erro do GitHub vira 502 e as demais rotas servem o site", async () => {
    mockFetch([{ role: "admin", active: true }], 403);
    expect((await call()).status).toBe(502);
    expect(await (await worker.fetch(new Request("https://painel.test/clientes"), env)).text()).toBe("asset");
  });
});
