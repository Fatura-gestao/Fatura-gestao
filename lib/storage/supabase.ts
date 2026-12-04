import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { StorageProvider } from "./types";

/**
 * Supabase Storage via API REST (/storage/v1/object). Usa a service role key (só no backend/worker).
 * ⚠ Escrito pela documentação da API e testado contra um servidor falso; ainda não contra um projeto Supabase real.
 */
export class SupabaseStorage implements StorageProvider {
  readonly name = "supabase";
  constructor(private readonly cfg: { url: string; serviceKey: string; bucket: string; timeoutMs?: number }) {}

  /** Só a origem (https://xxxx.supabase.co): ignora barra final e sufixos colados no segredo, como /rest/v1 ou /storage/v1. */
  private base() { try { return new URL(this.cfg.url.trim()).origin; } catch { return this.cfg.url.trim().replace(/\/+$/, ""); } }
  private url(key: string) { return `${this.base()}/storage/v1/object/${this.cfg.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`; }
  private headers(extra: Record<string, string> = {}) { return { Authorization: `Bearer ${this.cfg.serviceKey}`, apikey: this.cfg.serviceKey, ...extra }; }
  private signal() { return AbortSignal.timeout(this.cfg.timeoutMs ?? 120_000); }

  async put(key: string, localPath: string, contentType = "application/octet-stream"): Promise<void> {
    const size = (await stat(localPath)).size;
    const res = await fetch(this.url(key), {
      method: "POST",
      headers: this.headers({ "content-type": contentType, "content-length": String(size), "x-upsert": "true" }),
      body: Readable.toWeb(createReadStream(localPath)) as unknown as BodyInit,
      // @ts-expect-error duplex é exigido pelo Node para corpo em stream
      duplex: "half",
      signal: this.signal(),
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
      const hint = res.status === 404 ? ` — confira se o bucket "${this.cfg.bucket}" existe no Supabase (Storage) e se o segredo STORAGE_BUCKET tem exatamente esse nome` : "";
      throw new Error(`Supabase Storage put falhou: HTTP ${res.status} ${body}${hint}`);
    }
  }
  async getToFile(key: string, localPath: string): Promise<void> {
    const res = await fetch(this.url(key), { headers: this.headers(), signal: this.signal() });
    if (!res.ok || !res.body) throw new Error(`Supabase Storage get falhou: HTTP ${res.status}`);
    await mkdir(dirname(localPath), { recursive: true });
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(localPath));
  }
  async delete(key: string): Promise<void> {
    const res = await fetch(this.url(key), { method: "DELETE", headers: this.headers(), signal: this.signal() });
    if (!res.ok && res.status !== 404 && res.status !== 400) throw new Error(`Supabase Storage delete falhou: HTTP ${res.status}`);
  }
  async exists(key: string): Promise<boolean> {
    const res = await fetch(this.url(key), { method: "HEAD", headers: this.headers(), signal: this.signal() });
    return res.ok;
  }
  async ping(): Promise<void> {
    const res = await fetch(`${this.cfg.url.replace(/\/+$/, "")}/storage/v1/bucket/${this.cfg.bucket}`, { headers: this.headers(), signal: this.signal() });
    if (!res.ok) throw new Error(`Bucket indisponível: HTTP ${res.status}`);
  }
}
