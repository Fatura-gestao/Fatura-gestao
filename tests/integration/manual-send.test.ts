import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runSchedulerTick } from "@/jobs/scheduler";
import { setupPipeline, type Env } from "./helpers/pipeline-env";

let env: Env | undefined;
afterEach(async () => { await env?.teardown(); env = undefined; });
const at = (iso: string) => new Date(iso);
const ZIP = "Cliente X - 11-2026 - NFe - Autorizado.zip";
const PDF = "Relatório de arquivos de compras e vendas - Cliente X - 11-2026 - Autorizado.pdf";

/** Pedido de envio como o painel faz (a função panel_request_send só cria este job). */
const requestSend = (e: Env, recipient: string | null = null) =>
  e.pool.query(
    "insert into jobs (client_id, type, max_attempts, payload) values ($1,'SEND_EMAIL',3,$2) returning id",
    [e.clientId, JSON.stringify({ year: 2026, month: 11, recipient })]);

describe("coleta guarda e espera o comando de envio (modo MANUAL)", () => {
  it("coleta: ZIP+PDF ficam guardados e prontos; NENHUM e-mail sai; competência = COLLECTED", async () => {
    env = await setupPipeline({ sendMode: "MANUAL" });
    const e = await env.enqueue();
    await env.run();
    expect(env.smtp.messages).toHaveLength(0);
    expect(await env.one("select status, stage, total_files, sent_files from executions where id=$1", [e.id])).toEqual({ status: "SUCCESS", stage: "READY_TO_SEND", total_files: 5, sent_files: 0 });
    expect((await env.one("select status from competencies")).status).toBe("COLLECTED");
    const arts = await env.all("select kind, display_name, status from artifacts order by kind");
    expect(arts).toEqual([{ kind: "REPORT_PDF", display_name: PDF, status: "READY" }, { kind: "ZIP", display_name: ZIP, status: "READY" }]);
    expect((await env.one("select count(*)::int n from email_deliveries")).n).toBe(0);
  });

  it("coletar de novo o mesmo conteúdo já enviado: execução vira 'ENVIADO' (nada novo), competência continua SENT e nada fica aguardando", async () => {
    env = await setupPipeline({ sendMode: "MANUAL" });
    await env.enqueue();
    await env.run();
    await requestSend(env);
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);
    const again = await env.enqueue();
    await env.run();
    expect(await env.one("select status, stage from executions where id=$1", [again.id])).toEqual({ status: "SUCCESS", stage: "SENT" });
    expect((await env.one("select status from competencies")).status).toBe("SENT");
    expect(env.smtp.messages).toHaveLength(1); // não reenviou
    expect((await env.one("select count(*)::int n from competencies where status='COLLECTED'")).n).toBe(0);
  });

  it("comando de envio: manda ZIP+PDF ao e-mail lido do sistema do cliente e marca tudo como enviado", async () => {
    env = await setupPipeline({ sendMode: "MANUAL", mock: { accountantEmail: "contador-real@exemplo.test" } });
    await env.enqueue();
    await env.run();
    await requestSend(env);
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);
    expect(env.smtp.messages[0]!.to).toMatchObject({ text: "contador-real@exemplo.test" });
    expect(env.smtp.messages[0]!.attachments.map((a) => a.filename).sort()).toEqual([ZIP, PDF]);
    expect((await env.one("select status from competencies")).status).toBe("SENT");
    expect((await env.all("select status from artifacts")).map((a) => a.status)).toEqual(["SENT", "SENT"]);
    expect(await env.one("select status, stage from executions")).toEqual({ status: "SUCCESS", stage: "SENT" });
    expect((await env.one("select status from jobs where type='SEND_EMAIL'")).status).toBe("SUCCESS");
    // pedir de novo não reenvia: não há mais nada pendente de envio
    await requestSend(env);
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);
  });

  it("envio com outro e-mail (informado por quem opera): usa o informado e registra a fonte MANUAL", async () => {
    env = await setupPipeline({ sendMode: "MANUAL" });
    await env.enqueue();
    await env.run();
    await requestSend(env, "outro-contador@exemplo.test");
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);
    expect(env.smtp.messages[0]!.to).toMatchObject({ text: "outro-contador@exemplo.test" });
    expect(await env.one("select recipient_email, recipient_source from executions")).toEqual({ recipient_email: "outro-contador@exemplo.test", recipient_source: "MANUAL" });
  });

  it("envio com VÁRIOS e-mails: o 1º vai em Para e os demais em cópia; os adicionais do cadastro NÃO entram (teste não vaza)", async () => {
    env = await setupPipeline({ sendMode: "MANUAL" });
    await env.pool.query("update clients set extra_emails = '{contador-real@exemplo.test}' where id=$1", [env.clientId]);
    await env.enqueue();
    await env.run();
    await requestSend(env, "eu@exemplo.test, segundo@exemplo.test; terceiro@exemplo.test");
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);
    const m = env.smtp.messages[0]!;
    expect(m.to).toMatchObject({ text: "eu@exemplo.test" });
    expect(m.cc).toMatchObject({ text: "segundo@exemplo.test, terceiro@exemplo.test" });
    expect(JSON.stringify(m.cc)).not.toContain("contador-real");
    expect(await env.one("select recipient_email, additional_recipients from executions e join email_deliveries d on d.execution_id = e.id")).toEqual({ recipient_email: "eu@exemplo.test", additional_recipients: ["segundo@exemplo.test", "terceiro@exemplo.test"] });
  });

  it("mês sem XML: coleta com sucesso, nada a enviar (EMPTY) e sem e-mail", async () => {
    env = await setupPipeline({ sendMode: "MANUAL", mock: { files: { APROVADO: [], CANCELADO: [] } } });
    await env.enqueue();
    await env.run();
    expect((await env.one("select status from competencies")).status).toBe("EMPTY");
    expect(env.smtp.messages).toHaveLength(0);
  });

  it("falha no envio: tenta de novo, depois erro; arquivos continuam guardados; nada é perdido e enviar de novo (com o e-mail certo) entrega", async () => {
    env = await setupPipeline({ sendMode: "MANUAL" });
    await env.pool.query("insert into users (email, role) values ('dono@exemplo.test','admin'), ('leitor@exemplo.test','viewer')");
    await env.enqueue();
    await env.run();
    env.smtp.rejectRcpt = true; // destinatário recusado de forma definitiva
    await requestSend(env);
    await env.run();
    expect(await env.one("select status, stage, error_stage from executions")).toMatchObject({ status: "FAILED", stage: "EMAIL_ERROR", error_stage: "EMAIL_ERROR" });
    expect((await env.one("select status from competencies")).status).toBe("COLLECTED");
    expect((await env.all("select status from artifacts")).map((a) => a.status)).toEqual(["READY", "READY"]);
    expect((await env.one("select status from jobs where type='SEND_EMAIL'")).status).toBe("FAILED");
    env.smtp.rejectRcpt = false;
    // corrigido o problema, "Enviar" de novo entrega
    await requestSend(env, "contador-certo@exemplo.test");
    await env.run();
    expect(env.smtp.messages.at(-1)!.to).toMatchObject({ text: "contador-certo@exemplo.test" });
    expect((await env.one("select status from competencies")).status).toBe("SENT");
  });

  it("aviso por e-mail quando a COLETA falha de vez: vai ao administrador, com cliente, competência e erro", async () => {
    env = await setupPipeline({ sendMode: "MANUAL", password: "S3nha!Secreta" });
    await env.pool.query("insert into users (email, role) values ('dono@exemplo.test','admin'), ('leitor@exemplo.test','viewer')");
    await env.pool.query("update client_credentials set encrypted_password = encrypted_password"); // sem efeito: mantém a senha
    await env.pool.query("update clients set system_url='http://127.0.0.1:9' where true"); // site fora do ar ⇒ erro de acesso
    await env.pool.query("update client_settings set max_attempts=1");
    await env.enqueue({ trigger: "scheduled" });
    await env.pool.query("update jobs set max_attempts=1 where type='COLLECT'");
    await env.run();
    expect((await env.one("select status from competencies")).status).toBe("FAILED");
    const a = env.smtp.messages.find((m) => /\[Painel de XMLs\] Falha/.test(m.subject ?? ""));
    expect(a).toBeTruthy();
    expect(a!.to).toMatchObject({ text: "dono@exemplo.test" });
    expect(a!.text).toContain("Cliente X");
    expect(a!.text).toContain("11/2026");
    expect(a!.text).not.toContain("S3nha!Secreta");
  });
});

