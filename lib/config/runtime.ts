import { keyRingFromEnv } from "@/lib/crypto/secrets";
import { SmtpEmailProvider } from "@/lib/email/smtp";
import { smtpConfigFromEnv } from "@/lib/email/smtp-config";
import type { EmailProvider } from "@/lib/email/types";
import { getPool } from "@/lib/database/pool";
import { LocalStorage } from "@/lib/storage/local";
import { SupabaseStorage } from "@/lib/storage/supabase";
import type { StorageProvider } from "@/lib/storage/types";
import type { PipelineDeps } from "@/lib/pipeline/process-job";
import { defaultWorkerId } from "@/workers/worker";

const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`Variável de ambiente ${k} não configurada`); return v; };

export function storageFromEnv(env = process.env): StorageProvider {
  switch (env.STORAGE_DRIVER ?? "local") {
    case "local": return new LocalStorage(env.STORAGE_LOCAL_DIR ?? ".tmp/storage");
    case "supabase": return new SupabaseStorage({ url: need("SUPABASE_URL"), serviceKey: need("SUPABASE_SERVICE_ROLE_KEY"), bucket: need("STORAGE_BUCKET") });
    default: throw new Error(`STORAGE_DRIVER desconhecido: ${env.STORAGE_DRIVER}`);
  }
}

export function emailFromEnv(env = process.env): { provider: EmailProvider; from: string; warnings: string[] } {
  if ((env.EMAIL_DRIVER ?? "smtp") !== "smtp") throw new Error(`EMAIL_DRIVER desconhecido: ${env.EMAIL_DRIVER}`);
  const { config, from, warnings } = smtpConfigFromEnv(env);
  return { provider: new SmtpEmailProvider(config), from, warnings };
}

export function pipelineDepsFromEnv(env = process.env): PipelineDeps {
  const mail = emailFromEnv(env);
  for (const w of mail.warnings) console.warn(`[config] ⚠ ${w}`);
  return {
    pool: getPool(), storage: storageFromEnv(env), email: mail.provider, ring: keyRingFromEnv(env), workerId: defaultWorkerId(),
    emailFrom: mail.from, workDir: env.WORK_DIR ?? ".tmp/work", errorsDir: env.ERRORS_DIR ?? ".tmp/errors", headless: env.HEADLESS !== "false",
  };
}
