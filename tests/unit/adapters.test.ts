import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { isValidCnpj, normalizeCnpj } from "@/lib/clients/cnpj";
import { classifySmtpError } from "@/lib/email/smtp";
import { renderTemplate, subjectWithPart } from "@/lib/email/template";
import { LocalStorage } from "@/lib/storage/local";
import { SupabaseStorage } from "@/lib/storage/supabase";
import { statusLabel } from "@/lib/domain/labels";

describe("CNPJ", () => {
  it("valida dígitos verificadores", () => {
    expect(isValidCnpj("11.222.333/0001-81")).toBe(true);
    expect(isValidCnpj("11222333000182")).toBe(false);
    expect(isValidCnpj("00000000000000")).toBe(false);
    expect(isValidCnpj("123")).toBe(false);
    expect(normalizeCnpj("11.222.333/0001-81")).toBe("11222333000181");
  });
});

describe("modelo de e-mail (§18)", () => {
  const v = { cliente: "Cliente X", competencia: { year: 2026, month: 11 }, quantidade: 31 };
  it("substitui variáveis e formata a competência", () => {
    expect(renderTemplate("XMLs - {{cliente}} - Competência {{competencia}} ({{quantidade}})", v)).toBe("XMLs - Cliente X - Competência 11/2026 (31)");
  });
  it("assunto não aceita quebra de linha (injeção de cabeçalho)", () => {
    expect(renderTemplate("Documentos XML – {{cliente}} – {{mes_ano}}", { ...v, competencia: { year: 2026, month: 10 } })).toBe("Documentos XML – Cliente X – Outubro de 2026");
    expect(renderTemplate("{{mes}}/{{ano}}", { ...v, competencia: { year: 2026, month: 3 } })).toBe("Março/2026");
    expect(renderTemplate("{{cliente}}", { ...v, cliente: "A\r\nBcc: x@y.z" }, { singleLine: true })).toBe("A Bcc: x@y.z");
    expect(renderTemplate("{{cliente}}", { ...v, cliente: "A\r\nBcc: x@y.z" }, { singleLine: true })).not.toMatch(/[\r\n]/);
  });
  it("variável desconhecida é mantida; sufixo de parte só se o modelo não usa {{parte}}", () => {
    expect(renderTemplate("{{x}}", v)).toBe("{{x}}");
    expect(subjectWithPart("A", "A", "2/3", 3)).toBe("A (2/3)");
    expect(subjectWithPart("A 2/3", "A {{parte}}", "2/3", 3)).toBe("A 2/3");
    expect(subjectWithPart("A", "A", "1/1", 1)).toBe("A");
  });
});

describe("classificação de erro SMTP", () => {
  it("destinatário / tamanho / timeout / genérico", () => {
    expect(classifySmtpError(Object.assign(new Error("x"), { code: "EENVELOPE" })).code).toBe("EMAIL_INVALID_RECIPIENT");
    expect(classifySmtpError(Object.assign(new Error("Message size exceeds limit"), { responseCode: 552 })).code).toBe("EMAIL_ATTACHMENT_TOO_LARGE");
    expect(classifySmtpError(Object.assign(new Error("x"), { code: "ETIMEDOUT" })).code).toBe("EMAIL_TIMEOUT");
    expect(classifySmtpError(new Error("451 try later")).code).toBe("EMAIL_PROVIDER_ERROR");
    expect(classifySmtpError(new Error("x")).retryable).toBe(true);
    expect(classifySmtpError(Object.assign(new Error("x"), { code: "EENVELOPE" })).retryable).toBe(false);
  });
});

describe("LocalStorage", () => {
  it("put / get / exists / delete idempotente e bloqueia path traversal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "st-"));
    const s = new LocalStorage(join(dir, "root"));
    writeFileSync(join(dir, "a.xml"), "<a/>");
    await s.put("c/2026/11/EXEC-2026-000001/a.xml", join(dir, "a.xml"));
    expect(await s.exists("c/2026/11/EXEC-2026-000001/a.xml")).toBe(true);
    await s.getToFile("c/2026/11/EXEC-2026-000001/a.xml", join(dir, "out", "b.xml"));
    expect(readFileSync(join(dir, "out", "b.xml"), "utf8")).toBe("<a/>");
    await s.delete("c/2026/11/EXEC-2026-000001/a.xml");
    await s.delete("c/2026/11/EXEC-2026-000001/a.xml"); // 2× não é erro
    expect(await s.exists("c/2026/11/EXEC-2026-000001/a.xml")).toBe(false);
    await expect(s.put("../fora.xml", join(dir, "a.xml"))).rejects.toThrow(/inválida/);
    await expect(s.delete("../../etc/passwd")).rejects.toThrow(/inválida/);
    await s.ping();
  });
});

describe("SupabaseStorage (contra servidor FALSO que imita /storage/v1/object — não é o Supabase real)", () => {
  it("usa bucket/chave, autenticação, upsert, 404 no delete é ok", async () => {
    const store = new Map<string, Buffer>();
    const seen: { method: string; url: string; auth?: string; upsert?: string }[] = [];
    const srv = createServer(async (req, res) => {
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, upsert: req.headers["x-upsert"] as string });
      const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
      const key = req.url!.replace("/storage/v1/object/", "");
      if (req.method === "POST") { store.set(key, Buffer.concat(chunks)); res.writeHead(200); return res.end("{}"); }
      if (req.method === "GET" || req.method === "HEAD") { const b = store.get(key); res.writeHead(b ? 200 : 404); return res.end(req.method === "GET" ? b : undefined); }
      if (req.method === "DELETE") { const had = store.delete(key); res.writeHead(had ? 200 : 404); return res.end("{}"); }
      res.writeHead(405); res.end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const dir = mkdtempSync(join(tmpdir(), "sb-"));
    writeFileSync(join(dir, "a.xml"), "<nota>ç</nota>");
    const s = new SupabaseStorage({ url, serviceKey: "chave-de-servico", bucket: "xmls" });
    await s.put("c/2026/11/E/a b.xml", join(dir, "a.xml"), "application/xml");
    expect(seen[0]).toMatchObject({ method: "POST", url: "/storage/v1/object/xmls/c/2026/11/E/a%20b.xml", auth: "Bearer chave-de-servico", upsert: "true" });
    expect(await s.exists("c/2026/11/E/a b.xml")).toBe(true);
    await s.getToFile("c/2026/11/E/a b.xml", join(dir, "o", "x.xml"));
    expect(readFileSync(join(dir, "o", "x.xml"), "utf8")).toBe("<nota>ç</nota>");
    await s.delete("c/2026/11/E/a b.xml");
    await s.delete("c/2026/11/E/a b.xml"); // 404: idempotente
    expect(await s.exists("c/2026/11/E/a b.xml")).toBe(false);
    srv.close();
  });
});

describe("rótulo para mês sem XML", () => {
  it("SUCCESS com 0 arquivos não deve parecer 'ENVIADO'", () => {
    expect(statusLabel("SUCCESS", "SENT", { totalFiles: 0 })).toBe("SEM ARQUIVOS NO PERÍODO");
    expect(statusLabel("SUCCESS", "SENT", { totalFiles: 5 })).toBe("ENVIADO");
  });
});
