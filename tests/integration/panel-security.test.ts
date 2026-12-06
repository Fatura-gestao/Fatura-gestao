import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { createTestDb, insertClient } from "./helpers/db";

let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: pg.Pool;
const ADMIN = randomUUID(), VIEWER = randomUUID(), STRANGER = randomUUID(), INACTIVE = randomUUID();

beforeAll(async () => {
  db = await createTestDb(); pool = db.pool;
  await pool.query("insert into auth.users (id, email) values ($1,'admin@x.test'),($2,'viewer@x.test'),($3,'estranho@x.test'),($4,'inativo@x.test')", [ADMIN, VIEWER, STRANGER, INACTIVE]);
  await pool.query("select bootstrap_admin('admin@x.test')");
  await pool.query("insert into users (auth_user_id, email, role) values ($1,'viewer@x.test','viewer')", [VIEWER]);
  await pool.query("insert into users (auth_user_id, email, role, active) values ($1,'inativo@x.test','admin', false)", [INACTIVE]);
});
afterAll(async () => { await db.drop(); });

/** Executa `fn` como o papel do Supabase (anon/authenticated) com o JWT `sub` informado — igual ao que o PostgREST faz. */
async function as<T>(role: "anon" | "authenticated", sub: string | null, fn: (q: (sql: string, args?: unknown[]) => Promise<pg.QueryResult>) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(`set local role ${role}`);
    if (sub) await c.query("select set_config('request.jwt.claim.sub', $1, true)", [sub]);
    const out = await fn((sql, args) => c.query(sql, args));
    await c.query("commit");
    return out;
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
}
const asAdmin = <T>(fn: Parameters<typeof as<T>>[2]) => as("authenticated", ADMIN, fn);
const asViewer = <T>(fn: Parameters<typeof as<T>>[2]) => as("authenticated", VIEWER, fn);
const valid = "12345678000195";

describe("quem entra", () => {
  it("anônimo não lê nada nem executa nada", async () => {
    await expect(as("anon", null, (q) => q("select * from clients"))).rejects.toMatchObject({ code: "42501" });
    await expect(as("anon", null, (q) => q("select panel_dashboard()"))).rejects.toMatchObject({ code: "42501" });
    await expect(as("anon", null, (q) => q("select * from client_credentials_public"))).rejects.toMatchObject({ code: "42501" });
  });
  it("login do Supabase SEM linha em users (ou inativo) enxerga zero linhas e não executa nada", async () => {
    await insertClient(pool);
    for (const sub of [STRANGER, INACTIVE]) {
      expect((await as("authenticated", sub, (q) => q("select * from clients"))).rowCount).toBe(0);
      await expect(as("authenticated", sub, (q) => q("select panel_dashboard()"))).rejects.toMatchObject({ code: "42501" });
      await expect(as("authenticated", sub, (q) => q("select panel_save_client($1)", [JSON.stringify({ name: "x", cnpj: valid })]))).rejects.toMatchObject({ code: "42501" });
    }
  });
});

describe("viewer: só leitura, sem segredos", () => {
  it("lê clientes e execuções, mas NÃO logs, auditoria nem configurações globais", async () => {
    expect((await asViewer((q) => q("select * from clients"))).rowCount).toBeGreaterThan(0);
    expect((await asViewer((q) => q("select * from executions"))).rowCount).toBeGreaterThanOrEqual(0);
    await pool.query("insert into logs (level, event) values ('INFO','X')");
    expect((await asViewer((q) => q("select * from logs"))).rowCount).toBe(0);
    expect((await asViewer((q) => q("select * from audit_log"))).rowCount).toBe(0);
    expect((await asViewer((q) => q("select * from system_settings"))).rowCount).toBe(0);
    expect((await asViewer((q) => q("select * from users"))).rows.map((r) => r.email)).toEqual(["viewer@x.test"]); // só a si mesmo
  });
  it("não consegue ler client_credentials (nem cifrada), só a visão sem senha", async () => {
    const c = await insertClient(pool, { credentials: true });
    await expect(asViewer((q) => q("select encrypted_password from client_credentials"))).rejects.toMatchObject({ code: "42501" });
    const v = await asViewer((q) => q("select * from client_credentials_public where client_id=$1", [c]));
    expect(Object.keys(v.rows[0]).sort()).toEqual(["client_id", "key_version", "last_test_at", "last_test_message", "last_test_status", "updated_at", "username"]);
  });
  it("não escreve diretamente em nenhuma tabela e não executa ações administrativas", async () => {
    await expect(asViewer((q) => q("update clients set active=false"))).rejects.toMatchObject({ code: "42501" });
    await expect(asViewer((q) => q("delete from executions"))).rejects.toMatchObject({ code: "42501" });
    await expect(asViewer((q) => q("select panel_save_client($1)", [JSON.stringify({ name: "x", cnpj: valid })]))).rejects.toMatchObject({ code: "42501", message: "FORBIDDEN" });
    await expect(asViewer((q) => q("select * from panel_retry($1)", [randomUUID()]))).rejects.toMatchObject({ message: "FORBIDDEN" });
    expect((await asViewer((q) => q("select panel_dashboard() d"))).rows[0].d).toHaveProperty("clients_active");
  });
});

