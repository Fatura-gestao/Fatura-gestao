import { useMemo, useState } from "react";
import { CheckCircle2, FileSpreadsheet, XCircle } from "lucide-react";
import { decodeCsv, parseClientImport, type ImportRow } from "@/lib/clients/import-csv";
import { useApp } from "../ctx";
import { friendlyError } from "../api/errors";
import { Alert } from "../components";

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
    <section className="panel" aria-label="Importar clientes">
      <div className="panel-head"><div className="panel-head-text">
        <h2><FileSpreadsheet size={17} aria-hidden />Importar clientes de uma planilha</h2>
        <p>Salve a planilha como <b>CSV</b> (Arquivo → Salvar como → "CSV UTF-8").</p>
      </div></div>
      <div className="panel-body">
        <p className="hint">Colunas: <b>Nome</b>, <b>Razão social</b> (opcional), <b>CPF/CNPJ</b>, <b>Usuário</b>, <b>Senha</b>, <b>E-mail da contabilidade</b> (opcional). As senhas são cifradas no seu navegador. Depois de importar, apague o arquivo CSV do computador.</p>
        <input type="file" accept=".csv,text/csv,.txt" aria-label="Arquivo CSV" onChange={(e) => void pick(e.target.files?.[0])} />
        {parsed?.missingColumns.length ? <Alert kind="err">{fileName}: faltam as colunas {parsed.missingColumns.join(", ")}.</Alert> : null}
        {parsed && !parsed.missingColumns.length && (
          <>
            <div className="chips">
              <span className="chip good"><strong>{good.length}</strong> pronto(s) para importar</span>
              {bad.length > 0 && <span className="chip warn"><strong>{bad.length}</strong> com problema (serão ignorados)</span>}
            </div>
            {bad.length > 0 && <ul className="result-list">{bad.map((r) => <li key={r.line}><XCircle size={15} className="bad-text" aria-hidden />Linha {r.line} ({r.name || "sem nome"}): {r.errors.join(", ")}</li>)}</ul>}
            <div><button disabled={busy || good.length === 0} onClick={() => void run()}>{busy ? "Importando…" : `Importar ${good.length} cliente(s)`}</button></div>
          </>
        )}
        {results.length > 0 && (
          <ul className="result-list">{results.map((r) => (
            <li key={r.line}>{r.ok ? <CheckCircle2 size={15} className="ok-text" aria-hidden /> : <XCircle size={15} className="bad-text" aria-hidden />}{r.name}: {r.msg}</li>
          ))}</ul>
        )}
      </div>
    </section>
  );
}
