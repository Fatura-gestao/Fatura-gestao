import { existsSync } from "node:fs";
import { unzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { runCleanup } from "@/jobs/cleanup";
import { cancelExecution } from "@/lib/queue/jobs";
import { keys } from "../e2e/mock/mock-site";
import { setupPipeline, type Env } from "./helpers/pipeline-env";

let env: Env | undefined;
afterEach(async () => { await env?.teardown(); env = undefined; });
const DAY = 86_400_000;
const ZIP = "XML- NFe - Novembro - 2026 - CLIENTE X - Autorizadas.zip";
const PDF = "Relatório de XMLs - Vendas e Compras - Novembro - 2026.pdf";
const xmlsIn = (att: { content: Buffer }) => Object.keys(unzipSync(new Uint8Array(att.content))).filter((n) => n.endsWith(".xml"));

describe("MVP §82: cadastrar → executar → login → baixar → guardar → enviar → registrar", () => {
  it("caminho feliz de ponta a ponta: ZIP + PDF renomeados 'Empresa - MM-AAAA - Autorizado'", async () => {
    env = await setupPipeline();
    const e = await env.enqueue();
    expect((await env.run()).processed).toBe(1);

    const x = await env.one("select * from executions where id=$1", [e.id]);
    expect(x).toMatchObject({ status: "SUCCESS", stage: "SENT", total_files: 5, downloaded_files: 5, sent_files: 5, expected_files: 5, attempt: 1,
      remote_environment: "PRODUCAO", remote_company: "EMPRESA EXEMPLO LTDA", error_code: null, remote_notice: null });
    expect(x.archive_cnpj).toMatch(/^\d{14}$/);

    // arquivos entregues, com o nome pedido, guardados em client/ano/mês/execução/
    const arts = await env.all("select * from artifacts order by kind");
    expect(arts.map((a) => [a.kind, a.display_name, a.status, a.xml_count, a.document_state])).toEqual([
      ["REPORT_PDF", PDF, "SENT", 0, "APROVADO"], ["ZIP", ZIP, "SENT", 5, "APROVADO"]]);
    for (const a of arts) {
      expect(a.storage_path).toMatch(new RegExp(`^${env.clientId}/2026/11/${e.code}/`));
      expect(await env.storage.exists(a.storage_path)).toBe(true);
      expect(a.sent_at).not.toBeNull();
    }
    // livro-razão: um registro por XML, ligado ao ZIP, com a chave de 44 dígitos
    const ledger = await env.all("select * from xml_files");
    expect(ledger).toHaveLength(5);
    expect(ledger.every((f) => f.status === "SENT" && f.document_state === "APROVADO" && /^\d{44}$/.test(f.access_key) && f.artifact_id === arts.find((a) => a.kind === "ZIP")!.id && f.storage_path === null)).toBe(true);

    // e-mail real recebido pelo servidor SMTP
    expect(env.smtp.messages).toHaveLength(1);
    const m = env.smtp.messages[0]!;
    expect(m.subject).toBe("Documentos XML – Cliente X – Novembro de 2026");
    expect(m.to).toMatchObject({ text: "contab-x@exemplo.test" });
    expect(m.text).toContain("referentes ao mês de Novembro de 2026, conforme solicitado.");
    expect(m.text).toContain("Atenciosamente");
    expect(m.attachments.map((a) => a.filename).sort()).toEqual([PDF, ZIP]);
    // o ZIP que CHEGA no e-mail tem os 5 XMLs; o PDF é PDF
    expect(xmlsIn(m.attachments.find((a) => a.filename === ZIP)!)).toHaveLength(5);
    expect(m.attachments.find((a) => a.filename === PDF)!.content.subarray(0, 5).toString("latin1")).toBe("%PDF-");

    const d = await env.one("select * from email_deliveries");
    expect(d).toMatchObject({ status: "SENT", attachment_count: 2, part_number: 1, part_total: 1, provider: "smtp" });
    expect(d.provider_message_id).toBeTruthy();
    expect((await env.one("select count(*)::int n from email_delivery_artifacts")).n).toBe(2);
    expect(await env.one("select status from competencies")).toEqual({ status: "SENT" });
    const steps = (await env.all("select step from execution_steps where status='SUCCESS' order by created_at")).map((s) => s.step);
    expect(steps).toEqual(expect.arrayContaining(["LOGIN", "SEARCH_APROVADO", "DOWNLOAD_APROVADO", "REPORT_APROVADO", "SEARCH_CANCELADO"]));
    expect((await env.all("select distinct event from logs")).map((l) => l.event)).toEqual(expect.arrayContaining(["EXECUTION_STARTED", "FILES_REGISTERED", "EMAIL_STARTED", "EMAIL_SUCCESS", "EXECUTION_FINISHED"]));
    expect(await env.all("select 1 from logs where execution_code is null")).toEqual([]); // correlation ID em tudo
    expect((await env.one("select count(*)::int n from logs where message ilike '%S3nha%' or meta::text ilike '%S3nha%'")).n).toBe(0);
    expect((await env.one("select count(*)::int n from execution_steps where message ilike '%S3nha%'")).n).toBe(0);
    expect((await env.one("select encrypted_password p from client_credentials")).p).not.toContain("S3nha");
    expect(existsSync(`${env.base}/work/${e.code}`)).toBe(false); // temporários limpos
  });

  it("cada tipo de documento (NFCe, NFe, NFSe, Compras) vai num ZIP próprio, com o tipo no nome; PDF único", async () => {
    env = await setupPipeline({ mock: { files: { APROVADO: keys(1, 5), CANCELADO: [] }, sections: { APROVADO: { NFCe: keys(1, 2), NFe: keys(10, 2), NFSe: keys(30, 1), "Compra fiscal": keys(20, 1) } } } });
    await env.enqueue();
    await env.run();
    const names = env.smtp.messages[0]!.attachments.map((a) => a.filename).sort();
    expect(names).toEqual([
      "Relatório de XMLs - Vendas e Compras - Novembro - 2026.pdf", "XML- Compras - Novembro - 2026 - CLIENTE X.zip",
      "XML- NFCe - Novembro - 2026 - CLIENTE X - Autorizadas.zip", "XML- NFSe - Novembro - 2026 - CLIENTE X - Autorizadas.zip", "XML- NFe - Novembro - 2026 - CLIENTE X - Autorizadas.zip"]);
    expect(xmlsIn(env.smtp.messages[0]!.attachments.find((a) => a.filename?.startsWith("XML- NFCe"))!)).toHaveLength(2);
    expect(xmlsIn(env.smtp.messages[0]!.attachments.find((a) => a.filename?.startsWith("XML- Compras"))!)).toHaveLength(1);
  });

  it("relatório de vendas do mês vai junto: 'Relatório de vendas - <mês> - <ano> - <Empresa>.xlsx'; reenvio autorizado não duplica", async () => {
    env = await setupPipeline({ salesReport: true });
    await env.enqueue();
    await env.run();
    const names = env.smtp.messages[0]!.attachments.map((a) => a.filename).sort();
    expect(names).toEqual([PDF, "Relatório de vendas - novembro - 2026 - Cliente X.xlsx", ZIP]);
    const sales = env.smtp.messages[0]!.attachments.find((a) => a.filename?.startsWith("Relatório de vendas"))!;
    expect(sales.content.subarray(0, 2).toString("latin1")).toBe("PK");
    expect(sales.contentType).toMatch(/spreadsheetml/);
    expect(env.site.salesReports).toEqual([{ from: "01/11/2026", to: "30/11/2026" }]);
    expect((await env.one("select count(*)::int n from artifacts where content_signature='sales-report-excel'")).n).toBe(1);
  });

  it("relatório de vendas indisponível no site: XMLs saem normalmente, fica só o aviso", async () => {
    env = await setupPipeline({ salesReport: true, mock: { salesReport: "none" } });
    await env.enqueue();
    await env.run();
    expect(env.smtp.messages[0]!.attachments.map((a) => a.filename).sort()).toEqual([PDF, ZIP]);
    expect((await env.one("select remote_notice from executions")).remote_notice).toMatch(/Relatório de vendas não gerado/);
  });

  it("estado CANCELADO também é coletado: 3 anexos (Autorizado ZIP+PDF, Cancelado só ZIP — nunca PDF de cancelados) num e-mail", async () => {
    env = await setupPipeline({ mock: { files: { APROVADO: keys(1, 2), CANCELADO: keys(100, 3) } } });
    await env.enqueue();
    await env.run();
    expect((await env.one("select sent_files from executions")).sent_files).toBe(5);
    expect(env.smtp.messages).toHaveLength(1);
    expect(env.smtp.messages[0]!.attachments.map((a) => a.filename).sort()).toEqual([
      "Relatório de XMLs - Vendas e Compras - Novembro - 2026.pdf", "XML- NFe - Novembro - 2026 - CLIENTE X - Autorizadas.zip", "XML- NFe - Novembro - 2026 - CLIENTE X - Canceladas.zip"]);
    expect(xmlsIn(env.smtp.messages[0]!.attachments.find((a) => a.filename === "XML- NFe - Novembro - 2026 - CLIENTE X - Canceladas.zip")!)).toHaveLength(3);
    expect(await env.all("select document_state, count(*)::int n from xml_files group by 1 order by 1")).toEqual([{ document_state: "APROVADO", n: 2 }, { document_state: "CANCELADO", n: 3 }]);
  });

  it("mês sem XML: sucesso com 0 arquivos e SEM e-mail", async () => {
    env = await setupPipeline({ mock: { files: { APROVADO: [], CANCELADO: [] } } });
    const e = await env.enqueue();
    await env.run();
    expect(await env.one("select status, stage, total_files, sent_files from executions where id=$1", [e.id])).toEqual({ status: "SUCCESS", stage: "SENT", total_files: 0, sent_files: 0 });
    expect(env.smtp.messages).toHaveLength(0);
    expect((await env.one("select count(*)::int n from email_deliveries")).n).toBe(0);
    expect((await env.one("select count(*)::int n from artifacts")).n).toBe(0);
  });

  it("notify_when_empty=true avisa a contabilidade, sem anexos", async () => {
    env = await setupPipeline({ mock: { files: { APROVADO: [], CANCELADO: [] } } });
    await env.pool.query("update client_settings set notify_when_empty=true");
    await env.enqueue();
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);
    expect(env.smtp.messages[0]!.attachments).toHaveLength(0);
    expect(env.smtp.messages[0]!.text).toContain("Nenhum XML");
  });

  it("attach_report_pdf=false: só o ZIP vai por e-mail", async () => {
    env = await setupPipeline();
    await env.pool.query("update client_settings set attach_report_pdf=false");
    await env.enqueue();
    await env.run();
    expect(env.smtp.messages[0]!.attachments.map((a) => a.filename)).toEqual([ZIP]);
  });

  it("pop-up 'plano expira em 2 dia(s)': coleta segue e o aviso fica registrado para o painel", async () => {
    env = await setupPipeline({ mock: { modal: true } });
    const e = await env.enqueue();
    await env.run();
    expect(await env.one("select status, remote_notice from executions where id=$1", [e.id])).toEqual({ status: "SUCCESS", remote_notice: "Plano do cliente expira em 2 dia(s)" });
    expect((await env.one("select count(*)::int n from logs where event='REMOTE_NOTICE' and level='WARN'")).n).toBe(1);
  });
});

