import { useMemo, useState } from "react";
import { decodeCsv, parseClientImport, type ImportRow } from "@/lib/clients/import-csv";
import { useApp } from "../ctx";
import { friendlyError } from "../api/errors";

type Result = { line: number; name: string; ok: boolean; msg: string };

/** Importa vários clientes de uma planilha CSV. As senhas são cifradas no navegador (setCredentials) — nunca passam pelo chat. */
export default function ImportClients({ existing, onDone }: { existing: ReadonlySet<string>; onDone: () => void }) {
  const { api } = useApp();
  const [text, setText] = useState<string>();
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const parsed = useMemo(() => (text ? parseClientImport(text, existing) : null), [text, existing]);
  const good = parsed?.rows.filter((r) => r.errors.length === 0) ?? [];
  const bad = parsed?.rows.filter((r) => r.errors.length > 0) ?? [];

  async function pick(f: File | undefined) {
    setResults([]);
    if (!f) return;
    setFileName(f.name);
    setText(decodeCsv(await f.arrayBuffer()));
  }
  async function run() {
    setBusy(true); setResults([]);
    const out: Result[] = [];
    for (const r of good as ImportRow[]) {
      try {
        const id = await api.saveClient({ name: r.name, legal_name: r.legal_name, cnpj: r.cnpj, accounting_email: r.accounting_email, recipient_source: "REMOTE_PREFERRED" });
        await api.setCredentials(id, r.username, r.password);
        out.push({ line: r.line, name: r.name, ok: true, msg: "cadastrado" });
      } catch (e) { out.push({ line: r.line, name: r.name, ok: false, msg: friendlyError(e) }); }
      setResults([...out]);
    }
    setBusy(false); setText(undefined); onDone();
  }
  return (
    <section className="panel-box" aria-label="Importar clientes">
      <h2>Importar clientes de uma planilha</h2>
      <p className="muted">Salve a planilha como <b>CSV</b> (Arquivo → Salvar como → "CSV UTF-8"). Colunas: <b>Nome</b>, <b>Razão social</b> (opcional), <b>CNPJ</b>, <b>Usuário</b>, <b>Senha</b>, <b>E-mail da contabilidade</b> (opcional). As senhas são cifradas no seu navegador.</p>
      <input type="file" accept=".csv,text/csv,.txt" aria-label="Arquivo CSV" onChange={(e) => void pick(e.target.files?.[0])} />
      {parsed?.missingColumns.length ? <div role="alert" className="msg err">{fileName}: faltam as colunas {parsed.missingColumns.join(", ")}.</div> : null}
      {parsed && !parsed.missingColumns.length && (
        <>
          <p><b>{good.length}</b> cliente(s) prontos para importar{bad.length ? <> · <span className="warn-text">{bad.length} com problema (serão ignorados)</span></> : null}.</p>
          {bad.length > 0 && <ul>{bad.map((r) => <li key={r.line}>Linha {r.line} ({r.name || "sem nome"}): {r.errors.join(", ")}</li>)}</ul>}
          <button disabled={busy || good.length === 0} onClick={() => void run()}>{busy ? "Importando…" : `Importar ${good.length} cliente(s)`}</button>
        </>
      )}
      {results.length > 0 && <ul>{results.map((r) => <li key={r.line}>{r.ok ? "✓" : "✗"} {r.name}: {r.msg}</li>)}</ul>}
    </section>
  );
}
