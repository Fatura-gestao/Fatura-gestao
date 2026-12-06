import { afterEach, describe, expect, it } from "vitest";
import { setupPipeline, type Env } from "./helpers/pipeline-env";

let env: Env | undefined;
afterEach(async () => { await env?.teardown(); env = undefined; });
const requestTest = (e: Env) => e.pool.query("insert into jobs (client_id, type, max_attempts) values ($1,'TEST_ACCESS',1)", [e.clientId]);

describe("Testar acesso (§35)", () => {
  it("login OK: grava 'Acesso OK (ambiente)' no cadastro; sem busca nem download", async () => {
    env = await setupPipeline();
    await requestTest(env);
    expect((await env.run()).processed).toBe(1);
    expect(await env.one("select last_test_status, last_test_message from client_credentials")).toEqual({ last_test_status: "OK", last_test_message: "Acesso OK (Produção) · e-mail do contador lido" });
    expect((await env.one("select remote_accountant_email e from clients")).e).toMatch(/@/);
    expect((await env.one("select status from jobs where type='TEST_ACCESS'")).status).toBe("SUCCESS");
    expect(env.site.searches).toHaveLength(0);
    expect(env.site.clicks.download).toBe(0);
    expect(env.smtp.messages).toHaveLength(0);
  });
  it("senha errada: 'FAILED' com o motivo, sem retentativa e sem expor a senha", async () => {
    env = await setupPipeline({ mock: { pass: "outra" } });
    await requestTest(env);
    await env.run();
    const r = await env.one("select last_test_status s, last_test_message m from client_credentials");
    expect(r.s).toBe("FAILED");
    expect(r.m).toMatch(/LOGIN_INVALID_CREDENTIALS/);
    expect(r.m).not.toMatch(/S3nha/);
    expect((await env.one("select count(*)::int n from job_attempts")).n).toBe(1);
    expect((await env.one("select count(*)::int n from logs where message ilike '%S3nha%' or meta::text ilike '%S3nha%'")).n).toBe(0);
  });
  it("Homologação é informada no resultado", async () => {
    env = await setupPipeline({ mock: { environment: "Homologação" } });
    await requestTest(env);
    await env.run();
    expect((await env.one("select last_test_message m from client_credentials")).m).toMatch(/^Acesso OK \(Homologação\)/);
  });
});

describe("senha cifrada no navegador (rsa1) funciona no pipeline inteiro", () => {
  it("o painel grava rsa1:…; o worker abre, faz login, coleta e envia", async () => {
    env = await setupPipeline();
    const enc = await env.setRsaPassword("S3nha!Secreta");
    expect(enc.startsWith("rsa1:")).toBe(true);
    await env.enqueue();
    await env.run();
    expect((await env.one("select status, stage from executions")).status).toBe("SUCCESS");
    expect(env.smtp.messages).toHaveLength(1);
    expect((await env.one("select encrypted_password p from client_credentials")).p).not.toContain("S3nha");
  });
  it("senha rsa1 errada ⇒ erro de login, sem retentativa", async () => {
    env = await setupPipeline();
    await env.setRsaPassword("senha-incorreta");
    await env.enqueue();
    await env.run();
    expect((await env.one("select error_code from executions")).error_code).toBe("LOGIN_INVALID_CREDENTIALS");
  });
});
