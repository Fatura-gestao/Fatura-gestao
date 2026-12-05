import { describe, expect, it } from "vitest";
import { artifactFileName, salesReportFileName } from "@/lib/domain/naming";
import { cnpjFromZipName, parsePlanExpiry, parseTotalSections, parseTruncationBanner, sumTotals } from "@/automation/parsers";

describe("nome final dos arquivos (padrão do usuário)", () => {
  const base = { company: "Melo Udia", year: 2026, month: 11 } as const;
  it("um ZIP por tipo: XML- <Tipo> - <Mês> - <Ano> - <EMPRESA> - Autorizadas|Canceladas", () => {
    expect(artifactFileName({ ...base, state: "APROVADO", ext: "zip", kinds: ["NFCE"] })).toBe("XML- NFCe - Novembro - 2026 - MELO UDIA - Autorizadas.zip");
    expect(artifactFileName({ ...base, state: "CANCELADO", ext: "zip", kinds: ["NFCE"] })).toBe("XML- NFCe - Novembro - 2026 - MELO UDIA - Canceladas.zip");
    expect(artifactFileName({ ...base, state: "APROVADO", ext: "zip", kinds: ["NFE"] })).toBe("XML- NFe - Novembro - 2026 - MELO UDIA - Autorizadas.zip");
    expect(artifactFileName({ ...base, state: "CANCELADO", ext: "zip", kinds: ["NFE"] })).toBe("XML- NFe - Novembro - 2026 - MELO UDIA - Canceladas.zip");
    expect(artifactFileName({ ...base, state: "APROVADO", ext: "zip", kinds: ["NFSE"] })).toBe("XML- NFSe - Novembro - 2026 - MELO UDIA - Autorizadas.zip");
    expect(artifactFileName({ ...base, state: "CANCELADO", ext: "zip", kinds: ["NFSE"] })).toBe("XML- NFSe - Novembro - 2026 - MELO UDIA - Canceladas.zip");
  });
  it("Compras não leva estado", () => {
    expect(artifactFileName({ ...base, state: "APROVADO", ext: "zip", kinds: ["COMPRA_FISCAL"] })).toBe("XML- Compras - Novembro - 2026 - MELO UDIA.zip");
  });
  it("PDF: Relatório de XMLs - Vendas e Compras - <Mês> - <Ano>", () => {
    expect(artifactFileName({ ...base, state: "APROVADO", ext: "pdf" })).toBe("Relatório de XMLs - Vendas e Compras - Novembro - 2026.pdf");
    expect(artifactFileName({ ...base, month: 3, state: "APROVADO", ext: "pdf" })).toBe("Relatório de XMLs - Vendas e Compras - Março - 2026.pdf");
  });
  it("partes de ZIP grande e coleta antiga (sem tipo)", () => {
    expect(artifactFileName({ ...base, state: "APROVADO", ext: "zip", kinds: ["NFCE"], part: { n: 2, total: 3 } })).toBe("XML- NFCe - Novembro - 2026 - MELO UDIA - Autorizadas (parte 2 de 3).zip");
    expect(artifactFileName({ ...base, state: "APROVADO", ext: "zip", kinds: ["NFCE"], part: { n: 1, total: 1 } })).toBe("XML- NFCe - Novembro - 2026 - MELO UDIA - Autorizadas.zip");
    expect(artifactFileName({ ...base, state: "APROVADO", ext: "zip" })).toBe("XML- Novembro - 2026 - MELO UDIA - Autorizadas.zip");
  });
  it("nome de empresa com caracteres proibidos/barra/ponto final vira nome seguro", () => {
    expect(artifactFileName({ company: "A/B: Comércio & Cia. LTDA.", year: 2026, month: 3, state: "APROVADO", ext: "zip", kinds: ["NFE"] })).toBe("XML- NFe - Março - 2026 - A-B COMÉRCIO & CIA. LTDA - Autorizadas.zip");
    const evil = artifactFileName({ company: "../../etc/passwd", year: 2026, month: 3, state: "APROVADO", ext: "zip" });
    expect(evil).not.toMatch(/[\\/]/);
    expect(artifactFileName({ company: "", year: 2026, month: 3, state: "APROVADO", ext: "zip" })).toBe("XML- Março - 2026 - EMPRESA - Autorizadas.zip");
  });
  it("mês inválido é rejeitado", () => expect(() => artifactFileName({ company: "X", year: 2026, month: 13, state: "APROVADO", ext: "zip" })).toThrow());
});

