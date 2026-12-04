# Regras confirmadas, funcionamento do pipeline e como operar

## 1. Regras confirmadas pelo usuário
| Tema | Decisão |
|---|---|
| URL do sistema | `https://app.faturagestao.com.br` (sem acento) |
| Quando coletar | **Dia 01** de cada mês; se falhar, **avisa por e-mail** e **tenta de novo no dia 02** (e nos dias úteis seguintes, até 3 dias, se ainda falhar) |
| O que coletar | **Mês anterior inteiro**: em 01/12/2026 → 01/11 a 30/11/2026 (28/29/30/31 automático) |
| Resolve o "outubro → setembro" do briefing | competência = mês anterior à execução ⇒ `send_month_offset = 1`, janela `1..2` (padrão do banco; o dia 2 só roda se o dia 1 não concluiu) |
| Estados | **APROVADO e CANCELADO** (uma busca para cada) |
| Download | Um **ZIP** de XMLs **e** o **relatório PDF** (o PDF sai do botão "Gerar PDF" → "Relatório de XMLs"; ver `02-FLUXO-TELAS.md`) |
| **Nome dos arquivos** | `<Empresa> - <MM-AAAA> - Autorizado\|Cancelado` (+ `.zip`/`.pdf`). O robô **renomeia ao salvar** |
| **Painel de XMLs** | É o centro: todos os arquivos e relatórios de **todos os clientes** vão para lá; ele mostra histórico, enviados e o e-mail de destino |
| **Envio ao contador** | **Manual (padrão)**: a coleta **guarda** os arquivos no painel e **espera o seu comando**. Aba **Envios**: **"Enviar todos"** (de uma vez) ou **"Enviar"** por cliente — e **"Outro e-mail…"** para informar o destinatário caso algo esteja errado/faltando. O pedido sai no próximo ciclo do worker (até ~1 h) ou na hora com *Actions → worker → Run workflow*. Por cliente dá para voltar ao **Automático** (coleta e já envia) em Clientes → Configurações |
| **Anexos extras** | Na aba **Envios**, cada cliente tem **"＋ Anexar arquivo"** (ex.: **SPED Fiscal**): o arquivo sobe do navegador para o storage privado e vai **no mesmo e-mail** do ZIP e do PDF, com o nome original e listado no corpo do e-mail. Limite 15 MB por arquivo; executáveis/scripts são bloqueados; dá para remover antes de enviar. Vale também para mês sem XML (sai só o anexo). Fica guardado pela mesma retenção dos demais arquivos |
| **Aviso de erro** | Quando uma coleta ou envio falha de vez, os administradores recebem um **e-mail** (Zoho) com cliente, competência e erro; o painel também mostra em "Precisa de atenção". Para mandar a outro endereço: `system_settings` chave `notify.admin_email` |
| PDF no e-mail | **Sim** (`attach_report_pdf = true`) |
| Onde roda | **Online e gratuito** — GitHub Actions + Supabase (ver `04-DEPLOY-GRATUITO.md`) |
| Mês sem XML | Sucesso com 0 arquivos, **sem e-mail** (`notify_when_empty` liga o aviso) |
| Empresas | Cada empresa = um cliente = **um login próprio** (sem troca de empresa) |
| Contabilidade | **Uma por cliente**. O e-mail correto é **lido do próprio sistema do cliente** (Configurações → Dados do contador); se não for possível, usa o cadastrado no painel. Política por cliente: `REMOTE_PREFERRED` (padrão) ou `MANUAL_ONLY` |
| Provedor de e-mail | **O mesmo do sistema Fatura: Zoho SMTP** (`smtp.zoho.com`, porta **465**, **SSL**, autenticação SMTP) — o sistema do cliente também envia XML/PDF por ele |

**Feriados:** os dias 01/02 podem cair em feriado/fim de semana (ex.: 02/11 é Finados). O padrão por cliente é **deslocar para o próximo dia útil** (`process_holidays=false`, `non_business_policy=next_business_day`); feriados nacionais são calculados (`lib/dates/holidays.ts`) e a tabela `holidays` recebe os estaduais/municipais. Para rodar mesmo em feriado, `process_holidays=true`.

**Relatório PDF:** confirmado que vai junto no e-mail. Se algum cliente não quiser, `attach_report_pdf=false`.

