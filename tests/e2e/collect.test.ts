import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectXmls, type CollectInput } from "@/automation/collect";
import { sha256Buffer } from "@/lib/hash/sha256";
import type { StepEvent } from "@/automation/types";
import { keys, startMockSite, type MockOptions, type MockSite } from "./mock/mock-site";

const PASS = "S3nha!Secreta";
let site: MockSite | undefined;
afterEach(async () => { await site?.close(); site = undefined; });

async function run(opts: MockOptions, over: Partial<CollectInput> = {}) {
  site = await startMockSite(opts);
  const dir = mkdtempSync(join(tmpdir(), "e2e-"));
  const events: StepEvent[] = [];
  const input: CollectInput = {
    baseUrl: site.url, username: "cliente", password: PASS,
    period: { start: "2026-10-01", end: "2026-10-31" }, states: ["APROVADO", "CANCELADO"],
    downloadsDir: join(dir, "downloads"), errorsDir: join(dir, "errors"),
    clientId: "123e4567-e89b-12d3-a456-426614174000", executionCode: "EXEC-2026-000001",
    timeouts: { loginMs: 8_000, pageMs: 8_000, downloadMs: 10_000 },
    onStep: (e) => { events.push(e); }, ...over,
  };
  return { input, dir, events, result: collectXmls(input) };
}

