import { describe, expect, it } from "vitest";
import { dbSslFromEnv } from "@/lib/database/ssl";

describe("SSL do banco", () => {
  it("sem variáveis: sem TLS (banco local)", () => expect(dbSslFromEnv({})).toBeUndefined());
  it("DB_SSL=require: TLS sem validar certificado", () => expect(dbSslFromEnv({ DB_SSL: "require" })).toEqual({ rejectUnauthorized: false }));
  it("DB_SSL_CA: valida o certificado (aceita \\n literal)", () => {
    expect(dbSslFromEnv({ DB_SSL_CA: "-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----" })).toEqual({ ca: "-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----", rejectUnauthorized: true });
  });
});
