import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { splitIntoParts } from "@/lib/email/chunking";
import { decideDuplicate } from "@/lib/domain/dedupe";
import { canDeleteFile } from "@/lib/domain/retention";
import { buildStoragePath, formatExecutionCode, sanitizeFilename, uniqueFilename } from "@/lib/storage/paths";
import { redact } from "@/lib/logger/redact";
import { sha256Buffer, sha256File } from "@/lib/hash/sha256";

const MB = 1024 * 1024;

describe("divisão de anexos (§19)", () => {
  const mk = (n: number, size: number) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, size }));
  it("cabe em um e-mail", () => {
    const r = splitIntoParts(mk(10, 100_000), { maxBytes: 20 * MB });
    expect(r.parts).toHaveLength(1);
    expect(r.parts[0]).toHaveLength(10);
  });
  it("divide quando passa do limite e nenhuma parte estoura (considerando base64)", () => {
    const files = mk(30, 3 * MB); // 90 MB
    const r = splitIntoParts(files, { maxBytes: 20 * MB });
    expect(r.parts.length).toBeGreaterThan(1);
    for (const p of r.parts) {
      expect(p.reduce((s, f) => s + Math.ceil(f.size * 1.37), 0)).toBeLessThanOrEqual(20 * MB - 64 * 1024);
    }
    expect(r.parts.flat()).toHaveLength(30); // nenhum arquivo perdido
    expect(new Set(r.parts.flat().map((f) => f.id)).size).toBe(30); // nem duplicado
  });
  it("arquivo único maior que o limite vai para oversize (erro 'Limite de anexos')", () => {
    const r = splitIntoParts([{ id: "grande", size: 30 * MB }, { id: "ok", size: 1 * MB }], { maxBytes: 20 * MB });
    expect(r.oversize.map((f) => f.id)).toEqual(["grande"]);
    expect(r.parts.flat().map((f) => f.id)).toEqual(["ok"]);
  });
  it("maxFilesPerEmail e determinismo", () => {
    const a = splitIntoParts(mk(10, 1000), { maxBytes: 20 * MB, maxFilesPerEmail: 4 });
    expect(a.parts.map((p) => p.length)).toEqual([4, 4, 2]);
    expect(splitIntoParts(mk(10, 1000), { maxBytes: 20 * MB, maxFilesPerEmail: 4 })).toEqual(a);
  });
  it("lista vazia", () => expect(splitIntoParts([], { maxBytes: 20 * MB })).toEqual({ parts: [], oversize: [] }));
});

describe("duplicidade (§15, §68)", () => {
  const h = { hash: "abc", size: 10 };
  it("novo", () => expect(decideDuplicate(h, [])).toBe("NEW"));
  it("já enviado ⇒ DUPLICATE (mesmo se o arquivo físico já foi excluído)", () => {
    expect(decideDuplicate(h, [{ ...h, status: "SENT", deletedAt: new Date() }])).toBe("DUPLICATE");
  });
  it("reenvio autorizado: arquivo ainda existe ⇒ REUSE; já excluído ⇒ NEW (nova coleta)", () => {
    expect(decideDuplicate(h, [{ ...h, status: "SENT" }], { forceResend: true })).toBe("REUSE");
    expect(decideDuplicate(h, [{ ...h, status: "SENT", deletedAt: new Date() }], { forceResend: true })).toBe("NEW");
  });
  it("baixado e não enviado ⇒ REUSE (retentativa de e-mail não rebaixa)", () => {
    expect(decideDuplicate(h, [{ ...h, status: "DOWNLOADED" }])).toBe("REUSE");
  });
  it("mesmo hash com tamanho diferente não é igual", () => {
    expect(decideDuplicate(h, [{ hash: "abc", size: 11, status: "SENT" }])).toBe("NEW");
  });
});