describe("fluxo completo contra a réplica local (baseada no vídeo)", () => {
  it("caminho feliz: login → /enviarXml → APROVADO (ZIP + relatório PDF) + CANCELADO (vazio)", async () => {
    const { result, events } = await run({}, { expectedCnpj: "12.345.678/0001-95" });
    const r = await result;
    expect(r.environment).toBe("PRODUCAO");
    expect(r.company).toBe("EMPRESA EXEMPLO LTDA");
    expect(r.archiveCnpj).toBe("12345678000195");
    expect(r.totalFound).toBe(5);
    expect(r.results.map((x) => [x.state, x.found, x.files.length])).toEqual([["APROVADO", 5, 5], ["CANCELADO", 0, 0]]);
    const ap = r.results[0]!;
    // ZIP original preservado (para ser renomeado e enviado) com hash conferível
    expect(ap.archive!.filename).toBe("zip-12345678000195.zip");
    expect(ap.archive!.hash).toBe(sha256Buffer(readFileSync(ap.archive!.path)));
    // relatório: PDF de verdade (impresso do "Relatório de XMLs")
    expect(ap.report!.size).toBeGreaterThan(500);
    expect(readFileSync(ap.report!.path).subarray(0, 5).toString("latin1")).toBe("%PDF-");
    for (const f of r.files) { expect(f.size).toBeGreaterThan(0); expect(f.hash).toBe(sha256Buffer(readFileSync(f.path))); expect(f.accessKey).toMatch(/^\d{44}$/); }
    // período inteiro em UMA busca por estado, com as datas exatas
    expect(site!.searches).toHaveLength(2);
    expect(site!.searches.map((s) => s.state)).toEqual(["APROVADO", "CANCELADO"]);
    expect(site!.searches[0]!.from).toMatch(/^(01\/10\/2026|2026-10-01)$/);
    expect(site!.searches[0]!.to).toMatch(/^(31\/10\/2026|2026-10-31)$/);
    const names = events.filter((e) => e.status === "SUCCESS").map((e) => e.step);
    expect(names).toEqual(["LOGIN", "ACCOUNTANT_PAGE", "XML_PAGE_APROVADO", "SEARCH_APROVADO", "DOWNLOAD_APROVADO", "REPORT_APROVADO", "XML_PAGE_CANCELADO", "SEARCH_CANCELADO", "SALES_REPORT"]);
    expect(events.find((e) => e.step === "DOWNLOAD_CANCELADO")?.status).toBe("SKIPPED");
  });

  it("NUNCA clica em 'Enviar todos os arquivos' (dispararia e-mail no sistema do cliente); 'Gerar PDF' só 1× por estado com resultado", async () => {
    const { result } = await run({ files: { APROVADO: keys(1, 3), CANCELADO: keys(50, 2) } });
    await result;
    expect(site!.clicks.sendAll).toBe(0);
    expect(site!.clicks.download).toBe(0); // não usa mais "Baixar todos": baixa por tipo
    expect(site!.clicks.typed).toEqual({ "APROVADO:NFe": 1, "CANCELADO:NFe": 1 });
    expect(site!.clicks.report).toBe(1); // PDF só no APROVADO
    expect(site!.reports).toEqual(["APROVADO"]);
  });

  it("senha nunca aparece nos eventos/logs", async () => {
    const { result, events } = await run({});
    await result;
    expect(JSON.stringify(events)).not.toContain(PASS);
  });

  it("pop-up do plano ('faltam 2 dia(s)') cobre a tela: é fechado com 'Ver depois' e vira aviso", async () => {
    const { result } = await run({ modal: true });
    const r = await result;
    expect(r.notices).toEqual(["Plano do cliente expira em 2 dia(s)"]);
    expect(site!.clicks.modalLater).toBe(1);
    expect(r.totalFound).toBe(5); // o fluxo seguiu normalmente
  });

  it("rótulos de total variam (NFCe) e a tabela vem cortada ('primeiros 200 de 714'): usa o TOTAL, não as linhas", async () => {
    const { result } = await run({ section: "NFCe", truncateRowsAt: 2, files: { APROVADO: keys(1, 6), CANCELADO: [] } });
    const r = await result;
    expect(r.results[0]).toMatchObject({ found: 6, sections: [{ label: "NFCe", total: 6 }], truncated: { shown: 2, total: 6 } });
    expect(r.results[0]!.files).toHaveLength(6); // o ZIP traz tudo
  });

  it("'Compra fiscal' também é lido", async () => {
    const r = await (await run({ section: "Compra fiscal" })).result;
    expect(r.results[0]!.sections[0]).toEqual({ label: "Compra fiscal", total: 5 });
  });

  it("campo de data type=date também funciona", async () => {
    const { result } = await run({ dateInput: "date" });
    expect((await result).totalFound).toBe(5);
    expect(site!.searches[0]!.from).toBe("2026-10-01");
  });

  it("campo de data só-leitura com calendário (nome data_inicial, rótulo sem associação): o robô acha pelo nome e define o valor direto", async () => {
    const { result } = await run({ dateInput: "datepicker" });
    expect((await result).totalFound).toBe(5);
    expect(site!.searches[0]!.from).toBe("01/10/2026");
  });

  it("campo de data que o robô não consegue preencher: o erro mostra COMO o campo é (tag, type, name, readonly…) para ajustar rápido", async () => {
    const { result } = await run({ dateInput: "broken" });
    await expect(result).rejects.toThrow(/Elemento: <input[^>]*type="text"/);
  });

  it("zero resultados nos dois estados: sucesso com 0 arquivos, sem download nem relatório", async () => {
    const { result } = await run({ files: { APROVADO: [], CANCELADO: [] } });
    const r = await result;
    expect(r.totalFound).toBe(0);
    expect(r.results.every((x) => x.archive === null && x.report === null)).toBe(true);
    expect(site!.clicks.download).toBe(0);
    expect(site!.clicks.report).toBe(0);
  });

  it("estado CANCELADO com arquivos", async () => {
    const r = await (await run({ files: { APROVADO: keys(1, 2), CANCELADO: keys(100, 3) } })).result;
    expect(r.results.map((x) => x.files.length)).toEqual([2, 3]);
    expect(r.results.map((x) => x.found)).toEqual([2, 3]);
  });

  it("lê o e-mail em 'Dados do contador' (vários, separados por ; ou ,) e a chave 'Envio Xml automático'", async () => {
    const r = await (await run({ accountantEmail: "Contador@Exemplo.test; segundo@exemplo.test, lixo" })).result;
    expect(r.accountant).toEqual({ emails: ["contador@exemplo.test", "segundo@exemplo.test"], autoSend: false, error: null });
    expect(r.notices).toEqual([]);
  });

  it("'Envio Xml automático' LIGADO vira aviso (risco de o contador receber em duplicidade)", async () => {
    const r = await (await run({ autoSend: true })).result;
    expect(r.accountant.autoSend).toBe(true);
    expect(r.notices[0]).toMatch(/Envio Xml automático.*LIGADO/);
  });

  it("tela 'Dados do contador' inacessível NÃO derruba a coleta e NÃO gera screenshot (dados pessoais)", async () => {
    const { result, events, dir } = await run({ accountantEmail: null }, { timeouts: { loginMs: 8000, pageMs: 3000, downloadMs: 10_000 } });
    const r = await result;
    expect(r.accountant.emails).toEqual([]);
    expect(r.accountant.error).toBeTruthy();
    expect(r.totalFound).toBe(5); // o resto do fluxo seguiu
    const failed = events.find((e) => e.step === "ACCOUNTANT_PAGE" && e.status === "FAILED")!;
    expect(failed.screenshotPath).toBeUndefined();
    expect(existsSync(join(dir, "errors"))).toBe(false);
  });

  it("readAccountant=false não abre a tela", async () => {
    const r = await (await run({}, { readAccountant: false })).result;
    expect(r.accountant).toEqual({ emails: [], autoSend: null, error: null });
  });

  it("includeReport=false não abre o relatório", async () => {
    const r = await (await run({}, { includeReport: false })).result;
    expect(r.results[0]!.report).toBeNull();
    expect(site!.clicks.report).toBe(0);
  });
});

