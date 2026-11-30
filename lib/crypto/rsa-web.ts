/**
 * Cifra a senha do sistema do cliente NO NAVEGADOR com a chave PÚBLICA (RSA-OAEP, SHA-256).
 * Só o worker tem a chave privada. Funciona no navegador e no Node 20+ (WebCrypto).
 * Formato guardado: "rsa1:<base64url>". Limite do RSA-2048/OAEP-SHA256: 190 bytes de texto.
 */
const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64.replace(/\s+/g, "")), (c) => c.charCodeAt(0));
const bytesToB64url = (b: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const MAX_PASSWORD_BYTES = 190;

export async function encryptPasswordForWorker(plain: string, publicKeySpkiBase64: string): Promise<string> {
  const data = new TextEncoder().encode(plain);
  if (data.length === 0) throw new Error("Senha vazia");
  if (data.length > MAX_PASSWORD_BYTES) throw new Error(`Senha longa demais (máx. ${MAX_PASSWORD_BYTES} bytes)`);
  const key = await crypto.subtle.importKey("spki", b64ToBytes(publicKeySpkiBase64), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  return "rsa1:" + bytesToB64url(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, key, data));
}
