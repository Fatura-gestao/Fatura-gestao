# Painel de XMLs — desenho e hospedagem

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
- O `app/` Next.js atual (só `/api/health` e `/api/cron/tick`) deixa de ser necessário: o agendamento roda no GitHub Actions. Será removido quando o painel entrar (saúde: `npm run health`).

## Telas
1. **Dashboard** — clientes ativos, processando, enviados, com erro, na fila; avisos ("plano do cliente expira em 2 dias", "Envio XML automático ligado").
2. **Clientes** — lista/busca (nome, CNPJ, e-mail), cadastro, credenciais (mascaradas), **de onde vem o e-mail** (sistema do cliente × cadastro), testar acesso, executar agora, histórico.
3. **Execuções** — tabela com filtros; detalhe com linha do tempo, XMLs encontrados/baixados/enviados, **arquivos (ZIP/PDF) para baixar**, e-mail de destino + fonte, tentativas.
4. **Erros** — erro, etapa, tentativas, screenshot, **[Tentar novamente]**.
5. **Arquivos/Histórico** — por cliente e competência; mostra "arquivos físicos: excluídos" após a retenção.
6. **Configurações** — regra de datas, retenção, estados, e-mail (modelos), usuários.

## Pendente de confirmação
Termos comerciais do plano grátis da Cloudflare (se não servirem: Netlify, sem mudar o código).