describe("agendador: coleta dia 1; falhou ⇒ tenta no dia 2 (e nos dias úteis seguintes, por pouco tempo)", () => {
  const comp = async (e: Env, status: string) => e.pool.query("insert into competencies (client_id, year, month, status) values ($1,2026,11,$2) on conflict (client_id,year,month) do update set status=$2", [e.clientId, status]);

  it("dia 01/12/2026 02:00 (Brasília) enfileira a coleta de 11/2026 com período 01/11–30/11", async () => {
    env = await setupPipeline();
    const r = await runSchedulerTick(env.pool, at("2026-12-01T05:00:00Z"));
    expect(r.enqueued.find((x) => x.clientId === env!.clientId)?.competency).toBe("11/2026");
    expect(await env.one("select to_char(period_start,'YYYY-MM-DD') s, to_char(period_end,'YYYY-MM-DD') e, trigger from executions")).toEqual({ s: "2026-11-01", e: "2026-11-30", trigger: "scheduled" });
  });

  it("dia 1 falhou ⇒ no dia 2 tenta de novo", async () => {
    env = await setupPipeline();
    await runSchedulerTick(env.pool, at("2026-12-01T05:00:00Z"));
    await env.pool.query("update executions set status='FAILED', finished_at=now()");
    await env.pool.query("update jobs set status='FAILED', finished_at=now()");
    await comp(env, "FAILED");
    const r = await runSchedulerTick(env.pool, at("2026-12-02T05:00:00Z"));
    expect(r.enqueued.find((x) => x.clientId === env!.clientId)?.competency).toBe("11/2026");
  });

  it("dia 1 coletou ⇒ o dia 2 NÃO coleta de novo", async () => {
    env = await setupPipeline();
    await runSchedulerTick(env.pool, at("2026-12-01T05:00:00Z"));
    await env.pool.query("update executions set status='SUCCESS', stage='READY_TO_SEND'");
    await env.pool.query("update jobs set status='SUCCESS'");
    await comp(env, "COLLECTED");
    const r = await runSchedulerTick(env.pool, at("2026-12-02T05:00:00Z"));
    expect(r.enqueued).toEqual([]);
    expect(r.skipped.find((s) => s.clientId === env!.clientId)?.reason).toMatch(/já coletada/);
  });

  it("falhou nos dias 1 e 2: continua tentando nos dias úteis seguintes (até 3 dias), depois para", async () => {
    env = await setupPipeline();
    await comp(env, "FAILED");
    const tryDay = async (iso: string) => (await runSchedulerTick(env!.pool, at(iso))).enqueued.some((x) => x.clientId === env!.clientId);
    // 02/12/2026 é quarta; o dia 3 (quinta) ainda está na tolerância
    expect(await tryDay("2026-12-03T05:00:00Z")).toBe(true);
    await env.pool.query("update executions set status='FAILED', finished_at=now()");
    await env.pool.query("update jobs set status='FAILED', finished_at=now(), scheduled_at = now() - interval '2 days'");
    expect(await tryDay("2026-12-10T05:00:00Z")).toBe(false); // passou da tolerância
  });
});

