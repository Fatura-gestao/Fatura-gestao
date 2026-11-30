import { resolve } from "node:path";
import { chromium } from "playwright";
import { describe, expect, it } from "vitest";
import { encryptPasswordForWorker } from "@/lib/crypto/rsa-web";
import { decryptSecret, keyRingFromEnv } from "@/lib/crypto/secrets";

describe("tools/gerar-chaves.html (roda offline no navegador, sem rede)", () => {
  it("gera ENCRYPTION_KEY válida e um par RSA que funciona de ponta a ponta; cada geração é diferente", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const requests: string[] = [];
      page.on("request", (r) => { if (!r.url().startsWith("file:") && !r.url().startsWith("data:")) requests.push(r.url()); });
      await page.goto("file://" + resolve("tools/gerar-chaves.html"));
      const read = async (previous = "") => {
        await page.getByRole("button", { name: "Gerar chaves" }).click();
        await page.waitForFunction((p) => { const v = (document.getElementById("k1") as HTMLTextAreaElement).value; return v !== "" && v !== p; }, previous);
        return { aes: await page.inputValue("#k1"), pem: await page.inputValue("#k2"), pub: await page.inputValue("#k3"), oneLine: await page.inputValue("#k4") };
      };
      const a = await read();
      const b = await read(a.aes);
      expect(Buffer.from(a.aes, "base64")).toHaveLength(32);
      expect(a.aes).not.toBe(b.aes);
      expect(a.pem).toMatch(/^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----$/);
      expect(a.oneLine).not.toContain("\n");
      // a chave pública cifra, a privada (PEM em várias linhas OU em uma linha) decifra
      const enc = await encryptPasswordForWorker("senha-do-cliente", a.pub);
      for (const pem of [a.pem, a.oneLine]) expect(decryptSecret(enc, keyRingFromEnv({ ENCRYPTION_KEY: a.aes, RSA_PRIVATE_KEY: pem }))).toBe("senha-do-cliente");
      // um par não abre o outro
      expect(() => decryptSecret(enc, keyRingFromEnv({ ENCRYPTION_KEY: b.aes, RSA_PRIVATE_KEY: b.pem }))).toThrow();
      expect(requests).toEqual([]); // nada saiu para a internet
    } finally { await browser.close(); }
  });
});
