import type { Pool, PoolClient } from "pg";
import { decryptSecret, encryptSecret, secretKeyVersion, type KeyRing } from "@/lib/crypto/secrets";
import { isValidDocument, normalizeCnpj } from "./cnpj";

export type Db = Pool | PoolClient;

export type NewClient = {
  name: string; legalName?: string; cnpj: string; /** vazio = usar o e-mail lido no sistema do cliente */ accountingEmail?: string | null; extraEmails?: string[];
  recipientSource?: "REMOTE_PREFERRED" | "MANUAL_ONLY";
  systemUrl?: string; username: string; password: string;
};

/** Cria cliente + credenciais (senha cifrada) + configurações padrão, numa transação. */
export async function createClient(pool: Pool, input: NewClient, ring: KeyRing): Promise<string> {
  if (!isValidDocument(input.cnpj)) throw new Error("CPF/CNPJ inválido");
  const db = await pool.connect();
  try {
    await db.query("begin");
    const { rows } = await db.query(
      `insert into clients (name, legal_name, cnpj, accounting_email, extra_emails, system_url, recipient_source)
       values ($1,$2,$3,$4,$5, coalesce($6, 'https://app.faturagestao.com.br'), coalesce($7, 'REMOTE_PREFERRED')) returning id`,
      [input.name, input.legalName ?? null, normalizeCnpj(input.cnpj), input.accountingEmail ?? null, input.extraEmails ?? [], input.systemUrl ?? null, input.recipientSource ?? null],
    );
    const id = rows[0].id as string;
    const enc = encryptSecret(input.password, ring);
    await db.query("insert into client_credentials (client_id, username, encrypted_password, key_version) values ($1,$2,$3,$4)", [id, input.username, enc, secretKeyVersion(enc)]);
    await db.query("insert into client_settings (client_id) values ($1)", [id]);
    await db.query("commit");
    return id;
  } catch (e) {
    await db.query("rollback");
    throw e;
  } finally {
    db.release();
  }
}

export type ClientRuntime = {
  id: string; name: string; cnpj: string; systemUrl: string; accountingEmail: string | null; extraEmails: string[];
  recipientSource: "REMOTE_PREFERRED" | "MANUAL_ONLY"; remoteAccountantEmail: string | null; // lido em "Dados do contador"
  username: string; password: string; // senha decifrada: SÓ no worker, nunca logar/serializar
  settings: {
    collectionDayStart: number; collectionDayEnd: number | null; sendDayStart: number; sendDayEnd: number; sendMonthOffset: number | null;
    processWeekends: boolean; processHolidays: boolean; nonBusinessPolicy: "skip" | "next_business_day";
    processTime: string; timezone: string; maxAttempts: number; retentionDays: number; errorRetentionDays: number;
    statesToCollect: ("APROVADO" | "CANCELADO")[]; allowHomologation: boolean; notifyWhenEmpty: boolean; attachReportPdf: boolean; sendMode: "MANUAL" | "AUTO";
    emailSubjectTemplate: string; emailBodyTemplate: string; maxEmailBytes: number;
  };
};

export async function loadClientRuntime(db: Db, clientId: string, ring: KeyRing): Promise<ClientRuntime> {
  const { rows } = await db.query(
    `select c.*, cr.username, cr.encrypted_password, s.*
       from clients c join client_credentials cr on cr.client_id = c.id join client_settings s on s.client_id = c.id
      where c.id = $1`, [clientId]);
  const r = rows[0];
  if (!r) throw new Error("Cliente sem credenciais/configurações");
  return {
    id: r.id, name: r.name, cnpj: r.cnpj, systemUrl: r.system_url, accountingEmail: r.accounting_email, extraEmails: r.extra_emails, recipientSource: r.recipient_source, remoteAccountantEmail: r.remote_accountant_email,
    username: r.username, password: decryptSecret(r.encrypted_password, ring),
    settings: {
      collectionDayStart: r.collection_day_start, collectionDayEnd: r.collection_day_end, sendDayStart: r.send_day_start, sendDayEnd: r.send_day_end,
      sendMonthOffset: r.send_month_offset, processWeekends: r.process_weekends, processHolidays: r.process_holidays, nonBusinessPolicy: r.non_business_policy,
      processTime: String(r.process_time).slice(0, 5), timezone: r.timezone, maxAttempts: r.max_attempts, retentionDays: r.retention_days,
      errorRetentionDays: r.error_retention_days, statesToCollect: r.states_to_collect, allowHomologation: r.allow_homologation,
      notifyWhenEmpty: r.notify_when_empty, attachReportPdf: r.attach_report_pdf, sendMode: r.send_mode, emailSubjectTemplate: r.email_subject_template,
      emailBodyTemplate: r.email_body_template, maxEmailBytes: Number(r.max_email_bytes),
    },
  };
}
