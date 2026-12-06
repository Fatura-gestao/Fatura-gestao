import { createHash } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Pool } from "pg";
import { collectXmls, type CollectOutput } from "@/automation/collect";
import type { CollectedFile, DocState, FileInfo, StepEvent, Timeouts } from "@/automation/types";
import type { XmlKind as KindName } from "@/automation/download/download";
import { loadClientRuntime, type ClientRuntime } from "@/lib/clients/repo";
import type { KeyRing } from "@/lib/crypto/secrets";
import { AutomationError, classifyError } from "@/lib/domain/errors";
import { artifactFileName, salesReportFileName } from "@/lib/domain/naming";
import { parseRecipients, resolveRecipient } from "@/lib/domain/recipient";
import { RESUME_STAGE, deriveStatus, errorStageFor, isErrorStage, type Stage } from "@/lib/domain/state-machine";
import { splitIntoParts } from "@/lib/email/chunking";
import { renderHtml, renderTemplate, stripBold, subjectWithPart } from "@/lib/email/template";
import type { EmailProvider } from "@/lib/email/types";
import { makeLogger, type Logger } from "@/lib/logger/db-logger";
import { notifyAdmins, panelLink } from "@/lib/notify/alert";
import { todayInTimezone } from "@/lib/dates/calendar";
import { DEFAULT_BACKOFF, computeBackoffMs, shouldRetry, type BackoffConfig } from "@/lib/queue/backoff";
import { finishJob, heartbeat, retryJob, type JobRow } from "@/lib/queue/jobs";
import { login } from "@/automation/login/login";
import { readAccountantInfo } from "@/automation/navigation/accountant-page";
import { withIsolatedPage } from "@/automation/browser/context";
import { DEFAULT_TIMEOUTS } from "@/automation/types";
import { redact } from "@/lib/logger/redact";
import { sha256File } from "@/lib/hash/sha256";
import { buildStoragePath } from "@/lib/storage/paths";
import { repackIntoParts } from "./repack";
import type { StorageProvider } from "@/lib/storage/types";

export type PipelineDeps = {
  pool: Pool;
  storage: StorageProvider;
  email: EmailProvider;
  ring: KeyRing;
  workerId: string;
  emailFrom: string;
  workDir: string; // temporários (downloads, arquivos para anexar) — apagados ao fim
  errorsDir: string; // screenshots de erro
  headless?: boolean;
  timeouts?: Partial<Timeouts>;
  leaseSeconds?: number;
  backoff?: BackoffConfig;
  collect?: typeof collectXmls; // injetável em testes
  /** Gera o "Relatório de vendas" do mês na coleta. Padrão true. */
  salesReport?: boolean;
};

class JobCancelled extends Error { constructor() { super("Execução cancelada"); this.name = "JobCancelled"; } }
class LeaseLost extends Error { constructor() { super("Lease perdido: outro worker assumiu o job"); this.name = "LeaseLost"; } }

const STAGE_OF_STEP = (step: string): Stage | null =>
  step === "LOGIN" ? "LOGIN" : step.startsWith("XML_PAGE") ? "XML_PAGE" : step.startsWith("SEARCH_") || step.startsWith("DOWNLOAD_") ? "COLLECTING" : null;

/**
 * Executa UM job de coleta+envio. Idempotente por etapa:
 *  - retoma da última etapa válida (falha de e-mail NÃO reabre o navegador nem rebaixa — §52/§53)
 *  - XML já enviado (hash) nunca é reenviado (§15); e-mail já SENT nunca é reenviado (§89)
 *  - erro ⇒ retentativa com backoff até max_attempts; depois FAILED/PARTIAL (§21)
 */
