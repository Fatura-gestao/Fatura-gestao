import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Cliente supabase-js simulado: grava chamadas e responde com dados configuráveis. */
const calls: { rpc: [string, unknown][]; signed: unknown[]; tables: Record<string, unknown>; uploads: [string, string][]; removed: string[][]; rpcError: string | null } = { rpc: [], signed: [], tables: {}, uploads: [], removed: [], rpcError: null };
let authUser: { id: string } | null = { id: "auth-1" };
function builder(table: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit"]) b[m] = () => b;
  b.maybeSingle = async () => ({ data: calls.tables[table] ?? null, error: null });
  b.single = async () => ({ data: calls.tables[table] ?? null, error: null });
  b.then = (res: (v: unknown) => unknown) => res({ data: calls.tables[table] ?? [], error: null });
  return b;
}
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: authUser ? { user: authUser } : null } }),
      signInWithPassword: async () => ({ error: null }),
      signOut: vi.fn(async () => {}),
    },
    from: (t: string) => builder(t),
    rpc: async (fn: string, args: unknown) => { calls.rpc.push([fn, args]); return calls.rpcError ? { data: null, error: { message: calls.rpcError } } : { data: fn === "panel_remove_attachment" ? "c1/2026/11/anexos/a-SPED.txt" : [{ id: "x", code: "EXEC-1" }], error: null }; },
    storage: { from: () => ({ upload: async (path: string, f: File) => { calls.uploads.push([path, f.name]); return { error: null }; }, remove: async (p: string[]) => { calls.removed.push(p); return { error: null }; }, createSignedUrl: async (...a: unknown[]) => { calls.signed.push(a); return { data: { signedUrl: "https://signed" }, error: null }; } }) },
  }),
}));

const { createSupabaseApi, configFromEnv } = await import("../../panel/src/api/supabase");
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const spki = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const api = createSupabaseApi({ supabaseUrl: "https://x.supabase.co", anonKey: "anon", passwordPublicKey: spki });

beforeEach(() => { calls.rpc = []; calls.signed = []; calls.tables = {}; calls.uploads = []; calls.removed = []; calls.rpcError = null; authUser = { id: "auth-1" }; });

describe("configuração do build", () => {
  it("exige as três variáveis", () => {
    expect(configFromEnv({})).toBeNull();
    expect(configFromEnv({ VITE_SUPABASE_URL: "u", VITE_SUPABASE_ANON_KEY: "k" })).toBeNull();
    expect(configFromEnv({ VITE_SUPABASE_URL: "u", VITE_SUPABASE_ANON_KEY: "k", VITE_PASSWORD_PUBLIC_KEY: "p" })).toMatchObject({ supabaseUrl: "u" });
  });
});

describe("a senha do cliente NUNCA sai do navegador em texto puro", () => {
  it("setCredentials cifra com a chave pública (rsa1:…) antes de chamar o banco", async () => {
    await api.setCredentials("c1", "usuario", "MinhaSenha#123");
    const [fn, args] = calls.rpc[0] as [string, { p_client: string; p_username: string; p_encrypted: string }];
    expect(fn).toBe("panel_set_credentials");
    expect(args.p_encrypted).toMatch(/^rsa1:/);
    expect(JSON.stringify(calls.rpc)).not.toContain("MinhaSenha");
  });
});

describe("acesso ao painel", () => {
  it("sem login: sem sessão", async () => { authUser = null; expect(await api.getSession()).toBeNull(); });
  it("login existe mas SEM linha em users (ou inativo): sem sessão — não basta ter conta no Supabase", async () => {
    calls.tables.users = null;
    expect(await api.getSession()).toBeNull();
    calls.tables.users = { email: "a@b", role: "admin", active: false };
    expect(await api.getSession()).toBeNull();
  });
  it("usuário ativo recebe o papel do banco", async () => {
    calls.tables.users = { email: "a@b", role: "viewer", active: true };
    expect(await api.getSession()).toEqual({ email: "a@b", role: "viewer" });
  });
  it("signIn de login não autorizado é recusado e a sessão é encerrada", async () => {
    calls.tables.users = null;
    await expect(api.signIn("a@b", "x")).rejects.toThrow(/não foi autorizado/);
  });
});

