import { constants, createCipheriv, createDecipheriv, privateDecrypt, randomBytes } from "node:crypto";

/**
 * Criptografia de credenciais: AES-256-GCM, formato "v<versão>:<iv>:<tag>:<dados>" (base64url).
 * A versão permite rotacionar a chave sem perder acesso aos dados antigos.
 */

const ALGO = "aes-256-gcm";
const IV_BYTES = 12;

export type KeyRing = {
  current: number;
  keys: Record<number, Buffer>;
  /** Chave privada RSA (PEM PKCS#8): decifra senhas cifradas no navegador ("rsa1:"). Só o worker a tem. */
  rsaPrivateKey?: string;
};

export function parseKey(b64: string): Buffer {
  const key = Buffer.from(b64, "base64");
  if (key.length !== 32) {
    throw new Error("ENCRYPTION_KEY deve ter 32 bytes em base64 (gere com: openssl rand -base64 32)");
  }
  return key;
}

/**
 * ENCRYPTION_KEY = chave atual (versão 1 por padrão, ou ENCRYPTION_KEY_VERSION).
 * ENCRYPTION_KEY_PREVIOUS = "2:base64,1:base64" para decifrar dados antigos.
 */
export function keyRingFromEnv(env: Record<string, string | undefined> = process.env): KeyRing {
  const raw = env.ENCRYPTION_KEY;
  if (!raw) throw new Error("ENCRYPTION_KEY não configurada");
  const current = Number(env.ENCRYPTION_KEY_VERSION ?? "1");
  const keys: Record<number, Buffer> = { [current]: parseKey(raw) };
  for (const part of (env.ENCRYPTION_KEY_PREVIOUS ?? "").split(",").filter(Boolean)) {
    const [v, k] = part.split(":");
    if (!v || !k) throw new Error("ENCRYPTION_KEY_PREVIOUS inválida (esperado versao:base64,...)");
    keys[Number(v)] = parseKey(k);
  }
  const pem = env.RSA_PRIVATE_KEY?.trim();
  return { current, keys, rsaPrivateKey: pem ? pem.replace(/\\n/g, "\n") : undefined };
}

export function encryptSecret(plain: string, ring: KeyRing): string {
  const key = ring.keys[ring.current];
  if (!key) throw new Error("Chave atual ausente no keyring");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v${ring.current}:${iv.toString("base64url")}:${tag.toString("base64url")}:${data.toString("base64url")}`;
}

export function decryptSecret(payload: string, ring: KeyRing): string {
  if (payload.startsWith("rsa1:")) {
    if (!ring.rsaPrivateKey) throw new Error("Senha cifrada no painel (rsa1) mas RSA_PRIVATE_KEY não está configurada");
    return privateDecrypt(
      { key: ring.rsaPrivateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from(payload.slice(5), "base64url"),
    ).toString("utf8");
  }
  const parts = payload.split(":");
  if (parts.length !== 4 || !parts[0]!.startsWith("v")) throw new Error("Formato de segredo inválido");
  const version = Number(parts[0]!.slice(1));
  const key = ring.keys[version];
  if (!key) throw new Error(`Sem chave para a versão ${version}`);
  const decipher = createDecipheriv(ALGO, key, Buffer.from(parts[1]!, "base64url"));
  decipher.setAuthTag(Buffer.from(parts[2]!, "base64url"));
  // Falha de autenticação (dado adulterado/chave errada) lança exceção — nunca devolve lixo.
  return Buffer.concat([decipher.update(Buffer.from(parts[3]!, "base64url")), decipher.final()]).toString("utf8");
}

export function secretKeyVersion(payload: string): number {
  if (payload.startsWith("rsa1:")) return 1;
  return Number(payload.split(":")[0]!.slice(1));
}

/** O que a interface pode mostrar no lugar da senha. */
export const MASKED_SECRET = "************";
