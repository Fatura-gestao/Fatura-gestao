# Automação de XMLs → Contabilidade — Análise e Arquitetura

> Documento da "primeira tarefa" (item 102 do briefing). Status: **Fases 1 e 2 implementadas**; fases 3+ dependem de decisões listadas na seção 9 e dos prints do fluxo.

## 1. Análise dos requisitos (resumo)

O sistema faz, para cada cliente cadastrado: **agendar → logar no `app.faturagestao.com.br` → ir até "Envio do XML" → coletar o período → baixar → guardar temporariamente → organizar por cliente/competência → enviar por e-mail à contabilidade → registrar → excluir os arquivos depois da retenção**, mantendo o histórico para sempre.

Pontos que mais moldam a arquitetura:

| Requisito | Consequência de projeto |
|---|---|
| Roda 24/7 em nuvem, custo baixo | Fila **dentro do PostgreSQL** (sem Redis); worker é um processo separado, ligado só quando há trabalho ou em VM pequena |
| Playwright + Chromium real | **Não roda em Vercel/serverless.** O worker precisa de um container/VM (ver §6) |
| Nunca duplicar e-mail/XML (§15, §31, §89) | Garantias **no banco** (índices únicos parciais, `idempotency_key`), não só no código |
| Regra de datas configurável (§3) | Regra é dado (`client_settings`), motor de datas é puro e testável, **sem default inventado** para o mês de envio |
| Credenciais seguras (§8) | AES-256-GCM com chave de ambiente, senha só decifrada dentro do worker, nunca logada |
| Histórico sobrevive à exclusão (§16, §46) | `xml_files` guarda metadados + `deleted_at`; o arquivo físico é apagado, a linha não |
| Retomar da última etapa (§52, §53) | `executions.stage` + arquivos já baixados reaproveitados |

## 2. Visão geral

```
 Painel (Next.js) ──► API routes ──► PostgreSQL (Supabase) ◄──── Scheduler (cron)
                                        │  clients / settings / executions
                                        │  jobs (fila) / logs / xml_files
                                        ▼
                                  Worker(s) Node  ──► Playwright/Chromium ──► app.faturagestao.com.br
                                        │
                                        ├──► Storage (Supabase Storage / S3)   [camada abstrata]
                                        └──► E-mail (API transacional / SMTP)  [camada abstrata]
```

Separação (§6): `app/` interface+API · `lib/` domínio e adaptadores (database, auth, storage, email, queue, logger) · `automation/` Playwright · `workers/` processo da fila · `jobs/` scheduler e cleanup · `db/migrations/` SQL.

## 3. Duas máquinas de estado (e por quê)

O briefing usa três vocabulários que se sobrepõem (§20, §25, §54). Para não misturar, a execução tem **dois campos**:

**`executions.status`** — estado de fila, o que o operador filtra (§20):
`PENDING · RUNNING · SUCCESS · PARTIAL · FAILED · RETRY · CANCELLED`

**`executions.stage`** — etapa do pipeline (§54), usada para retomar:
`PENDING → LOGIN → XML_PAGE → COLLECTING → DOWNLOADED → PROCESSING → READY_TO_SEND → SENDING → SENT → RETAINED → DELETED`
e, em falha: `LOGIN_ERROR · DOWNLOAD_ERROR · PROCESSING_ERROR · EMAIL_ERROR` (+ `MANUAL_AUTH_REQUIRED` para CAPTCHA/2FA, §64).

Os rótulos em português do §25 (AGUARDANDO, PROCESSANDO, DOWNLOAD…) são só **apresentação** derivada de status+stage (`lib/domain/labels.ts`).

**Retomada:** `EMAIL_ERROR → READY_TO_SEND` (não abre navegador nem baixa de novo), `PROCESSING_ERROR → PROCESSING`, `LOGIN_ERROR → LOGIN`. `DOWNLOAD_ERROR → LOGIN`: a sessão do navegador se perde na falha, então refaz login+navegação, mas **arquivos já baixados (mesmo hash) são reaproveitados** e nada é reenviado em duplicidade (§53 "retomar da última etapa válida" na prática).