describe("destinatário: o e-mail correto vem de 'Dados do contador'", () => {
  it("usa o e-mail lido no sistema do cliente, mesmo diferente do cadastrado; registra a fonte e avisa a divergência", async () => {
    env = await setupPipeline({ mock: { accountantEmail: "contador-real@exemplo.test" } });
    const e = await env.enqueue();
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);
    expect(env.smtp.messages[0]!.to).toMatchObject({ text: "contador-real@exemplo.test" });
    expect(await env.one("select recipient_email, recipient_source from executions where id=$1", [e.id])).toEqual({ recipient_email: "contador-real@exemplo.test", recipient_source: "REMOTE" });
    expect((await env.one("select recipient from email_deliveries")).recipient).toBe("contador-real@exemplo.test");
    expect((await env.one("select remote_accountant_email e, remote_accountant_checked_at is not null as ok from clients"))).toEqual({ e: "contador-real@exemplo.test", ok: true });
    expect((await env.one("select count(*)::int n from logs where event='RECIPIENT_DIFFERS' and level='WARN'")).n).toBe(1);
  });

  it("vários e-mails no sistema: 1º recebe, demais em cópia", async () => {
    env = await setupPipeline({ mock: { accountantEmail: "a@exemplo.test; b@exemplo.test" } });
    await env.enqueue();
    await env.run();
    expect(env.smtp.messages[0]!.to).toMatchObject({ text: "a@exemplo.test" });
    expect(env.smtp.messages[0]!.cc).toMatchObject({ text: "b@exemplo.test" });
  });

  it("MANUAL_ONLY: ignora o do sistema e usa o cadastrado", async () => {
    env = await setupPipeline({ mock: { accountantEmail: "contador-real@exemplo.test" } });
    await env.pool.query("update clients set recipient_source='MANUAL_ONLY'");
    const e = await env.enqueue();
    await env.run();
    expect(env.smtp.messages[0]!.to).toMatchObject({ text: "contab-x@exemplo.test" });
    expect((await env.one("select recipient_source from executions where id=$1", [e.id])).recipient_source).toBe("MANUAL");
  });

  it("tela do contador inacessível: cai no e-mail cadastrado e a coleta segue", async () => {
    env = await setupPipeline({ mock: { accountantEmail: null } });
    env.deps.timeouts = { loginMs: 8000, pageMs: 3000, downloadMs: 10_000 };
    const e = await env.enqueue();
    await env.run();
    expect((await env.one("select status, recipient_source from executions where id=$1", [e.id]))).toEqual({ status: "SUCCESS", recipient_source: "MANUAL" });
    expect(env.smtp.messages[0]!.to).toMatchObject({ text: "contab-x@exemplo.test" });
    expect((await env.one("select count(*)::int n from logs where event='ACCOUNTANT_READ_FAILED'")).n).toBe(1);
  });

  it("sem e-mail em lugar nenhum ⇒ EMAIL_RECIPIENT_MISSING, sem retentativa, arquivos preservados", async () => {
    env = await setupPipeline({ mock: { accountantEmail: null } });
    env.deps.timeouts = { loginMs: 8000, pageMs: 3000, downloadMs: 10_000 };
    await env.pool.query("update clients set accounting_email=null");
    const e = await env.enqueue();
    await env.run();
    expect(await env.one("select status, stage, error_code, attempt from executions where id=$1", [e.id])).toEqual({ status: "FAILED", stage: "EMAIL_ERROR", error_code: "EMAIL_RECIPIENT_MISSING", attempt: 1 });
    expect(env.smtp.messages).toHaveLength(0);
    expect((await env.one("select count(*)::int n from artifacts where status='READY' and deleted_at is null")).n).toBe(2);
  });

  it("'Envio Xml automático' ligado no cliente: aviso registrado para o painel", async () => {
    env = await setupPipeline({ mock: { autoSend: true } });
    const e = await env.enqueue();
    await env.run();
    const x = await env.one("select remote_auto_send, remote_notice from executions where id=$1", [e.id]);
    expect(x.remote_auto_send).toBe(true);
    expect(x.remote_notice).toMatch(/Envio Xml automático/);
  });
});

