import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { repackIntoParts } from "@/lib/pipeline/repack";

const noise = (seed: string, n: number) => { let o = "", h = seed; while (o.length < n) { h = createHash("sha256").update(h).digest("hex"); o += h; } return o.slice(0, n); };
function setup(count: number, size: number) {
  const dir = mkdtempSync(join(tmpdir(), "rp-"));
  const files = Array.from({ length: count }, (_, i) => {
    const filename = `nota-${String(i).padStart(3, "0")}.xml`;
    const data = `<?xml version="1.0"?><NFe>${noise(String(i), size)}</NFe>`;
    writeFileSync(join(dir, filename), data);
    return { path: join(dir, filename), filename, hash: createHash("sha256").update(data).digest("hex") };
  });
  return { dir, files };
}

describe("repackIntoParts", () => {
  it("divide respeitando o limite, sem perder nem repetir XML, conteúdo intacto", async () => {
    const { dir, files } = setup(20, 20_000);
    const parts = await repackIntoParts(files, { maxBytes: 40_000, outDir: join(dir, "out"), prefix: "p" });
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) expect(p.size).toBeLessThanOrEqual(40_000);
    const names = parts.flatMap((p) => Object.keys(unzipSync(new Uint8Array(readFileSync(p.path)))));
    expect(names.sort()).toEqual(files.map((f) => f.filename).sort());
    expect(parts.reduce((n, p) => n + p.xmlCount, 0)).toBe(20);
    // conteúdo byte a byte
    const first = unzipSync(new Uint8Array(readFileSync(parts[0]!.path)));
    const name = Object.keys(first)[0]!;
    expect(Buffer.from(first[name]!).equals(readFileSync(join(dir, name)))).toBe(true);
    expect(parts.flatMap((p) => p.hashes).sort()).toEqual(files.map((f) => f.hash).sort());
  });
  it("cabe numa parte só quando o limite é folgado", async () => {
    const { dir, files } = setup(5, 1_000);
    expect(await repackIntoParts(files, { maxBytes: 1_000_000, outDir: join(dir, "o"), prefix: "p" })).toHaveLength(1);
  });
  it("um XML sozinho maior que o limite ⇒ EMAIL_ATTACHMENT_TOO_LARGE", async () => {
    const { dir, files } = setup(1, 50_000);
    await expect(repackIntoParts(files, { maxBytes: 5_000, outDir: join(dir, "o"), prefix: "p" })).rejects.toMatchObject({ code: "EMAIL_ATTACHMENT_TOO_LARGE" });
  });
});
