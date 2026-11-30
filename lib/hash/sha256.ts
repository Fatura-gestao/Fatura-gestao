import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

/** Hash por stream: não carrega o arquivo inteiro na memória (§73). */
export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(path)
      .on("error", reject)
      .on("data", (c) => h.update(c))
      .on("end", () => resolve(h.digest("hex")));
  });
}

export const sha256Buffer = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");
