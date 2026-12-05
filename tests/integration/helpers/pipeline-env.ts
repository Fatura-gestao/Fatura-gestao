import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SMTPServer } from "smtp-server";
import { simpleParser, type ParsedMail } from "mailparser";
import type { AddressInfo } from "node:net";
import { createClient } from "@/lib/clients/repo";
import { keyRingFromEnv } from "@/lib/crypto/secrets";
import { encryptPasswordForWorker } from "@/lib/crypto/rsa-web";
import { SmtpEmailProvider } from "@/lib/email/smtp";
import type { PipelineDeps } from "@/lib/pipeline/process-job";
import { enqueueExecution, type EnqueueInput } from "@/lib/queue/jobs";
import { LocalStorage } from "@/lib/storage/local";
import { runWorker } from "@/workers/worker";
import { startMockSite, type MockOptions, type MockSite } from "../../e2e/mock/mock-site";
import { createTestDb } from "./db";

/** CNPJ válido a partir de 12 dígitos-base. */
export function makeCnpj(base12: string): string {
  const dv = (s: string, w: number[]) => { const r = s.split("").reduce((a, d, i) => a + Number(d) * w[i]!, 0) % 11; return r < 2 ? 0 : 11 - r; };
  const d1 = dv(base12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = dv(base12 + d1, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return base12 + d1 + d2;
}

export type Smtp = { port: number; messages: ParsedMail[]; failNext: number; rejectRcpt: boolean; close: () => Promise<void> };

/** Servidor SMTP real (protocolo) em memória: guarda as mensagens recebidas e permite simular falhas. */
export async function startSmtp(): Promise<Smtp> {
  const st = { messages: [] as ParsedMail[], failNext: 0, rejectRcpt: false };
  const server = new SMTPServer({
    authOptional: true, disabledCommands: ["STARTTLS", "AUTH"], logger: false,
    onRcptTo(_a, _s, cb) { cb(st.rejectRcpt ? Object.assign(new Error("Mailbox unavailable: recipient rejected"), { responseCode: 550 }) : undefined); },
    onData(stream, _s, cb) {
      if (st.failNext > 0) {
        st.failNext--;
        stream.resume();
        stream.on("end", () => cb(Object.assign(new Error("Temporary failure, try again later"), { responseCode: 451 })));
        return;
      }
      simpleParser(stream).then((m) => { st.messages.push(m); cb(); }, cb);
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.server.address() as AddressInfo).port;
  return Object.assign(st, { port, close: () => new Promise<void>((r) => server.close(() => r())) }) as Smtp;
}

export type Env = Awaited<ReturnType<typeof setupPipeline>>;

/** Os testes antigos cobrem o envio automático; passe sendMode:"MANUAL" para o fluxo "guarda e espera o comando". */
export async function setupPipeline(o: { mock?: MockOptions; password?: string; sendMode?: "MANUAL" | "AUTO"; salesReport?: boolean } = {}) {
  const db = await createTestDb();
  const cnpj = makeCnpj("112223330001");
  const site: MockSite = await startMockSite({ cnpj, accountantEmail: "contab-x@exemplo.test", ...o.mock }); // o ZIP do site traz o CNPJ do cliente no nome
  const smtp = await startSmtp();
  const base = mkdtempSync(join(tmpdir(), "pipe-"));
  // par RSA do "painel": a pública cifra no navegador, a privada fica só com o worker
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicSpki = rsa.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const ring = keyRingFromEnv({
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    RSA_PRIVATE_KEY: rsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  });
  const storage = new LocalStorage(join(base, "storage"));
  const clientId = await createClient(db.pool, {
    name: "Cliente X", cnpj, accountingEmail: "contab-x@exemplo.test",
    username: "cliente", password: o.password ?? "S3nha!Secreta", systemUrl: site.url,
  }, ring);
  await db.pool.query("update client_settings set send_mode=$2 where client_id=$1", [clientId, o.sendMode ?? "AUTO"]);
  const deps: PipelineDeps = {
    pool: db.pool, storage, email: new SmtpEmailProvider({ host: "127.0.0.1", port: smtp.port, timeoutMs: 5000 }), ring,
    workerId: "w-test", emailFrom: "robo@exemplo.test", workDir: join(base, "work"), errorsDir: join(base, "errors"),
    timeouts: { loginMs: 8000, pageMs: 8000, downloadMs: 10_000 },
    backoff: { baseMs: 10, factor: 1, maxMs: 10, jitter: 0 },
    salesReport: o.salesReport ?? false, // testes antigos sem o relatório de vendas; há testes próprios para ele
  };
  return {
    pool: db.pool, site, smtp, storage, deps, clientId, base,
    /** Troca a senha do cliente por uma cifrada "no navegador" (rsa1:), como o painel faz. */
    setRsaPassword: async (plain: string) => {
      const enc = await encryptPasswordForWorker(plain, publicSpki);
      await db.pool.query("update client_credentials set encrypted_password=$2 where client_id=$1", [clientId, enc]);
      return enc;
    },
    enqueue: (over: Partial<EnqueueInput> = {}) =>
      enqueueExecution(db.pool, { clientId, year: 2026, month: 11, periodStart: "2026-11-01", periodEnd: "2026-11-30", ...over }),
    run: () => runWorker(deps, { concurrency: 2, pollMs: 30, exitWhenIdle: true }),
    one: async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows[0],
    all: async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows,
    teardown: async () => { await site.close(); await smtp.close(); await db.drop(); },
  };
}
