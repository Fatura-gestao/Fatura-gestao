# Painel de XMLs — desenho, segurança e hospedagem

> **Status: implementado** (`panel/`, `db/migrations/0007_panel_security.sql`). Testes: segurança no PostgreSQL real, telas com API em memória, cliente Supabase simulado, e o bundle de produção no Chromium. **Não testado contra um projeto Supabase real** (sem acesso a conta) — o primeiro login real é a validação que falta.

## Decisão de hospedagem (verificada em 30/11/2026)
**Cloudflare Pages é possível — com painel ESTÁTICO.** Netlify é o plano B (mesmo build, sem mudar código).

| | Cloudflare | Netlify |
|---|---|---|
| Site estático | Pages: requisições e banda **ilimitadas**, 500 builds/mês | 300 créditos/mês (banda 20 créditos/GB; 2 créditos/10 mil requisições); ao estourar, **o site pausa** até o mês seguinte |
| Código no servidor | Workers grátis: **10 ms de CPU** por requisição, 100 mil req/dia (esperar rede/banco não conta) — não dá para SSR pesado nem hash de senha | Funções/SSR consomem créditos |
| Uso comercial | ⚠ **não achei texto oficial** confirmando para o plano grátis (só fontes de terceiros); confirmar nos termos da Cloudflare | ✅ O plano Free permite projetos comerciais (anúncio oficial) |
| Next.js com SSR | Possível via OpenNext, mas esbarra no limite de CPU/tamanho; **não recomendado** | Possível, gasta créditos |

**Consequência:** o painel vira um **site estático (Vite + React + TypeScript)** que fala direto com o Supabase:
- **Login:** Supabase Auth (e-mail+senha; o hash de senha fica no Supabase, não no nosso código).
- **Permissões:** RLS no Postgres — `admin` lê/escreve; `viewer` só lê; **ninguém** lê `client_credentials` pelo painel.
- **Ações** (Executar agora, Tentar novamente, Cancelar, cadastrar/editar cliente): funções SQL (`security definer`) que checam o papel e gravam em `audit_log`.
- **Download de ZIP/PDF:** URL assinada de curta duração do Supabase Storage, só para usuários autorizados.
- **Senha do sistema do cliente:** cifrada **no navegador** com uma **chave pública RSA** (OAEP); só o worker tem a chave privada (secret). Assim o painel estático nunca vê nem armazena a senha em claro, e um vazamento do banco não expõe nada.
- **Executar agora sem esperar o tick:** o worker pega no próximo tick (≤ 1 h nos dias 1–7; ≤ 6 h no resto). Para imediato: uma função mínima (Cloudflare Pages Function — poucos ms de CPU) que dispara o workflow do GitHub.
- O `app/` Next.js foi **removido**: o agendamento roda no GitHub Actions (saúde: `npm run health`).

## Telas
1. **Dashboard** — clientes ativos, processando, enviados, com erro, na fila; avisos ("plano do cliente expira em 2 dias", "Envio XML automático ligado").
2. **Clientes** — lista/busca (nome, CNPJ, e-mail), cadastro, credenciais (mascaradas), **de onde vem o e-mail** (sistema do cliente × cadastro), testar acesso, executar agora, histórico.
3. **Execuções** — tabela com filtros; detalhe com linha do tempo, XMLs encontrados/baixados/enviados, **arquivos (ZIP/PDF) para baixar**, e-mail de destino + fonte, tentativas.
4. **Erros** — erro, etapa, tentativas, screenshot, **[Tentar novamente]**.
5. **Arquivos/Histórico** — por cliente e competência; mostra "arquivos físicos: excluídos" após a retenção.
6. **Configurações** — regra de datas, retenção, estados, e-mail (modelos), usuários.

## Pendente de confirmação
Termos comerciais do plano grátis da Cloudflare (se não servirem: Netlify, sem mudar o código).

## Segurança implementada (e como foi testada)
| Garantia | Como |
|---|---|
| Só entra quem tem linha **ativa** em `users`, ligada ao login do Supabase Auth | RLS + `panel_can_read()`; ter conta no Supabase **não basta** |
| Papéis: `viewer` só lê; **logs, auditoria e configurações globais só admin** | políticas por tabela; testado com `viewer`, `admin`, desconhecido, inativo e anônimo |
| **Nenhuma escrita direta**: tudo por funções `panel_*` que exigem admin e gravam `audit_log` | sem políticas de INSERT/UPDATE/DELETE; viewer recebe `42501` |
| **Senha do cliente nunca legível** pelo painel (nem cifrada) | sem GRANT em `client_credentials`; o painel só vê uma visão sem a senha |
| Senha cifrada **no navegador** (RSA-OAEP); texto puro é recusado pelo banco | `panel_set_credentials` exige `rsa1:`/`v1:`; teste de que a senha não vai em nenhuma chamada |
| Nunca sem administrador | `LAST_ADMIN`; `bootstrap_admin` só executável pelo dono do banco |
| Download por **URL assinada de 60 s**, só para quem tem acesso | política em `storage.objects` (bucket `xmls`) |
| Service role / chave privada **fora** do site | teste inspeciona o bundle de produção |

## Limitações conhecidas
- "Executar agora" e "Testar acesso" entram na fila e o robô os pega **no próximo ciclo do GitHub Actions** (≤ 1 h nos dias 1–7; ≤ 6 h no resto). Resposta imediata exigiria uma função que dispare o workflow (não implementada).
- O painel é lido sem paginação além de limites razoáveis (200 execuções por consulta); para centenas de clientes, paginar.
- Políticas de Storage só valem no Supabase (a migration as cria se o schema `storage` existir).
