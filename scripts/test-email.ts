/**
 * Testa a configuração SMTP de verdade (equivale ao botão "Testar email" do sistema): confere conexão/login
 * e envia UMA mensagem de teste com um XML de exemplo.
 *   npm run email:test -- --to voce@exemplo.com.br
 * Usa SMTP_HOST/PORT/SECURE/USER/PASS e EMAIL_FROM do .env. Nunca imprime a senha.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SmtpEmailProvider } from "../lib/email/smtp";
import { smtpConfigFromEnv } from "../lib/email/smtp-config";

const idx = process.argv.indexOf("--to");
const to = idx === -1 ? undefined : process.argv[idx + 1];
if (!to || to.startsWith("--") || !to.includes("@")) { console.error("Uso: npm run email:test -- --to destinatario@exemplo.com.br"); process.exit(1); }

const { config, from, warnings } = smtpConfigFromEnv(process.env);
warnings.forEach((w) => console.warn("⚠", w));
console.log(`Servidor: ${config.host}:${config.port} (${config.secure ? "SSL" : "STARTTLS"}) | usuário: ${config.user ?? "(sem autenticação)"}`);

const provider = new SmtpEmailProvider(config);
await provider.ping();
console.log("✓ conexão e autenticação OK");

const dir = mkdtempSync(join(tmpdir(), "mailtest-"));
const file = join(dir, "teste.xml");
writeFileSync(file, '<?xml version="1.0"?><teste>Automação de XMLs — mensagem de teste</teste>');
const r = await provider.send({
  from, to, subject: "[TESTE] Automação de XMLs", text: "Mensagem de teste do sistema de automação. Pode ignorar.",
  attachments: [{ filename: "teste.xml", path: file, contentType: "application/xml" }],
});
console.log(`✓ enviado | id do provedor: ${r.messageId} | aceito para: ${r.accepted.join(", ")}`);
