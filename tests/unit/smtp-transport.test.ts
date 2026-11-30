import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { SMTPServer } from "smtp-server";
import { simpleParser } from "mailparser";
import { SmtpEmailProvider } from "@/lib/email/smtp";
import { parseAddress, smtpConfigFromEnv } from "@/lib/email/smtp-config";

const base = { SMTP_HOST: "smtp.zoho.com", EMAIL_FROM: "Fatura <robo@exemplo.com.br>", SMTP_USER: "robo@exemplo.com.br", SMTP_PASS: "x" };

describe("smtpConfigFromEnv (cenário do print: Zoho, porta 465, SSL, autenticação)", () => {
  it("porta 465 sem SMTP_SECURE ⇒ SSL implícito (bug anterior: virava false)", () => {
    const r = smtpConfigFromEnv({ ...base, SMTP_PORT: "465" });
    expect(r.config).toMatchObject({ host: "smtp.zoho.com", port: 465, secure: true, user: "robo@exemplo.com.br" });
    expect(r.warnings).toEqual([]);
  });
  it("padrões: sem porta ⇒ 587/STARTTLS; SMTP_SECURE=true sem porta ⇒ 465", () => {
    expect(smtpConfigFromEnv(base).config).toMatchObject({ port: 587, secure: false });
    expect(smtpConfigFromEnv({ ...base, SMTP_SECURE: "true" }).config).toMatchObject({ port: 465, secure: true });
  });
  it("combinações incoerentes falham com mensagem clara", () => {
    expect(() => smtpConfigFromEnv({ ...base, SMTP_PORT: "465", SMTP_SECURE: "false" })).toThrow(/465.*SSL/);
    expect(() => smtpConfigFromEnv({ ...base, SMTP_PORT: "587", SMTP_SECURE: "true" })).toThrow(/587.*STARTTLS/);
    expect(() => smtpConfigFromEnv({ ...base, SMTP_PORT: "abc" })).toThrow(/SMTP_PORT/);
    expect(() => smtpConfigFromEnv({ ...base, SMTP_PASS: undefined })).toThrow(/SMTP_PASS/);
    expect(() => smtpConfigFromEnv({ ...base, SMTP_HOST: undefined })).toThrow(/SMTP_HOST/);
    expect(() => smtpConfigFromEnv({ ...base, EMAIL_FROM: "sem-arroba" })).toThrow(/EMAIL_FROM/);
  });
  it("remetente ≠ conta autenticada gera aviso (Zoho rejeita)", () => {
    const r = smtpConfigFromEnv({ ...base, EMAIL_FROM: "outro@exemplo.com.br" });
    expect(r.warnings[0]).toMatch(/diferente de SMTP_USER/);
    expect(smtpConfigFromEnv({ ...base, EMAIL_FROM: "ROBO@exemplo.com.br" }).warnings).toEqual([]); // caixa não importa
  });
  it("parseAddress", () => {
    expect(parseAddress("Automação XML <Robo@Ex.com>")).toBe("robo@ex.com");
    expect(parseAddress("a@b.co")).toBe("a@b.co");
    expect(parseAddress("sem")).toBeNull();
  });
});

type Seen = { auth: { user?: string; pass?: string }[]; msgs: string[] };
async function server(opts: { secure: boolean; starttls: boolean }) {
  const seen: Seen = { auth: [], msgs: [] };
  const srv = new SMTPServer({
    secure: opts.secure, logger: false, authOptional: false, allowInsecureAuth: !opts.starttls && !opts.secure,
    disabledCommands: opts.starttls || opts.secure ? [] : ["STARTTLS"], // certificado autoassinado embutido na lib
    onAuth(a, _s, cb) { seen.auth.push({ user: a.username ?? undefined, pass: a.password ?? undefined }); a.username === "robo@exemplo.com.br" && a.password === "senha-ok" ? cb(null, { user: a.username }) : cb(new Error("Invalid login")); },
    onData(stream, _s, cb) { simpleParser(stream).then((m) => { seen.msgs.push(String(m.subject)); cb(); }, cb); },
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return { seen, port: (srv.server.address() as AddressInfo).port, close: () => new Promise<void>((r) => srv.close(() => r())) };
}
const msg = { from: "robo@exemplo.com.br", to: "contab@exemplo.com.br", subject: "XMLs", text: "oi", attachments: [] };
const cred = { user: "robo@exemplo.com.br", pass: "senha-ok", timeoutMs: 5000, tls: { rejectUnauthorized: false } };

describe("SmtpEmailProvider com autenticação (como o Zoho)", () => {
  it("SSL implícito (porta tipo 465) + AUTH: envia e devolve messageId", async () => {
    const s = await server({ secure: true, starttls: false });
    const r = await new SmtpEmailProvider({ host: "127.0.0.1", port: s.port, secure: true, ...cred }).send(msg);
    expect(r.messageId).toBeTruthy();
    expect(r.accepted).toEqual(["contab@exemplo.com.br"]);
    expect(s.seen.msgs).toEqual(["XMLs"]);
    expect(s.seen.auth).toEqual([{ user: "robo@exemplo.com.br", pass: "senha-ok" }]);
    await s.close();
  });
  it("STARTTLS (porta tipo 587) + AUTH: sobe o TLS antes de autenticar", async () => {
    const s = await server({ secure: false, starttls: true });
    const r = await new SmtpEmailProvider({ host: "127.0.0.1", port: s.port, secure: false, ...cred }).send(msg);
    expect(r.messageId).toBeTruthy();
    expect(s.seen.msgs).toEqual(["XMLs"]);
    await s.close();
  });
  it("servidor SEM TLS + credenciais: recusa e NÃO envia a senha em texto puro", async () => {
    const s = await server({ secure: false, starttls: false });
    await expect(new SmtpEmailProvider({ host: "127.0.0.1", port: s.port, secure: false, ...cred }).send(msg)).rejects.toMatchObject({ code: expect.stringMatching(/^EMAIL_/) });
    expect(s.seen.auth).toEqual([]); // a senha nunca saiu
    expect(s.seen.msgs).toEqual([]);
    await s.close();
  });
  it("senha errada ⇒ erro (não finge sucesso) e ping() também falha", async () => {
    const s = await server({ secure: true, starttls: false });
    const p = new SmtpEmailProvider({ host: "127.0.0.1", port: s.port, secure: true, ...cred, pass: "errada" });
    await expect(p.send(msg)).rejects.toBeInstanceOf(Error);
    await expect(p.ping()).rejects.toBeInstanceOf(Error);
    expect(s.seen.msgs).toEqual([]);
    await s.close();
  });
  it("ping() com credenciais corretas", async () => {
    const s = await server({ secure: true, starttls: false });
    await new SmtpEmailProvider({ host: "127.0.0.1", port: s.port, secure: true, ...cred }).ping();
    await s.close();
  });
});
