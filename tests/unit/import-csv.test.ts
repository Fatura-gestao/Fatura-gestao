import { describe, expect, it } from "vitest";
import { parseClientImport, parseCsv } from "@/lib/clients/import-csv";

const CNPJ = "12.345.678/0001-95";
describe("importação de clientes (CSV)", () => {
  it("aceita ; e vírgula, BOM, cabeçalhos com acento e aspas", () => {
    const csv = `﻿Nome;Razão Social;CNPJ;Usuário;Senha;E-mail da contabilidade\r\n"Loja A; Matriz";Loja A Ltda;${CNPJ};usu;"se;nha""1";c@x.com\r\n`;
    const r = parseClientImport(csv);
    expect(r.missingColumns).toEqual([]);
    expect(r.rows[0]).toMatchObject({ name: "Loja A; Matriz", legal_name: "Loja A Ltda", cnpj: "12345678000195", username: "usu", password: 'se;nha"1', accounting_email: "c@x.com", errors: [] });
    expect(parseCsv("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("aponta colunas faltando e linhas com problema, sem aceitar duplicados", () => {
    expect(parseClientImport("Nome;CNPJ\nx;1").missingColumns).toEqual(["Usuário", "Senha"]);
    const csv = `nome;cnpj;usuario;senha\nA;${CNPJ};u;p\nB;${CNPJ};u;p\nC;111;u;p\nD;12345678000195;;\n`;
    const r = parseClientImport(csv, new Set());
    expect(r.rows.map((x) => x.errors)).toEqual([[], ["CPF/CNPJ repetido na planilha"], ["CPF/CNPJ inválido"], ["CPF/CNPJ repetido na planilha", "sem usuário", "sem senha"]]);
    expect(parseClientImport(`nome;cnpj;usuario;senha\nA;${CNPJ};u;p`, new Set(["12345678000195"])).rows[0]!.errors).toEqual(["já cadastrado"]);
  });
});

import { isValidCpf, isValidDocument } from "@/lib/clients/cnpj";
describe("CPF", () => {
  it("valida CPF e CNPJ; importação aceita pessoa física", () => {
    expect(isValidCpf("529.982.247-25")).toBe(true);
    expect(isValidCpf("529.982.247-24")).toBe(false);
    expect(isValidCpf("111.111.111-11")).toBe(false);
    expect(isValidDocument("12.345.678/0001-95")).toBe(true);
    const r = parseClientImport("nome;CPF/CNPJ;usuario;senha\nJoão;529.982.247-25;u;p");
    expect(r.rows[0]).toMatchObject({ cnpj: "52998224725", errors: [] });
  });
});
