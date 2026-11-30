#!/usr/bin/env bash
# Cria o repositório no GitHub, envia o código e cadastra os segredos do workflow — tudo de uma vez.
# Rode NO SEU COMPUTADOR (os valores dos segredos nunca passam pelo chat):
#   1) instale o GitHub CLI (https://cli.github.com) e rode:  gh auth login
#   2) copie .env.deploy.example para .env.deploy e preencha
#   3) bash scripts/setup-github.sh MEU-USUARIO/xml-automation --private --dry-run   # confere sem alterar nada
#   4) bash scripts/setup-github.sh MEU-USUARIO/xml-automation --private
# Opções: --public | --private (padrão) | --dry-run | --run-worker (dispara o 1º worker ao final)
set -euo pipefail

usage() { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-2}"; }
REPO="${1:-}"; [ -z "$REPO" ] || [ "${REPO#-}" != "$REPO" ] && usage
[[ "$REPO" == */* ]] || { echo "Informe DONO/REPOSITORIO (ex.: minha-conta/xml-automation)"; exit 2; }
shift
VIS="--private"; DRY=0; RUN=0
for a in "$@"; do
  case "$a" in
    --public) VIS="--public" ;; --private) VIS="--private" ;; --dry-run) DRY=1 ;; --run-worker) RUN=1 ;;
    -h|--help) usage 0 ;; *) echo "Opção desconhecida: $a"; usage ;;
  esac
done

ENV_FILE="${ENV_FILE:-.env.deploy}"
REQUIRED=(DATABASE_URL SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY STORAGE_BUCKET ENCRYPTION_KEY RSA_PRIVATE_KEY SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASS EMAIL_FROM)
OPTIONAL=(ENCRYPTION_KEY_VERSION ENCRYPTION_KEY_PREVIOUS)

[ -f "$ENV_FILE" ] || { echo "Arquivo $ENV_FILE não encontrado (copie .env.deploy.example)."; exit 1; }

# Lê KEY=VALUE sem "source" (valores com $, espaços ou aspas não são executados). Aspas externas são removidas.
declare -A V=()
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
  [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
  k="${BASH_REMATCH[1]}"; val="${BASH_REMATCH[2]}"
  if [[ "$val" =~ ^\"(.*)\"$ ]] || [[ "$val" =~ ^\'(.*)\'$ ]]; then val="${BASH_REMATCH[1]}"; fi
  V["$k"]="$val"
done < "$ENV_FILE"

missing=()
for k in "${REQUIRED[@]}"; do [ -n "${V[$k]:-}" ] || missing+=("$k"); done
if [ ${#missing[@]} -gt 0 ]; then echo "Faltam valores em $ENV_FILE: ${missing[*]}"; exit 1; fi

# Conferências que evitam erro caro depois
if [ "${V[SMTP_PORT]}" = "465" ] && [ "${V[SMTP_SECURE]}" != "true" ]; then echo "Porta 465 exige SMTP_SECURE=true"; exit 1; fi
if [ "${V[SMTP_PORT]}" = "587" ] && [ "${V[SMTP_SECURE]}" = "true" ]; then echo "Porta 587 exige SMTP_SECURE=false"; exit 1; fi
fa="$(echo "${V[EMAIL_FROM]}" | sed -E 's/.*<([^>]+)>.*/\1/' | tr 'A-Z' 'a-z')"
if [ "$fa" != "$(echo "${V[SMTP_USER]}" | tr 'A-Z' 'a-z')" ]; then
  echo "⚠ EMAIL_FROM ($fa) difere de SMTP_USER: o Zoho só aceita o endereço da conta (ou um alias cadastrado)."
fi
if [ "$(printf %s "${V[ENCRYPTION_KEY]}" | base64 -d 2>/dev/null | wc -c)" != "32" ]; then
  echo "ENCRYPTION_KEY precisa ser 32 bytes em base64 (gere com: openssl rand -base64 32)"; exit 1
fi

rsa="${V[RSA_PRIVATE_KEY]//\\n/$'\n'}"
case "$rsa" in "-----BEGIN PRIVATE KEY-----"*) ;; *) echo "RSA_PRIVATE_KEY inválida: gere em tools/gerar-chaves.html e use a versão em UMA linha (com \\n)"; exit 1;; esac

SECRETS=("${REQUIRED[@]}"); for k in "${OPTIONAL[@]}"; do [ -n "${V[$k]:-}" ] && SECRETS+=("$k"); done
echo "Repositório: $REPO ($VIS) | segredos a cadastrar (${#SECRETS[@]}): ${SECRETS[*]}"
if [ "$DRY" = 1 ]; then echo "[dry-run] nada foi criado nem enviado."; exit 0; fi

command -v gh >/dev/null || { echo "Instale o GitHub CLI: https://cli.github.com"; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Rode antes:  gh auth login"; exit 1; }
command -v git >/dev/null || { echo "git não encontrado"; exit 1; }
git rev-parse --verify HEAD >/dev/null 2>&1 || { echo "O projeto ainda não tem nenhum commit."; exit 1; }

if gh repo view "$REPO" >/dev/null 2>&1; then
  echo "Repositório já existe: usando ele."
  git remote get-url origin >/dev/null 2>&1 || git remote add origin "https://github.com/$REPO.git"
  git push -u origin HEAD
else
  gh repo create "$REPO" "$VIS" --source=. --remote=origin --push
fi

for k in "${SECRETS[@]}"; do
  val="${V[$k]}"; [ "$k" = "RSA_PRIVATE_KEY" ] && val="$rsa"
  printf %s "$val" | gh secret set "$k" --repo "$REPO"   # via stdin: o valor não aparece em argumentos nem em logs
done
echo "✓ ${#SECRETS[@]} segredos cadastrados em $REPO"

if [ "$RUN" = 1 ]; then gh workflow run worker --repo "$REPO" && echo "✓ worker disparado: https://github.com/$REPO/actions"; fi
echo "Próximo passo: Actions → worker → Run workflow (ou aguarde o agendamento)."
