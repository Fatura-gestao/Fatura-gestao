import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MASKED_SECRET, decryptSecret, encryptSecret, keyRingFromEnv, secretKeyVersion } from "@/lib/crypto/secrets";

const k1 = randomBytes(32).toString("base64");
const k2 = randomBytes(32).toString("base64");

describe("secrets AES-256-GCM", () => {
  const ring = keyRingFromEnv({ ENCRYPTION_KEY: k1 });
  it("ida e volta, incluindo unicode", () => {
    for (const s of ["abc123", "sênha ção ✓ 😀", "a".repeat(500)]) {
      expect(decryptSecret(encryptSecret(s, ring), ring)).toBe(s);
    }
  });
  it("IV aleatório: mesmo texto gera cifras diferentes", () => {
    expect(encryptSecret("x", ring)).not.toBe(encryptSecret("x", ring));
  });
  it("o texto puro não aparece no payload", () => {
    expect(encryptSecret("SenhaSecreta!", ring)).not.toContain("SenhaSecreta");
  });
  it("detecta adulteração", () => {
    const p = encryptSecret("abc", ring).split(":");
    p[3] = Buffer.from("zzz").toString("base64url");
    expect(() => decryptSecret(p.join(":"), ring)).toThrow();
  });
  it("chave errada falha (nunca devolve lixo)", () => {
    const other = keyRingFromEnv({ ENCRYPTION_KEY: k2 });
    expect(() => decryptSecret(encryptSecret("abc", ring), other)).toThrow();
  });
  it("rotação de chave: v2 atual, v1 ainda decifra", () => {
    const old = encryptSecret("abc", ring);
    const rotated = keyRingFromEnv({ ENCRYPTION_KEY: k2, ENCRYPTION_KEY_VERSION: "2", ENCRYPTION_KEY_PREVIOUS: `1:${k1}` });
    expect(decryptSecret(old, rotated)).toBe("abc");
    expect(secretKeyVersion(encryptSecret("abc", rotated))).toBe(2);
  });
  it("exige chave de 32 bytes e presente", () => {
    expect(() => keyRingFromEnv({})).toThrow();
    expect(() => keyRingFromEnv({ ENCRYPTION_KEY: "curta" })).toThrow();
  });
  it("máscara", () => expect(MASKED_SECRET).toBe("************"));
});
