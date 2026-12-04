import { mkdtempSync, readdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, unzipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { parseCompany, parseEnvironment, extractAccessKeys, reconcile } from "@/automation/parsers";
import { materializeDownload } from "@/automation/download/extract";
import { parseDateInput, toBR } from "@/lib/dates/calendar";

describe("parsers dos textos reais dos prints", () => {
  it("Ambiente", () => {
    expect(parseEnvironment("Ambiente: Produção")).toBe("PRODUCAO");
    expect(parseEnvironment("Ambiente: Homologação")).toBe("HOMOLOGACAO");
    expect(parseEnvironment("ambiente: homologacao")).toBe("HOMOLOGACAO");
    expect(parseEnvironment("Olá, stopcar")).toBeNull();
  });
  it("Empresa", () => {
    expect(parseCompany("Empresa: EMPRESA EXEMPLO LTDA")).toBe("EMPRESA EXEMPLO LTDA");
    expect(parseCompany("Empresa:\n12.345.678 BRUNO")).toBe("12.345.678 BRUNO");
  });
  it("chave de 44 dígitos quebrada em linhas (como na coluna CHAVE)", () => {
    const cell = "31261053849434000127\n5500100000019510009\n00576";
    expect(extractAccessKeys([cell, "GOL PLUS", cell, "R$ 8.092,02"])).toEqual(["31261053849434000127550010000001951000900576"]);
  });
});

describe("conferência baixado × total do site (§97)", () => {
  const k1 = "1".repeat(44), k2 = "2".repeat(44);
  it("menos arquivos que o total ⇒ falha", () => {
    expect(reconcile({ expected: 5, keys: [], filenames: ["a.xml", "b.xml", "c.xml"] }).ok).toBe(false);
  });
  it("igual ou mais ⇒ ok (mais é sinalizado)", () => {
    expect(reconcile({ expected: 2, keys: [], filenames: ["a.xml", "b.xml"] })).toMatchObject({ ok: true, extra: 0 });
    expect(reconcile({ expected: 2, keys: [], filenames: ["a.xml", "b.xml", "evento.xml"] })).toMatchObject({ ok: true, extra: 1 });
  });
  it("se os nomes trazem a chave, cada chave da tela precisa de arquivo", () => {
    expect(reconcile({ expected: 2, keys: [k1, k2], filenames: [`${k1}-nfe.xml`, `${k1}-copia.xml`] })).toMatchObject({ ok: false, missingKeys: [k2] });
    expect(reconcile({ expected: 2, keys: [k1, k2], filenames: [`${k1}-nfe.xml`, `${k2}-nfe.xml`] }).ok).toBe(true);
  });
});

describe("datas dos campos (prints 3 e 4 mostram valores corrompidos)", () => {
  it("rejeita o que apareceu corrompido na tela", () => {
    expect(parseDateInput("31/10/202")).toBeNull();
    expect(parseDateInput("3/11/0202")).toBeNull();
    expect(parseDateInput("")).toBeNull();
    expect(parseDateInput("31/02/2026")).toBeNull();
  });
  it("aceita formatos válidos", () => {
    expect(parseDateInput("01/10/2026")).toBe("2026-10-01");
    expect(parseDateInput("3/11/2026")).toBe("2026-11-03");
    expect(parseDateInput("2026-10-31")).toBe("2026-10-31");
    expect(parseDateInput("29/02/2024")).toBe("2024-02-29");
    expect(parseDateInput("29/02/2025")).toBeNull();
  });
  it("toBR", () => expect(toBR("2026-10-01")).toBe("01/10/2026"));
});

describe("materializeDownload", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "dl-"));
  const xml = (n: string) => strToU8(`<?xml version="1.0"?><nfe>${n}</nfe>`);
  it("ZIP com relatório PDF: separa XML de PDF; PDF avulso também é aceito; PDF falso é rejeitado", async () => {
    const d = dir();
    const pdf = strToU8("%PDF-1.4\n%%EOF");
    writeFileSync(join(d, "x.zip"), zipSync({ "a.xml": xml("a"), "relatorio.pdf": pdf }));
    const out = await materializeDownload(join(d, "x.zip"), "x.zip", join(d, "o"));
    expect(out.map((o) => [o.filename, o.kind]).sort()).toEqual([["a.xml", "XML"], ["relatorio.pdf", "REPORT_PDF"]]);
    writeFileSync(join(d, "r.pdf"), pdf);
    expect((await materializeDownload(join(d, "r.pdf"), "r.pdf", join(d, "o2")))[0]!.kind).toBe("REPORT_PDF");
    writeFileSync(join(d, "f.zip"), zipSync({ "relatorio.pdf": strToU8("não sou pdf") }));
    await expect(materializeDownload(join(d, "f.zip"), "f.zip", join(d, "o3"))).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  });
  it("ZIP de ZIPs do site: abre xmlnfce-/xmlCompraFiscal-, ignora o zip-<CNPJ> repetido e reescreve um ZIP limpo", async () => {
    const d = dir();
    const stale = zipSync({ "velho.xml": xml("velho") });
    const outer = zipSync({
      "xmlnfce-55918543000184.zip": zipSync({ "n1.xml": xml("n1"), "n2.xml": xml("n2") }),
      "xmlCompraFiscal-55918543000184.zip": zipSync({ "c1.xml": xml("c1") }),
      "zip-55918543000184.zip": stale,
    });
    const zip = join(d, "x.zip");
    writeFileSync(zip, outer);
    const out = await materializeDownload(zip, "zip-55918543000184.zip", join(d, "o"));
    expect(out.map((o) => o.filename).sort()).toEqual(["c1.xml", "n1.xml", "n2.xml"]);
    const rewritten = Object.keys(unzipSync(new Uint8Array(readFileSync(zip)))).sort();
    expect(rewritten).toEqual(["c1.xml", "n1.xml", "n2.xml"]); // sem ZIPs aninhados nem o "velho.xml"
    // só ZIPs internos sem XML ⇒ erro com diagnóstico
    writeFileSync(join(d, "v.zip"), zipSync({ "zip-1.zip": stale }));
    await expect(materializeDownload(join(d, "v.zip"), "v.zip", join(d, "o2"))).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  });
  it("ZIP: extrai só .xml e neutraliza zip-slip", async () => {
    const d = dir();
    const zip = join(d, "x.zip");
    writeFileSync(zip, zipSync({ "a.xml": xml("a"), "../../evil.xml": xml("e"), "sub/b.xml": xml("b"), "leia-me.txt": strToU8("x"), "dup/a.xml": xml("a2") }));
    const out = await materializeDownload(zip, "x.zip", join(d, "out"));
    expect(out.map((o) => o.filename).sort()).toEqual(["a-2.xml", "a.xml", "b.xml", "evil.xml"]); // leia-me.txt ignorado
    expect(readdirSync(join(d, "out")).sort()).toEqual(["a-2.xml", "a.xml", "b.xml", "evil.xml"]);
    expect(readdirSync(d)).not.toContain("evil.xml"); // nada escapou do diretório
  });
  it("XML único", async () => {
    const d = dir();
    writeFileSync(join(d, "n.xml"), xml("1"));
    expect((await materializeDownload(join(d, "n.xml"), "n.xml", join(d, "o")))[0]!.filename).toBe("n.xml");
  });
  it("vazio ⇒ DOWNLOAD_EMPTY; HTML ⇒ DOWNLOAD_FAILED; ZIP sem xml ⇒ DOWNLOAD_FAILED; XML vazio no ZIP ⇒ DOWNLOAD_EMPTY", async () => {
    const d = dir();
    writeFileSync(join(d, "e"), "");
    await expect(materializeDownload(join(d, "e"), "e", join(d, "o"))).rejects.toMatchObject({ code: "DOWNLOAD_EMPTY" });
    for (const [i, body] of ["<html>erro</html>", "<!DOCTYPE html><html></html>", "  \n<HTML><body>Sessão expirada</body></HTML>", "HTTP 500", "{\"erro\":1}"].entries()) {
      writeFileSync(join(d, `h${i}`), body);
      await expect(materializeDownload(join(d, `h${i}`), `h${i}`, join(d, "o"))).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
    }
    writeFileSync(join(d, "bom.xml"), "\uFEFF<?xml version=\"1.0\"?><a/>");
    expect(await materializeDownload(join(d, "bom.xml"), "bom.xml", join(d, "o2"))).toHaveLength(1); // XML com BOM é válido
    writeFileSync(join(d, "t.zip"), zipSync({ "a.txt": strToU8("x") }));
    await expect(materializeDownload(join(d, "t.zip"), "t.zip", join(d, "o"))).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
    writeFileSync(join(d, "z.zip"), zipSync({ "a.xml": new Uint8Array(0) }));
    await expect(materializeDownload(join(d, "z.zip"), "z.zip", join(d, "o"))).rejects.toMatchObject({ code: "DOWNLOAD_EMPTY" });
    expect(readFileSync(join(d, "e")).length).toBe(0);
  });
});
