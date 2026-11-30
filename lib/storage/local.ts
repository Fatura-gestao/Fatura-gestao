import { createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { StorageProvider } from "./types";

/** Disco local. Serve para dev/teste e para worker em VM com disco persistente. NÃO serve em containers efêmeros. */
export class LocalStorage implements StorageProvider {
  readonly name = "local";
  private readonly root: string;
  constructor(root: string) { this.root = resolve(root); }

  /** Resolve a chave e garante que não escapa de `root` (path traversal). */
  private path(key: string): string {
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root + sep)) throw new Error("Chave de storage inválida");
    return p;
  }
  async put(key: string, localPath: string): Promise<void> {
    const dest = this.path(key);
    await mkdir(dirname(dest), { recursive: true });
    await pipeline(createReadStream(localPath), createWriteStream(dest));
  }
  async getToFile(key: string, localPath: string): Promise<void> {
    await mkdir(dirname(localPath), { recursive: true });
    await pipeline(createReadStream(this.path(key)), createWriteStream(localPath));
  }
  async delete(key: string): Promise<void> { await rm(this.path(key), { force: true }); }
  async exists(key: string): Promise<boolean> { return access(this.path(key)).then(() => true, () => false); }
  async ping(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const probe = join(this.root, ".health");
    await writeFile(probe, "ok");
    await stat(probe);
  }
}