export async function processJob(deps: PipelineDeps, job: JobRow): Promise<void> {
  const { pool } = deps;
  if (job.type === "TEST_ACCESS" && job.client_id) return processTestAccess(deps, job);
  if (job.type === "SEND_EMAIL" && job.client_id) return processSendJob(deps, job);
  if (job.type !== "COLLECT" || !job.execution_id) {
    await finishJob(pool, job, deps.workerId, "FAILED", { code: "UNKNOWN", stage: "PROCESSING_ERROR", message: `Tipo de job não suportado: ${job.type}` });
    return;
  }
  const exec = (await pool.query("select * from executions where id=$1", [job.execution_id])).rows[0];
  const client = await loadClientRuntime(pool, exec.client_id, deps.ring);
  const log = makeLogger(pool, { clientId: client.id, executionId: exec.id, executionCode: exec.code, jobId: job.id, secrets: [client.password] });

  const lease = deps.leaseSeconds ?? 300;
  let lost = false;
  const hb = setInterval(() => { heartbeat(pool, job.id, deps.workerId, lease).then((ok) => { if (!ok) lost = true; }, () => {}); }, (lease * 1000) / 3);
  hb.unref();
  /** Ponto seguro: aborta se perdeu o lease ou se pediram cancelamento. */
  const checkpoint = async () => {
    if (lost) throw new LeaseLost();
    const { rows } = await pool.query("select cancel_requested from jobs where id=$1", [job.id]);
    if (rows[0]?.cancel_requested) throw new JobCancelled();
  };

  const patch = async (fields: Record<string, unknown>) => {
    const keys = Object.keys(fields);
    await pool.query(`update executions set ${keys.map((k, i) => `${k}=$${i + 2}`).join(", ")} where id=$1`, [exec.id, ...keys.map((k) => fields[k])]);
  };
  let stage: Stage = exec.stage;
  const setStage = async (s: Stage) => { stage = s; await patch({ stage: s, status: "RUNNING" }); };

  const workDir = join(deps.workDir, exec.code);
  try {
    await patch({ status: "RUNNING", attempt: job.attempts, started_at: exec.started_at ?? new Date(), error_code: null, error_stage: null, error_message: null, finished_at: null });
    await log.info("EXECUTION_STARTED", `tentativa ${job.attempts}/${job.max_attempts}`, stage);
    await checkpoint();

    // ── retomada: de onde continuar?
    const resume: Stage = isErrorStage(stage) ? RESUME_STAGE[stage] : stage;
    const needsBrowser = ["PENDING", "LOGIN", "XML_PAGE", "COLLECTING", "DOWNLOADED"].includes(resume);
    let foundTotal: number | null = null;

    if (needsBrowser) {
      const collected = await runCollection(deps, client, exec, log, setStage, job.attempts, workDir);
      foundTotal = collected.totalFound;
      for (const n of collected.notices) await log.warn("REMOTE_NOTICE", n, "XML_PAGE");
      await patch({ remote_notice: collected.notices.join(" | ") || null, archive_cnpj: collected.archiveCnpj, remote_auto_send: collected.accountant.autoSend });
      if (collected.accountant.emails.length) {
        // só o e-mail é guardado (LGPD); fica no cliente para o painel mostrar "de onde vem o e-mail correto"
        client.remoteAccountantEmail = collected.accountant.emails.join("; ");
        await pool.query("update clients set remote_accountant_email=$2, remote_accountant_checked_at=now() where id=$1", [client.id, client.remoteAccountantEmail]);
      } else if (collected.accountant.error) {
        await log.warn("ACCOUNTANT_READ_FAILED", `não foi possível ler "Dados do contador": ${collected.accountant.error}`, "XML_PAGE");
      }
      await checkpoint();
      await setStage("DOWNLOADED");
      await setStage("PROCESSING");
      await registerArtifacts(deps, client, exec, collected, log, workDir);
      await patch({ remote_environment: collected.environment, remote_company: collected.company, expected_files: collected.totalFound, total_files: collected.totalFound, downloaded_files: collected.files.filter((f) => f.kind === "XML").length });
      await checkpoint();
    }
    await setStage("READY_TO_SEND");
    await checkpoint();
    // Modo MANUAL (padrão): os arquivos ficam guardados no painel esperando o comando de envio.
    // Exceção: retomada explícita de falha de e-mail (resume === READY_TO_SEND) — quem pediu "tentar de novo" quer o envio.
    if (client.settings.sendMode === "MANUAL" && resume !== "READY_TO_SEND") {
      const ready = Number((await pool.query(
        `select count(*) n from artifacts where client_id=$1 and competency_year=$2 and competency_month=$3 and kind='ZIP' and status='READY' and deleted_at is null and storage_path is not null`,
        [client.id, exec.competency_year, exec.competency_month])).rows[0].n);
      const compStatus = ready > 0 ? "COLLECTED" : foundTotal === 0 ? (client.settings.notifyWhenEmpty ? "COLLECTED" : "EMPTY") : "SENT";
      // compStatus "SENT" = tudo o que foi coletado já havia sido enviado antes (duplicado): não há o que aguardar.
      await pool.query(`update executions set status='SUCCESS', stage=$2, finished_at=now() where id=$1`, [exec.id, compStatus === "SENT" ? "SENT" : "READY_TO_SEND"]);
      await pool.query(`update competencies set status=$2, completed_at=now() where id=$1`, [exec.competency_id, compStatus]);
      await finishJob(pool, job, deps.workerId, "SUCCESS");
      await log.info("COLLECTION_FINISHED", compStatus === "COLLECTED" ? `arquivos guardados no painel, aguardando o comando de envio (${ready} ZIP)` : compStatus === "EMPTY" ? "mês sem XML: nada a enviar" : "todos os XMLs já haviam sido enviados antes", "READY_TO_SEND");
      return;
    }
    await setStage("SENDING");
    await sendPending(deps, client, exec, log, checkpoint, workDir, foundTotal);

    // ── conclusão
    await pool.query(`update executions set status='SUCCESS', stage='SENT', finished_at=now() where id=$1`, [exec.id]);
    await pool.query(`update competencies set status='SENT', completed_at=now() where id=$1`, [exec.competency_id]);
    await finishJob(pool, job, deps.workerId, "SUCCESS");
    await log.info("EXECUTION_FINISHED", "concluída", "SENT");
  } catch (raw) {
    if (raw instanceof LeaseLost) { await log.warn("LEASE_LOST", raw.message, stage); return; } // não mexe em nada: outro worker é o dono
    if (raw instanceof JobCancelled) {
      await pool.query(`update executions set status='CANCELLED', finished_at=now() where id=$1`, [exec.id]);
      await finishJob(pool, job, deps.workerId, "CANCELLED");
      await log.warn("EXECUTION_CANCELLED", "cancelada pelo usuário", stage);
      return;
    }
    await handleFailure(deps, client, exec, job, log, raw, stage);
  } finally {
    clearInterval(hb);
    await rm(workDir, { recursive: true, force: true }).catch(() => {}); // sem arquivos temporários sobrando (§74)
  }
}

// ─────────────────────────── coleta (navegador) ───────────────────────────
async function runCollection(
  deps: PipelineDeps, client: ClientRuntime, exec: any, log: Logger,
  setStage: (s: Stage) => Promise<void>, attempt: number, workDir: string,
): Promise<CollectOutput> {
  await mkdir(workDir, { recursive: true });
  const collect = deps.collect ?? collectXmls;
  const onStep = async (e: StepEvent) => {
    const st = STAGE_OF_STEP(e.step);
    if (st && e.status === "STARTED" && st !== (await currentStage(deps.pool, exec.id))) await setStage(st);
    await recordStep(deps.pool, exec.id, attempt, e);
    await (e.status === "FAILED" ? log.error : log.info)(`STEP_${e.status}`, `${e.step}${e.message ? ": " + e.message : ""}`, st ?? undefined, e.meta);
  };
  return collect({
    baseUrl: client.systemUrl, username: client.username, password: client.password,
    period: { start: toDate(exec.period_start), end: toDate(exec.period_end) },
    states: client.settings.statesToCollect, downloadsDir: deps.workDir /* o coletor acrescenta /<execução>/<estado> */, errorsDir: deps.errorsDir,
    clientId: client.id, executionCode: exec.code, expectedCnpj: client.cnpj, allowHomologation: client.settings.allowHomologation, includeReport: true, includeSalesReport: deps.salesReport !== false,
    headless: deps.headless, timeouts: deps.timeouts, onStep,
  });
}