describe("admin: ações por função, com auditoria", () => {
  let client: string;
  it("cadastra cliente (CNPJ validado no banco) e as configurações padrão (dia 01, mês +1)", async () => {
    await expect(asAdmin((q) => q("select panel_save_client($1)", [JSON.stringify({ name: "X", cnpj: "11111111111111" })]))).rejects.toMatchObject({ message: "INVALID_CNPJ" });
    client = (await asAdmin((q) => q("select panel_save_client($1) id", [JSON.stringify({ name: "Cliente Painel", cnpj: "12.345.678/0001-95", accounting_email: "", extra_emails: ["c@x.test"] })]))).rows[0].id;
    const r = (await pool.query("select c.cnpj, c.accounting_email, c.extra_emails, s.send_month_offset, s.send_day_start from clients c join client_settings s on s.client_id=c.id where c.id=$1", [client])).rows[0];
    expect(r).toEqual({ cnpj: valid, accounting_email: null, extra_emails: ["c@x.test"], send_month_offset: 1, send_day_start: 1 });
  });
  it("edita parcialmente (campos ausentes não mudam), desativa e reativa", async () => {
    await asAdmin((q) => q("select panel_save_client($1)", [JSON.stringify({ id: client, name: "Renomeado", recipient_source: "MANUAL_ONLY" })]));
    await asAdmin((q) => q("select panel_save_client($1)", [JSON.stringify({ id: client, active: false })]));
    expect((await pool.query("select name, recipient_source, active, cnpj from clients where id=$1", [client])).rows[0]).toEqual({ name: "Renomeado", recipient_source: "MANUAL_ONLY", active: false, cnpj: valid });
    await asAdmin((q) => q("select panel_save_client($1)", [JSON.stringify({ id: client, active: true })]));
    const acts = (await pool.query("select action from audit_log where entity_id=$1 order by id", [client])).rows.map((a) => a.action);
    expect(acts).toEqual(["client.create", "client.update", "client.deactivate", "client.activate"]);
  });
  it("configurações: valida pelas regras do banco e aceita limpar campos opcionais", async () => {
    await asAdmin((q) => q("select panel_save_settings($1,$2)", [client, JSON.stringify({ send_day_end: 5, retention_days: 10, states_to_collect: ["APROVADO"], send_month_offset: null })]));
    expect((await pool.query("select send_day_end, retention_days, states_to_collect, send_month_offset from client_settings where client_id=$1", [client])).rows[0]).toEqual({ send_day_end: 5, retention_days: 10, states_to_collect: ["APROVADO"], send_month_offset: null });
    await expect(asAdmin((q) => q("select panel_save_settings($1,$2)", [client, JSON.stringify({ states_to_collect: ["INVENTADO"] })]))).rejects.toThrow(/check/);
    await asAdmin((q) => q("select panel_save_settings($1,$2)", [client, JSON.stringify({ send_month_offset: 1 })]));
  });
  it("senha: só aceita texto JÁ cifrado; auditoria registra o usuário e nunca a senha", async () => {
    await expect(asAdmin((q) => q("select panel_set_credentials($1,'u','minhaSenha123')", [client]))).rejects.toMatchObject({ message: "PASSWORD_NOT_ENCRYPTED" });
    await asAdmin((q) => q("select panel_set_credentials($1,'usuario',$2)", [client, "rsa1:AAAA"]));
    expect((await pool.query("select username, encrypted_password from client_credentials where client_id=$1", [client])).rows[0]).toEqual({ username: "usuario", encrypted_password: "rsa1:AAAA" });
    await expect(asAdmin((q) => q("select encrypted_password from client_credentials"))).rejects.toMatchObject({ code: "42501" }); // nem o admin lê pelo painel
    const d = (await pool.query("select details::text t from audit_log where action='client.credentials'")).rows[0].t;
    expect(d).toContain("usuario");
    expect(d).not.toMatch(/AAAA|minhaSenha/);
  });
  let exec: { id: string; code: string };
  it("executar agora: cria execução com período do mês; 2ª chamada simultânea é recusada; cliente inativo também", async () => {
    exec = (await asAdmin((q) => q("select * from panel_enqueue($1, 2026, 11)", [client]))).rows[0];
    expect(exec.code).toMatch(/^EXEC-/);
    const e = (await pool.query("select to_char(period_start,'YYYY-MM-DD') s, to_char(period_end,'YYYY-MM-DD') e, trigger, requested_by is not null as u from executions where id=$1", [exec.id])).rows[0];
    expect(e).toEqual({ s: "2026-11-01", e: "2026-11-30", trigger: "manual", u: true });
    await expect(asAdmin((q) => q("select * from panel_enqueue($1, 2026, 11)", [client]))).rejects.toMatchObject({ message: "DUPLICATE_ACTIVE_EXECUTION" });
    const other = (await pool.query("insert into clients (name,cnpj,active) values ('I','98765432000198',false) returning id")).rows[0].id;
    await expect(asAdmin((q) => q("select * from panel_enqueue($1, 2026, 11)", [other]))).rejects.toMatchObject({ message: "CLIENT_INACTIVE" });
    await asAdmin((q) => q("select * from panel_enqueue($1, 2028, 2)", [client])); // fevereiro bissexto
    expect((await pool.query("select to_char(period_end,'YYYY-MM-DD') e from executions where competency_year=2028")).rows[0].e).toBe("2028-02-29");
  });
  it("cancelar: pendente cancela na hora; em andamento só pede cancelamento", async () => {
    expect((await asAdmin((q) => q("select panel_cancel($1) r", [exec.id]))).rows[0].r).toBe("CANCELLED");
    expect((await pool.query("select status from executions where id=$1", [exec.id])).rows[0].status).toBe("CANCELLED");
    expect((await asAdmin((q) => q("select panel_cancel($1) r", [exec.id]))).rows[0].r).toBe("NOOP");
  });
  it("tentar novamente: só de execução terminada; preserva a anterior", async () => {
    const pending = (await pool.query("select id from executions where status='PENDING' and client_id=$1 limit 1", [client])).rows[0].id;
    await expect(asAdmin((q) => q("select * from panel_retry($1)", [pending]))).rejects.toMatchObject({ message: "NOT_RETRYABLE" });
    const r1 = (await asAdmin((q) => q("select * from panel_retry($1)", [exec.id]))).rows[0]; // exec foi cancelada
    expect((await pool.query("select trigger, parent_execution_id, stage, status from executions where id=$1", [r1.id])).rows[0]).toEqual({ trigger: "retry", parent_execution_id: exec.id, stage: "PENDING", status: "PENDING" });
    expect((await pool.query("select status from executions where id=$1", [exec.id])).rows[0].status).toBe("CANCELLED"); // histórico preservado
  });
  it("falha de e-mail com arquivos ainda guardados: a nova execução começa em READY_TO_SEND (não baixa de novo)", async () => {
    await pool.query("insert into competencies (client_id, year, month) values ($1, 2026, 9)", [client]);
    const failed = (await pool.query(`insert into executions (client_id, competency_id, competency_year, competency_month, period_start, period_end, status, stage, error_stage, error_code)
      select $1, id, 2026, 9, '2026-09-01', '2026-09-30', 'FAILED', 'EMAIL_ERROR', 'EMAIL_ERROR', 'EMAIL_PROVIDER_ERROR' from competencies where client_id=$1 and year=2026 and month=9 returning id`, [client])).rows[0].id;
    await pool.query(`insert into artifacts (execution_id, client_id, competency_year, competency_month, document_state, kind, display_name, storage_path, file_size, file_hash, content_signature)
      values ($1,$2,2026,9,'APROVADO','ZIP','x.zip','c/2026/09/E/x.zip',10,repeat('a',64),'sig')`, [failed, client]);
    const n = (await asAdmin((q) => q("select * from panel_retry($1)", [failed]))).rows[0];
    expect((await pool.query("select stage, parent_execution_id from executions where id=$1", [n.id])).rows[0]).toEqual({ stage: "READY_TO_SEND", parent_execution_id: failed });
  });
  it("testar acesso: cria job; segundo pedido enquanto o 1º está ativo é recusado; sem credencial é recusado", async () => {
    await asAdmin((q) => q("select panel_request_test($1)", [client]));
    expect((await pool.query("select type, status, execution_id from jobs where client_id=$1 and type='TEST_ACCESS'", [client])).rows).toEqual([{ type: "TEST_ACCESS", status: "PENDING", execution_id: null }]);
    await expect(asAdmin((q) => q("select panel_request_test($1)", [client]))).rejects.toMatchObject({ message: "DUPLICATE_ACTIVE_EXECUTION" });
    const bare = await insertClient(pool);
    await expect(asAdmin((q) => q("select panel_request_test($1)", [bare]))).rejects.toMatchObject({ message: "NO_CREDENTIALS" });
  });
  it("buscar dados do contador em lote: enfileira só quem tem credencial e não duplica", async () => {
    await insertClient(pool); // sem credenciais: ignorado
    const first = (await asAdmin((q) => q("select panel_request_test_all() n"))).rows[0].n;
    expect(first).toBeGreaterThanOrEqual(0);
    expect((await asAdmin((q) => q("select panel_request_test_all() n"))).rows[0].n).toBe(0);
  });
  it("coletar todos: enfileira quem tem credencial e não duplica na 2ª chamada", async () => {
    const first = (await asAdmin((q) => q("select panel_enqueue_all(2026, 9) r"))).rows[0].r;
    expect(first.queued).toBeGreaterThanOrEqual(1);
    const second = (await asAdmin((q) => q("select panel_enqueue_all(2026, 9) r"))).rows[0].r;
    expect(second.queued).toBe(0);
  });
  it("admin lê logs e auditoria; auditoria tem o usuário que agiu", async () => {
    expect((await asAdmin((q) => q("select * from logs"))).rowCount).toBeGreaterThan(0);
    const a = await asAdmin((q) => q("select a.action, u.email from audit_log a join users u on u.id=a.user_id order by a.id limit 1"));
    expect(a.rows[0].email).toBe("admin@x.test");
  });
});