describe("painel: pedidos de envio (permissões e fila)", () => {
  it("sem arquivos coletados não há o que enviar; leitor não envia; admin enfileira 1 job por cliente e não duplica", async () => {
    env = await setupPipeline({ sendMode: "MANUAL" });
    const ADMIN = randomUUID(), VIEWER = randomUUID();
    await env.pool.query("insert into auth.users (id, email) values ($1,'a@x.test'),($2,'v@x.test')", [ADMIN, VIEWER]);
    await env.pool.query("select bootstrap_admin('a@x.test')");
    await env.pool.query("insert into users (auth_user_id, email, role) values ($1,'v@x.test','viewer')", [VIEWER]);
    const as = async <T,>(sub: string, fn: (q: (s: string, a?: unknown[]) => Promise<{ rows: any[] }>) => Promise<T>) => {
      const c = await env!.pool.connect();
      try {
        await c.query("begin"); await c.query("set local role authenticated"); await c.query("select set_config('request.jwt.claim.sub', $1, true)", [sub]);
        const r = await fn((s, a) => c.query(s, a)); await c.query("commit"); return r;
      } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    };
    await expect(as(ADMIN, (q) => q("select panel_request_send($1,2026,11,null)", [env!.clientId]))).rejects.toThrow(/NOTHING_TO_SEND/);

    await env.enqueue();
    await env.run(); // coleta (MANUAL) ⇒ COLLECTED
    const list = await as(VIEWER, (q) => q("select panel_pending_sends() p"));
    expect(list.rows[0].p).toHaveLength(1);
    expect(list.rows[0].p[0]).toMatchObject({ client_name: "Cliente X", year: 2026, month: 11, zip_count: 1, pdf_count: 1, xml_count: 5, send_queued: false });

    await expect(as(VIEWER, (q) => q("select panel_request_send($1,2026,11,null)", [env!.clientId]))).rejects.toThrow(/FORBIDDEN/);
    await expect(as(VIEWER, (q) => q("select panel_request_send_all()"))).rejects.toThrow(/FORBIDDEN/);
    await expect(as(ADMIN, (q) => q("select panel_request_send($1,2026,11,'sem-arroba')", [env!.clientId]))).rejects.toThrow(/INVALID_RECIPIENT/);

    await expect(as(ADMIN, (q) => q("select panel_request_send($1,2026,11,'ok@exemplo.test, lixo')", [env!.clientId]))).rejects.toThrow(/INVALID_RECIPIENT/);
    const many = Array.from({ length: 11 }, (_, i) => `u${i}@exemplo.test`).join(",");
    await expect(as(ADMIN, (q) => q("select panel_request_send($1,2026,11,$2)", [env!.clientId, many]))).rejects.toThrow(/INVALID_RECIPIENT/);

    await as(ADMIN, (q) => q("select panel_request_send($1,2026,11,'  Contador@Exemplo.Test ; Outro@Exemplo.Test, contador@exemplo.test ')", [env!.clientId]));
    expect((await env.one("select payload from jobs where type='SEND_EMAIL'")).payload).toMatchObject({ year: 2026, month: 11, recipient: "contador@exemplo.test, outro@exemplo.test" });
    await expect(as(ADMIN, (q) => q("select panel_request_send($1,2026,11,null)", [env!.clientId]))).rejects.toThrow(/DUPLICATE_ACTIVE_EXECUTION/);
    expect((await as(ADMIN, (q) => q("select panel_request_send_all() n"))).rows[0].n).toBe(0); // já está na fila
    expect((await as(VIEWER, (q) => q("select panel_pending_sends() p"))).rows[0].p[0].send_queued).toBe(true);
    expect((await env.one("select count(*)::int n from audit_log where action like 'send.%'")).n).toBeGreaterThanOrEqual(1);
  });
});