const toDate = (d: Date | string) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : String(d).slice(0, 10));
const currentStage = async (pool: Pool, id: string) => (await pool.query("select stage from executions where id=$1", [id])).rows[0]?.stage as string;

async function recordStep(pool: Pool, executionId: string, attempt: number, e: StepEvent) {
  if (e.status === "STARTED") {
    await pool.query("insert into execution_steps (execution_id, step, status, attempt, started_at) values ($1,$2,'STARTED',$3,now())", [executionId, e.step, attempt]);
    return;
  }
  const r = await pool.query(
    `update execution_steps set status=$3, finished_at=now(), message=$4, screenshot_path=$5
      where id = (select id from execution_steps where execution_id=$1 and step=$2 and status='STARTED' order by created_at desc limit 1)`,
    [executionId, e.step, e.status, e.message ?? null, e.screenshotPath ?? null]);
  if (r.rowCount === 0) {
    await pool.query("insert into execution_steps (execution_id, step, status, attempt, started_at, finished_at, message, screenshot_path) values ($1,$2,$3,$4,now(),now(),$5,$6)",
      [executionId, e.step, e.status, attempt, e.message ?? null, e.screenshotPath ?? null]);
  }
}

// ─────────────────────────── registro: ledger de XMLs + artefatos (ZIP/PDF) ───────────────────────────
const EMAIL_B64 = 1.37; // anexo codificado em base64 ocupa ~1,37× no e-mail