describe("usuários e primeiro administrador", () => {
  it("bootstrap_admin NÃO é executável pelo painel", async () => {
    await expect(asAdmin((q) => q("select bootstrap_admin('viewer@x.test')"))).rejects.toMatchObject({ code: "42501" });
  });
  it("admin autoriza quem já tem login; e-mail desconhecido é recusado; nunca remove o último admin", async () => {
    await asAdmin((q) => q("select panel_set_user('estranho@x.test','viewer')"));
    expect((await as("authenticated", STRANGER, (q) => q("select panel_role() r"))).rows[0].r).toBe("viewer");
    await expect(asAdmin((q) => q("select panel_set_user('naoexiste@x.test','viewer')"))).rejects.toMatchObject({ message: "USER_NOT_FOUND" });
    await expect(asAdmin((q) => q("select panel_set_user('admin@x.test','viewer')"))).rejects.toMatchObject({ message: "LAST_ADMIN" });
    await expect(asAdmin((q) => q("select panel_set_user('admin@x.test','admin', false)"))).rejects.toMatchObject({ message: "LAST_ADMIN" });
    await asAdmin((q) => q("select panel_set_user('estranho@x.test','admin')"));     // 2º admin
    await asAdmin((q) => q("select panel_set_user('admin@x.test','viewer')"));       // agora pode
    await as("authenticated", STRANGER, (q) => q("select panel_set_user('admin@x.test','admin')")); // volta
  });
  it("desativar um usuário corta o acesso imediatamente", async () => {
    await as("authenticated", STRANGER, (q) => q("select panel_set_user('viewer@x.test','viewer', false)"));
    expect((await asViewer((q) => q("select * from clients"))).rowCount).toBe(0);
    await as("authenticated", STRANGER, (q) => q("select panel_set_user('viewer@x.test','viewer', true)"));
  });
});

describe("dashboard", () => {
  it("contadores coerentes", async () => {
    const d = (await asViewer((q) => q("select panel_dashboard() d"))).rows[0].d;
    expect(d.clients_active).toBeGreaterThan(0);
    expect(typeof d.errors).toBe("number");
  });
});
