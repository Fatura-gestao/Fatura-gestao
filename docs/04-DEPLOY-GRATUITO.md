# Rodar online e de graça

Meta: o sistema funcionar sozinho, na nuvem, sem computador ligado e **sem pagar**. Este documento diz o que é grátis,
o que **não** é, e os limites — verificados em 29/11/2026 nas páginas oficiais (links no fim). Limites mudam: reconfira antes de depender deles.

## Arquitetura gratuita
```
GitHub Actions (agendado)  ──►  tick (migrations + scheduler)  ──►  há trabalho?  ──►  work: Chromium + worker
        │                                                                                    │
        └── cleanup (diário)                                                                  ▼
                                   Supabase (grátis): PostgreSQL (fila, histórico)  +  Storage (ZIP/PDF)
                                                                                           │
                                                          e-mail via Zoho SMTP  ◄──────────┘
Painel (Next.js)  ──►  lê o mesmo banco/storage   (hospedagem: ver "Painel" abaixo)
```
O worker **não é um servidor ligado 24 h**: o GitHub inicia uma máquina, processa a fila e a desliga. Por isso o storage precisa ser o Supabase
(disco da máquina some ao fim).

## Passo a passo
### 1. Supabase (banco + arquivos)
1. Crie um projeto em supabase.com (plano Free).
2. **Storage** → crie um bucket **privado** (ex.: `xmls`). Nome vai em `STORAGE_BUCKET`.
3. **Connect** → copie a string de conexão do **Session pooler** (funciona em IPv4; os runners do GitHub são IPv4 e a conexão direta do Supabase pode ser só IPv6 — confirme no painel) → `DATABASE_URL`.
4. **Project Settings → API** → `SUPABASE_URL` e a chave **service_role** (`SUPABASE_SERVICE_ROLE_KEY`; secreta, só no backend/worker).
5. As migrations são aplicadas sozinhas pelo workflow (`npm run ci:tick`).

### 2. GitHub
1. Suba este projeto para um repositório (o `.gitignore` já impede `.env`, downloads e screenshots).
2. **Settings → Secrets and variables → Actions → New repository secret**, um por linha:

| Secret | Valor |
|---|---|
| `DATABASE_URL` | string do Session pooler (passo 1.3) |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STORAGE_BUCKET` | passos 1.2 e 1.4 |
| `ENCRYPTION_KEY` | gerada em `tools/gerar-chaves.html` — **guarde uma cópia segura** |
| `RSA_PRIVATE_KEY` | idem (linha única). Abre as senhas que o painel cifra no navegador |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | `smtp.zoho.com` / `465` / `true` |
| `SMTP_USER` / `SMTP_PASS` | conta Zoho e senha (de aplicativo, se houver 2FA) |
| `EMAIL_FROM` | o mesmo endereço de `SMTP_USER` (ou alias cadastrado no Zoho) |

3. **Actions** → habilite os workflows → rode **worker** manualmente (*Run workflow*) para o primeiro teste.
4. Valide o e-mail antes: no seu computador, `npm run email:test -- --to voce@email.com` (com um `.env` local).

## O que cada workflow faz
| Workflow | Quando | O que faz |
|---|---|---|
| `worker` | hora em hora nos dias 1–7; a cada 6 h no resto; ou manual | **tick** (migrations + scheduler; ~1 min). Se há jobs: instala o Chromium e roda `npm run worker:once` até esvaziar a fila (inclui as retentativas com espera) |
| `cleanup` | diário | exclui os ZIP/PDF vencidos; o histórico permanece |
| `test` | a cada push | typecheck + testes (unitário, automação, integração) |

O scheduler decide *o que* rodar pela regra de cada cliente (padrão: dia 02, mês anterior inteiro, 02:00 no fuso do cliente, deslocando para dia útil).
Como o GitHub pode **atrasar** execuções agendadas, o tick roda várias vezes por dia e só enfileira quando já passou do horário do cliente — um atraso não perde a coleta.
**Dica de segurança operacional:** o padrão é janela de 1 dia (dia 2). Se quiser uma rede de proteção contra um dia de indisponibilidade do GitHub/site, configure `send_day_end = 5` por cliente: o robô tenta de novo nos dias 3–5 enquanto a competência não estiver enviada.

## Limites gratuitos (e o que isso significa para você)
| Serviço | Limite grátis | Impacto |
|---|---|---|
| Supabase | 500 MB de banco, 1 GB de arquivos, **pausa o projeto após 1 semana de inatividade** | O banco guarda só metadados (cabe com folga). Os arquivos somem após `retention_days` (7), então 1 GB comporta o mês de vários clientes — conferir o volume real. A pausa é evitada pelo tick (consulta o banco várias vezes ao dia). Se o projeto pausar, restaure no painel do Supabase |
| GitHub Actions | 2.000 min/mês em conta Free (Linux). Em repositório **público**, sem limite de minutos | O agendamento acima gasta ~265 min/mês só de ticks + o tempo real das coletas (a medir) |
| Vercel Hobby | **somente uso pessoal/não comercial** | **Não use para o painel** de uma operação de negócio sem o plano Pro |
| Cloudflare Pages | requisições e banda ilimitadas; 500 builds/mês | Serve o painel estático. Termos comerciais do plano grátis: **não confirmei texto oficial** |
| Netlify Free | 300 créditos/mês (hard cap: o site pausa); uso comercial permitido | Plano B para o painel |

⚠ **Ponto não confirmado:** a documentação oficial do GitHub diz que agendamentos de repositório **público** são desativados após 60 dias sem atividade; não achei texto oficial sobre repositório **privado** em conta gratuita, e há relato (não oficial) de que o agendamento pode nem disparar. **Teste:** depois de ativar, confira na aba Actions se as execuções agendadas aparecem. Se não aparecerem, as saídas são: repositório público (o código não contém segredos — eles ficam em *Secrets*) ou um agendador externo gratuito que chame o `workflow_dispatch` pela API do GitHub.

## Riscos que não dá para eliminar daqui
- **O site pode bloquear IP de datacenter** (GitHub Actions). Só se descobre rodando contra o site real. Se bloquear, o worker precisa rodar numa máquina com IP "limpo" (VM pequena paga ou computador de escritório com `npm run worker`).
- **Seletores** ainda não validados no site real (`npm run smoke`).
- **Zoho:** limites diários de envio e de tamanho por plano; verificar no seu plano.
- **Limite de arquivo do Supabase Storage no plano grátis** (confirmar no painel): o robô divide ZIPs grandes em partes que cabem no e-mail (padrão 20 MB), o que também mantém cada arquivo pequeno.

## Painel
Estático (Vite + React), falando direto com o Supabase — **Cloudflare Pages** (ilimitado, grátis) ou **Netlify** (plano B). Decisão, números e pendências em `06-PAINEL-DESENHO.md`.
O painel pode ficar fora do ar sem afetar as coletas: elas rodam pelo GitHub Actions.
Criação das contas e do repositório: `05-CRIAR-CONTAS.md`.

## Fontes
- Supabase — [limites e preços](https://supabase.com/pricing), [pausa de projetos gratuitos](https://supabase.com/docs/guides/platform/pausing)
- GitHub — [cobrança e limites do Actions](https://docs.github.com/en/actions/reference/usage-limits-billing-and-administration)
- Vercel — [Fair use / plano Hobby](https://vercel.com/docs/limits/fair-use-guidelines)
- Cloudflare — [limites dos Workers](https://developers.cloudflare.com/workers/platform/limits/), [limites do Pages](https://developers.cloudflare.com/pages/platform/limits)
- Netlify — [planos por créditos](https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/)
