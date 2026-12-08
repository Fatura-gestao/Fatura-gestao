export type Role = "admin" | "viewer";
export type Session = { email: string; role: Role };

export type DashboardData = {
  clients_active: number; clients_without_rule: number; queued: number; running: number; sent_today: number; pending_send: number; errors: number; notices: number;
};

export type ExecutionRow = {
  id: string; code: string; client_id: string; client_name: string; cnpj: string;
  competency_month: number; competency_year: number; status: string; stage: string; trigger: string;
  attempt: number; max_attempts: number; total_files: number; downloaded_files: number; sent_files: number; expected_files: number | null;
  error_code: string | null; error_stage: string | null; error_message: string | null;
  started_at: string | null; finished_at: string | null; created_at: string;
  recipient_email: string | null; recipient_source: "REMOTE" | "MANUAL" | null;
  remote_notice: string | null; remote_auto_send: boolean | null; parent_execution_id: string | null;
};

export type StepRow = { id: string; step: string; status: string; started_at: string | null; finished_at: string | null; message: string | null; attempt: number };
export type ArtifactRow = {
  id: string; kind: "ZIP" | "REPORT_PDF" | "EXTRA"; display_name: string; document_state: "APROVADO" | "CANCELADO" | null; part_number: number; part_total: number;
  xml_count: number; file_size: number; status: "READY" | "SENT" | "DUPLICATE"; storage_path: string | null; sent_at: string | null; deleted_at: string | null;
};
export type DeliveryRow = {
  id: string; part_number: number; part_total: number; recipient: string; subject: string; status: string; attachment_count: number;
  provider_message_id: string | null; sent_at: string | null; error_message: string | null; attempts: number;
};
export type LogRow = { id: number; ts: string; level: string; event: string; stage: string | null; message: string | null };
export type ExecutionDetail = { execution: ExecutionRow; steps: StepRow[]; artifacts: ArtifactRow[]; deliveries: DeliveryRow[]; logs: LogRow[] };

export type ClientRow = {
  id: string; name: string; legal_name: string | null; cnpj: string; system_url: string; accounting_email: string | null; extra_emails: string[];
  recipient_source: "REMOTE_PREFERRED" | "MANUAL_ONLY"; remote_accountant_email: string | null; remote_accountant_checked_at: string | null; active: boolean;
  send_month_offset: number | null;
  last_execution: { status: string; stage: string; competency_month: number; competency_year: number; created_at: string; total_files: number } | null;
};
export type SettingsRow = {
  collection_day_start: number; collection_day_end: number | null; send_day_start: number; send_day_end: number; send_month_offset: number | null;
  process_time: string; timezone: string; process_weekends: boolean; process_holidays: boolean; non_business_policy: "skip" | "next_business_day";
  max_attempts: number; retention_days: number; error_retention_days: number; states_to_collect: ("APROVADO" | "CANCELADO")[];
  allow_homologation: boolean; notify_when_empty: boolean; attach_report_pdf: boolean; send_mode: "MANUAL" | "AUTO";
  email_subject_template: string; email_body_template: string; max_email_bytes: number;
};
export type CredentialsView = { username: string; last_test_at: string | null; last_test_status: "OK" | "FAILED" | null; last_test_message: string | null } | null;
export type ClientDetail = { client: ClientRow; settings: SettingsRow; credentials: CredentialsView; executions: ExecutionRow[] };
/** Competência coletada, guardada no painel, aguardando o comando de envio. */
export type PendingSend = {
  client_id: string; client_name: string; cnpj: string; year: number; month: number; competency_status: string;
  accounting_email: string | null; extra_emails: string[]; recipient_source: "REMOTE_PREFERRED" | "MANUAL_ONLY"; remote_accountant_email: string | null;
  zip_count: number; xml_count: number; pdf_count: number; total_bytes: number; collected_at: string | null;
  send_queued: boolean; last_send_error: string | null;
  /** Anexos extras (ex.: SPED Fiscal) que vão junto no e-mail. */
  extras: { id: string; name: string; size: number }[];
};
export type UserRow = { id: string; email: string; role: Role; active: boolean };

export type ExecutionFilters = { status?: string[]; clientId?: string; search?: string; year?: number; month?: number; limit?: number };

/** Tudo o que o painel faz. A implementação real fala com o Supabase (RLS + funções panel_*); os testes usam uma versão em memória. */
export interface PanelApi {
  getSession(): Promise<Session | null>;
  signIn(email: string, password: string): Promise<Session>;
  signOut(): Promise<void>;
  dashboard(): Promise<{ stats: DashboardData; queue: ExecutionRow[]; attention: ExecutionRow[] }>;
  listClients(): Promise<ClientRow[]>;
  getClient(id: string): Promise<ClientDetail>;
  saveClient(input: Record<string, unknown>): Promise<string>;
  saveSettings(clientId: string, patch: Partial<SettingsRow>): Promise<void>;
  /** A senha é cifrada AQUI (navegador) antes de sair; o banco só recebe "rsa1:…". */
  setCredentials(clientId: string, username: string, password: string): Promise<void>;
  testAccess(clientId: string): Promise<void>;
  /** Pede "Testar acesso + ler Dados do contador" de todos os clientes ativos com credenciais. Retorna quantos foram para a fila. */
  requestTestAll(): Promise<number>;
  /** Coloca na fila a coleta da competência para todos os clientes ativos com credenciais (pula os que já têm). */
  enqueueAll(year: number, month: number): Promise<{ queued: number; skipped: number }>;
  runNow(clientId: string, year: number, month: number, force: boolean): Promise<{ id: string; code: string }>;
  listExecutions(f: ExecutionFilters): Promise<ExecutionRow[]>;
  getExecution(id: string): Promise<ExecutionDetail>;
  /** Envios aguardando o comando do operador (arquivos já coletados e guardados). */
  pendingSends(): Promise<PendingSend[]>;
  /** Envia UMA competência; `recipient` (opcional) troca o destinatário só desta vez. */
  requestSend(clientId: string, year: number, month: number, recipient?: string): Promise<void>;
  /** Anexa um arquivo extra (ex.: SPED Fiscal) ao envio da competência. O arquivo sobe direto do navegador para o storage privado. */
  addAttachment(clientId: string, year: number, month: number, file: File): Promise<void>;
  removeAttachment(attachmentId: string): Promise<void>;
  /** Envia TODAS as competências aguardando. Retorna quantas foram colocadas na fila. */
  requestSendAll(): Promise<number>;
  /** Dispara o worker do GitHub na hora (opcional; devolve false se não estiver configurado ou falhar). */
  triggerWorker?(): Promise<boolean>;
  retry(executionId: string): Promise<{ id: string; code: string }>;
  cancel(executionId: string): Promise<"CANCELLED" | "REQUESTED" | "NOOP">;
  downloadUrl(artifact: ArtifactRow): Promise<string>;
  listUsers(): Promise<UserRow[]>;
  setUser(email: string, role: Role, active: boolean): Promise<void>;
}
