import { vi } from "vitest";
import type { ArtifactRow, ClientDetail, ClientRow, ExecutionDetail, ExecutionRow, PanelApi, PendingSend, Role, SettingsRow, UserRow } from "../../panel/src/api/types";

export const SETTINGS: SettingsRow = {
  collection_day_start: 1, collection_day_end: null, send_day_start: 1, send_day_end: 2, send_month_offset: 1, process_time: "02:00:00", timezone: "America/Sao_Paulo",
  process_weekends: false, process_holidays: false, non_business_policy: "next_business_day", max_attempts: 3, retention_days: 7, error_retention_days: 30,
  states_to_collect: ["APROVADO", "CANCELADO"], allow_homologation: false, notify_when_empty: false, attach_report_pdf: true, send_mode: "MANUAL",
  email_subject_template: "XMLs - {{cliente}}", email_body_template: "x", max_email_bytes: 20971520,
};
export const CLIENT_A: ClientRow = {
  id: "c-a", name: "Supermercado Exemplo", legal_name: null, cnpj: "12345678000195", system_url: "https://app.faturagestao.com.br", accounting_email: "cadastrado@contab.test",
  extra_emails: [], recipient_source: "REMOTE_PREFERRED", remote_accountant_email: "do-sistema@contab.test", remote_accountant_checked_at: "2026-12-02T05:10:00Z", active: true, send_month_offset: 1, last_execution: null,
};
export const CLIENT_B: ClientRow = { ...CLIENT_A, id: "c-b", name: "Oficina Teste", cnpj: "98765432000198", accounting_email: null, remote_accountant_email: null, remote_accountant_checked_at: null, send_month_offset: null };

const base = (o: Partial<ExecutionRow>): ExecutionRow => ({
  id: "e1", code: "EXEC-2026-000001", client_id: "c-a", client_name: "Supermercado Exemplo", cnpj: "12345678000195", competency_month: 11, competency_year: 2026,
  status: "SUCCESS", stage: "SENT", trigger: "scheduled", attempt: 1, max_attempts: 3, total_files: 5, downloaded_files: 5, sent_files: 5, expected_files: 5,
  error_code: null, error_stage: null, error_message: null, started_at: "2026-12-02T05:00:00Z", finished_at: "2026-12-02T05:07:00Z", created_at: "2026-12-02T05:00:00Z",
  recipient_email: "do-sistema@contab.test", recipient_source: "REMOTE", remote_notice: null, remote_auto_send: false, parent_execution_id: null, ...o,
});
export const EXEC_OK = base({});
export const EXEC_EMPTY = base({ id: "e2", code: "EXEC-2026-000002", client_id: "c-b", client_name: "Oficina Teste", cnpj: "98765432000198", total_files: 0, downloaded_files: 0, sent_files: 0, expected_files: 0, recipient_email: null, recipient_source: null });
export const EXEC_FAIL = base({ id: "e3", code: "EXEC-2026-000003", status: "FAILED", stage: "EMAIL_ERROR", sent_files: 0, error_code: "EMAIL_PROVIDER_ERROR", error_stage: "EMAIL_ERROR", error_message: "Erro SMTP: temporário", attempt: 3, remote_notice: "Plano do cliente expira em 2 dia(s)" });

export const PENDING_A: PendingSend = {
  client_id: "c-a", client_name: "Supermercado Exemplo", cnpj: "12345678000195", year: 2026, month: 11, competency_status: "COLLECTED",
  accounting_email: "cadastrado@contab.test", extra_emails: [], recipient_source: "REMOTE_PREFERRED", remote_accountant_email: "do-sistema@contab.test",
  zip_count: 2, xml_count: 120, pdf_count: 2, total_bytes: 3_400_000, collected_at: "2026-12-01T05:07:00Z", send_queued: false, last_send_error: null, extras: [{ id: "x1", name: "SPED Fiscal 11-2026.txt", size: 1_200_000 }],
};
export const PENDING_B: PendingSend = {
  ...PENDING_A, client_id: "c-b", client_name: "Oficina Teste", cnpj: "98765432000198", accounting_email: null, remote_accountant_email: null,
  zip_count: 1, xml_count: 7, pdf_count: 1, last_send_error: "Erro SMTP: temporário", extras: [],
};
export const ARTIFACTS: ArtifactRow[] = [
  { id: "a1", kind: "ZIP", display_name: "Supermercado Exemplo - 11-2026 - Autorizado.zip", document_state: "APROVADO", part_number: 1, part_total: 1, xml_count: 5, file_size: 2_500_000, status: "SENT", storage_path: "c-a/2026/11/E/a.zip", sent_at: "2026-12-02T05:07:00Z", deleted_at: null },
  { id: "a2", kind: "REPORT_PDF", display_name: "Supermercado Exemplo - 11-2026 - Autorizado.pdf", document_state: "APROVADO", part_number: 1, part_total: 1, xml_count: 0, file_size: 90_000, status: "SENT", storage_path: null, sent_at: "2026-12-02T05:07:00Z", deleted_at: "2026-12-10T00:00:00Z" },
];

