import { describe, expect, it } from "vitest";
import { parseRecipients, resolveRecipient } from "@/lib/domain/recipient";

describe("parseRecipients", () => {
  it("separa por ; , espaço; normaliza; remove inválidos e repetidos", () => {
    expect(parseRecipients("A@X.com; b@y.com, A@x.com  lixo  c@@d")).toEqual(["a@x.com", "b@y.com"]);
    expect(parseRecipients(null)).toEqual([]);
    expect(parseRecipients("")).toEqual([]);
    expect(parseRecipients("<a@x.com>")).toEqual([]); // formato com <> não é aceito como endereço cru
  });
});

describe("resolveRecipient — de onde vem o 'e-mail correto'", () => {
  it("padrão: usa o e-mail do sistema do cliente (Dados do contador)", () => {
    expect(resolveRecipient({ policy: "REMOTE_PREFERRED", remote: "real@x.com", registered: "velho@x.com" }))
      .toEqual({ to: "real@x.com", cc: [], source: "REMOTE", differsFromRegistered: true });
  });
  it("igual ao cadastrado: sem aviso de divergência", () => {
    expect(resolveRecipient({ policy: "REMOTE_PREFERRED", remote: "A@x.com", registered: "a@x.com" }).differsFromRegistered).toBe(false);
  });
  it("vários no sistema: o 1º recebe, os demais em cópia, mais os adicionais do cadastro, sem repetir", () => {
    expect(resolveRecipient({ policy: "REMOTE_PREFERRED", remote: "a@x.com; b@x.com", registered: null, extraCc: ["c@x.com", "a@x.com", "b@x.com"] }))
      .toMatchObject({ to: "a@x.com", cc: ["b@x.com", "c@x.com"], source: "REMOTE" });
  });
  it("não conseguiu ler no sistema ⇒ cai no cadastrado", () => {
    expect(resolveRecipient({ policy: "REMOTE_PREFERRED", remote: null, registered: "cad@x.com" })).toMatchObject({ to: "cad@x.com", source: "MANUAL", differsFromRegistered: false });
    expect(resolveRecipient({ policy: "REMOTE_PREFERRED", remote: "inválido", registered: "cad@x.com" }).source).toBe("MANUAL");
  });
  it("MANUAL_ONLY ignora o do sistema", () => {
    expect(resolveRecipient({ policy: "MANUAL_ONLY", remote: "real@x.com", registered: "cad@x.com" })).toMatchObject({ to: "cad@x.com", source: "MANUAL" });
  });
  it("sem nenhum e-mail ⇒ EMAIL_RECIPIENT_MISSING, não retentável", () => {
    for (const policy of ["REMOTE_PREFERRED", "MANUAL_ONLY"] as const) {
      try { resolveRecipient({ policy, remote: null, registered: null }); expect.unreachable(); }
      catch (e) { expect(e).toMatchObject({ code: "EMAIL_RECIPIENT_MISSING", retryable: false, stage: "EMAIL_ERROR" }); }
    }
    expect(() => resolveRecipient({ policy: "MANUAL_ONLY", remote: "real@x.com", registered: null })).toThrow(/cadastrado/);
  });
});
