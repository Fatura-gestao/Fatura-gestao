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

## 4. Chaves de segurança (2 minutos, sem instalar nada)
Dê duplo clique em **`tools/gerar-chaves.html`** (abre no navegador; funciona **sem internet** e não envia nada). Clique em *Gerar chaves* e copie:
| Item da página | Vai para |
|---|---|
| 1) `ENCRYPTION_KEY` | segredo do GitHub (ficha `PREENCHER-segredos.txt`) |
| 2/4) `RSA_PRIVATE_KEY` (use a **linha única**) | segredo do GitHub (ficha) — **secreta** |
| 3) `VITE_PASSWORD_PUBLIC_KEY` | variável do painel na Cloudflare/Netlify (passo 6) — é pública |

**Guarde uma cópia segura** das chaves 1 e 2 (gerenciador de senhas). Sem elas, as senhas de clientes já cadastradas não podem ser abertas.

## 5. Supabase (≈ 10 min)
1. Conta (pode entrar com o GitHub) → novo projeto, região **South America (São Paulo)**. Guarde a senha do banco.
2. **Storage** → *New bucket* → nome **`xmls`** (ou `fatura_xml`; são os dois nomes aceitos), **privado**. Use o mesmo nome em `STORAGE_BUCKET` e `VITE_STORAGE_BUCKET`.
3. **Authentication → Sign In / Providers → Email**: **desligue "Allow new users to sign up"** (só entra quem você criar) e mantenha *Confirm email* desligado, se quiser criar usuários já confirmados.
4. **Connect** → string do **Session pooler** → `DATABASE_URL`. **Project Settings → API** → `SUPABASE_URL`, a chave **anon** (vai no painel) e a **service_role** (só no robô — **nunca** no painel).
5. Preencha `PREENCHER-segredos.txt` e cadastre os segredos no GitHub (passo 3). Rode o workflow **worker** uma vez: ele **cria as tabelas** (migrations) sozinho.
6. **Primeiro administrador** (depois do passo 5):
   - *Authentication → Users → Add user → Create new user*: seu e-mail e uma senha, marcando **Auto Confirm User**.
   - *SQL Editor* → rode: `select bootstrap_admin('seu@email.com');`
   - Pronto: esse e-mail entra no painel como **administrador**. Os demais usuários você autoriza dentro do painel (menu **Usuários**) depois de criar o login deles no Supabase.
   *(Alternativa com Node instalado: `npm run admin:create -- seu@email.com`.)*

## 6. Cloudflare Pages — o painel (≈ 5 min)
*Workers & Pages → Create → Pages → Connect to Git* → o repositório →
- **Build command:** `npm run build:panel`  ·  **Build output directory:** `dist`  ·  **Node:** 22 (variável `NODE_VERSION=22`)
- **Variáveis de ambiente:** `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (chave **anon**), `VITE_PASSWORD_PUBLIC_KEY` (item 3 do passo 4), `VITE_STORAGE_BUCKET=xmls`.

Fallback **Netlify**: *Add new site → Import from Git*; o arquivo `netlify.toml` já traz o comando e a pasta. As variáveis são as mesmas.
⚠ A chave **service_role** e a **RSA_PRIVATE_KEY** jamais entram aqui. (Há um teste que verifica que o site publicado não as contém.)