**Tentativas:** retentativa *automática* = nova linha em `job_attempts` no mesmo job (backoff progressivo). "Tentar novamente" *manual* = **nova execução** com `parent_execution_id`, preservando a anterior (§22).

## 4. Regra de competência / período / janela (§3, §12, §32, §33)

Tudo vem de `client_settings`; nada fixo no código.

```
competência        = (ano, mês)                       ex.: 2026-10
coleta             = dia_inicial .. dia_final         (dia_final NULL ⇒ último dia do mês; 28/29/30/31 automático)
envio              = send_day_start .. send_day_end   dentro do mês  (competência + send_month_offset)
send_month_offset  = inteiro, NULLable                0 = mesmo mês · 1 = mês seguinte · -1 = mês anterior
```

### ✅ Ambiguidade "outubro → setembro" — RESOLVIDA (ver `03-REGRAS-CONFIRMADAS-E-OPERACAO.md`)
> O usuário confirmou: coleta no dia 02, mês anterior inteiro ⇒ `send_month_offset = 1`, janela dia 2. O texto abaixo é o histórico da análise original.

### (histórico) Ambiguidade "outubro → setembro"
O briefing diz "XMLs de outubro … enviados dia 2 a 5 de **setembro**" e pede para **não corrigir**. Portanto:

- `send_month_offset` **não tem valor padrão** (NULL).
- Cliente com offset NULL **não é agendado automaticamente**; o painel mostra o alerta *"Regra de envio não definida"*.
- Execução **manual** continua permitida (o operador escolhe a competência).
- O valor é uma decisão sua (§9, pergunta 1). O motor suporta qualquer inteiro, inclusive negativo (envio *antes* da competência), então ambas as leituras funcionam sem mudar código.

**Fins de semana/feriados** (§33): `process_weekends`, `process_holidays` e `non_business_policy` ∈ `skip | next_business_day` (as flags `process_*` definem o que é dia permitido). Feriados vêm da tabela `holidays` (editável no painel; nacionais fixos + móveis podem ser pré-carregados).

**Datas sem fuso:** o motor trabalha com `YYYY-MM-DD`; "hoje" é calculado no fuso do cliente (padrão `America/Sao_Paulo`) — evita o clássico erro de rodar às 23h e cair no dia seguinte em UTC.

## 5. Fila, concorrência e idempotência

- **Fila no Postgres**: `claim_next_job()` usa `FOR UPDATE SKIP LOCKED` + *lease* (`lease_expires_at`). Worker que morre perde o lease; outro worker retoma o job (sem job preso para sempre, §61).
- **Um cliente por vez:** a função só entrega job de cliente sem outro job `RUNNING`. Limite global de workers/concorrência vem de `system_settings`/env (§30).
- **Anti-duplicidade (§31):** índice único parcial `executions(client_id, competency_id) WHERE status IN ('PENDING','RUNNING','RETRY')`. Duas requisições simultâneas → a segunda falha no banco, não "na esperança do código".
- **Anti-XML-duplicado (§15):** índice único parcial `xml_files(client_id, ano, mês, file_hash) WHERE status <> 'DUPLICATE' AND deleted_at IS NULL`; arquivo repetido é registrado como `DUPLICATE`, não enviado.
- **Anti-e-mail-duplicado (§89):** `email_deliveries.idempotency_key = <execução>:<parte>` único; antes de enviar, se já existe `SENT`, pula.
- **Confirmação real (§97–99):** "clicou" ≠ "baixou"; "chamou API" ≠ "enviou". Download só vale após arquivo existente, tamanho > 0 e hash; e-mail só vale com `provider_message_id` gravado.

## 6. Onde roda cada peça (custo × confiabilidade, §74)

