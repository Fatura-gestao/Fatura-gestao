import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { createTestDb, enqueue, insertClient } from "./helpers/db";
import { migrate } from "../../scripts/migrate";

let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: pg.Pool;
beforeAll(async () => { db = await createTestDb(); pool = db.pool; });
afterAll(async () => { await db.drop(); });

const sha = (c: string) => c.repeat(64);

describe("migrations", () => {
  it("são idempotentes e protegidas contra edição", async () => {
    expect(await migrate(db.url, () => {})).toEqual([]);
    const { rows } = await pool.query("select count(*)::int n from schema_migrations");
    expect(rows[0].n).toBe(15);
  });
  it("mensagem padrão do e-mail (0012): assunto e corpo com mês por extenso", async () => {
    const id = await insertClient(pool);
    const { rows } = await pool.query("select email_subject_template s, email_body_template b from client_settings where client_id=$1", [id]);
    expect(rows[0].s).toBe("Documentos XML – {{cliente}} – {{mes_ano}}");
    expect(rows[0].b).toContain("Olá,");
    expect(rows[0].b).toContain("referentes ao mês de **{{mes_ano}}**, conforme solicitado.");
    expect(rows[0].b).toContain("WhatsApp **(34) 99944-0057**");
    expect(rows[0].b).toMatch(/Atenciosamente$/);
  });
  it("RLS ligado em todas as tabelas de negócio", async () => {
    const { rows } = await pool.query(
      "select tablename from pg_tables where schemaname='public' and tablename <> 'schema_migrations' and not rowsecurity");
    expect(rows).toEqual([]);
  });
});

describe("CPF (0014)", () => {
  it("is_valid_cnpj aceita CPF e CNPJ válidos e recusa dígito errado; a coluna aceita 11 ou 14 dígitos", async () => {
    const q = async (v: string) => (await pool.query("select is_valid_cnpj($1) ok", [v])).rows[0].ok;
    expect(await q("529.982.247-25")).toBe(true);
    expect(await q("52998224724")).toBe(false);
    expect(await q("11111111111")).toBe(false);
    expect(await q("12.345.678/0001-95")).toBe(true);
    await pool.query("insert into clients (name, cnpj) values ('PF', '52998224725')");
    await expect(pool.query("insert into clients (name, cnpj) values ('X', '123456789012')")).rejects.toThrow(/check/);
  });
});

describe("regras vindas dos prints (0003)", () => {
  it("homologação bloqueada por padrão; estados APROVADO+CANCELADO; só valores válidos", async () => {
    const id = await insertClient(pool);
    const { rows } = await pool.query("select allow_homologation, states_to_collect, notify_when_empty from client_settings where client_id=$1", [id]);
    expect(rows[0]).toEqual({ allow_homologation: false, states_to_collect: ["APROVADO", "CANCELADO"], notify_when_empty: false });
    await expect(pool.query("update client_settings set states_to_collect='{PENDENTE}' where client_id=$1", [id])).rejects.toThrow(/check/);
    await expect(pool.query("update client_settings set states_to_collect='{}' where client_id=$1", [id])).rejects.toThrow(/check/);
  });
  it("chave de acesso precisa ter 44 dígitos", async () => {
    const c = await insertClient(pool);
    const e = (await enqueue(pool, c, 2026, 10)).rows[0];
    const ins = (k: string) => pool.query(
      "insert into xml_files (execution_id, client_id, competency_year, competency_month, original_filename, file_hash, file_size, access_key) values ($1,$2,2026,10,'a',$3,1,$4)",
      [e.id, c, sha(k.slice(-1)), k]);
    await expect(ins("123")).rejects.toThrow(/check/);
    await ins("3".repeat(44));
  });
});

describe("destinatário (0006)", () => {
  it("e-mail cadastrado é opcional; padrão REMOTE_PREFERRED; política inválida e e-mail malformado são rejeitados", async () => {
    const { rows } = await pool.query("insert into clients (name, cnpj) values ('Sem email','98765432000198') returning accounting_email, recipient_source, remote_accountant_email");
    expect(rows[0]).toEqual({ accounting_email: null, recipient_source: "REMOTE_PREFERRED", remote_accountant_email: null });
    await expect(pool.query("update clients set recipient_source='QUALQUER' where cnpj='98765432000198'")).rejects.toThrow(/check/);
    await expect(pool.query("update clients set accounting_email='sem-arroba' where cnpj='98765432000198'")).rejects.toThrow(/check/);
  });
});