describe("retentativa (§21, §52, §70)", () => {
  it("erro, erro, sucesso: 3 tentativas, 1 e-mail, e o site NÃO é acessado de novo (reaproveita os arquivos)", async () => {
    env = await setupPipeline();
    env.smtp.failNext = 2;
    const e = await env.enqueue();
    await env.run();
    expect(await env.one("select status, stage, attempt from executions where id=$1", [e.id])).toEqual({ status: "SUCCESS", stage: "SENT", attempt: 3 });
    expect((await env.all("select status from job_attempts order by attempt")).map((r) => r.status)).toEqual(["FAILED", "FAILED", "SUCCESS"]);
    expect(env.smtp.messages).toHaveLength(1);
    expect(await env.one("select status, attempts from email_deliveries")).toEqual({ status: "SENT", attempts: 3 });
    expect(Object.values(env.site.clicks.typed)).toEqual([1]); // baixou UMA vez só (por tipo)
    expect(env.site.clicks.report).toBe(1);
    expect(env.site.searches).toHaveLength(2);
    expect((await env.all("select event from logs where event='RETRY_SCHEDULED'"))).toHaveLength(2);
  });

  it("esgota as tentativas ⇒ FAILED; arquivos NÃO são excluídos (§17); 'Tentar novamente' preserva o histórico e reaproveita os arquivos", async () => {
    env = await setupPipeline();
    env.smtp.failNext = 99;
    const first = await env.enqueue();
    await env.run();
    expect(await env.one("select status, stage, error_code, attempt, finished_at is not null as fin from executions where id=$1", [first.id]))
      .toEqual({ status: "FAILED", stage: "EMAIL_ERROR", error_code: "EMAIL_PROVIDER_ERROR", attempt: 3, fin: true });
    expect(env.smtp.messages).toHaveLength(0);
    const arts = await env.all("select * from artifacts");
    expect(arts).toHaveLength(2);
    expect(arts.every((a) => a.status === "READY" && a.deleted_at === null && a.storage_path)).toBe(true);
    expect(await env.one("select status from competencies")).toEqual({ status: "FAILED" });

    env.smtp.failNext = 0; // o operador clica em [TENTAR NOVAMENTE] depois que o e-mail voltou
    const second = await env.enqueue({ trigger: "retry", parentId: first.id, startStage: "READY_TO_SEND" });
    await env.run();
    expect(await env.one("select status, stage, sent_files, parent_execution_id from executions where id=$1", [second.id]))
      .toEqual({ status: "SUCCESS", stage: "SENT", sent_files: 5, parent_execution_id: first.id });
    expect((await env.one("select status from executions where id=$1", [first.id])).status).toBe("FAILED"); // histórico preservado
    expect(Object.values(env.site.clicks.typed)).toEqual([1]);
    expect(env.smtp.messages).toHaveLength(1);
    expect(env.smtp.messages[0]!.attachments.map((a) => a.filename).sort()).toEqual([PDF, ZIP]);
  });

  it("senha errada: ERRO_LOGIN, SEM retentativa (evita bloquear a conta), com screenshot", async () => {
    env = await setupPipeline({ mock: { pass: "outra-senha" } });
    const e = await env.enqueue();
    await env.run();
    expect(await env.one("select status, stage, error_code, attempt from executions where id=$1", [e.id])).toEqual({ status: "FAILED", stage: "LOGIN_ERROR", error_code: "LOGIN_INVALID_CREDENTIALS", attempt: 1 });
    expect((await env.one("select count(*)::int n from job_attempts")).n).toBe(1);
    const step = await env.one("select screenshot_path from execution_steps where step='LOGIN' and status='FAILED'");
    expect(existsSync(step.screenshot_path)).toBe(true);
    expect(env.smtp.messages).toHaveLength(0);
    expect((await env.one("select count(*)::int n from logs where message ilike '%S3nha%' or meta::text ilike '%S3nha%'")).n).toBe(0);
  });

  it("ZIP de outra empresa (CNPJ no nome ≠ cadastrado) ⇒ COMPANY_MISMATCH, nada é guardado nem enviado", async () => {
    env = await setupPipeline({ mock: { cnpj: "12345678000195" } });
    const e = await env.enqueue();
    await env.run();
    expect(await env.one("select status, stage, error_code, attempt from executions where id=$1", [e.id])).toEqual({ status: "FAILED", stage: "LOGIN_ERROR", error_code: "COMPANY_MISMATCH", attempt: 1 });
    expect((await env.one("select count(*)::int n from artifacts")).n).toBe(0);
    expect(env.smtp.messages).toHaveLength(0);
  });

  it("Ambiente: Homologação ⇒ não coleta nem envia, sem retentativa", async () => {
    env = await setupPipeline({ mock: { environment: "Homologação" } });
    const e = await env.enqueue();
    await env.run();
    expect(await env.one("select status, error_code, attempt from executions where id=$1", [e.id])).toEqual({ status: "FAILED", error_code: "ENVIRONMENT_HOMOLOGATION", attempt: 1 });
    expect(env.site.searches).toHaveLength(0);
  });

  it("destinatário recusado ⇒ EMAIL_INVALID_RECIPIENT, sem retentativa; arquivos preservados", async () => {
    env = await setupPipeline();
    env.smtp.rejectRcpt = true;
    const e = await env.enqueue();
    await env.run();
    expect(await env.one("select status, stage, error_code, attempt from executions where id=$1", [e.id])).toEqual({ status: "FAILED", stage: "EMAIL_ERROR", error_code: "EMAIL_INVALID_RECIPIENT", attempt: 1 });
    expect((await env.one("select count(*)::int n from artifacts where deleted_at is null and status='READY'")).n).toBe(2);
  });

  it("site sem download ⇒ DOWNLOAD_TIMEOUT retentável; sem e-mail", async () => {
    env = await setupPipeline({ mock: { download: "none" } });
    env.deps.timeouts = { loginMs: 8000, pageMs: 8000, downloadMs: 1500 };
    await env.pool.query("update client_settings set max_attempts=2");
    const e = await env.enqueue();
    await env.run();
    expect(await env.one("select status, stage, error_code, attempt from executions where id=$1", [e.id])).toEqual({ status: "FAILED", stage: "DOWNLOAD_ERROR", error_code: "DOWNLOAD_TIMEOUT", attempt: 2 });
    expect(env.smtp.messages).toHaveLength(0);
  });
});

