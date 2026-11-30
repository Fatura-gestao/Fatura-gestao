import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** A automação não pode ter como alvo de clique os botões que disparam e-mail no sistema do cliente. ("Gerar PDF" é usado: abre o relatório.) */
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
  });
}

describe("guarda de segurança da automação", () => {
  it("nenhum código em automation/ referencia 'Enviar todos' nem 'Enviar Arquivos' (dispara e-mail no sistema do cliente) fora de comentários", () => {
    for (const file of walk("automation")) {
      const code = readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join("\n");
      expect(code, file).not.toMatch(/Enviar todos|Enviar Arquivos/i);
    }
  });
});
