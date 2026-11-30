# Fluxo real do sistema externo (a partir dos prints)

Fonte: prints enviados pelo usuário. **Só o que está visível foi documentado.** Itens marcados ❓ precisam de confirmação.

## Visão geral
```
/login ──► cabeçalho autenticado ──► /enviarXml ──► (Data Inicial, Data Final, Estado) ──► Buscar Arquivos
                                                                                   │
                                    ┌──────────── "Nenhum arquivo encontrado" ◄────┤
                                    └──────────── "Total de arquivos de NFe: N" + tabela + [Baixar todos os arquivos]
```

## Tela 1 — Login (`/login`)
| Elemento | Texto visível | Uso |
|---|---|---|
| Campo | **Login** | usuário |
| Campo | **Senha** (+ link "Esqueceu a senha?") | senha |
| Checkbox | **Lembrar-me** | manter **desmarcado** |
| Mensagem de erro (vermelho) | **Credencial(s) incorreta(s)!** | ⇒ `LOGIN_INVALID_CREDENTIALS`, **sem retentativa** |
| Botão | **Login** | enviar |
| Botão / link | "Quero cadastrar minha empresa", "Suporte" | **não usar** |

⚠ O print mostra um e-mail real no campo Login. Credenciais de screenshot **não** foram usadas em lugar nenhum.
✅ **Confirmado pelo usuário: `app.faturagestao.com.br` (sem acento).** (O Chrome exibia a forma IDN com ã.) Nota histórica: o domínio na barra aparecia como **`app.faturagestão.com.br`** (com **ã**, que o Chrome exibe a partir do IDN `app.xn--faturagesto-i8a.com.br`); o briefing escreveu `faturagestao` (sem acento). Confirmar qual é o endereço correto — o cadastro do cliente guarda a URL e exige `https://`.

## Tela 2 — Pós-login (cabeçalho + menu)
- Cabeçalho: **`Empresa: <nome>`**, **`Ambiente: Produção|Homologação`**, "Atalhos", sino, **`Olá, <usuário>`** (menu suspenso).
- Menu lateral → grupo **Configurações** → item **Enviar XML** (link `https://app…/enviarXml`, visto na barra de status).
- Usado como prova de login: aparecer o texto `Ambiente: …`. Rota principal para a tela de XML: **URL direta `/enviarXml`**; fallback: menu Configurações → Enviar XML.
- ⚠ **"Ambiente: Homologação"** aparece num dos prints. XML de homologação não tem valor fiscal ⇒ a automação **para** com `ENVIRONMENT_HOMOLOGATION` (configurável por cliente: `allow_homologation`, padrão não).
- ✅ **Confirmado:** cada empresa tem seu próprio login; um cliente cadastrado = um login (não há troca de empresa). Nota original: o menu **Multi Empresa** sugeria que um login pode ter várias empresas. A empresa ativa vem no cabeçalho; ela é gravada em `executions.remote_company` para conferência. Falta definir como validar que é o cliente certo (print 3 mostra `12.345.678 …` — parece só a raiz do CNPJ; print 5 não mostra CNPJ).

## Tela 3 — "ENVIAR XML PARA O ESCRITÓRIO" (`/enviarXml`)
| Elemento | Observação |
|---|---|
| Botão laranja **Filtrar por cfop** | opcional — **não usado** |
| **Data Inicial** / **Data Final** | `dd/mm/aaaa`, ícone de calendário. **Intervalo ⇒ uma única busca para o mês inteiro** (não precisa do loop dia a dia do §12) |
| **Estado** (select) | opções **APROVADO** e **CANCELADO** ⇒ uma busca por estado |
| **Buscar Arquivos** | executa a busca |
| **Gerar PDF** | abre o **"Relatório de XMLs"** (HTML, nova aba) — ver seção do vídeo; usado para produzir o PDF |

⚠ Nos prints 3 e 4 os campos de data aparecem corrompidos (`31/10/202`, `3/11/0202`). Por isso a automação **lê de volta o valor** e só busca se for exatamente a data pedida (`DATE_MISMATCH` caso contrário).
❓ Não dá para saber pelo print se o campo é `input type=date` ou texto com máscara; o código tenta 3 estratégias e confere.