| Peça | Opção gratuita/barata | Observação honesta |
|---|---|---|
| Painel + API | Vercel Hobby (grátis) | Limites de tempo → por isso nada pesado na requisição |
| Banco/Auth/Storage | Supabase Free | Projeto free **pausa por inatividade** e tem 1 GB de storage; para produção contínua, o plano Pro (~US$25/mês) é o confiável |
| **Worker + Chromium** | (a) container sob demanda (GitHub Actions agendado / Fly Machines), (b) VM pequena sempre ligada | Chromium precisa ~1 GB RAM. Grátis só serve para volume baixo; **recomendo VM/Machine pequena paga (~US$5–10/mês)** para confiabilidade |
| Scheduler | Vercel Cron / GitHub Actions / cron-job.org chamando `/api/cron/tick` (protegido por `CRON_SECRET`) ou `npm run scheduler` | Cron cria jobs; quem executa é o worker |
| E-mail | Resend/Brevo (API) ou Gmail SMTP | Interface `EmailProvider` desacoplada. Limite típico de anexo: 20–25 MB ⇒ divisão em partes (§19) |

## 7. Segurança (§8, §49, §50, §91)

- Senhas do sistema externo: **AES-256-GCM**, formato versionado `v1:iv:tag:dados` (permite rotação de chave). Painel só exibe `************`.
- Acesso ao banco **somente pelo backend** (service role). RLS habilitado em todas as tabelas, sem políticas ⇒ nada acessível por chave anônima.
- Papéis: `admin` (tudo do §91) e `viewer` (somente leitura, sem credenciais). Toda rota valida papel no servidor.
- `audit_log` para ações administrativas (§90). Logs nunca recebem senha (redação central no logger).
- Rate limit em login e rotas sensíveis; validação com `zod`; ORM-less com **queries parametrizadas**.
- LGPD: só os dados mínimos; XML some após retenção; histórico guarda metadados, não conteúdo.

## 8. Estrutura de banco (final proposta — implementada em `db/migrations/`)

`users · clients · client_credentials · client_settings · system_settings · holidays · competencies · executions · execution_steps · jobs · job_attempts · xml_files · email_deliveries · email_delivery_files · logs · audit_log`

Diferenças em relação à lista sugerida (todas justificadas):
- **`email_delivery_files`** (nova): liga cada parte de e-mail aos XMLs que ela carregou (necessário para §19 dividir em N e-mails e para reenviar só uma parte).
- **`audit_log`** (nova): exigida no §90, não listada no §38.
- **`holidays`** (nova): exigida no §33.
- `clients` inclui `system_url`, `accounting_email`, `extra_emails` (§7), que o §39 omite.
- `jobs.client_id` (redundante com `execution`): permite jobs sem execução (teste de acesso, cleanup) e a regra "um cliente por vez".
- `executions.code` = `EXEC-2026-000123` (correlation ID, §72) vindo de sequence.

## 9. Pontos que dependem de você / dos prints

**Decisões de negócio (preciso da resposta para a Fase 17 — scheduler):**
1. **Mês de envio × competência**: a janela dia 2–5 é no mês seguinte à competência (outubro → novembro), no mesmo mês, ou literalmente setembro (anterior)? *(não corrigi nada; está parametrizado)*
2. Qual **provedor de e-mail** você prefere/tem (Resend, Gmail, SMTP da contabilidade)? Define limite de anexo.
3. **Onde rodará o worker** (VM, Fly.io, GitHub Actions)?
4. Cada cliente tem **o mesmo e-mail da contabilidade** ou cada um um diferente? (o modelo suporta ambos)

**Dependem dos prints (não inventei nada — marcado conforme §102):**

