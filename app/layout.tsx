import type { ReactNode } from "react";

export const metadata = { title: "Automação de XMLs", description: "Coleta, organização e envio de XMLs para a contabilidade" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, background: "#f6f7f9", color: "#1a1a1a" }}>{children}</body>
    </html>
  );
}