async function registerArtifacts(deps: PipelineDeps, client: ClientRuntime, exec: any, collected: CollectOutput, log: Logger, workDir: string) {
  const { pool, storage } = deps;
  const budget = client.settings.maxEmailBytes - 64 * 1024;
  const zipMax = Math.floor(budget / EMAIL_B64); // maior ZIP que ainda cabe sozinho num e-mail
  let nNew = 0, nReuse = 0, nDup = 0;

  for (const r of collected.results) {
    if (r.found === 0 || !r.archive) continue;
    // Cada tipo (NFCe, NFe, Compra fiscal) é um ZIP próprio; coleta antiga (sem botões por tipo) = um ZIP só, sem tipo no nome.
    const units: Array<{ kind?: KindName; archive: FileInfo; files: CollectedFile[] }> = r.byKind?.length
      ? r.byKind.map((k) => ({ kind: k.kind, archive: k.archive, files: k.files }))
      : [{ archive: r.archive, files: r.files }];
    let reportDue = false;
    let reused = false;
    for (const u of units) {
      const signature = createHash("sha256").update(u.files.map((f) => f.hash).sort().join(",")).digest("hex");
      const where = [client.id, exec.competency_year, exec.competency_month, r.state, signature] as const;
      const live = (await pool.query(
        `select * from artifacts where client_id=$1 and competency_year=$2 and competency_month=$3 and document_state=$4 and content_signature=$5 and status in ('READY','SENT')`, [...where])).rows;
      const wasSent = live.some((a) => a.status === "SENT");

      if (wasSent && !exec.force_resend) {
        // mesmo conteúdo já enviado: registra como DUPLICATE e NÃO reenvia (§15)
        await insertLedger(pool, exec, client, r.state, u.files, "DUPLICATE");
        nDup += u.files.length;
        continue;
      }
      if (live.some((a) => a.deleted_at === null && a.storage_path)) {
        // arquivos ainda guardados: reaproveita (retentativa ou reenvio autorizado) sem baixar/subir de novo
        if (wasSent) await pool.query(`update artifacts set status='READY', sent_at=null where client_id=$1 and competency_year=$2 and competency_month=$3 and document_state=$4 and content_signature=$5 and status='SENT' and deleted_at is null`, [...where]);
        // nomes seguem o padrão atual mesmo em arquivo antigo (o nome é só o que aparece no e-mail; o caminho no storage não muda)
        for (const a of live.filter((x) => x.deleted_at === null && x.kind === "ZIP")) {
          const display = artifactFileName({ company: client.name, year: exec.competency_year, month: exec.competency_month, state: r.state, ext: "zip", part: { n: a.part_number, total: a.part_total }, kinds: u.kind ? [u.kind] : undefined });
          if (display !== a.display_name) await pool.query(`update artifacts set display_name=$2 where id=$1`, [a.id, display]);
        }
        nReuse += u.files.length;
        reused = true;
        continue;
      }
      reportDue = true;

      await insertLedger(pool, exec, client, r.state, u.files, "DOWNLOADED");
      const name = (ext: "zip" | "pdf", part?: { n: number; total: number }) =>
        artifactFileName({ company: client.name, year: exec.competency_year, month: exec.competency_month, state: r.state, ext, part, kinds: u.kind ? [u.kind] : undefined });
      const upload = async (file: FileInfo, display: string, kind: "ZIP" | "REPORT_PDF", part: { n: number; total: number }, xmlHashes: string[]) => {
        const storagePath = buildStoragePath({ clientId: client.id, year: exec.competency_year, month: exec.competency_month, executionCode: exec.code, filename: display });
        try {
          await storage.put(storagePath, file.path, kind === "ZIP" ? "application/zip" : "application/pdf");
        } catch (e) {
          throw new AutomationError("STORAGE_UNAVAILABLE", `Falha ao guardar ${display}: ${(e as Error).message.split("\n")[0]}`, { cause: e });
        }
        try {
          const ins = await pool.query(
            `insert into artifacts (execution_id, client_id, competency_year, competency_month, document_state, kind, display_name, part_number, part_total,
                                    xml_count, storage_path, file_size, file_hash, content_signature)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
            [exec.id, client.id, exec.competency_year, exec.competency_month, r.state, kind, display, part.n, part.total, xmlHashes.length, storagePath, file.size, file.hash, signature]);
          if (xmlHashes.length) await pool.query("update xml_files set artifact_id=$1 where execution_id=$2 and document_state=$3 and file_hash = any($4::text[]) and artifact_id is null", [ins.rows[0].id, exec.id, r.state, xmlHashes]);
          nNew++;
        } catch (e) {
          if ((e as { code?: string }).code !== "23505") throw e; // corrida: outro processo já registrou o mesmo conteúdo
        }
      };

      if (u.archive.size <= zipMax) {
        await upload(u.archive, name("zip"), "ZIP", { n: 1, total: 1 }, u.files.map((f) => f.hash));
      } else {
        // ZIP maior que o limite de e-mail: refaz em partes ("... (parte 1 de N).zip"), cada XML intacto
        const parts = await repackIntoParts(u.files, { maxBytes: zipMax, outDir: join(workDir, r.state, u.kind ?? "todos"), prefix: "parte" });
        for (const [i, part] of parts.entries()) {
          const info: FileInfo = { path: part.path, filename: `parte-${i + 1}.zip`, size: part.size, hash: await sha256File(part.path) };
          await upload(info, name("zip", { n: i + 1, total: parts.length }), "ZIP", { n: i + 1, total: parts.length }, part.hashes);
        }
      }
    }
    // PDF do relatório (compras e vendas): uma vez por estado, junto de quando há algum ZIP novo.
    if (r.report && (reportDue || reused)) {
      // já existe um PDF deste estado guardado (reenvio/retentativa)? então só volta para a fila, sem subir de novo
      const had = (await pool.query(
        `select id, status from artifacts where client_id=$1 and competency_year=$2 and competency_month=$3 and document_state=$4 and kind='REPORT_PDF'
           and content_signature not like 'sales-report%' and status in ('READY','SENT') and deleted_at is null and storage_path is not null`,
        [client.id, exec.competency_year, exec.competency_month, r.state])).rows;
      if (had.length && !reportDue) {
        if (exec.force_resend) await pool.query(`update artifacts set status='READY', sent_at=null where id = any($1::uuid[]) and status='SENT'`, [had.map((a) => a.id)]);
        const display = artifactFileName({ company: client.name, year: exec.competency_year, month: exec.competency_month, state: r.state, ext: "pdf" });
        await pool.query(`update artifacts set display_name=$2 where id = any($1::uuid[]) and display_name <> $2`, [had.map((a) => a.id), display]);
      } else if (!had.length || reportDue) {
      const display = artifactFileName({ company: client.name, year: exec.competency_year, month: exec.competency_month, state: r.state, ext: "pdf" });
      const reportHash = await sha256File(r.report.path);
      const storagePath = buildStoragePath({ clientId: client.id, year: exec.competency_year, month: exec.competency_month, executionCode: exec.code, filename: display });
      try { await storage.put(storagePath, r.report.path, "application/pdf"); } catch (e) {
        throw new AutomationError("STORAGE_UNAVAILABLE", `Falha ao guardar ${display}: ${(e as Error).message.split("\n")[0]}`, { cause: e });
      }
      const sig = createHash("sha256").update(r.files.map((f) => f.hash).sort().join(",")).digest("hex");
      try {
        await pool.query(
          `insert into artifacts (execution_id, client_id, competency_year, competency_month, document_state, kind, display_name, part_number, part_total,
                                  xml_count, storage_path, file_size, file_hash, content_signature)
           values ($1,$2,$3,$4,$5,'REPORT_PDF',$6,1,1,0,$7,$8,$9,$10)`,
          [exec.id, client.id, exec.competency_year, exec.competency_month, r.state, display, storagePath, r.report.size, reportHash, sig]);
        nNew++;
      } catch (e) { if ((e as { code?: string }).code !== "23505") throw e; }
      }
    }
  }
  // Relatório de vendas do mês: vai junto sempre que houver XML a entregar (novo ou reaproveitado). Um por competência.
  if (collected.salesReport && nNew + nReuse > 0) {
    const SIG = "sales-report-excel"; // o PDF antigo ("sales-report") era a tela errada: não reaproveitar
    const comp = [client.id, exec.competency_year, exec.competency_month] as const;
    const live = (await pool.query(
      `select id, status from artifacts where client_id=$1 and competency_year=$2 and competency_month=$3 and kind='REPORT_PDF' and content_signature=$4
          and status in ('READY','SENT') and deleted_at is null and storage_path is not null`, [...comp, SIG])).rows;
    if (live.length > 0) {
      await pool.query(`update artifacts set status='READY', sent_at=null where id = any($1::uuid[]) and status='SENT'`, [live.map((a) => a.id)]);
    } else {
      const ext = collected.salesReport.filename.split(".").pop()?.toLowerCase() ?? "xlsx";
      const display = salesReportFileName({ company: client.name, year: exec.competency_year, month: exec.competency_month, ext });
      const storagePath = buildStoragePath({ clientId: client.id, year: exec.competency_year, month: exec.competency_month, executionCode: exec.code, filename: display });
      try { await storage.put(storagePath, collected.salesReport.path, MIME[ext] ?? "application/octet-stream"); } catch (e) {
        throw new AutomationError("STORAGE_UNAVAILABLE", `Falha ao guardar ${display}: ${(e as Error).message.split("\n")[0]}`, { cause: e });
      }
      try {
        await pool.query(
          `insert into artifacts (execution_id, client_id, competency_year, competency_month, document_state, kind, display_name, part_number, part_total,
                                  xml_count, storage_path, file_size, file_hash, content_signature)
           values ($1,$2,$3,$4,'APROVADO','REPORT_PDF',$5,1,1,0,$6,$7,$8,$9)`,
          [exec.id, ...comp, display, storagePath, collected.salesReport.size, collected.salesReport.hash, SIG]);
        nNew++;
      } catch (e) { if ((e as { code?: string }).code !== "23505") throw e; }
    }
  }
  await log.info("FILES_REGISTERED", `${nNew} arquivo(s) novo(s), ${nReuse} XML(s) reaproveitado(s), ${nDup} XML(s) duplicado(s)`, "PROCESSING", { nNew, nReuse, nDup });
}

/** Livro-razão por XML (hash/chave/estado) — sem arquivo físico; serve a dedupe, contagem e histórico. */
async function insertLedger(pool: Pool, exec: any, client: ClientRuntime, state: DocState, files: CollectedFile[], status: "DOWNLOADED" | "DUPLICATE") {
  if (files.length === 0) return;
  await pool.query(
    `insert into xml_files (execution_id, client_id, competency_month, competency_year, original_filename, content_type, file_hash, file_size, status, file_kind, document_state, access_key)
     select $1,$2,$3,$4, x.fn, 'application/xml', x.h, x.sz, $5, 'XML', $6, x.k
       from unnest($7::text[], $8::text[], $9::bigint[], $10::text[]) as x(fn, h, sz, k)
     on conflict do nothing`,
    [exec.id, client.id, exec.competency_month, exec.competency_year, status, state,
      files.map((f) => f.filename), files.map((f) => f.hash), files.map((f) => f.size), files.map((f) => f.accessKey)]);
}

// ─────────────────────────── envio de e-mail ───────────────────────────
async function sendPending(deps: PipelineDeps, client: ClientRuntime, exec: any, log: Logger, checkpoint: () => Promise<void>, workDir: string, foundTotal: number | null, overrideTo?: string | null) {
  const { pool, storage } = deps;
  const s = client.settings;
  const rows = (await pool.query(
    `select * from artifacts where client_id=$1 and competency_year=$2 and competency_month=$3
        and status='READY' and deleted_at is null and storage_path is not null and (kind in ('ZIP','EXTRA') or $4::boolean)
      order by document_state nulls last, kind, part_number, created_at`,
    [client.id, exec.competency_year, exec.competency_month, s.attachReportPdf])).rows;
  const zipRows = rows.filter((r: any) => r.kind === "ZIP" || r.kind === "EXTRA"); // há o que enviar: coleta (ZIP) e/ou anexos extras (ex.: SPED)

  const vars = (qty: number, part?: string) => ({ cliente: client.name, cnpj: client.cnpj, competencia: { year: exec.competency_year, month: exec.competency_month }, quantidade: qty, parte: part });
  if (zipRows.length === 0 && !(foundTotal === 0 && s.notifyWhenEmpty)) {
    await log.info("NOTHING_TO_SEND", foundTotal === 0 ? "Nenhum arquivo no período" : "Todos os arquivos já haviam sido enviados (duplicados)", "SENDING");
    return;
  }
  // Quem recebe: o e-mail lido em "Dados do contador" (padrão) ou o cadastrado no painel. Sem nenhum ⇒ erro claro (não retenta).
  // Destinatários informados no painel ("Outro e-mail…"): o 1º vai em Para, os demais em cópia. Substituem TODOS os da configuração
  // (inclusive os adicionais do cadastro) — assim um teste para o seu e-mail nunca vaza para o contador real.
  const override = overrideTo ? parseRecipients(overrideTo) : [];
  const rec = override.length > 0
    ? { to: override[0]!, cc: override.slice(1), source: "MANUAL" as const, differsFromRegistered: false }
    : resolveRecipient({ policy: client.recipientSource, remote: client.remoteAccountantEmail, registered: client.accountingEmail, extraCc: client.extraEmails });
  if (override.length > 0) await log.info("RECIPIENT_OVERRIDE", `envio com destinatário(s) informado(s) no painel: ${override.join(", ")}`, "SENDING");
  const recipients = { to: rec.to, cc: rec.cc };
  await pool.query("update executions set recipient_email=$2, recipient_source=$3 where id=$1", [exec.id, rec.to, rec.source]);
  if (rec.differsFromRegistered) await log.warn("RECIPIENT_DIFFERS", `e-mail do sistema do cliente (${rec.to}) é diferente do cadastrado no painel (${client.accountingEmail}); usando o do sistema`, "SENDING");

  if (zipRows.length === 0) {
    // nada a enviar: (a) mês sem XML  ou  (b) tudo já enviado antes (duplicados)
    if (foundTotal === 0 && s.notifyWhenEmpty) {
      await deliver(deps, client, exec, log, { key: `${exec.code}:empty`, files: [], partLabel: "1/1", totalParts: 1, localFiles: [], recipients, vars });
    } else {
      await log.info("NOTHING_TO_SEND", foundTotal === 0 ? "Nenhum arquivo no período" : "Todos os arquivos já haviam sido enviados (duplicados)", "SENDING");
    }
    return;
  }

  await mkdir(join(workDir, "send"), { recursive: true });
  const local = new Map<string, string>();
  for (const r of rows) {
    const p = join(workDir, "send", `${r.id}.bin`);
    try { await storage.getToFile(r.storage_path, p); } catch (e) {
      throw new AutomationError("STORAGE_UNAVAILABLE", `Falha ao ler ${r.display_name} do storage: ${(e as Error).message.split("\n")[0]}`, { cause: e });
    }
    local.set(r.id, p);
  }

  const { parts, oversize } = splitIntoParts(rows.map((r: any) => ({ id: r.id as string, size: Number(r.file_size), row: r })), { maxBytes: s.maxEmailBytes });
  if (oversize.length) throw new AutomationError("EMAIL_ATTACHMENT_TOO_LARGE", `Arquivo(s) maiores que o limite de e-mail: ${oversize.map((o) => o.row.display_name).join(", ")}`);

  for (const [i, part] of parts.entries()) {
    await checkpoint();
    const ids = part.map((p) => p.id).sort();
    // chave pelo CONJUNTO de arquivos: reexecutar o mesmo job nunca reenvia o mesmo conjunto
    const key = `${exec.code}:${createHash("sha256").update(ids.join(",")).digest("hex").slice(0, 16)}`;
    await deliver(deps, client, exec, log, {
      key, files: part.map((p) => p.row), partLabel: `${i + 1}/${parts.length}`, totalParts: parts.length,
      localFiles: part.map((p) => ({ filename: p.row.display_name, path: local.get(p.id)!, contentType: mimeFor(p.row) })), recipients, vars,
    });
  }
}

const MIME: Record<string, string> = { zip: "application/zip", pdf: "application/pdf", txt: "text/plain", xml: "application/xml", csv: "text/csv", json: "application/json",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", rar: "application/vnd.rar", "7z": "application/x-7z-compressed" };
const mimeFor = (row: { kind: string; display_name: string }) =>
  row.kind === "ZIP" ? "application/zip" : MIME[row.display_name.split(".").pop()?.toLowerCase() ?? ""] ?? (row.kind === "REPORT_PDF" ? "application/pdf" : "application/octet-stream");

async function markArtifactsSent(db: Pool | import("pg").PoolClient, ids: string[]) {
  if (!ids.length) return;
  await db.query("update artifacts set status='SENT', sent_at=coalesce(sent_at, now()) where id = any($1::uuid[])", [ids]);
  await db.query("update xml_files set status='SENT', sent_at=coalesce(sent_at, now()) where artifact_id = any($1::uuid[]) and status='DOWNLOADED'", [ids]);
}

async function deliver(
  deps: PipelineDeps, client: ClientRuntime, exec: any, log: Logger,
  d: { key: string; files: any[]; partLabel: string; totalParts: number; localFiles: { filename: string; path: string; contentType?: string }[];
       recipients: { to: string; cc: string[] }; vars: (qty: number, part?: string) => any },
) {
  const { pool, email } = deps;
  const s = client.settings;
  const ids = d.files.map((f) => f.id as string);
  const qty = d.files.reduce((n, f) => n + (f.kind === "ZIP" ? Number(f.xml_count) : 0), 0);
  const [partNo, partTotal] = d.partLabel.split("/").map(Number) as [number, number];
  const subject = subjectWithPart(stripBold(renderTemplate(s.emailSubjectTemplate, d.vars(qty, d.partLabel), { singleLine: true })), s.emailSubjectTemplate, d.partLabel, d.totalParts);
  const extras = d.files.filter((f) => f.kind === "EXTRA").map((f) => String(f.display_name));
  const body = renderTemplate(s.emailBodyTemplate, d.vars(qty, d.partLabel))
    + (d.files.length === 0 || (qty === 0 && extras.length > 0) ? "\n\nNenhum XML foi encontrado no período." : "")
    + (extras.length ? `\n\nArquivos complementares em anexo:\n${extras.map((n) => `- ${n}`).join("\n")}` : "");

  await pool.query(
    `insert into email_deliveries (execution_id, client_id, part_number, part_total, recipient, additional_recipients, subject, attachment_count, attachment_size, idempotency_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (idempotency_key) do nothing`,
    [exec.id, client.id, partNo, partTotal, d.recipients.to, d.recipients.cc, subject, d.files.length, d.files.reduce((n, f) => n + Number(f.file_size), 0), d.key]);
  const delivery = (await pool.query("select * from email_deliveries where idempotency_key=$1", [d.key])).rows[0];

  if (delivery.status === "SENT") {
    // já enviado numa execução anterior do mesmo job: só garante o estado dos arquivos, NÃO reenvia (§89)
    await markArtifactsSent(pool, ids);
    await log.info("EMAIL_SKIPPED_ALREADY_SENT", `parte ${d.partLabel}`, "SENDING");
    return;
  }
  await pool.query("update email_deliveries set status='SENDING', attempts=attempts+1, error_message=null where id=$1", [delivery.id]);
  await log.info("EMAIL_STARTED", `parte ${d.partLabel} → ${d.recipients.to} (${d.files.length} anexo(s))`, "SENDING");
  try {
    const res = await email.send({ from: deps.emailFrom, to: d.recipients.to, cc: d.recipients.cc, subject, text: stripBold(body), html: renderHtml(body), attachments: d.localFiles });
    const db = await pool.connect();
    try {
      await db.query("begin");
      await db.query("update email_deliveries set status='SENT', provider=$2, provider_message_id=$3, sent_at=now() where id=$1", [delivery.id, email.name, res.messageId]);
      if (ids.length) {
        await markArtifactsSent(db, ids);
        await db.query("insert into email_delivery_artifacts select $1, unnest($2::uuid[]) on conflict do nothing", [delivery.id, ids]);
      }
      await db.query("update executions set sent_files = sent_files + $2 where id=$1", [exec.id, qty]);
      await db.query("commit");
    } catch (e) { await db.query("rollback"); throw e; } finally { db.release(); }
    await log.info("EMAIL_SUCCESS", `parte ${d.partLabel} enviada (id ${res.messageId})`, "SENDING");
  } catch (e) {
    const err = e instanceof AutomationError ? e : new AutomationError("EMAIL_PROVIDER_ERROR", (e as Error).message.split("\n")[0]!, { cause: e });
    await pool.query("update email_deliveries set status='FAILED', error_message=$2 where id=$1", [delivery.id, err.message]);
    throw err;
  }
}

// ─────────────────────────── falha ⇒ retentativa ou fim ───────────────────────────
async function handleFailure(deps: PipelineDeps, client: ClientRuntime, exec: any, job: JobRow, log: Logger, raw: unknown, stageAtFailure: Stage) {
  const { pool } = deps;
  const c = classifyError(raw);
  // falha durante o envio (inclui ler arquivo do storage) retoma só o e-mail; no mais, vale o mapeamento do erro
  const inSend = stageAtFailure === "READY_TO_SEND" || stageAtFailure === "SENDING";
  const errStage = inSend ? "EMAIL_ERROR" : raw instanceof AutomationError ? c.stage : errorStageFor(stageAtFailure);
  const err = { code: c.code, stage: errStage, message: c.message };
  const retry = shouldRetry({ attempt: job.attempts, maxAttempts: job.max_attempts, retryable: c.retryable });
  const cur = (await pool.query("select sent_files, total_files from executions where id=$1", [exec.id])).rows[0];
  await log.error("EXECUTION_ERROR", `${c.code}: ${c.message}`, errStage, { attempt: job.attempts, willRetry: retry });
  console.log(`[exec] ERRO ${c.code} (${errStage}, tentativa ${job.attempts}/${job.max_attempts}): ${c.message}`); // aparece no log do GitHub Actions

  if (retry) {
    const delay = computeBackoffMs(job.attempts, deps.backoff ?? DEFAULT_BACKOFF);
    await pool.query(`update executions set status='RETRY', stage=$2, error_code=$3, error_stage=$2, error_message=$4 where id=$1`, [exec.id, errStage, c.code, c.message]);
    await retryJob(pool, job, deps.workerId, delay, err);
    await log.warn("RETRY_SCHEDULED", `nova tentativa em ${Math.round(delay / 1000)}s (${job.attempts}/${job.max_attempts})`, errStage);
  } else {
    const status = deriveStatus({ stage: errStage, retryable: false, attempt: job.attempts, maxAttempts: job.max_attempts, sentFiles: cur.sent_files, totalFiles: cur.total_files });
    await pool.query(`update executions set status=$5, stage=$2, error_code=$3, error_stage=$2, error_message=$4, finished_at=now() where id=$1`, [exec.id, errStage, c.code, c.message, status]);
    await pool.query(`update competencies set status='FAILED' where id=$1 and status <> 'SENT'`, [exec.competency_id]);
    await finishJob(pool, job, deps.workerId, "FAILED", err);
    await log.error("EXECUTION_FAILED", `sem mais tentativas: ${c.code}`, errStage);
    await alertFailure(deps, client, exec, c, errStage, job.attempts, inSend ? "envio" : "coleta");
  }
}

// ─────────────────────────── "Testar acesso" (§35) ───────────────────────────
/** Abre o navegador, faz login e informa o resultado no cadastro. Nunca expõe a senha; não retenta (evita bloquear a conta). */
async function processTestAccess(deps: PipelineDeps, job: JobRow): Promise<void> {
  const { pool } = deps;
  const client = await loadClientRuntime(pool, job.client_id!, deps.ring);
  const log = makeLogger(pool, { clientId: client.id, jobId: job.id, secrets: [client.password] });
  const t = { ...DEFAULT_TIMEOUTS, ...deps.timeouts };
  try {
    await log.info("TEST_ACCESS_STARTED", undefined, "LOGIN");
    let accountantNote = "";
    const r = await withIsolatedPage({ headless: deps.headless, timeouts: t }, async (page) => {
      const res = await login(page, { baseUrl: client.systemUrl, username: client.username, password: client.password, timeoutMs: t.loginMs });
      // aproveita o login para ler "Dados do contador" (só o e-mail é guardado — LGPD). Falha aqui não reprova o teste de acesso.
      try {
        const emails = parseRecipients((await readAccountantInfo(page, client.systemUrl, t.pageMs)).emailText);
        if (emails.length) {
          await pool.query("update clients set remote_accountant_email=$2, remote_accountant_checked_at=now() where id=$1", [client.id, emails.join("; ")]);
          accountantNote = " · e-mail do contador lido";
        } else accountantNote = " · e-mail do contador vazio no sistema do cliente";
      } catch (e) { accountantNote = ` · não leu "Dados do contador": ${redact(classifyError(e).message, [client.password])}`; }
      return res;
    });
    const label = r.environment === "HOMOLOGACAO" ? "Homologação" : r.environment === "PRODUCAO" ? "Produção" : "ambiente não identificado";
    await pool.query("update client_credentials set last_test_at=now(), last_test_status='OK', last_test_message=$2 where client_id=$1", [client.id, `Acesso OK (${label})${accountantNote}`]);
    await finishJob(pool, job, deps.workerId, "SUCCESS");
    await log.info("TEST_ACCESS_OK", `Acesso OK (${label})${accountantNote}`, "LOGIN");
  } catch (raw) {
    const c = classifyError(raw);
    const msg = redact(`${c.code}: ${c.message}`, [client.password]);
    await pool.query("update client_credentials set last_test_at=now(), last_test_status='FAILED', last_test_message=$2 where client_id=$1", [client.id, msg]);
    await finishJob(pool, job, deps.workerId, "FAILED", { code: c.code, stage: c.stage, message: msg });
    await log.error("TEST_ACCESS_FAILED", msg, c.stage);
  }
}

// ─────────────────────────── aviso de falha ───────────────────────────
const pad2 = (n: number) => String(n).padStart(2, "0");

/** E-mail aos administradores quando uma coleta/envio falha de vez (sem mais tentativas imediatas). Nunca lança. */
async function alertFailure(deps: PipelineDeps, client: ClientRuntime, exec: any, c: { code: string; message: string }, stage: string, attempts: number, what: "coleta" | "envio") {
  const comp = `${pad2(exec.competency_month)}/${exec.competency_year}`;
  const day = Number(todayInTimezone(new Date(), client.settings.timezone).slice(8, 10));
  const auto = what === "coleta" && exec.trigger === "scheduled" && day < client.settings.sendDayEnd + 3;
  const next = auto
    ? "O sistema tentará novamente sozinho no próximo dia útil. Se continuar falhando, use \"Tentar novamente\" no painel."
    : what === "envio" ? "Os arquivos continuam guardados no painel. Confira o e-mail do destinatário e use \"Enviar\" de novo." : "Não há nova tentativa automática: use \"Tentar novamente\" no painel.";
  const text = [
    `Cliente: ${client.name} (CNPJ ${client.cnpj})`, `Competência: ${comp}`, `O que falhou: ${what} (etapa ${stage}, ${attempts} tentativa(s))`,
    `Erro: ${c.code} — ${redact(c.message, [client.password])}`, "", next,
  ].join("\n") + panelLink();
  await notifyAdmins(deps, `[Painel de XMLs] Falha na ${what} — ${client.name} (${comp})`, text);
}

// ─────────────────────────── envio pedido pelo painel (um cliente ou todos) ───────────────────────────
/** Job SEND_EMAIL: manda ao contador os arquivos já guardados da competência. Não abre navegador. */
async function processSendJob(deps: PipelineDeps, job: JobRow): Promise<void> {
  const { pool } = deps;
  const { year, month, recipient } = job.payload as { year?: number; month?: number; recipient?: string | null };
  const fail = (message: string) => finishJob(pool, job, deps.workerId, "FAILED", { code: "UNKNOWN", stage: "PROCESSING_ERROR", message });
  if (!year || !month) return fail("Job de envio sem competência");
  const exec = (await pool.query(
    `select e.* from executions e join competencies co on co.id = e.competency_id where co.client_id=$1 and co.year=$2 and co.month=$3 order by e.created_at desc limit 1`,
    [job.client_id, year, month])).rows[0];
  if (!exec) return fail("Competência sem execução de coleta");
  const client = await loadClientRuntime(pool, job.client_id!, deps.ring);
  const log = makeLogger(pool, { clientId: client.id, executionId: exec.id, executionCode: exec.code, jobId: job.id, secrets: [client.password] });

  const lease = deps.leaseSeconds ?? 300;
  let lost = false;
  const hb = setInterval(() => { heartbeat(pool, job.id, deps.workerId, lease).then((ok) => { if (!ok) lost = true; }, () => {}); }, (lease * 1000) / 3);
  hb.unref();
  const checkpoint = async () => {
    if (lost) throw new LeaseLost();
    if ((await pool.query("select cancel_requested from jobs where id=$1", [job.id])).rows[0]?.cancel_requested) throw new JobCancelled();
  };
  const workDir = join(deps.workDir, `${exec.code}-envio-${job.id.slice(0, 8)}`);
  try {
    await pool.query(`update executions set status='RUNNING', stage='SENDING', error_code=null, error_stage=null, error_message=null, finished_at=null where id=$1`, [exec.id]);
    await log.info("SEND_STARTED", `envio pedido no painel (tentativa ${job.attempts}/${job.max_attempts})`, "SENDING");
    await checkpoint();
    await sendPending(deps, client, exec, log, checkpoint, workDir, exec.expected_files, recipient);
    await pool.query(`update executions set status='SUCCESS', stage='SENT', finished_at=now() where id=$1`, [exec.id]);
    await pool.query(`update competencies set status='SENT', completed_at=now() where id=$1`, [exec.competency_id]);
    await finishJob(pool, job, deps.workerId, "SUCCESS");
    await log.info("SEND_FINISHED", "envio concluído", "SENT");
  } catch (raw) {
    if (raw instanceof LeaseLost) { await log.warn("LEASE_LOST", raw.message, "SENDING"); return; }
    if (raw instanceof JobCancelled) {
      await pool.query(`update executions set status='SUCCESS', stage='READY_TO_SEND', finished_at=now() where id=$1`, [exec.id]);
      await finishJob(pool, job, deps.workerId, "CANCELLED");
      await log.warn("SEND_CANCELLED", "envio cancelado", "READY_TO_SEND");
      return;
    }
    const c = classifyError(raw);
    const err = { code: c.code, stage: "EMAIL_ERROR", message: redact(c.message, [client.password]) };
    const retry = shouldRetry({ attempt: job.attempts, maxAttempts: job.max_attempts, retryable: c.retryable });
    await log.error("SEND_ERROR", `${c.code}: ${c.message}`, "EMAIL_ERROR", { attempt: job.attempts, willRetry: retry });
    if (retry) {
      const delay = computeBackoffMs(job.attempts, deps.backoff ?? DEFAULT_BACKOFF);
      await pool.query(`update executions set status='RETRY', stage='EMAIL_ERROR', error_code=$2, error_stage='EMAIL_ERROR', error_message=$3 where id=$1`, [exec.id, c.code, err.message]);
      await retryJob(pool, job, deps.workerId, delay, err);
    } else {
      await pool.query(`update executions set status='FAILED', stage='EMAIL_ERROR', error_code=$2, error_stage='EMAIL_ERROR', error_message=$3, finished_at=now() where id=$1`, [exec.id, c.code, err.message]);
      await finishJob(pool, job, deps.workerId, "FAILED", err);
      await alertFailure(deps, client, exec, c, "EMAIL_ERROR", job.attempts, "envio");
    }
  } finally {
    clearInterval(hb);
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
