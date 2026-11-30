// Placeholder da Fase 1. O dashboard real (Fase 13) depende de auth (Fase 3) e das execuções (Fases 6+).
export const dynamic = "force-dynamic";

export default function Dashboard() {
  return (
    <main style={{ maxWidth: 960, margin: "0 auto", padding: "24px 16px" }}>
      <h1>Automação de XMLs</h1>
      <p>Projeto base pronto. Painel em construção — veja <code>docs/01-ARQUITETURA.md</code>.</p>
      <p><a href="/api/health">/api/health</a></p>
    </main>
  );
}