describe("duplicidade (§15, §68, §89)", () => {
  it("nova execução da mesma competência: XMLs DUPLICADOS, nenhum e-mail novo; reenvio só com autorização explícita", async () => {
    env = await setupPipeline();
    await env.enqueue();
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);

    const again = await env.enqueue();
    await env.run();
    expect(await env.one("select status, sent_files, downloaded_files from executions where id=$1", [again.id])).toEqual({ status: "SUCCESS", sent_files: 0, downloaded_files: 5 });
    expect((await env.one("select count(*)::int n from xml_files where status='DUPLICATE'")).n).toBe(5);
    expect((await env.one("select count(*)::int n from artifacts")).n).toBe(2); // não guardou de novo
    expect(env.smtp.messages).toHaveLength(1); // NÃO reenviou

    // arquivos guardados com o padrão de nome antigo: no reenvio saem com o nome atual
    await env.pool.query(`update artifacts set display_name = 'Cliente X - 11-2026 - Antigo.' || (case when kind='ZIP' then 'zip' else 'pdf' end)`);
    const forced = await env.enqueue({ forceResend: true });
    await env.run();
    expect((await env.one("select sent_files from executions where id=$1", [forced.id])).sent_files).toBe(5);
    expect(env.smtp.messages).toHaveLength(2); // reenvio autorizado
    expect(env.smtp.messages[1]!.attachments.map((a) => a.filename).sort()).toEqual([PDF, ZIP]);
    expect((await env.one("select count(*)::int n from email_deliveries where status='SENT'")).n).toBe(2);
    expect((await env.one("select count(*)::int n from artifacts")).n).toBe(2); // reaproveitou os mesmos arquivos
  });

  it("duas requisições simultâneas para o mesmo cliente+competência: 1 execução, 1 e-mail", async () => {
    env = await setupPipeline();
    const r = await Promise.allSettled([env.enqueue(), env.enqueue(), env.enqueue()]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(r.filter((x) => x.status === "rejected").every((x) => (x as PromiseRejectedResult).reason.name === "DuplicateActiveExecutionError")).toBe(true);
    await env.run();
    expect(env.smtp.messages).toHaveLength(1);
  });

  it("o mesmo job processado por 2 workers ao mesmo tempo não duplica e-mail", async () => {
    env = await setupPipeline();
    await env.enqueue();
    const [a, b] = await Promise.all([env.run(), env.run()]);
    expect(a.processed + b.processed).toBe(1);
    expect(env.smtp.messages).toHaveLength(1);
  });
});

