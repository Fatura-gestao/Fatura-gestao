# Disparo do worker ao clicar em "Enviar"

Ao clicar em **Enviar** ou **Enviar todos** no painel, o envio entra na fila e o painel chama `POST /api/run-worker`
(função em `cloudflare/worker.ts`, no mesmo Cloudflare do painel). Ela confere que quem clicou é **administrador ativo**
e dispara o workflow `worker.yml` do GitHub na hora. Sem isso, o envio sairia só no próximo ciclo (até ~1 hora).

Se o disparo não estiver configurado ou falhar, **nada se perde**: o envio continua na fila e sai no próximo ciclo
(ou ao rodar o worker manualmente). O painel avisa qual dos dois casos ocorreu.

## Configuração (uma vez)

1. **Crie o token no GitHub** (conta dona do repositório): Settings → Developer settings → Personal access tokens →
   *Fine-grained tokens* → Generate new token.
   - Repository access: *Only select repositories* → `Fatura-gestao/Fatura-gestao`.
   - Permissions → Repository permissions → **Actions: Read and write** (nenhuma outra).
   - Defina uma validade (ex.: 1 ano) e anote para renovar.
2. **Cole o token como segredo no Cloudflare** (nunca no código, nunca no chat): Workers & Pages → `fatura-gestao` →
   Settings → Variables and Secrets → Add → tipo **Secret**, nome `GITHUB_DISPATCH_TOKEN`.
3. Faça um novo deploy (ou aguarde o próximo push) e teste clicando em Enviar.

As demais variáveis (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `GITHUB_REPO`, `GITHUB_WORKFLOW`, `GITHUB_REF`) são públicas e
já estão no `wrangler.jsonc`.

## Segurança

- O token fica só no Cloudflare. Ele só consegue disparar workflows deste repositório.
- A rota exige login (token do Supabase conferido no servidor), papel `admin` ativo e `Origin` igual ao do site.
- O repositório público não expõe segredos: os do worker ficam em *GitHub → Settings → Secrets and variables → Actions*.