## 2. Como uma execução funciona (`lib/pipeline/process-job.ts`)
```
scheduler ─► enqueue_execution (1 execução ativa por cliente+competência, garantido pelo banco)
worker ─► claim_next_job (1 cliente por vez, lease) ─► processJob
   LOGIN (fecha pop-up do plano) ► XML_PAGE ► COLLECTING   (Playwright; por estado: buscar → baixar ZIP → conferir total/CNPJ → gerar PDF)
   DOWNLOADED ► PROCESSING   (ledger por XML: hash+chave; dedupe; ZIP e PDF renomeados vão ao storage = "artefatos")
   READY_TO_SEND             (modo MANUAL: PARA AQUI — competência COLLECTED, arquivos guardados no painel, nenhum e-mail)
painel "Enviar"/"Enviar todos" ─► job SEND_EMAIL ─► SENDING (artefatos → e-mails por tamanho, idempotentes; ZIP grande é refeito em "(parte 1 de N)")
   SENT                      (competência SENT; temporários apagados)   [modo AUTOMÁTICO: segue direto para SENDING depois da coleta]
cleanup (diário) ─► exclui o arquivo físico após a retenção; o histórico permanece
```
- **Dois níveis de registro:** `xml_files` = **um registro por XML** (hash, chave de 44 dígitos, estado; sem arquivo físico) e `artifacts` = os **arquivos entregues** (ZIP/PDF, com o nome final e o caminho no storage). O painel lista artefatos (baixar/ver) e conta XMLs.
- **Falha de e-mail não rebaixa** do site: retoma em `READY_TO_SEND` com os artefatos já no storage.
- **Falha de coleta/registro** refaz login+busca; o que já está guardado é reaproveitado (mesma "assinatura" = hash dos XMLs ordenados).
- **Senha errada, CAPTCHA/2FA, Homologação, CNPJ divergente, destinatário recusado, anexo maior que o limite** ⇒ **não retentam**. Os demais erros retentam com espera **1 → 3 → 9 min…** (teto 1 h) até `max_attempts` (padrão 3).
- **Garantias:** mesmo conteúdo já enviado vira `DUPLICATE` e não é reenviado; e-mail com a mesma `idempotency_key` já `SENT` não reenvia; `SENT` exige `provider_message_id`.
- ⚠ **Limite conhecido (at-least-once):** se o worker morrer *depois* de o SMTP aceitar a mensagem e *antes* de gravar `SENT`, a retentativa reenvia aquele e-mail.

## 3. Como interpretar erros (`executions.error_code` / `stage`)
| Código | Etapa | Retenta? | O que fazer |
|---|---|---|---|
| `LOGIN_INVALID_CREDENTIALS` | LOGIN_ERROR | não | Corrigir usuário/senha do cliente e **Tentar novamente** |
| `MANUAL_AUTH_REQUIRED` | MANUAL_AUTH_REQUIRED | não | CAPTCHA/2FA: resolver manualmente no site; não há burla |
| `COMPANY_MISMATCH` | LOGIN_ERROR | não | O ZIP baixado tem CNPJ diferente do cadastrado: login/credencial do cliente errado. Corrigir o cadastro |
| `ENVIRONMENT_HOMOLOGATION` | LOGIN_ERROR | não | Conta em "Ambiente: Homologação" (XML sem valor fiscal). Só liberar com `allow_homologation` em teste |
| `SITE_UNAVAILABLE`, `LOGIN_TIMEOUT`, `XML_PAGE_NOT_FOUND`, `SESSION_EXPIRED` | LOGIN/DOWNLOAD_ERROR | sim | Site fora/lento ou tela mudou. Se persistir: ver screenshot e `automation/selectors.ts` |
| `DATE_MISMATCH` | DOWNLOAD_ERROR | sim | Campo de data não aceitou o valor (nenhuma busca foi feita) |
| `RESULT_MISMATCH` | DOWNLOAD_ERROR | sim | Baixou menos XMLs que o "Total" da tela |
| `DOWNLOAD_TIMEOUT/EMPTY/FAILED` | DOWNLOAD_ERROR | sim | ZIP/relatório não veio / veio vazio / não era ZIP ou PDF (inclui "Gerar PDF" que não abriu o relatório) |
| `STORAGE_UNAVAILABLE` | PROCESSING_ERROR | sim | Storage fora do ar |
| `EMAIL_TIMEOUT`, `EMAIL_PROVIDER_ERROR` | EMAIL_ERROR | sim | SMTP indisponível |
| `EMAIL_RECIPIENT_MISSING` | EMAIL_ERROR | não | Nem o sistema do cliente nem o cadastro têm e-mail da contabilidade: cadastrar no painel e **Tentar novamente** (reaproveita os arquivos) |
| `EMAIL_INVALID_RECIPIENT` | EMAIL_ERROR | não | Corrigir o e-mail da contabilidade e **Tentar novamente** (reaproveita os arquivos) |
| `EMAIL_ATTACHMENT_TOO_LARGE` | EMAIL_ERROR | não | Um único arquivo maior que o limite; ajustar `max_email_bytes` ou o servidor |