describe("anexos grandes (§19)", () => {
  it("ZIP maior que o limite do e-mail é refeito em partes ('(parte 1 de N)'), sem perder nem repetir XML", async () => {
    env = await setupPipeline({ mock: { padding: 150_000 } });
    await env.pool.query("update client_settings set max_email_bytes=400000");
    const e = await env.enqueue();
    await env.run();

    const zips = await env.all("select display_name, part_number, part_total, xml_count from artifacts where kind='ZIP' order by part_number");
    expect(zips.length).toBeGreaterThan(1);
    const n = zips.length;
    expect(zips.map((z) => z.display_name)).toEqual(zips.map((_, i) => `XML- NFe - Novembro - 2026 - CLIENTE X - Autorizadas (parte ${i + 1} de ${n}).zip`));
    expect(zips.every((z) => z.part_total === n)).toBe(true);
    expect(zips.reduce((s, z) => s + z.xml_count, 0)).toBe(5);

    expect(env.smtp.messages.length).toBeGreaterThan(1);
    const total = env.smtp.messages.length;
    for (const m of env.smtp.messages) expect(m.subject).toMatch(new RegExp(`\\(\\d+/${total}\\)$`));
    const atts = env.smtp.messages.flatMap((m) => m.attachments);
    const xmlNames = atts.filter((a) => a.filename?.endsWith(".zip")).flatMap(xmlsIn);
    expect(xmlNames).toHaveLength(5);
    expect(new Set(xmlNames).size).toBe(5); // nenhum perdido, nenhum repetido
    expect(atts.filter((a) => a.filename === PDF)).toHaveLength(1); // PDF vai uma única vez
    const d = await env.all("select status, execution_id from email_deliveries");
    expect(d).toHaveLength(total);
    expect(d.every((x) => x.status === "SENT" && x.execution_id === e.id)).toBe(true);
    expect((await env.one("select sent_files from executions")).sent_files).toBe(5);
    expect((await env.one("select count(*)::int n from xml_files where status='SENT'")).n).toBe(5);
  });
});