## Tela 4 — Resultado vazio
Texto vermelho **"Nenhum arquivo encontrado"**; os botões de download **não** aparecem. É resultado **válido** (0 XMLs), não erro.
✅ Total 0: execução termina com sucesso, 0 arquivos, **sem e-mail** (confirmado; `notify_when_empty` liga o aviso).

## Tela 5 — Estado CANCELADO
Ao escolher CANCELADO, aparece **">>Filtrando os documentos cancelados"** (usado para confirmar que o filtro foi aplicado). Sem resultado ⇒ "Nenhum arquivo encontrado".
✅ Coletar cancelados: **sim (confirmado)**. Por padrão **sim** (`states_to_collect = {APROVADO, CANCELADO}`); contabilidade normalmente precisa. Confirmar.

## Tela 6 — Resultado com arquivos (APROVADO, 01/10–31/10/2026, ambiente Produção)
- Botões: **Enviar todos os arquivos** (verde), **Baixar todos os arquivos** (azul-escuro), **Gerar PDF** (laranja).
- Texto **"Total de arquivos de NFe: 5"** ⇒ usado para conferir o que foi baixado (`RESULT_MISMATCH` se vier menos).
- Tabela com rolagem interna: **VENDA ID · CLIENTE · VALOR · CHAVE (44 dígitos, quebrada em linhas) · DATA**. A chave é guardada em `xml_files.access_key`.
- Faixas "Baixar Arquivos de XML NFe" / "Enviar Arquivos de XML NFe": função não clara ❓ (parecem cabeçalhos/atalhos da seção NFe).
- ⛔ **"Enviar todos os arquivos" faz o próprio sistema do cliente enviar e-mail ao escritório.** A automação **nunca** clica em Enviar (teste garante 0 cliques). Usa **Baixar todos os arquivos** (ZIP) e **Gerar PDF** (relatório).
- 💡 Como o sistema já tem "Enviar XML para o escritório" + "Dados do contador" + "Configurar email", existe a alternativa de usar o envio nativo. Mantive o plano do briefing (baixar → guardar → enviar pelo nosso e-mail → histórico/painel/retentativa), que o envio nativo não oferece.

## Ainda não visto nos prints (❓ "Necessário verificar esta etapa no próximo print")
1. ✅ **Download = ZIP de XMLs + relatório PDF** (confirmado). Não sei se o PDF vem *dentro* do ZIP ou como 2º download — o código aceita os dois. Nome dos arquivos ainda não visto.
2. **Tabela longa**: a lista é paginada/rolagem infinita? (afeta só a leitura das chaves; o total vem do texto "Total…").
3. **Logout**: o menu "Olá, usuário ⌄" não foi aberto. Não é necessário (contexto isolado é descartado), mas confirmar.
4. **Popups/avisos** após o login (certificado digital, banners) — o banner "Certificado digital" aparece no dashboard; não bloqueia, mas pode haver modais.
5. **HTML real** dos campos (rótulos associados? `type` do input de data?) — o ambiente de desenvolvimento **não alcança o domínio** (proxy 403). Rodar `npm run smoke` num ambiente com acesso, ou colar o HTML (Inspecionar → Copiar elemento) dos 3 campos.
6. **Erro/lentidão do site** (mensagens de indisponibilidade, 500) e **sessão expirada** (hoje detectada por redirecionamento para `/login`).

## O que foi implementado a partir disto (Fases 7–10, 1ª versão)
`automation/` → `selectors.ts` (todos os seletores) · `login/login.ts` · `navigation/xml-page.ts` · `xml/search.ts` · `download/{download,extract}.ts` · `collect.ts` (orquestra). Testado contra uma **réplica local** (`tests/e2e/mock/`) construída só com o que os prints mostram — **não substitui a validação no site real**.


---
## Vídeo do fluxo completo (29/11/2026) — o que ele mostrou
Resumo do processo manual gravado, e como a automação o reproduz:

