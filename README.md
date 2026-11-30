# Automação de XMLs → Contabilidade

Coleta XMLs no `app.faturagestao.com.br` (Playwright), organiza por cliente/competência, envia por e-mail à contabilidade e apaga os arquivos após a retenção, mantendo o histórico.

> **Status:** pipeline completo funcionando de ponta a ponta contra réplica local (login → coleta ZIP+PDF → storage → e-mail → histórico → retentativa → cleanup → scheduler). **Painel de XMLs implementado.** **Faltam** (dependem de contas/acesso externo): validar os seletores no site real, o 1º login contra o Supabase real e o deploy (`docs/04-DEPLOY-GRATUITO.md`, `docs/05-CRIAR-CONTAS.md`). Veja `docs/03-REGRAS-CONFIRMADAS-E-OPERACAO.md`. (base + banco + núcleo de domínio testado). Veja `docs/01-ARQUITETURA.md` para arquitetura, riscos, decisões pendentes e o plano por fases.

## Stack
Painel estático (Vite + React + TypeScript) + TypeScript · PostgreSQL (Supabase) · Playwright · fila no próprio Postgres (`FOR UPDATE SKIP LOCKED`).

## Instalar e rodar
```bash
npm install
cp .env.example .env          # preencha os valores (nunca versione o .env)
npm run db:migrate            # aplica db/migrations/*.sql
npm run panel:dev             # painel em http://localhost:5173 (precisa das variáveis VITE_*)
```

## Testes
```bash
npm test                      # unitários (datas, cripto, estados, backoff, anexos, retenção…)
npm run test:integration      # sobe um PostgreSQL descartável (precisa de postgres instalado): migrations, fila, pipeline completo, scheduler, cleanup
npm run test:e2e              # automação (Chromium real) contra uma réplica local das telas
npm run typecheck
```

Validar seletores no site real (somente leitura, sem baixar nada):
```bash
SMOKE_URL=https://… SMOKE_USER=… SMOKE_PASS=… npm run smoke
```
Para usar um banco existente nos testes de integração: `TEST_DATABASE_URL=postgres://… npx vitest run --project integration`.

## Gerar chaves
```bash
openssl rand -base64 32   # ENCRYPTION_KEY
openssl rand -hex 32      # CRON_SECRET
```

## Estrutura
`app/` painel+API · `lib/` domínio e adaptadores · `automation/` Playwright · `workers/` · `jobs/` · `db/migrations/` · `tests/` · `docs/`

## Operação (resumo — detalhes em `docs/03-REGRAS-CONFIRMADAS-E-OPERACAO.md`)
```bash
npx playwright install chromium   # worker: navegador (já presente neste ambiente de desenvolvimento)
npm run worker                    # consome a fila
npm run scheduler                 # enfileira o que é do dia (coleta dia 02, mês anterior)
npm run cleanup                   # exclui arquivos após a retenção
```
**E-mail:** Zoho SMTP (`smtp.zoho.com`, 465, SSL) — preencha `SMTP_*` e `EMAIL_FROM` e valide com `npm run email:test -- --to voce@exemplo.com.br`.
**Configurar:** `DATABASE_URL`, `ENCRYPTION_KEY`, `SMTP_*` + `EMAIL_FROM`, `STORAGE_DRIVER` (+ `STORAGE_BUCKET`/Supabase), `CRON_SECRET` — ver `.env.example`.
**Interpretar erros:** tabela em `docs/03-…` seção 3. **Atualizar a automação** se o site mudar: só `automation/selectors.ts`; rode `npm run smoke` e `npm run test:e2e`.
**Deploy online gratuito:** GitHub Actions (worker agendado) + Supabase (banco e arquivos) — passo a passo, limites e riscos em `docs/04-DEPLOY-GRATUITO.md`. Os workflows estão em `.github/workflows/`.
**Contas e repositório:** `docs/05-CRIAR-CONTAS.md` · **Painel (desenho/hospedagem):** `docs/06-PAINEL-DESENHO.md`.
**Arquivos entregues:** `<Empresa> - <MM-AAAA> - Autorizado|Cancelado` (`.zip` e `.pdf`).