describe("cleanup / retenção (§16, §17, §71)", () => {
  it("só exclui após enviar + prazo; mantém o histórico; idempotente", async () => {
    env = await setupPipeline();
    const e = await env.enqueue();
    await env.run();
    const t0 = new Date();
    const paths = (await env.all("select storage_path from artifacts")).map((r) => r.storage_path as string);

    expect(await runCleanup(env.pool, env.storage, new Date(t0.getTime() + 3 * DAY))).toMatchObject({ deleted: 0 }); // dentro de 7 dias
    for (const p of paths) expect(await env.storage.exists(p)).toBe(true);

    expect(await runCleanup(env.pool, env.storage, new Date(t0.getTime() + 8 * DAY))).toMatchObject({ deleted: 2, failed: 0 });
    for (const p of paths) expect(await env.storage.exists(p)).toBe(false);
    expect(await runCleanup(env.pool, env.storage, new Date(t0.getTime() + 9 * DAY))).toMatchObject({ deleted: 0 }); // idempotente

    // histórico continua: arquivos (metadados), XMLs, envio, execução
    const arts = await env.all("select status, deleted_at, storage_path, file_hash, display_name from artifacts");
    expect(arts).toHaveLength(2);
    expect(arts.every((a) => a.status === "SENT" && a.deleted_at && a.storage_path === null && a.file_hash.length === 64 && (a.display_name.includes("CLIENTE X") || a.display_name.startsWith("Relatório")))).toBe(true);
    expect((await env.one("select count(*)::int n from xml_files where status='SENT'")).n).toBe(5);
    expect((await env.one("select count(*)::int n from email_deliveries where status='SENT'")).n).toBe(1);
    expect(await env.one("select status, stage, sent_files from executions where id=$1", [e.id])).toEqual({ status: "SUCCESS", stage: "DELETED", sent_files: 5 });
  });

  it("execução com erro: NÃO exclui aos 7 dias; só no prazo específico de erros (30 dias)", async () => {
    env = await setupPipeline();
    env.smtp.failNext = 99;
    await env.enqueue();
    await env.run();
    const t0 = new Date();
    expect(await runCleanup(env.pool, env.storage, new Date(t0.getTime() + 8 * DAY))).toMatchObject({ deleted: 0 });
    expect(await runCleanup(env.pool, env.storage, new Date(t0.getTime() + 31 * DAY))).toMatchObject({ deleted: 2 });
  });
});

describe("cancelamento (§37)", () => {
  it("execução PENDING cancelada não é executada", async () => {
    env = await setupPipeline();
    const e = await env.enqueue();
    expect(await cancelExecution(env.pool, e.id)).toBe("CANCELLED");
    expect((await env.run()).processed).toBe(0);
    expect((await env.one("select status from executions where id=$1", [e.id])).status).toBe("CANCELLED");
    expect(env.site.searches).toHaveLength(0);
  });
});