describe("ações chamam as funções do banco com os nomes/parâmetros certos", () => {
  it("runNow, retry, cancel, testAccess, setUser", async () => {
    expect(await api.runNow("c1", 2026, 11, true)).toEqual({ id: "x", code: "EXEC-1" });
    await api.retry("e1"); await api.cancel("e1"); await api.testAccess("c1"); await api.setUser("a@b", "viewer", true);
    expect(calls.rpc).toEqual([
      ["panel_enqueue", { p_client: "c1", p_year: 2026, p_month: 11, p_force: true }],
      ["panel_retry", { p_execution: "e1" }], ["panel_cancel", { p_execution: "e1" }],
      ["panel_request_test", { p_client: "c1" }], ["panel_set_user", { p_email: "a@b", p_role: "viewer", p_active: true }],
    ]);
  });
  it("download: URL assinada de 60 s com o nome final do arquivo; arquivo excluído é recusado", async () => {
    const url = await api.downloadUrl({ storage_path: "c/2026/11/E/a.zip", display_name: "Emp - 11-2026 - Autorizado.zip" } as never);
    expect(url).toBe("https://signed");
    expect(calls.signed[0]).toEqual(["c/2026/11/E/a.zip", 60, { download: "Emp - 11-2026 - Autorizado.zip" }]);
    await expect(api.downloadUrl({ storage_path: null, display_name: "x" } as never)).rejects.toThrow(/excluído/);
  });
});

describe("anexos extras (ex.: SPED Fiscal)", () => {
  it("sobe o arquivo para <cliente>/<ano>/<mm>/anexos/ e registra com o hash SHA-256", async () => {
    const file = new File(["conteudo do sped"], "SPED Fiscal 11-2026.txt", { type: "text/plain" });
    await api.addAttachment("c1", 2026, 11, file);
    expect(calls.uploads).toHaveLength(1);
    expect(calls.uploads[0]![0]).toMatch(/^c1\/2026\/11\/anexos\/[0-9a-f-]{36}-SPED Fiscal 11-2026\.txt$/);
    const [fn, args] = calls.rpc[0] as [string, Record<string, unknown>];
    expect(fn).toBe("panel_add_attachment");
    expect(args).toMatchObject({ p_client: "c1", p_year: 2026, p_month: 11, p_name: "SPED Fiscal 11-2026.txt", p_size: file.size });
    expect(args.p_hash).toMatch(/^[0-9a-f]{64}$/);
  });
  it("recusado pelo banco ⇒ o arquivo enviado é apagado do storage (sem sobras)", async () => {
    calls.rpcError = "ATTACHMENT_TYPE_NOT_ALLOWED";
    await expect(api.addAttachment("c1", 2026, 11, new File(["x"], "a.txt"))).rejects.toThrow(/ATTACHMENT_TYPE_NOT_ALLOWED/);
    expect(calls.removed).toEqual([[calls.uploads[0]![0]]]);
  });
  it("arquivo vazio ou maior que 15 MB nem sobe", async () => {
    await expect(api.addAttachment("c1", 2026, 11, new File([], "vazio.txt"))).rejects.toThrow(/vazio/);
    await expect(api.addAttachment("c1", 2026, 11, new File([new Uint8Array(15 * 1024 * 1024 + 1)], "grande.zip"))).rejects.toThrow(/15 MB/);
    expect(calls.uploads).toEqual([]);
  });
  it("remover: registra no banco e apaga o arquivo do storage", async () => {
    await api.removeAttachment("att-1");
    expect(calls.rpc[0]).toEqual(["panel_remove_attachment", { p_id: "att-1" }]);
    expect(calls.removed).toEqual([["c1/2026/11/anexos/a-SPED.txt"]]);
  });
});