/** API em memória: registra chamadas e permite simular falhas. */
export function makeFakeApi(role: Role | null = "admin", over: Partial<PanelApi> = {}) {
  let signedIn = role !== null;
  const executions = [EXEC_OK, EXEC_EMPTY, EXEC_FAIL];
  const api = {
    getSession: vi.fn(async () => (signedIn ? { email: "pessoa@empresa.test", role: role ?? "viewer" } : null)),
    signIn: vi.fn(async (email: string, pw: string) => {
      if (pw !== "certa") throw new Error("Invalid login credentials");
      signedIn = true; return { email, role: role ?? "admin" };
    }),
    signOut: vi.fn(async () => { signedIn = false; }),
    dashboard: vi.fn(async () => ({
      stats: { clients_active: 2, clients_without_rule: 1, queued: 0, running: 0, sent_today: 1, pending_send: 1, errors: 1, notices: 1 }, queue: [], attention: [EXEC_FAIL],
    })),
    listClients: vi.fn(async () => [CLIENT_A, { ...CLIENT_B, last_execution: { status: "SUCCESS", stage: "SENT", competency_month: 11, competency_year: 2026, created_at: "x", total_files: 0 } }]),
    getClient: vi.fn(async (id: string): Promise<ClientDetail> => ({
      client: id === "c-a" ? CLIENT_A : CLIENT_B, settings: SETTINGS, executions,
      credentials: { username: "usuario-fatura", last_test_at: "2026-12-01T10:00:00Z", last_test_status: "OK", last_test_message: "Acesso OK (Produção)" },
    })),
    saveClient: vi.fn(async () => "c-new"),
    saveSettings: vi.fn(async () => {}),
    setCredentials: vi.fn(async () => {}),
    testAccess: vi.fn(async () => {}),
    requestTestAll: vi.fn(async () => 2),
    enqueueAll: vi.fn(async () => ({ queued: 3, skipped: 1 })),
    runNow: vi.fn(async () => ({ id: "e9", code: "EXEC-2026-000009" })),
    listExecutions: vi.fn(async (f) => executions.filter((e) => !f.status || f.status.includes(e.status))),
    getExecution: vi.fn(async (id: string): Promise<ExecutionDetail> => ({
      execution: executions.find((e) => e.id === id) ?? EXEC_OK,
      steps: [
        { id: "s1", step: "LOGIN", status: "SUCCESS", started_at: "2026-12-02T05:00:01Z", finished_at: null, message: null, attempt: 1 },
        { id: "s2", step: "DOWNLOAD_APROVADO", status: "SUCCESS", started_at: "2026-12-02T05:03:00Z", finished_at: null, message: null, attempt: 1 },
        { id: "s3", step: "DOWNLOAD_CANCELADO", status: "SKIPPED", started_at: null, finished_at: null, message: "Nenhum arquivo encontrado", attempt: 1 },
      ],
      artifacts: ARTIFACTS,
      deliveries: [{ id: "d1", part_number: 1, part_total: 1, recipient: "do-sistema@contab.test", subject: "s", status: "SENT", attachment_count: 2, provider_message_id: "<abc@zoho>", sent_at: "2026-12-02T05:07:00Z", error_message: null, attempts: 1 }],
      logs: role === "admin" ? [{ id: 1, ts: "2026-12-02T05:00:00Z", level: "INFO", event: "EXECUTION_STARTED", stage: null, message: "tentativa 1/3" }] : [],
    })),
    pendingSends: vi.fn(async () => [PENDING_A, PENDING_B]),
    requestSend: vi.fn(async () => {}),
    addAttachment: vi.fn(async () => {}),
    removeAttachment: vi.fn(async () => {}),
    requestSendAll: vi.fn(async () => 2),
    retry: vi.fn(async () => ({ id: "e10", code: "EXEC-2026-000010" })),
    cancel: vi.fn(async () => "CANCELLED" as const),
    downloadUrl: vi.fn(async () => "https://signed.example/arquivo.zip?token=x"),
    listUsers: vi.fn(async (): Promise<UserRow[]> => [{ id: "u1", email: "pessoa@empresa.test", role: "admin", active: true }, { id: "u2", email: "leitor@empresa.test", role: "viewer", active: true }]),
    setUser: vi.fn(async () => {}),
    ...over,
  } satisfies PanelApi;
  return api;
}