describe("regras de dados", () => {
  it("padrão confirmado: coleta nos dias 1–2 (mês anterior inteiro), PDF anexado, envio manual", async () => {
    const id = await insertClient(pool);
    const { rows } = await pool.query("select send_month_offset, send_day_start, send_day_end, attach_report_pdf, send_mode from client_settings where client_id=$1", [id]);
    expect(rows[0]).toEqual({ send_month_offset: 1, send_day_start: 1, send_day_end: 2, attach_report_pdf: true, send_mode: "MANUAL" });
  });
  it("senha em texto puro é rejeitada pelo banco", async () => {
    const id = await insertClient(pool);
    await expect(pool.query("insert into client_credentials (client_id, username, encrypted_password) values ($1,'u','123456')", [id]))
      .rejects.toThrow(/check/);
    await pool.query("insert into client_credentials (client_id, username, encrypted_password) values ($1,'u','v1:a:b:c')", [id]);
  });
  it("CNPJ e e-mail inválidos são rejeitados; CNPJ é único", async () => {
    await expect(pool.query("insert into clients (name, cnpj, accounting_email) values ('x','123','a@b.co')")).rejects.toThrow();
    await expect(pool.query("insert into clients (name, cnpj, accounting_email) values ('x','12345678000199','invalido')")).rejects.toThrow();
    await pool.query("insert into clients (name, cnpj, accounting_email) values ('x','12345678000199','a@b.co')");
    await expect(pool.query("insert into clients (name, cnpj, accounting_email) values ('y','12345678000199','a@b.co')")).rejects.toThrow(/unique/);
  });
  it("código de execução sequencial EXEC-AAAA-NNNNNN (correlation ID)", async () => {
    const c = await insertClient(pool);
    const a = (await enqueue(pool, c, 2026, 1)).rows[0];
    expect(a.code).toMatch(/^EXEC-\d{4}-\d{6}$/);
  });
});

describe("§68 duplicidade: mesma competência, execuções simultâneas", () => {
  it("só UMA execução ativa por cliente+competência, mesmo com 10 requisições em paralelo", async () => {
    const c = await insertClient(pool);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => enqueue(pool, c, 2026, 10)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((r) => r.status === "rejected")) {
      expect((r as PromiseRejectedResult).reason.code).toBe("23505");
    }
    const { rows } = await pool.query("select count(*)::int n from jobs where client_id=$1", [c]);
    expect(rows[0].n).toBe(1); // um job só ⇒ um e-mail só
  });
  it("competências diferentes do mesmo cliente podem coexistir", async () => {
    const c = await insertClient(pool);
    await enqueue(pool, c, 2026, 9);
    await enqueue(pool, c, 2026, 10);
  });
  it("depois de terminar (FAILED), é possível criar nova execução e o histórico é preservado (§22)", async () => {
    const c = await insertClient(pool);
    const first = (await enqueue(pool, c, 2026, 8)).rows[0];
    await pool.query("update executions set status='FAILED', stage='EMAIL_ERROR' where id=$1", [first.id]);
    const second = (await enqueue(pool, c, 2026, 8, { parentId: first.id })).rows[0];
    expect(second.id).not.toBe(first.id);
    const { rows } = await pool.query("select count(*)::int n from executions where client_id=$1 and competency_month=8", [c]);
    expect(rows[0].n).toBe(2);
  });
});

describe("§15 duplicidade de XML", () => {
  async function setup() {
    const c = await insertClient(pool);
    const e = (await enqueue(pool, c, 2026, 10)).rows[0];
    const add = (hash: string, status = "DOWNLOADED", extra = "") =>
      pool.query(
        `insert into xml_files (execution_id, client_id, competency_year, competency_month, original_filename, storage_path, file_hash, file_size, status ${extra ? "," + extra.split("=")[0] : ""})
         values ($1,$2,2026,10,'a.xml','p',$3,10,$4 ${extra ? "," + extra.split("=")[1] : ""})`,
        [e.id, c, hash, status],
      );
    return { c, e, add };
  }
  it("mesmo conteúdo vivo na mesma competência é bloqueado; DUPLICATE é registrável", async () => {
    const { add } = await setup();
    await add(sha("a"));
    await expect(add(sha("a"))).rejects.toThrow(/xml_files_unique_live_content/);
    await add(sha("a"), "DUPLICATE");
    await add(sha("b"));
  });
  it("após exclusão física, o conteúdo pode ser coletado de novo (§48)", async () => {
    const { c, add } = await setup();
    await add(sha("c"), "SENT");
    await pool.query("update xml_files set deleted_at=now(), storage_path=null where client_id=$1", [c]);
    await add(sha("c"));
  });
  it("arquivo vazio e hash inválido são rejeitados", async () => {
    const { c, e } = await setup();
    const ins = (size: number, hash: string) => pool.query(
      "insert into xml_files (execution_id, client_id, competency_year, competency_month, original_filename, file_hash, file_size) values ($1,$2,2026,10,'a',$3,$4)",
      [e.id, c, hash, size]);
    await expect(ins(0, sha("d"))).rejects.toThrow();
    await expect(ins(5, "xyz")).rejects.toThrow();
  });
});

describe("§89 e-mail idempotente", () => {
  it("idempotency_key única e SENT exige id do provedor", async () => {
    const c = await insertClient(pool);
    const e = (await enqueue(pool, c, 2026, 10)).rows[0];
    const ins = (status: string, mid: string | null, key = `${e.id}:1`) => pool.query(
      `insert into email_deliveries (execution_id, client_id, recipient, subject, status, provider_message_id, sent_at, idempotency_key)
       values ($1,$2,'a@b.co','s',$3,$4, case when $3='SENT' then now() end, $5)`, [e.id, c, status, mid, key]);
    await expect(ins("SENT", null)).rejects.toThrow(/check/); // "chamou a API" ≠ "enviou"
    await ins("SENT", "msg-123");
    await expect(ins("SENT", "msg-456")).rejects.toThrow(/idempotency/); // job rodou 2×: não duplica
    await ins("SENT", "msg-789", `${e.id}:2`);
  });
});