describe("anexo extra (SPED Fiscal) vai junto no e-mail", () => {
  const SPED = Buffer.from("|0000|011|01112026|30112026|EMPRESA EXEMPLO|\n|9999|2|\n");
  const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  /** Faz o que o painel faz: sobe o arquivo ao storage e registra via panel_add_attachment (como administrador). */
  async function addSped(e: Env, name = "SPED Fiscal 11-2026.txt", body: Buffer = SPED) {
    const ADMIN = randomUUID();
    await e.pool.query("insert into auth.users (id, email) values ($1, $2) on conflict do nothing", [ADMIN, `a-${ADMIN}@x.test`]);
    await e.pool.query("select bootstrap_admin($1)", [`a-${ADMIN}@x.test`]);
    const path = `${e.clientId}/2026/11/anexos/${randomUUID()}-${name}`;
    const tmp = join(e.base, "sped-upload.bin");
    writeFileSync(tmp, body);
    await e.storage.put(path, tmp);
    const c = await e.pool.connect();
    try {
      await c.query("begin"); await c.query("set local role authenticated"); await c.query("select set_config('request.jwt.claim.sub', $1, true)", [ADMIN]);
      const r = await c.query("select panel_add_attachment($1,2026,11,$2,$3,$4,$5) id", [e.clientId, name, path, body.length, hash(body)]);
      await c.query("commit");
      return r.rows[0].id as string;
    } catch (err) { await c.query("rollback"); throw err; } finally { c.release(); }
  }

  it("ZIP + PDF + SPED saem no MESMO e-mail, com o nome e o conteúdo do SPED intactos", async () => {
    env = await setupPipeline({ sendMode: "MANUAL" });
    await env.enqueue();
    await env.run();
    await addSped(env);
    const adminId = (await env.one("select auth_user_id id from users where role='admin' limit 1")).id;
    const c = await env.pool.connect();
    await c.query("begin"); await c.query("set local role authenticated"); await c.query("select set_config('request.jwt.claim.sub', $1, true)", [adminId]);
    const pend = (await c.query("select panel_pending_sends() p")).rows[0].p;
    await c.query("commit"); c.release();
    expect(pend[0].extras).toMatchObject([{ name: "SPED Fiscal 11-2026.txt", size: SPED.length }]);
    await requestSend(env);
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);
    const att = env.smtp.messages[0]!.attachments;
    expect(att.map((a) => a.filename).sort()).toEqual([ZIP, PDF, "SPED Fiscal 11-2026.txt"]);
    const sped = att.find((a) => a.filename === "SPED Fiscal 11-2026.txt")!;
    expect(sped.contentType).toBe("text/plain");
    expect(Buffer.compare(sped.content, SPED)).toBe(0);
    expect((await env.all("select kind, status from artifacts order by kind")).map((a) => `${a.kind}:${a.status}`)).toEqual(["EXTRA:SENT", "REPORT_PDF:SENT", "ZIP:SENT"]);
    expect((await env.one("select status from competencies")).status).toBe("SENT");
  });

  it("mês SEM XML + anexo: vira 'aguardando envio' e sai só o anexo; remover o anexo volta a 'sem XML'", async () => {
    env = await setupPipeline({ sendMode: "MANUAL", mock: { files: { APROVADO: [], CANCELADO: [] } } });
    await env.enqueue();
    await env.run();
    expect((await env.one("select status from competencies")).status).toBe("EMPTY");
    const id = await addSped(env);
    expect((await env.one("select status from competencies")).status).toBe("COLLECTED");
    // remover antes de enviar: volta para "sem XML" e o arquivo é liberado
    const ADMIN = (await env.one("select auth_user_id id from users where role='admin' limit 1")).id;
    const c = await env.pool.connect();
    await c.query("begin"); await c.query("set local role authenticated"); await c.query("select set_config('request.jwt.claim.sub', $1, true)", [ADMIN]);
    const removed = (await c.query("select panel_remove_attachment($1) p", [id])).rows[0].p as string;
    await c.query("commit"); c.release();
    expect(removed).toContain("/anexos/");
    expect((await env.one("select status from competencies")).status).toBe("EMPTY");
    // adiciona de novo e envia
    await addSped(env);
    await requestSend(env);
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);
    expect(env.smtp.messages[0]!.attachments.map((a) => a.filename)).toEqual(["SPED Fiscal 11-2026.txt"]);
    expect(env.smtp.messages[0]!.text).toContain("Nenhum XML");
  });

  it("regras do banco: executável bloqueado, >15 MB recusado, caminho fora de /anexos/ recusado, duplicado recusado, leitor não anexa", async () => {
    env = await setupPipeline({ sendMode: "MANUAL" });
    await env.enqueue();
    await env.run();
    await addSped(env);
    await expect(addSped(env)).rejects.toThrow(/DUPLICATE_ATTACHMENT/);
    await expect(addSped(env, "instalador.exe", Buffer.from("MZ"))).rejects.toThrow(/ATTACHMENT_TYPE_NOT_ALLOWED/);
    const admin = (await env.one("select auth_user_id id from users where role='admin' limit 1")).id;
    const as = async (sub: string, sql: string, args: unknown[]) => {
      const c = await env!.pool.connect();
      try { await c.query("begin"); await c.query("set local role authenticated"); await c.query("select set_config('request.jwt.claim.sub', $1, true)", [sub]); await c.query(sql, args); await c.query("commit"); }
      catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    };
    const ok = `${env.clientId}/2026/11/anexos/x-a.txt`, h = "a".repeat(64);
    await expect(as(admin, "select panel_add_attachment($1,2026,11,'g.zip',$2,$3,$4)", [env.clientId, ok, 15 * 1024 * 1024 + 1, h])).rejects.toThrow(/ATTACHMENT_TOO_LARGE/);
    await expect(as(admin, "select panel_add_attachment($1,2026,11,'a.txt',$2,10,$3)", [env.clientId, `${env.clientId}/2026/11/${env.clientId}-a.txt`, h])).rejects.toThrow(/INVALID_PATH/);
    await expect(as(admin, "select panel_add_attachment($1,2026,11,'a.txt',$2,10,$3)", [env.clientId, `outro-cliente/2026/11/anexos/a.txt`, h])).rejects.toThrow(/INVALID_PATH/);
    const viewer = randomUUID();
    await env.pool.query("insert into auth.users (id, email) values ($1,'leitor@x.test')", [viewer]);
    await env.pool.query("insert into users (auth_user_id, email, role) values ($1,'leitor@x.test','viewer')", [viewer]);
    await expect(as(viewer, "select panel_add_attachment($1,2026,11,'a.txt',$2,10,$3)", [env.clientId, ok, h])).rejects.toThrow(/FORBIDDEN/);
  });
});