describe("erros (§69) — código, retentabilidade e screenshot", () => {
  it("senha errada: LOGIN_INVALID_CREDENTIALS, não retentável, screenshot salvo, senha ausente", async () => {
    const { result, dir, events } = await run({}, { password: "errada-123" });
    await expect(result).rejects.toMatchObject({ code: "LOGIN_INVALID_CREDENTIALS", retryable: false, stage: "LOGIN_ERROR" });
    const shot = events.find((e) => e.status === "FAILED")?.screenshotPath;
    expect(shot && existsSync(shot)).toBe(true);
    expect(shot).toContain(join("errors", "123e4567-e89b-12d3-a456-426614174000", "EXEC-2026-000001", "LOGIN.png"));
    expect(readdirSync(join(dir, "errors"))).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("errada-123");
  });

  it("ZIP de OUTRA empresa (CNPJ no nome ≠ cadastrado) ⇒ COMPANY_MISMATCH, sem retentativa", async () => {
    const { result } = await run({ cnpj: "11222333000181" }, { expectedCnpj: "12345678000195" });
    await expect(result).rejects.toMatchObject({ code: "COMPANY_MISMATCH", retryable: false });
  });

  it("Ambiente: Homologação ⇒ ENVIRONMENT_HOMOLOGATION (não coleta nada)", async () => {
    const { result } = await run({ environment: "Homologação" });
    await expect(result).rejects.toMatchObject({ code: "ENVIRONMENT_HOMOLOGATION", retryable: false });
    expect(site!.searches).toHaveLength(0);
  });

  it("Homologação permitida explicitamente (ambiente de teste) segue o fluxo", async () => {
    const r = await (await run({ environment: "Homologação" }, { allowHomologation: true })).result;
    expect(r.environment).toBe("HOMOLOGACAO");
    expect(r.totalFound).toBe(5);
  });

  it("CAPTCHA ⇒ MANUAL_AUTH_REQUIRED (não tenta burlar)", async () => {
    const { result } = await run({ captcha: true });
    await expect(result).rejects.toMatchObject({ code: "MANUAL_AUTH_REQUIRED", stage: "MANUAL_AUTH_REQUIRED", retryable: false });
  });

  it("campo de data que corrompe o valor ('31/10/202') ⇒ DATE_MISMATCH e NENHUMA busca com data errada", async () => {
    const { result } = await run({ dateInput: "broken" });
    await expect(result).rejects.toMatchObject({ code: "DATE_MISMATCH", retryable: true });
    expect(site!.searches).toHaveLength(0);
  });

  it("site fora do ar ⇒ SITE_UNAVAILABLE (retentável)", async () => {
    const { result } = await run({}, { baseUrl: "http://127.0.0.1:1" });
    await expect(result).rejects.toMatchObject({ code: "SITE_UNAVAILABLE", retryable: true });
  });

  it("download vazio ⇒ DOWNLOAD_EMPTY; página de erro no lugar do ZIP ⇒ DOWNLOAD_FAILED", async () => {
    await expect((await run({ download: "empty" })).result).rejects.toMatchObject({ code: "DOWNLOAD_EMPTY" });
    await site!.close();
    await expect((await run({ download: "html" })).result).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  });

  it("site não inicia o download ⇒ DOWNLOAD_TIMEOUT", async () => {
    const { result } = await run({ download: "none" }, { timeouts: { loginMs: 8000, pageMs: 8000, downloadMs: 2_000 } });
    await expect(result).rejects.toMatchObject({ code: "DOWNLOAD_TIMEOUT", retryable: true });
  });

  it("ZIP com menos arquivos que o 'Total' da tela ⇒ RESULT_MISMATCH (§97)", async () => {
    const { result } = await run({ zipOmit: 2 });
    await expect(result).rejects.toMatchObject({ code: "RESULT_MISMATCH", retryable: true });
  });

  it("'Gerar PDF' não abre o relatório ⇒ erro claro (sem PDF falso)", async () => {
    const { result } = await run({ report: "none" }, { timeouts: { loginMs: 8000, pageMs: 3_000, downloadMs: 8000 } });
    await expect(result).rejects.toMatchObject({ code: "DOWNLOAD_FAILED", message: expect.stringMatching(/Relatório/) });
  });

  describe("download por tipo (NFC-e / NF-e / Compra fiscal) e regras por estado", () => {
    const S = (o: MockOptions["sections"], over: Partial<CollectInput> = {}, more: MockOptions = {}) => run({ sections: o, ...more }, over);
    const state = (r: Awaited<ReturnType<typeof collectXmls>>, st: string) => r.results.find((x) => x.state === st)!;

    it("APROVADO com NFC-e + NF-e + Compra fiscal (esta lá embaixo na página): baixa os 3 XMLs 1× cada, 1 ZIP limpo e 1 PDF", async () => {
      const { result } = await S({ APROVADO: { NFCe: keys(1, 4), NFe: keys(100, 2), "Compra fiscal": keys(200, 3) } });
      const r = await result;
      const ap = state(r, "APROVADO");
      expect(ap.files).toHaveLength(9);
      expect(ap.found).toBe(9);
      expect(site!.clicks.typed).toEqual({ "APROVADO:NFCe": 1, "APROVADO:NFe": 1, "APROVADO:Compra fiscal": 1 });
      expect(ap.report).not.toBeNull();
      expect(site!.reports).toEqual(["APROVADO"]);
      expect(ap.archive!.filename).toBe("zip-12345678000195.zip");
      expect(site!.clicks.download).toBe(0);
      expect(site!.clicks.sendAll).toBe(0);
    });

    it("APROVADO só com NFC-e: baixa só ela, sem tentar clicar nos que não existem, e ainda gera o PDF", async () => {
      const { result } = await S({ APROVADO: { NFCe: keys(1, 3) } });
      const r = await result;
      expect(state(r, "APROVADO").files).toHaveLength(3);
      expect(site!.clicks.typed).toEqual({ "APROVADO:NFCe": 1 });
      expect(state(r, "APROVADO").report).not.toBeNull();
    });

    it("APROVADO só com Compra fiscal: baixa e gera PDF (PDF independe de quais XMLs existam)", async () => {
      const { result } = await S({ APROVADO: { "Compra fiscal": keys(1, 2) } });
      const r = await result;
      expect(state(r, "APROVADO").files).toHaveLength(2);
      expect(site!.clicks.typed).toEqual({ "APROVADO:Compra fiscal": 1 });
      expect(state(r, "APROVADO").report).not.toBeNull();
    });

    it("CANCELADO com NFC-e + NF-e + Compra fiscal: baixa só NFC-e e NF-e, NÃO baixa Compra fiscal e NUNCA gera PDF", async () => {
      const { result } = await S({ APROVADO: { NFe: keys(1, 2) }, CANCELADO: { NFCe: keys(50, 2), NFe: keys(60, 3), "Compra fiscal": keys(70, 4) } });
      const r = await result;
      const ca = state(r, "CANCELADO");
      expect(ca.files).toHaveLength(5);
      expect(ca.found).toBe(5); // Compra fiscal não conta
      expect(ca.sections.map((x) => x.label)).toEqual(["NFCe", "NFe"]);
      expect(ca.report).toBeNull();
      expect(site!.clicks.typed).toEqual({ "APROVADO:NFe": 1, "CANCELADO:NFCe": 1, "CANCELADO:NFe": 1 });
      expect(site!.reports).toEqual(["APROVADO"]);
    });

    it("CANCELADO só com Compra fiscal: não baixa nada e não gera PDF (APROVADO continua normal)", async () => {
      const { result, events } = await S({ APROVADO: { NFe: keys(1, 2) }, CANCELADO: { "Compra fiscal": keys(70, 4) } });
      const r = await result;
      const ca = state(r, "CANCELADO");
      expect(ca.found).toBe(0);
      expect(ca.archive).toBeNull();
      expect(ca.report).toBeNull();
      expect(site!.clicks.typed).toEqual({ "APROVADO:NFe": 1 });
      expect(site!.reports).toEqual(["APROVADO"]);
      expect(events.find((e) => e.step === "DOWNLOAD_CANCELADO")?.status).toBe("SKIPPED");
    });

    it("CANCELADO só com NF-e: baixa NF-e, sem PDF", async () => {
      const { result } = await S({ APROVADO: { NFCe: keys(1, 2) }, CANCELADO: { NFe: keys(60, 2) } });
      const r = await result;
      expect(state(r, "CANCELADO").files).toHaveLength(2);
      expect(state(r, "CANCELADO").report).toBeNull();
      expect(site!.clicks.typed).toEqual({ "APROVADO:NFCe": 1, "CANCELADO:NFe": 1 });
    });

    it("tela antiga (sem botões por tipo): APROVADO ainda funciona com 'Baixar todos os arquivos'", async () => {
      const { result } = await run({ legacyOnly: true, files: { APROVADO: keys(1, 3), CANCELADO: [] } });
      const r = await result;
      expect(state(r, "APROVADO").files).toHaveLength(3);
      expect(site!.clicks.download).toBe(1);
      expect(state(r, "APROVADO").report).not.toBeNull();
    });

    it("tela antiga + CANCELADO com arquivos: não usa 'Baixar todos' (poderia trazer Compra fiscal) e acusa erro claro", async () => {
      const { result } = await run({ legacyOnly: true, files: { APROVADO: keys(1, 2), CANCELADO: keys(50, 2) } });
      await expect(result).rejects.toThrow(/Cancelados: nenhum botão/);
      expect(site!.clicks.download).toBe(1); // só o do APROVADO
      expect(site!.reports).toEqual(["APROVADO"]);
    });

    it("download por tipo incompleto continua sendo detectado (RESULT_MISMATCH)", async () => {
      const { result } = await S({ APROVADO: { NFCe: keys(1, 5), NFe: keys(100, 2) } }, {}, { zipOmit: 1 });
      await expect(result).rejects.toMatchObject({ code: "RESULT_MISMATCH" });
    });
  });

  describe("relatório de vendas (Relatórios → Relatório de Vendas → Gerar Relatório → Exportar Excel)", () => {
    it("exporta o Excel do período do mês (datas dd/mm/aaaa) e devolve em salesReport", async () => {
      const { result } = await run({});
      const r = await result;
      expect(r.salesReport).not.toBeNull();
      expect(r.salesReport!.filename).toBe("relatorio-vendas.xlsx");
      expect(readFileSync(r.salesReport!.path).subarray(0, 2).toString("latin1")).toBe("PK");
      expect(site!.salesReports).toHaveLength(1);
      expect(site!.salesReports[0]!.from).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    });
    it("tela de relatórios inexistente: a coleta de XML segue, só fica um aviso", async () => {
      const { result } = await run({ salesReport: "none" });
      const r = await result;
      expect(r.salesReport).toBeNull();
      expect(r.results.find((x) => x.state === "APROVADO")!.files.length).toBeGreaterThan(0);
      expect(r.notices.join(" ")).toMatch(/Relatório de vendas não gerado/);
    }, 90_000);
    it("includeSalesReport=false: nem tenta", async () => {
      const { result } = await run({}, { includeSalesReport: false });
      expect((await result).salesReport).toBeNull();
      expect(site!.salesReports).toHaveLength(0);
    });
  });
});
