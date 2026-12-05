import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright";
import { AutomationError, ERROR_CODES, type ErrorCode } from "@/lib/domain/errors";
import { redact } from "@/lib/logger/redact";
import { sanitizeFilename } from "@/lib/storage/paths";
import { withIsolatedPage } from "./browser/context";
import { allowedKinds, downloadAll, downloadByType, kindOfSection, type KindArchive, type XmlKind } from "./download/download";
import { generateReportPdf } from "./download/report";
import { generateSalesReport } from "./download/sales-report";
import { login } from "./login/login";
import { readAccountantInfo } from "./navigation/accountant-page";
import { openXmlPage } from "./navigation/xml-page";
import { parseRecipientsText } from "./recipients";
import { cnpjFromZipName, reconcile, type TotalSection } from "./parsers";
import { DEFAULT_TIMEOUTS, type CollectedFile, type DocState, type FileInfo, type RemoteEnvironment, type StepEvent, type Timeouts } from "./types";
import { sel } from "./selectors";
import { searchXmls } from "./xml/search";

export type CollectInput = {
  baseUrl: string;
  username: string;
  password: string; // só em memória; nunca logada
  period: { start: string; end: string }; // ISO — UMA busca por estado para o período inteiro
  states: readonly DocState[];
  downloadsDir: string; // base local temporária; o worker envia ao Storage depois
  errorsDir: string; // screenshots: <errorsDir>/<clientId>/<executionCode>/<etapa>.png
  clientId: string;
  executionCode: string;
  /** CNPJ cadastrado: confere com o CNPJ do nome do ZIP baixado ("zip-<CNPJ>.zip") — evita coletar a empresa errada. */
  expectedCnpj?: string;
  allowHomologation?: boolean;
  /** Lê o e-mail da contabilidade em "Dados do contador" (falha aqui NÃO derruba a coleta). Padrão true. */
  readAccountant?: boolean;
  /** Gera também o relatório PDF ("Gerar PDF" → "Relatório de XMLs"). Padrão true. */
  includeReport?: boolean;
  /** Gera o "Relatório de vendas" do período (Relatórios → Relatório de Vendas). Falha aqui NÃO derruba a coleta. Padrão true. */
  includeSalesReport?: boolean;
  headless?: boolean;
  timeouts?: Partial<Timeouts>;
  onStep?: (e: StepEvent) => void | Promise<void>;
};

export type StateResult = {
  state: DocState;
  found: number; // soma dos "Total de arquivos de …" exibidos pelo site
  sections: TotalSection[];
  truncated: { shown: number; total: number } | null;
  files: CollectedFile[]; // XMLs extraídos do ZIP (conferência/hash/chave)
  archive: FileInfo | null; // o ZIP baixado (será renomeado e enviado)
  report: FileInfo | null; // PDF do relatório
  extraFiles: number;
  /** Tipos baixados pelos botões por tipo (vazio/ausente = download antigo "todos os arquivos"): vão no nome do ZIP. */
  kinds?: XmlKind[];
  /** Um ZIP por tipo baixado (quando a coleta foi por tipo). Sem isso, `archive` é o único ZIP do estado. */
  byKind?: KindArchive[];
};
export type CollectOutput = {
  environment: RemoteEnvironment | null;
  company: string | null;
  notices: string[]; // avisos do site (ex.: plano expirando)
  /** "Dados do contador": e-mails lidos (válidos), chave "Envio Xml automático", e erro de leitura se houve. */
  accountant: { emails: string[]; autoSend: boolean | null; error: string | null };
  archiveCnpj: string | null;
  results: StateResult[];
  /** PDF "Relatório de vendas" do período (null se não pedido ou se não deu para gerar — ver notices). */
  salesReport: FileInfo | null;
  totalFound: number;
  files: CollectedFile[];
};

/**
 * Fluxo completo no site do cliente: login → (ambiente) → para cada estado: abrir tela → buscar → baixar ZIP →
 * conferir → gerar relatório PDF. Lança AutomationError (com `code` → estágio/retentável) e salva screenshot da etapa que falhou.
 */