describe("parsers dos textos vistos no vídeo", () => {
  it("totais por tipo: NFe, NFCe, Compra fiscal (quebra de linha antes do número)", () => {
    expect(parseTotalSections(["Total de arquivos de NFCe: 714"])).toEqual([{ label: "NFCe", total: 714 }]);
    expect(parseTotalSections(["Total de arquivos de Compra\nfiscal:\n50"])).toEqual([{ label: "Compra fiscal", total: 50 }]);
    expect(parseTotalSections(["Total de arquivos de NFe: 5", "Total de arquivos de NFCe: 1.200", "lixo"])).toEqual([{ label: "NFe", total: 5 }, { label: "NFCe", total: 1200 }]);
    expect(sumTotals(parseTotalSections(["Total de arquivos de NFe: 5", "Total de arquivos de NFCe: 714"]))).toBe(719);
    expect(parseTotalSections(["Nenhum arquivo encontrado"])).toEqual([]);
  });
  it("banner de tabela cortada", () => {
    expect(parseTruncationBanner("NFCe: Exibindo os primeiros 200 registros de um total de 714. Todos os arquivos XML válidos desses registros foram processados no ZIP para download.")).toEqual({ shown: 200, total: 714 });
    expect(parseTruncationBanner("nada")).toBeNull();
  });
  it("pop-up do plano", () => {
    expect(parsePlanExpiry("Atenção Realize o pagamento do plano, faltam 2 dia(s) para expirar.")).toEqual({ daysLeft: 2 });
    expect(parsePlanExpiry("Realize o pagamento do plano")).toEqual({ daysLeft: null });
    expect(parsePlanExpiry("Bem-vindo")).toBeNull();
  });
  it("CNPJ no nome padrão do ZIP", () => {
    expect(cnpjFromZipName("zip-12345678000195.zip")).toBe("12345678000195");
    expect(cnpjFromZipName("xmls.zip")).toBeNull();
    expect(cnpjFromZipName("zip-123.zip")).toBeNull();
  });
  it("relatório de vendas: nome pedido pelo usuário", () => {
    expect(salesReportFileName({ company: "Melo Udia", year: 2026, month: 11 })).toBe("Relatório de vendas - novembro - 2026 - Melo Udia.xlsx");
    expect(salesReportFileName({ company: "Melo Udia", year: 2026, month: 3, ext: "xls" })).toBe("Relatório de vendas - março - 2026 - Melo Udia.xls");
  });
});

import { buildStoragePath } from "@/lib/storage/paths";
describe("caminho no Storage", () => {
  it("só ASCII (o Storage recusa acentos), nome real preservado em display_name", () => {
    const p = buildStoragePath({ clientId: "29db76d5-c2ed-4fee-98fd-2ff6ddc2037b", year: 2026, month: 11, executionCode: "EXEC-2026-000019", filename: "Relatório de arquivos de compras e vendas - Melo Udia - 11-2026 - Autorizado.pdf" });
    expect(p).toBe("29db76d5-c2ed-4fee-98fd-2ff6ddc2037b/2026/11/EXEC-2026-000019/Relatorio de arquivos de compras e vendas - Melo Udia - 11-2026 - Autorizado.pdf");
    expect(/^[\x20-\x7e]+$/.test(p)).toBe(true);
  });
});
