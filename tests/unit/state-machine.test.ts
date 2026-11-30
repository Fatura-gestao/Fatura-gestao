import { describe, expect, it } from "vitest";
import { ALL_STAGES, HAPPY_STAGES, RESUME_STAGE, canTransition, deriveStatus, errorStageFor } from "@/lib/domain/state-machine";
import { statusLabel } from "@/lib/domain/labels";
import { AutomationError, classifyError } from "@/lib/domain/errors";
import { computeBackoffMs, shouldRetry } from "@/lib/queue/backoff";

describe("transições", () => {
  it("caminho feliz é sequencial", () => {
    for (let i = 0; i < HAPPY_STAGES.length - 1; i++) {
      expect(canTransition(HAPPY_STAGES[i]!, HAPPY_STAGES[i + 1]!)).toBe(true);
    }
  });
  it("não pula etapas nem volta", () => {
    expect(canTransition("LOGIN", "COLLECTING")).toBe(false);
    expect(canTransition("SENDING", "LOGIN")).toBe(false);
    expect(canTransition("SENT", "SENDING")).toBe(false);
  });
  it("falha vai para o erro da própria etapa", () => {
    expect(canTransition("LOGIN", "LOGIN_ERROR")).toBe(true);
    expect(canTransition("COLLECTING", "DOWNLOAD_ERROR")).toBe(true);
    expect(canTransition("SENDING", "EMAIL_ERROR")).toBe(true);
    expect(canTransition("LOGIN", "EMAIL_ERROR")).toBe(false);
    expect(canTransition("SENT", "EMAIL_ERROR")).toBe(false);
    expect(canTransition("PENDING", "LOGIN_ERROR")).toBe(false);
  });
  it("erro só sai pela retomada", () => {
    expect(canTransition("EMAIL_ERROR", "READY_TO_SEND")).toBe(true);
    expect(canTransition("EMAIL_ERROR", "LOGIN")).toBe(false);
  });
  it("falha de e-mail NÃO volta ao navegador (§52)", () => {
    expect(RESUME_STAGE.EMAIL_ERROR).toBe("READY_TO_SEND");
    expect(RESUME_STAGE.PROCESSING_ERROR).toBe("LOGIN"); // arquivos temporários não sobrevivem à tentativa
  });
  it("toda etapa tem erro mapeado", () => {
    for (const s of ALL_STAGES) expect(typeof errorStageFor(s)).toBe("string");
  });
});

describe("deriveStatus", () => {
  it("etapas ativas = RUNNING; PENDING; sucesso", () => {
    expect(deriveStatus({ stage: "PENDING" })).toBe("PENDING");
    expect(deriveStatus({ stage: "COLLECTING" })).toBe("RUNNING");
    expect(deriveStatus({ stage: "SENT", totalFiles: 3, sentFiles: 3 })).toBe("SUCCESS");
  });
  it("erro com tentativas sobrando = RETRY; esgotou = FAILED", () => {
    expect(deriveStatus({ stage: "EMAIL_ERROR", attempt: 1, maxAttempts: 3 })).toBe("RETRY");
    expect(deriveStatus({ stage: "EMAIL_ERROR", attempt: 3, maxAttempts: 3 })).toBe("FAILED");
  });
  it("erro não-retentável = FAILED mesmo com tentativas sobrando", () => {
    expect(deriveStatus({ stage: "LOGIN_ERROR", attempt: 1, maxAttempts: 3, retryable: false })).toBe("FAILED");
  });
  it("2FA/CAPTCHA nunca entra em retentativa automática", () => {
    expect(deriveStatus({ stage: "MANUAL_AUTH_REQUIRED", attempt: 1, maxAttempts: 3 })).toBe("FAILED");
    expect(statusLabel("FAILED", "MANUAL_AUTH_REQUIRED")).toBe("AUTENTICAÇÃO MANUAL NECESSÁRIA");
  });
  it("PARCIAL", () => {
    expect(deriveStatus({ stage: "EMAIL_ERROR", attempt: 3, maxAttempts: 3, sentFiles: 2, totalFiles: 5 })).toBe("PARTIAL");
    expect(deriveStatus({ stage: "SENT", sentFiles: 2, totalFiles: 5 })).toBe("PARTIAL");
  });
  it("cancelado", () => expect(deriveStatus({ stage: "LOGIN", cancelled: true })).toBe("CANCELLED"));
});

describe("erros", () => {
  it("senha errada não é retentável", () => {
    const e = new AutomationError("LOGIN_INVALID_CREDENTIALS", "x");
    expect(e.retryable).toBe(false);
    expect(e.stage).toBe("LOGIN_ERROR");
  });
  it("classifica erro desconhecido", () => {
    expect(classifyError(new Error("boom"))).toMatchObject({ code: "UNKNOWN", retryable: true });
  });
});

describe("backoff (§21, §70)", () => {
  const noJitter = { baseMs: 60_000, factor: 3, maxMs: 3_600_000, jitter: 0 };
  it("progressivo e limitado", () => {
    expect(computeBackoffMs(1, noJitter)).toBe(60_000);
    expect(computeBackoffMs(2, noJitter)).toBe(180_000);
    expect(computeBackoffMs(3, noJitter)).toBe(540_000);
    expect(computeBackoffMs(10, noJitter)).toBe(3_600_000);
  });
  it("jitter fica dentro de ±20%", () => {
    const cfg = { ...noJitter, jitter: 0.2 };
    expect(computeBackoffMs(1, cfg, () => 0)).toBe(48_000);
    expect(computeBackoffMs(1, cfg, () => 1)).toBe(72_000);
  });
  it("simulação erro, erro, sucesso: 3 tentativas, nunca loop infinito", () => {
    const max = 3;
    const outcomes = ["fail", "fail", "ok"];
    let attempt = 0, status = "";
    while (true) {
      attempt++;
      if (outcomes[attempt - 1] === "ok") { status = "SENT"; break; }
      if (!shouldRetry({ attempt, maxAttempts: max, retryable: true })) { status = "FAILED"; break; }
    }
    expect(attempt).toBe(3);
    expect(status).toBe("SENT");
    expect(shouldRetry({ attempt: 3, maxAttempts: 3, retryable: true })).toBe(false);
    expect(shouldRetry({ attempt: 1, maxAttempts: 3, retryable: false })).toBe(false);
  });
});