describe("retenção (§17, §71)", () => {
  const now = new Date("2026-11-20T00:00:00Z");
  const policy = { retentionDays: 7, errorRetentionDays: 30 };
  const sent = (daysAgo: number) => ({
    status: "SENT", storagePath: "a/b", downloadedAt: new Date(now.getTime() - (daysAgo + 1) * 86400000),
    sentAt: new Date(now.getTime() - daysAgo * 86400000), deletedAt: null,
  });
  it("nunca imediatamente após download/envio", () => {
    expect(canDeleteFile(sent(0), { status: "SUCCESS" }, now, policy).eligible).toBe(false);
    expect(canDeleteFile(sent(6), { status: "SUCCESS" }, now, policy).eligible).toBe(false);
  });
  it("enviado + 7 dias ⇒ elegível", () => {
    expect(canDeleteFile(sent(7), { status: "SUCCESS" }, now, policy).eligible).toBe(true);
  });
  it("execução ativa nunca", () => {
    expect(canDeleteFile(sent(30), { status: "RETRY" }, now, policy).eligible).toBe(false);
  });
  it("com erro: não exclui aos 7 dias, só no prazo de erro", () => {
    const f = { status: "DOWNLOADED", storagePath: "a/b", downloadedAt: new Date(now.getTime() - 10 * 86400000), sentAt: null, deletedAt: null };
    expect(canDeleteFile(f, { status: "FAILED" }, now, policy).eligible).toBe(false);
    const g = { ...f, downloadedAt: new Date(now.getTime() - 31 * 86400000) };
    expect(canDeleteFile(g, { status: "FAILED" }, now, policy).eligible).toBe(true);
  });
  it("já excluído / sem arquivo físico", () => {
    expect(canDeleteFile({ ...sent(30), deletedAt: now }, { status: "SUCCESS" }, now, policy).eligible).toBe(false);
    expect(canDeleteFile({ ...sent(30), storagePath: null }, { status: "SUCCESS" }, now, policy).eligible).toBe(false);
  });
});

describe("caminhos de storage (§14)", () => {
  const clientId = "123e4567-e89b-12d3-a456-426614174000";
  it("estrutura cliente/ano/mês/execução/arquivo", () => {
    expect(buildStoragePath({ clientId, year: 2026, month: 10, executionCode: formatExecutionCode(2026, 1), filename: "nota.xml" }))
      .toBe(`${clientId}/2026/10/EXEC-2026-000001/nota.xml`);
  });
  it("bloqueia path traversal e caracteres perigosos", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("..\\..\\x.xml")).toBe("x.xml");
    expect(sanitizeFilename("a<b>:c|d?.xml")).toBe("a_b__c_d_.xml");
    expect(sanitizeFilename("")).toBe("arquivo");
    expect(sanitizeFilename("...")).toBe("arquivo");
    expect(sanitizeFilename(".env")).toBe("env");
  });
  it("rejeita clientId/execução malformados (nada de '../' no caminho)", () => {
    expect(() => buildStoragePath({ clientId: "../x", year: 2026, month: 1, executionCode: "EXEC-2026-000001", filename: "a" })).toThrow();
    expect(() => buildStoragePath({ clientId, year: 2026, month: 1, executionCode: "../../x", filename: "a" })).toThrow();
    expect(() => buildStoragePath({ clientId, year: 2026, month: 13, executionCode: "EXEC-2026-000001", filename: "a" })).toThrow();
  });
  it("nomes repetidos não se sobrescrevem", () => {
    const taken = new Set<string>();
    const a = uniqueFilename("n.xml", taken); taken.add(a);
    const b = uniqueFilename("n.xml", taken); taken.add(b);
    const c = uniqueFilename("n.xml", taken);
    expect([a, b, c]).toEqual(["n.xml", "n-2.xml", "n-3.xml"]);
  });
  it("nome muito longo mantém extensão", () => {
    const s = sanitizeFilename("a".repeat(400) + ".xml");
    expect(s.length).toBeLessThanOrEqual(150);
    expect(s.endsWith(".xml")).toBe(true);
  });
});

describe("redação de logs (§27)", () => {
  it("remove campos sensíveis em qualquer nível", () => {
    const out = redact({ user: "joao", password: "x", nested: { token: "t", senha: "s", ok: 1 }, list: [{ apiKey: "k" }] });
    expect(JSON.stringify(out)).not.toMatch(/"x"|"t"|"s"|"k"/);
    expect(out.user).toBe("joao");
  });
  it("remove o valor da senha mesmo dentro de mensagem de erro", () => {
    const out = redact({ message: "falha ao digitar MinhaSenha123 no campo" }, ["MinhaSenha123"]);
    expect(out.message).toBe("falha ao digitar [REDACTED] no campo");
    expect(redact(new Error("erro com MinhaSenha123"), ["MinhaSenha123"])).toEqual({ name: "Error", message: "erro com [REDACTED]" });
  });
});

describe("hash", () => {
  it("stream == buffer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "h-"));
    const p = join(dir, "a.xml");
    writeFileSync(p, "<a/>");
    expect(await sha256File(p)).toBe(sha256Buffer("<a/>"));
  });
});
