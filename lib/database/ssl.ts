import type { ConnectionOptions } from "node:tls";

/**
 * SSL do Postgres hospedado (Supabase exige TLS).
 *   DB_SSL_CA=<pem>   → valida o certificado do servidor (recomendado)
 *   DB_SSL=require    → TLS SEM validar o certificado (funciona sem CA; protege contra escuta, não contra impostor)
 *   (nada)            → sem TLS (banco local/CI)
 */
export function dbSslFromEnv(env: Record<string, string | undefined>): ConnectionOptions | undefined {
  if (env.DB_SSL_CA?.trim()) return { ca: env.DB_SSL_CA.replace(/\\n/g, "\n"), rejectUnauthorized: true };
  if (env.DB_SSL === "require") return { rejectUnauthorized: false };
  return undefined;
}
