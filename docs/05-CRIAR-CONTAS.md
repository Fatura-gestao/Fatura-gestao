# Criar as contas (o que só você pode fazer × o que eu automatizo)

Criar conta em serviço de terceiros exige **verificação humana** (quebra-cabeça anti-robô, código enviado ao e-mail, aceite dos termos, senha).
Não é algo que eu deva — nem consiga — fazer por você. Tudo **depois** disso está automatizado ou em um comando.

## 1. GitHub (≈ 5 min)
1. https://github.com/signup → e-mail da empresa, senha forte (use um gerenciador de senhas).
2. **Nome de usuário:** o GitHub **não aceita e-mail como usuário** (só letras, números e hífen). Sugestões: `faturagestao`, `fatura-gestao`.
3. Resolva a verificação e digite o código que chegar no e-mail.
4. **Ative a verificação em duas etapas** (Settings → Password and authentication) — é a conta que guarda o código e os segredos de produção.
5. Crie um repositório **vazio** (sem README), ex.: `xml-automation`. **Privado ou público?**
   - Público: minutos de Actions sem limite, mas qualquer um vê o código (não há segredos nele — ficam em *Secrets* — e os dados de clientes reais foram removidos dos testes).
   - Privado: grátis até 2.000 min/mês; **não confirmei** se agendamentos funcionam em privado gratuito (ver `04-DEPLOY-GRATUITO.md`).

## 2. Me dar acesso ao repositório (para eu enviar o código)
1. Abra https://claude.ai/connect-github, conecte a conta nova e **instale o Claude GitHub App no repositório** criado.
2. Me avise o `dono/repositório`. Eu anexo o repositório a esta sessão e faço o push do código já commitado.
   *(O GitHub CLI deste ambiente não está logado e o fluxo de login por dispositivo não passa pelo proxy daqui; por isso o caminho é pelo conector.)*

## 3. Cadastrar os segredos do deploy (um comando no **seu** computador)
Os segredos (senha do Zoho, chave do Supabase, chave de criptografia) **não devem passar pelo chat**.
```bash
cp .env.deploy.example .env.deploy        # preencha (Supabase, Zoho, ENCRYPTION_KEY)
gh auth login                             # no seu computador
bash scripts/setup-github.sh SEU-USUARIO/xml-automation --private --dry-run   # confere tudo, sem alterar nada
bash scripts/setup-github.sh SEU-USUARIO/xml-automation --private              # cadastra os 11 segredos (via stdin)
```
Sem o GitHub CLI: *Settings → Secrets and variables → Actions → New repository secret*, um por um (nomes na tabela de `04-DEPLOY-GRATUITO.md`).

## 4. Supabase (≈ 5 min)
Conta (pode entrar com o GitHub) → novo projeto (região **South America (São Paulo)**) → Storage: bucket **privado** `xmls` →
*Connect*: string do **Session pooler** (`DATABASE_URL`) → *Settings → API*: `SUPABASE_URL` e `service_role`.
As migrations são aplicadas sozinhas pelo workflow. Guia: `04-DEPLOY-GRATUITO.md`.

## 5. Cloudflare Pages (quando o painel estiver pronto)
Conta Cloudflare → *Workers & Pages → Create → Pages → Connect to Git* → o repositório → comando de build e pasta de saída (definidos na fase do painel) →
variáveis `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` (a chave **anon** é pública por desenho; quem protege os dados são as regras RLS do banco).
Fallback: Netlify (mesmo build). Detalhes em `06-PAINEL-DESENHO.md`.
