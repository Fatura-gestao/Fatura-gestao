import type { Page, Locator } from "playwright";

/**
 * TODOS os seletores do site externo ficam aqui (§65). Se o site mudar, só este arquivo muda.
 *
 * Origem: prints do fluxo real (texto visível dos rótulos/botões). Preferência por papel+nome acessível
 * e rótulo (resistem a mudança de CSS). Os `.or(...)` são fallbacks.
 *
 * ⚠ STATUS: ainda NÃO validados contra o HTML real do site (o ambiente de desenvolvimento não alcança o
 * domínio). Validar com `npm run smoke` num ambiente com acesso, ou colando o HTML dos campos.
 *
 * ⛔ DE PROPÓSITO não existem seletores para "Enviar todos os arquivos" nem "Enviar Arquivos de XML …":
 * a automação NUNCA deve clicar neles (Enviar dispara e-mail pelo sistema do cliente).
 * Há um teste que garante que esses textos não aparecem em código de clique.
 * "Gerar PDF" É usado: abre o "Relatório de XMLs" (HTML) que é convertido em PDF (visto no vídeo do fluxo).
 */
const btn = (p: Page, name: string | RegExp): Locator =>
  p.getByRole("button", { name }).or(p.getByRole("link", { name })).first();

export const sel = {
  login: {
    user: (p: Page) =>
      p.getByLabel("Login", { exact: true }).or(p.locator('input[type="email"], input[name="login"], input[name="email"], input[name="username"]')).first(),
    password: (p: Page) => p.getByLabel("Senha", { exact: true }).or(p.locator('input[type="password"]')).first(),
    remember: (p: Page) => p.getByLabel("Lembrar-me"),
    submit: (p: Page) => p.getByRole("button", { name: "Login", exact: true }),
    /** Texto exato visto no print 1. */
    invalidCredentials: (p: Page) => p.getByText(/Credencial\(s\) incorreta\(s\)/i).first(),
    /** CAPTCHA / 2FA: nunca burlar — só detectar (§64). Heurística, não vista nos prints. */
    captcha: (p: Page) => p.locator('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile').first(),
    twoFactor: (p: Page) =>
      p.locator('input[autocomplete="one-time-code"]').or(p.getByText(/c[óo]digo de verifica[çc][ãa]o|autentica[çc][ãa]o em dois fatores/i)).first(),
  },
  /** Cabeçalho exibido após o login (prints 2–5). Usado para provar "autenticado". */
  header: {
    environment: (p: Page) => p.getByText(/Ambiente:\s*(Produ|Homolog)/i).first(),
    company: (p: Page) => p.getByText(/^\s*Empresa:/i).first(),
  },
  /** Configurações → Dados do contador (`/escritorio`, visto na barra de status do print). */
  accountant: {
    path: "/escritorio",
    /** Prova que a tela abriu: rótulos do formulário (no site real os <label> não são ligados aos campos — print 05/12/2026). */
    anchor: (p: Page) => p.getByText(/^\s*(Raz[aã]o Social|Nome Fantasia|Inscri[cç][aã]o Estadual|CRC)\s*$/i).filter({ visible: true }).first(),
    email: (p: Page) => p.getByLabel("Email", { exact: true }).or(p.locator("xpath=//*[normalize-space(text())='Email' or normalize-space(text())='E-mail']/following::input[1]")).first(),
    /** Chave "Envio Xml automático": se LIGADA, o sistema do cliente também envia os XMLs ao contador. */
    autoSend: (p: Page) => p.getByLabel(/Envio Xml autom[aá]tico/i)
      .or(p.locator("xpath=//*[starts-with(normalize-space(text()),'Envio Xml')]/following::input[@type='checkbox'][1]")).first(),
    /** Menu lateral: Configurações → Dados do contador (caso o endereço mude). */
    menuItem: (p: Page) => p.getByRole("link", { name: /Dados do contador/i }).or(p.getByText(/^\s*Dados do contador\s*$/i)).first(),
  },
  /** Pop-up que cobre a tela após o login (vídeo): "Atenção — Realize o pagamento do plano, faltam N dia(s)…". */
  modal: {
    planWarning: (p: Page) => p.getByText(/Realize o pagamento do plano/i).first(),
    later: (p: Page) => p.getByRole("button", { name: /Ver depois/i }).first(),
  },
  menu: {
    settings: (p: Page) => p.getByText("Configurações", { exact: true }).first(),
    sendXml: (p: Page) => p.getByText("Enviar XML", { exact: true }).first(), // print 2 (link /enviarXml)
  },
  xml: {
    path: "/enviarXml", // confirmado na barra de status do print 2
    heading: (p: Page) => p.getByText(/ENVIAR XML PARA O ESCRIT[ÓO]RIO/i).first(),
    dateStart: (p: Page) => p.getByLabel("Data Inicial").first(),
    dateEnd: (p: Page) => p.getByLabel("Data Final").first(),
    /**
     * Candidatos ao campo de data, do mais ao menos específico (o 1º que existir na página é usado):
     * <input> com nome/id data_inicial|dataInicial (a URL do site é /enviarXml/filtro?data_inicial=…), <input> associado ao rótulo,
     * o rótulo "solto" e, por fim, o placeholder.
     */
    dateCandidates: (p: Page, which: "start" | "end"): Locator[] => {
      const [snake, camel, label, word] = which === "start" ? ["data_inicial", "dataInicial", "Data Inicial", "inicial"] : ["data_final", "dataFinal", "Data Final", "final"];
      return [
        p.locator(`input[name="${snake}" i], input[id="${snake}" i], input[name="${camel}" i], input[id="${camel}" i]`),
        p.locator("input").and(p.getByLabel(label)),
        p.getByLabel(label),
        p.locator(`input[placeholder*="${word}" i]`),
      ];
    },
    state: (p: Page) => p.getByLabel("Estado").or(p.locator("select")).first(),
    search: (p: Page) => btn(p, "Buscar Arquivos"),
    empty: (p: Page) => p.getByText(/Nenhum arquivo encontrado/i).first(),
    /** Uma seção por tipo de documento: "Total de arquivos de NFe|NFCe|Compra fiscal: N". */
    totals: (p: Page) => p.getByText(/Total de arquivos de/i),
    /** "NFCe: Exibindo os primeiros 200 registros de um total de 714…" */
    truncationBanner: (p: Page) => p.getByText(/Exibindo os primeiros/i).first(),
    generatePdf: (p: Page) => btn(p, "Gerar PDF"),
    cancelledBanner: (p: Page) => p.getByText(/Filtrando os documentos cancelados/i).first(), // print 6
    downloadAll: (p: Page) => btn(p, "Baixar todos os arquivos"),
    /**
     * Botões por tipo de documento ("Baixar Arquivos de XML NFCe | NFe | Compra fiscal"). Cada um só existe quando há arquivos
     * daquele tipo; "Baixar" no começo do texto evita confundir com "Enviar Arquivos de XML …" (que NUNCA é clicado).
     */
    downloadType: (p: Page, kind: "NFCE" | "NFE" | "NFSE" | "COMPRA_FISCAL"): Locator => {
      const re = kind === "NFCE" ? /Baixar\s+Arquivos\s+de\s+XML\s+NFC-?e\b/i : kind === "NFE" ? /Baixar\s+Arquivos\s+de\s+XML\s+NF-?e\b/i : kind === "NFSE" ? /Baixar\s+Arquivos\s+de\s+XML\s+NFS-?e\b/i : /Baixar\s+Arquivos\s+de\s+XML\s+Compra\s*fiscal/i;
      return p.getByRole("button", { name: re }).or(p.getByRole("link", { name: re })).or(p.getByText(re)).first();
    },
    /** Células das linhas (as colunas variam por tipo: ORIGEM/ID, NFCE, CLIENTE, VALOR, CHAVE, DATA…). */
    cells: (p: Page) => p.locator("td"),
  },
  /** Página aberta por "Gerar PDF": "Relatório de XMLs" (HTML) com botão "Imprimir / Salvar como PDF". */
  report: {
    heading: (p: Page) => p.getByText(/Relat[óo]rio de XMLs/i).first(),
  },
} as const;