| Etapa | Situação |
|---|---|
| Tela de login (`/login`: Login, Senha, Lembrar-me, Entrar, "Esqueceu a senha?") | Descrita no briefing; **não consegui ver a imagem aqui**, só o texto. Seletores finais precisam do print/HTML real. |
| Como detectar login OK (URL pós-login? elemento do menu?) | **Necessário verificar esta etapa no próximo print.** |
| Menu até "Envio do XML" | **Necessário verificar esta etapa no próximo print.** |
| Seleção de mês/datas: é calendário, dois campos de data, ou um por dia? | **Necessário verificar esta etapa no próximo print.** |
| Download: botão único (ZIP?) ou um arquivo por dia/nota? | **Necessário verificar esta etapa no próximo print.** |
| Mensagem de erro de login / CAPTCHA / 2FA | **Necessário verificar esta etapa no próximo print.** |
| Logout (existe botão "Sair"?) | **Necessário verificar esta etapa no próximo print.** |

**Resolvido pelos prints:** a tela tem Data Inicial/Data Final, então a coleta é **uma busca por estado para o mês inteiro** (`collectionPeriod()`); o loop dia a dia do §12 não é usado (`collectionDays()` fica disponível).

## 10. Riscos técnicos

| Risco | Mitigação |
|---|---|
| Site externo muda (seletores) | Seletores centralizados em `automation/selectors.ts`, screenshots em erro, smoke test, doc de atualização |
| CAPTCHA/2FA/antibot | **Não burlar.** Detectar → `MANUAL_AUTH_REQUIRED` no painel |
| Bloqueio por excesso de login | Um cliente por vez, backoff, contexto isolado, sem paralelismo agressivo no mesmo domínio |
| Chromium consome RAM | Concorrência limitada e configurável; fechar contexto sempre (`finally`) |
| Free tier pausa/limita | Documentado no §6; health check e alertas |
| Worker morre no meio | Lease + retomada por estágio; jobs não ficam presos |
| Anexo > limite do provedor | Divisão em partes; arquivo único maior que o limite → erro claro "Limite de anexos" |
| Vazamento de credencial | Cripto + redação de logs + RLS + chave só em env; rotação por `key_version` |
| Fuso horário/DST | Motor em datas puras, fuso explícito por cliente |

## 11. Plano por fases (§86) — status

| # | Fase | Status |
|---|---|---|
| 1 | Projeto base + núcleo de domínio testado | ✅ |
| 2 | Banco: migrations (4), índices de idempotência, `claim_next_job` | ✅ testado em PostgreSQL 16 real |
| 3 | Autenticação (Supabase Auth + papéis + RLS) | ✅ testada em PostgreSQL real; falta contra o Supabase real |
| 4 | Cadastro de clientes + credenciais cifradas | ✅ (senha cifrada no navegador; "Testar acesso" pelo robô) |
| 5 | Storage abstrato | ✅ local + Supabase (Supabase só testado contra servidor falso) |
| 6 | Fila / worker | ✅ concorrência, lease, cancelamento, retentativa com backoff |
| 7–10 | Playwright: login, navegação, busca, download (ZIP + PDF) | 🟡 testado contra réplica local; **falta validar no site real** |
| 11 | Processamento (ledger por XML, artefatos ZIP/PDF renomeados, dedupe, storage) | ✅ |
| 12 | E-mail (SMTP, divisão em partes, idempotência) | ✅ testado contra servidor SMTP real em memória |
| 13 | **Painel de XMLs** (clientes, execuções, erros com "Tentar novamente", arquivos, e-mail de destino, usuários) | ✅ implementado e testado; **falta o 1º login contra o Supabase real** |
| 14–15 | Erros / retentativas (backend) | ✅ (falta o botão no painel) |
| 16 | Cleanup / retenção | ✅ |
| 17 | Scheduler (regra do dia 02 + feriados) | ✅ |
| 18 | Testes | ✅ unit 140 · automação 25 · integração 55 (ver README) |
| 19 | Deploy gratuito (GitHub Actions + Supabase) | 🟡 workflows e guia prontos (`04-DEPLOY-GRATUITO.md`); falta criar as contas e validar no ambiente real |
