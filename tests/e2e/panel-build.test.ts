import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium } from "playwright";
import { describe, expect, it } from "vitest";

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

function build(env: Record<string, string>) {
  const out = mkdtempSync(join(tmpdir(), "panel-"));
  execFileSync("npx", ["vite", "build", "--outDir", out, "--emptyOutDir"], { env: { ...process.env, ...env }, stdio: "pipe" });
  return out;
}
async function serve(dir: string) {
  const srv = createServer((req, res) => {
    const p = join(dir, req.url === "/" ? "index.html" : decodeURIComponent((req.url ?? "").split("?")[0]!));
    if (!existsSyncSafe(p, dir)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream" });
    res.end(readFileSync(p));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`, close: () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); }) };
}
const existsSyncSafe = (p: string, root: string) => p.startsWith(root) && existsSync(p);

describe("painel empacotado (build de produção) no Chromium", () => {
  it("sem configuração: mensagem clara, sem erro de JavaScript", async () => {
    const dir = build({ VITE_SUPABASE_URL: "", VITE_SUPABASE_ANON_KEY: "", VITE_PASSWORD_PUBLIC_KEY: "" });
    const site = await serve(dir);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(site.url);
      await page.getByText("Configuração ausente").waitFor();
      expect(errors).toEqual([]);
    } finally { await browser.close(); await site.close(); }
  });

  it("com configuração: o cliente real do Supabase carrega e, sem sessão, mostra o login (e nada do painel)", async () => {
    const dir = build({ VITE_SUPABASE_URL: "http://127.0.0.1:1", VITE_SUPABASE_ANON_KEY: "anon", VITE_PASSWORD_PUBLIC_KEY: "AAAA" });
    const site = await serve(dir);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(site.url);
      await page.getByRole("button", { name: "Entrar" }).waitFor();
      expect(await page.getByText("Clientes").count()).toBe(0);
      expect(await page.getByLabel("E-mail").isVisible()).toBe(true);
      expect(errors).toEqual([]);
      // a chave anon é pública por desenho, mas a service_role NUNCA pode estar no bundle
      const js = readFileSync(join(dir, "assets", readdirAssets(dir)), "utf8");
      expect(js).not.toMatch(/service_role|SERVICE_ROLE|RSA_PRIVATE|BEGIN PRIVATE KEY/);
    } finally { await browser.close(); await site.close(); }
  });
});
import { readdirSync } from "node:fs";
const readdirAssets = (dir: string) => readdirSync(join(dir, "assets")).find((f) => f.endsWith(".js"))!;
