import { isValidDocument, normalizeCnpj } from "./cnpj";

export type ImportRow = {
  line: number;
  name: string;
  legal_name: string;
  cnpj: string;
  username: string;
  password: string;
  accounting_email: string;
  errors: string[];
};

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Cabeçalhos aceitos (sem acento/maiúscula) → campo. */
const HEADERS: Record<keyof Omit<ImportRow, "line" | "errors">, string[]> = {
  name: ["nome", "nome fantasia", "fantasia", "cliente", "empresa"],
  legal_name: ["razao social", "razao"],
  cnpj: ["cnpj", "cpf", "cpf cnpj", "cnpj cpf", "cpf ou cnpj", "documento"],
  username: ["usuario", "login", "usuario fatura", "usuario no sistema fatura"],
  password: ["senha", "senha fatura", "senha no sistema fatura"],
  accounting_email: ["email contabilidade", "e mail contabilidade", "email da contabilidade", "e mail da contabilidade", "email", "e mail", "contabilidade"],
};

/** Divide texto CSV em linhas/colunas (aspas, `;` `,` ou TAB, quebras dentro de aspas). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  const count = (c: string) => first.split(c).length - 1;
  const delim = count(";") >= count(",") && count(";") >= count("\t") ? ";" : count("\t") > count(",") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (q) {
      if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

export type ParsedImport = { rows: ImportRow[]; missingColumns: string[] };

/** Lê a planilha (CSV já em texto) e valida cada linha. `existingCnpjs` evita duplicar clientes. */
export function parseClientImport(text: string, existingCnpjs: ReadonlySet<string> = new Set()): ParsedImport {
  const all = parseCsv(text);
  const head = (all[0] ?? []).map(norm);
  const idx = {} as Record<keyof typeof HEADERS, number>;
  for (const k of Object.keys(HEADERS) as (keyof typeof HEADERS)[]) idx[k] = head.findIndex((h) => HEADERS[k].includes(h));
  const labels = { name: "Nome", cnpj: "CNPJ", username: "Usuário", password: "Senha" } as const;
  const missingColumns = (Object.keys(labels) as (keyof typeof labels)[]).filter((k) => idx[k] < 0).map((k) => labels[k]);
  if (missingColumns.length) return { rows: [], missingColumns };
  const seen = new Set<string>();
  const rows = all.slice(1).map((r, i): ImportRow => {
    const get = (k: keyof typeof HEADERS) => (idx[k] >= 0 ? (r[idx[k]] ?? "").trim() : "");
    const row: ImportRow = { line: i + 2, name: get("name"), legal_name: get("legal_name"), cnpj: normalizeCnpj(get("cnpj")), username: get("username"), password: r[idx.password] ?? "", accounting_email: get("accounting_email"), errors: [] };
    if (!row.name) row.errors.push("sem nome");
    if (!isValidDocument(row.cnpj)) row.errors.push("CPF/CNPJ inválido");
    else if (existingCnpjs.has(row.cnpj)) row.errors.push("já cadastrado");
    else if (seen.has(row.cnpj)) row.errors.push("CPF/CNPJ repetido na planilha");
    seen.add(row.cnpj);
    if (!row.username) row.errors.push("sem usuário");
    if (!row.password) row.errors.push("sem senha");
    if (row.accounting_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.accounting_email)) row.errors.push("e-mail inválido");
    return row;
  });
  return { rows, missingColumns: [] };
}

/** UTF-8; se o arquivo vier em ANSI (Excel antigo), cai para windows-1252. */
export function decodeCsv(buf: ArrayBuffer): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { return new TextDecoder("windows-1252").decode(buf); }
}