export async function collectXmls(input: CollectInput): Promise<CollectOutput> {
  const t: Timeouts = { ...DEFAULT_TIMEOUTS, ...input.timeouts };
  const emit = async (e: StepEvent) => { try { await input.onStep?.(redact(e, [input.password])); } catch { /* log nunca derruba a execução */ } };

  return withIsolatedPage({ headless: input.headless, timeouts: t }, async (page) => {
    const step = async <T>(name: string, timeoutCode: ErrorCode, fn: () => Promise<T>): Promise<T> => {
      await emit({ step: name, status: "STARTED" });
      try {
        const r = await fn();
        await emit({ step: name, status: "SUCCESS" });
        return r;
      } catch (raw) {
        const err = toAutomationError(raw, timeoutCode, input.password);
        const shot = await screenshot(page, input, name);
        await emit({ step: name, status: "FAILED", message: err.message, screenshotPath: shot, meta: { code: err.code, url: safeUrl(page) } });
        throw err;
      }
    };

    const session = await step("LOGIN", "LOGIN_TIMEOUT", () =>
      login(page, { baseUrl: input.baseUrl, username: input.username, password: input.password, timeoutMs: t.loginMs }),
    );
    const notices = [...session.notices];
    // XML de homologação não tem valor fiscal: não coletar/enviar sem autorização explícita.
    if (session.environment === "HOMOLOGACAO" && !input.allowHomologation) {
      const err = new AutomationError("ENVIRONMENT_HOMOLOGATION", 'Conta está em "Ambiente: Homologação" (XML sem valor fiscal)');
      await emit({ step: "ENVIRONMENT_CHECK", status: "FAILED", message: err.message, screenshotPath: await screenshot(page, input, "ENVIRONMENT_CHECK") });
      throw err;
    }

    // E-mail da contabilidade + "Envio Xml automático". Etapa auxiliar: se falhar, o pipeline cai no e-mail cadastrado.
    // Sem screenshot de propósito: a tela tem dados pessoais do contador (CPF, endereço, telefone).
    const accountant: CollectOutput["accountant"] = { emails: [], autoSend: null, error: null };
    if (input.readAccountant !== false) {
      await emit({ step: "ACCOUNTANT_PAGE", status: "STARTED" });
      try {
        const info = await readAccountantInfo(page, input.baseUrl, t.pageMs);
        accountant.emails = parseRecipientsText(info.emailText);
        accountant.autoSend = info.autoSend;
        await emit({ step: "ACCOUNTANT_PAGE", status: "SUCCESS", message: `${accountant.emails.length} e-mail(s) lido(s)` });
        if (info.autoSend === true) notices.push('Sistema do cliente com "Envio Xml automático" LIGADO: o contador pode receber os arquivos em duplicidade');
      } catch (raw) {
        accountant.error = toAutomationError(raw, "XML_PAGE_NOT_FOUND", input.password).message;
        await emit({ step: "ACCOUNTANT_PAGE", status: "FAILED", message: accountant.error });
      }
    }

    const workDir = join(input.downloadsDir, sanitizeFilename(input.executionCode));
    const results: StateResult[] = [];
    let archiveCnpj: string | null = null;
    for (const state of input.states) {
      // Tela recarregada a cada estado: nada de resultado "velho" da busca anterior.
      notices.push(...(await step(`XML_PAGE_${state}`, "XML_PAGE_NOT_FOUND", () => openXmlPage(page, input.baseUrl, t.pageMs))));
      const outcome = await step(`SEARCH_${state}`, "DOWNLOAD_TIMEOUT", () =>
        searchXmls(page, { startIso: input.period.start, endIso: input.period.end, state, timeoutMs: t.pageMs }),
      );
      if (outcome.kind === "EMPTY") {
        await emit({ step: `DOWNLOAD_${state}`, status: "SKIPPED", message: `Nenhum arquivo encontrado (${outcome.diag ?? "sem diagnóstico"})` });
        results.push({ state, found: 0, sections: [], truncated: null, files: [], archive: null, report: null, extraFiles: 0 });
        continue;
      }
      // Seções ("Total de arquivos de …") que este estado PODE baixar: CANCELADO = só NFC-e/NF-e (Compra fiscal nunca);
      // APROVADO = tudo. Seção de rótulo desconhecido só vale para APROVADO (tela antiga: "Baixar todos os arquivos").
      const permitted = allowedKinds(state);
      const usable = outcome.sections.filter((sec) => { const k = kindOfSection(sec.label); return k ? permitted.includes(k) : state === "APROVADO"; });
      const usableTotal = usable.reduce((n, sec) => n + sec.total, 0);
      const labels = outcome.sections.map((sec) => `${sec.label}: ${sec.total}`).join("; ") || "(nenhuma)";
      // Seção de rótulo não reconhecido em CANCELADO: não decide pelo rótulo — tenta os botões por tipo (NFCe/NFe) e só desiste se não existirem.
      const unknownCancelled = state === "CANCELADO" && usableTotal === 0 && outcome.sections.some((sec) => kindOfSection(sec.label) === null && sec.total > 0);
      if (state === "CANCELADO" && usableTotal === 0 && !unknownCancelled) {
        await emit({ step: `DOWNLOAD_${state}`, status: "SKIPPED", message: `Cancelados sem XML de NFC-e/NF-e: nada a baixar (Compra fiscal e PDF não se aplicam). Seções: ${labels}` });
        results.push({ state, found: 0, sections: [], truncated: null, files: [], archive: null, report: null, extraFiles: 0 });
        continue;
      }
      if (unknownCancelled) notices.push(`Cancelados com seção de rótulo não reconhecido (${labels}): baixados pelos botões por tipo`);
      const dl = await step(`DOWNLOAD_${state}`, "DOWNLOAD_TIMEOUT", async () => {
        let got: Awaited<ReturnType<typeof downloadAll>>;
        let expected = usableTotal;
        let keys = outcome.keys;
        const typed = await downloadByType(page, { state, destDir: workDir, timeoutMs: t.downloadMs });
        if (typed) {
          got = typed;
          const done = new Set<XmlKind>(typed.downloaded);
          const sectionsDone = outcome.sections.filter((sec) => { const k = kindOfSection(sec.label); return k && done.has(k); });
          const skipped = outcome.sections.filter((sec) => !sectionsDone.includes(sec));
          expected = sectionsDone.reduce((n, sec) => n + sec.total, 0) || usableTotal || (unknownCancelled ? outcome.total : 0);
          for (const sec of usable.filter((x) => !sectionsDone.includes(x))) notices.push(`Seção "${sec.label}" (${sec.total}) apareceu sem botão de download; não foi baixada`);
          if (skipped.length > 0) keys = []; // a tela lista chaves de tipos que não baixamos: não dá para conferir chave a chave
        } else if (state === "CANCELADO") {
          throw new AutomationError("DOWNLOAD_FAILED", `Cancelados: nenhum botão "Baixar Arquivos de XML NFCe/NFe" disponível (seções: ${labels})`);
        } else {
          got = await downloadAll(page, { state, destDir: workDir, timeoutMs: t.downloadMs }); // tela antiga: só "Baixar todos os arquivos"
        }
        // conferência de empresa: o nome padrão do ZIP traz o CNPJ
        const cnpj = cnpjFromZipName(got.archive.filename);
        if (cnpj && input.expectedCnpj && cnpj !== input.expectedCnpj.replace(/\D/g, "")) {
          throw new AutomationError("COMPANY_MISMATCH", `O ZIP baixado é do CNPJ ${cnpj}, diferente do cadastrado (${input.expectedCnpj})`);
        }
        const rec = reconcile({ expected, keys, filenames: got.files.map((f) => f.filename) });
        if (!rec.ok) throw new AutomationError("RESULT_MISMATCH", rec.reason ?? "Quantidade divergente");
        return { ...got, cnpj, extra: rec.extra, expected, kinds: typed ? [...typed.downloaded] : undefined, byKind: typed?.byKind };
      });
      archiveCnpj = dl.cnpj ?? archiveCnpj;
      // PDF: só em APROVADO (contém NF-e, NFC-e e Compra fiscal) e só se o botão existir. NUNCA em CANCELADO.
      let report: FileInfo | null = null;
      if (state === "APROVADO" && input.includeReport !== false) {
        if (await sel.xml.generatePdf(page).isVisible().catch(() => false)) {
          report = await step(`REPORT_${state}`, "DOWNLOAD_TIMEOUT", () => generateReportPdf(page, { destPath: join(workDir, state, "relatorio.pdf"), timeoutMs: t.pageMs }));
        } else {
          notices.push('Botão "Gerar PDF" não disponível: relatório não gerado');
        }
      }
      results.push({ state, found: state === "CANCELADO" ? usableTotal || dl.expected : outcome.total, sections: state === "CANCELADO" ? (usable.length ? usable : outcome.sections) : outcome.sections, truncated: outcome.truncated, files: dl.files, archive: dl.archive, report, extraFiles: dl.extra, kinds: dl.kinds, byKind: dl.byKind });
    }

    // Relatório de vendas do mês: por último (sai da tela de XML). Etapa auxiliar: se falhar, vira aviso e a coleta segue.
    // Sem screenshot de propósito: o relatório tem nomes de clientes.
    let salesReport: FileInfo | null = null;
    if (input.includeSalesReport !== false) {
      await emit({ step: "SALES_REPORT", status: "STARTED" });
      try {
        const timings: string[] = [];
        const started = Date.now();
        salesReport = await generateSalesReport(page, { baseUrl: input.baseUrl, startIso: input.period.start, endIso: input.period.end, destPath: join(workDir, "vendas", "relatorio-vendas.xlsx"), timeoutMs: t.pageMs, timings });
        if (Date.now() - started > 90_000) notices.push(`Relatório de vendas demorou ${Math.round((Date.now() - started) / 60_000)} min (${timings.join(", ")})`);
        await emit({ step: "SALES_REPORT", status: "SUCCESS" });
      } catch (raw) {
        const msg = toAutomationError(raw, "DOWNLOAD_TIMEOUT", input.password).message;
        notices.push(`Relatório de vendas não gerado: ${msg}`);
        await emit({ step: "SALES_REPORT", status: "FAILED", message: msg });
      }
    }

    return {
      environment: session.environment, company: session.company, notices, accountant, archiveCnpj, results, salesReport,
      totalFound: results.reduce((s, r) => s + r.found, 0), files: results.flatMap((r) => r.files),
    };
  });
}

function toAutomationError(raw: unknown, timeoutCode: ErrorCode, secret: string): AutomationError {
  if (raw instanceof AutomationError) return new AutomationError(raw.code, redact(raw.message, [secret]), { cause: raw.cause });
  const msg = redact(raw instanceof Error ? raw.message.split("\n")[0]! : String(raw), [secret]);
  const isTimeout = raw instanceof Error && raw.name === "TimeoutError";
  const code: ErrorCode = isTimeout ? timeoutCode : "UNKNOWN";
  return new AutomationError(code in ERROR_CODES ? code : "UNKNOWN", msg, { cause: raw });
}

const safeUrl = (p: Page) => { try { return p.url().replace(/[?#].*$/, ""); } catch { return ""; } };

async function screenshot(page: Page, i: CollectInput, name: string): Promise<string | undefined> {
  try {
    const dir = join(i.errorsDir, sanitizeFilename(i.clientId), sanitizeFilename(i.executionCode));
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${sanitizeFilename(name)}.png`);
    await page.screenshot({ path, fullPage: true, timeout: 10_000 });
    return path;
  } catch {
    return undefined; // screenshot nunca mascara o erro original
  }
}