Screenshots: `ERRORS_DIR/<cliente>/<execução>/<etapa>.png` (caminho também em `execution_steps.screenshot_path`). Logs: tabela `logs` filtrada por `execution_code`.

## 4. Operação
```bash
npm run db:migrate        # aplica migrations (fora do Supabase cria um stub mínimo do schema auth)
npm run panel:dev         # painel local (precisa das variáveis VITE_* no .env)
npm run build:panel       # gera o site estático em dist/
npm run health            # banco, fila, storage e e-mail
npm run admin:create -- seu@email.com   # primeiro administrador (ou SQL: select bootstrap_admin('...'))
npm run worker            # consome a fila (precisa de Chromium; ver README)
npm run scheduler         # um "tick": enfileira o que é do dia (rodar a cada 15–60 min)
npm run cleanup           # exclui arquivos vencidos (rodar 1×/dia)
```
Alternativa ao `npm run scheduler`: chamar `GET /api/cron/tick` com `Authorization: Bearer $CRON_SECRET` (Vercel Cron, GitHub Actions, cron-job.org).

## 5. Pendências
1. **Seletores no site real** — `npm run smoke` (somente leitura) num ambiente com acesso, ou colar o HTML dos campos. Até lá, a automação só foi testada contra a réplica local feita a partir dos prints/vídeo.
2. **E-mail (Zoho)** — SMTP pronto e testado contra servidores reais em memória. Falta validar com o Zoho: `.env` + `npm run email:test -- --to seu@email`. Cuidados: `EMAIL_FROM` = conta autenticada (ou alias); limites diários/tamanho do plano; limites compartilhados se for a mesma conta do sistema Fatura; senha de aplicativo se houver 2FA.
3. ✅ **Painel de XMLs + login** — implementado (`06-PAINEL-DESENHO.md`). Falta o primeiro login contra um Supabase real e o deploy (Cloudflare Pages / Netlify).
4. ✅ **E-mail da contabilidade:** implementado — lido de *Dados do contador* (`/escritorio`), com fallback no cadastro e aviso de divergência. Também registra se **"Envio Xml automático"** está ligado (risco de duplicidade com o envio do próprio sistema do cliente).
5. **Deploy gratuito** — workflows prontos (`04-DEPLOY-GRATUITO.md`); falta criar Supabase/GitHub e validar: se o GitHub agenda em repositório privado gratuito, se o site aceita IP de datacenter, e o volume real de minutos.


## Download por tipo de documento (dez/2026)

Na tela "Enviar XML" o robô NÃO usa mais "Baixar todos os arquivos". Ele rola a página até o fim e clica, uma vez cada, nos botões que existirem:
"Baixar Arquivos de XML NFCe", "… NFe" e "… Compra fiscal". Tipo ausente é só pulado; os demais continuam.

| Estado | XML NFC-e | XML NF-e | XML Compra fiscal | PDF (relatório) |
|---|---|---|---|---|
| APROVADO | se existir | se existir | se existir | sim, se o botão "Gerar PDF" existir |
| CANCELADO | se existir | se existir | nunca | nunca |

- CANCELADO sem NFC-e nem NF-e (ex.: só Compra fiscal): nenhum download, nenhum PDF.
- Os XMLs baixados são reunidos em UM ZIP limpo por estado (nome final: `<Empresa> - <MM-AAAA> - Autorizado|Cancelado.zip`).
- A conferência (total do site × arquivos) considera só os tipos baixados.
- Tela antiga (sem botões por tipo): APROVADO ainda usa "Baixar todos os arquivos"; CANCELADO falha com erro claro (não há como excluir Compra fiscal).
- O ZIP do site traz ZIPs dentro dele (`xmlnfce-<CNPJ>.zip`, `xmlCompraFiscal-<CNPJ>.zip`) e o `zip-<CNPJ>.zip` anterior preso; o robô abre os internos e ignora o `zip-…`.
