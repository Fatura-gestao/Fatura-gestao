import { generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MAX_PASSWORD_BYTES, encryptPasswordForWorker } from "@/lib/crypto/rsa-web";
import { decryptSecret, encryptSecret, keyRingFromEnv, secretKeyVersion } from "@/lib/crypto/secrets";

const pair = () => {
  const k = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { spki: k.publicKey.export({ type: "spki", format: "der" }).toString("base64"), pem: k.privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
};
const aes = () => randomBytes(32).toString("base64");

describe("senha cifrada no navegador (RSA-OAEP) e aberta pelo worker", () => {
  const k = pair();
  const ring = keyRingFromEnv({ ENCRYPTION_KEY: aes(), RSA_PRIVATE_KEY: k.pem });
  it("ida e volta, incluindo unicode e o limite de tamanho", async () => {
    for (const s of ["abc123", "sênha ção ✓", "x".repeat(MAX_PASSWORD_BYTES)]) {
      const enc = await encryptPasswordForWorker(s, k.spki);
      expect(enc).toMatch(/^rsa1:[A-Za-z0-9_-]+$/);
      expect(decryptSecret(enc, ring)).toBe(s);
    }
  });
  it("o texto puro não aparece e cada cifra é diferente (OAEP é aleatório)", async () => {
    const a = await encryptPasswordForWorker("SenhaSecreta", k.spki), b = await encryptPasswordForWorker("SenhaSecreta", k.spki);
    expect(a).not.toContain("SenhaSecreta");
    expect(a).not.toBe(b);
  });
  it("recusa senha vazia ou grande demais", async () => {
    await expect(encryptPasswordForWorker("", k.spki)).rejects.toThrow(/vazia/);
    await expect(encryptPasswordForWorker("x".repeat(MAX_PASSWORD_BYTES + 1), k.spki)).rejects.toThrow(/longa/);
  });
  it("chave privada errada ou ausente não abre (nunca devolve lixo)", async () => {
    const enc = await encryptPasswordForWorker("abc", k.spki);
    expect(() => decryptSecret(enc, keyRingFromEnv({ ENCRYPTION_KEY: aes(), RSA_PRIVATE_KEY: pair().pem }))).toThrow();
    expect(() => decryptSecret(enc, keyRingFromEnv({ ENCRYPTION_KEY: aes() }))).toThrow(/RSA_PRIVATE_KEY/);
    expect(() => decryptSecret("rsa1:AAAA", ring)).toThrow();
  });
  it("aceita a chave privada em UMA linha com \\n literal (como na ficha / secrets)", async () => {
    const oneLine = keyRingFromEnv({ ENCRYPTION_KEY: aes(), RSA_PRIVATE_KEY: k.pem.trim().replace(/\n/g, "\\n") });
    expect(decryptSecret(await encryptPasswordForWorker("ok", k.spki), oneLine)).toBe("ok");
  });
  it("o formato antigo (v1, AES) continua funcionando e a versão do rsa1 é 1", async () => {
    expect(decryptSecret(encryptSecret("velha", ring), ring)).toBe("velha");
    expect(secretKeyVersion("rsa1:xyz")).toBe(1);
  });
});