| # | No vídeo | Na automação |
|---|---|---|
| 1 | Login (após logoff a tela mostra "Logoff realizado." em vermelho, no mesmo lugar do erro) | `login()` — reconhece só "Credencial(s) incorreta(s)!" como erro |
| 2 | **Pop-up "Atenção — Realize o pagamento do plano, faltam 2 dia(s) para expirar"** cobre o dashboard; botões "Ver depois" / "Ir para pagamento" | `dismissBlockingModals()` clica **"Ver depois"** (nunca "Ir para pagamento") e registra o aviso (`executions.remote_notice`, log WARN) — um plano expirando é informação para o operador |
| 3 | Configurações → **Enviar XML** (`/enviarXml`). O menu também tem **Dados do contador** | abre `/enviarXml` direto (fallback pelo menu) |
| 4 | Datas por calendário (Data Inicial 01/10/2026, Data Final 31/10/2026) + Estado; **Buscar Arquivos** recarrega em `/enviarXml/filtro?data_inicial=…` | preenche, **confere o valor lido** e busca |
| 5 | Resultado: **"Total de arquivos de NFCe: 714"** e aviso *"Exibindo os primeiros 200 registros de um total de 714. Todos os arquivos XML válidos desses registros foram processados no ZIP"* | usa a **soma dos totais** (a tabela vem cortada, o ZIP traz tudo). O rótulo muda: **NFe, NFCe, Compra fiscal** |
| 6 | **Baixar todos os arquivos** → `zip-<CNPJ>.zip` (a pessoa renomeia ao salvar) | guarda o ZIP, **renomeia** e confere o **CNPJ do nome do ZIP** com o cadastrado (`COMPANY_MISMATCH`) |
| 7 | **Gerar PDF** → nova aba **"Relatório de XMLs"** (HTML) com botão "Imprimir / Salvar como PDF" → salvar como `Relatório de XMLs.pdf` | abre a aba e **imprime para PDF** (`page.pdf()`, Chromium headless) |
| 8 | Repete com **Estado = CANCELADO** (aparece ">>Filtrando os documentos cancelados"; ex.: "Total de arquivos de Compra fiscal: 50") | uma busca por estado |

**Nome final dos arquivos (pedido do usuário):** `<Empresa> - <MM-AAAA> - Autorizado|Cancelado` + `.zip` / `.pdf`
(o site chama de APROVADO; no arquivo vira "Autorizado"). Ex.: `SUPERMERCADO EXEMPLO LTDA - 10-2026 - Autorizado.zip`.

Ainda ❓: se o HTML real tem o mesmo comportamento do vídeo para o PDF (nova aba vs. mesma aba — o código aceita os dois); nome real do botão após o recarregamento; se o ZIP traz PDF/outros arquivos além dos XMLs (o código ignora o que não é XML).


---
## Tela "Dados do contador" (print de 30/11/2026)
Menu Configurações → **Dados do contador** → `/escritorio` (visto na barra de status).
Campos: CNPJ, Razão Social, Nome Fantasia, Inscrição Estadual, Endereço (rua, nº, bairro, CEP, cidade, telefone), **Email**, CRC, CPF e a chave **"Envio Xml automático"** (no print, desligada).

| Uso | Detalhe |
|---|---|
| **E-mail correto para enviar** | O robô lê **somente o campo Email** (pode haver vários, separados por `;` ou `,`: o 1º recebe, os demais vão em cópia) e o usa como destinatário (política padrão `REMOTE_PREFERRED`). Se não conseguir ler, cai no e-mail cadastrado no painel. O painel mostra **qual e-mail foi usado e de onde veio** (`executions.recipient_email` / `recipient_source`) e avisa quando o do sistema difere do cadastrado |
| **"Envio Xml automático"** | Se estiver **LIGADA**, o próprio sistema do cliente também manda os XMLs ao contador ⇒ risco de **receber em duplicidade**. O robô só lê (nunca altera) e registra o aviso |
| **LGPD** | A tela tem CPF, endereço e telefone do contador. O robô lê só e-mail + a chave, e **não tira screenshot** dessa etapa |
