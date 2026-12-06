import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../panel/src/App";
import type { PanelApi } from "../../panel/src/api/types";
import { makeFakeApi } from "./fake-api";

const open = vi.fn();
beforeEach(() => { open.mockReset(); vi.stubGlobal("open", open); });

function show(api: PanelApi, path = "/") {
  const Router = ({ children }: { children?: React.ReactNode }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>;
  return render(<App api={api} Router={Router} />);
}

describe("login", () => {
  it("sem sessão mostra só o formulário; senha errada mostra mensagem em português; certa entra", async () => {
    const api = makeFakeApi(null);
    const u = userEvent.setup();
    show(api);
    expect(await screen.findByRole("button", { name: "Entrar" })).toBeInTheDocument();
    expect(screen.queryByText("Clientes")).not.toBeInTheDocument();
    await u.type(screen.getByLabelText("E-mail"), "a@b.test");
    await u.type(screen.getByLabelText("Senha"), "errada");
    await u.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("E-mail ou senha incorretos.");
    await u.clear(screen.getByLabelText("Senha"));
    await u.type(screen.getByLabelText("Senha"), "certa");
    await u.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByRole("heading", { name: "Painel" })).toBeInTheDocument();
  });
  it("login válido no Supabase mas sem autorização: mensagem clara, sem entrar", async () => {
    const api = makeFakeApi(null, { signIn: vi.fn(async () => { throw new Error("Seu login existe, mas ainda não foi autorizado a usar o painel. Peça a um administrador."); }) });
    const u = userEvent.setup();
    show(api);
    await u.type(await screen.findByLabelText("E-mail"), "a@b.test");
    await u.type(screen.getByLabelText("Senha"), "certa");
    await u.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("não foi autorizado");
  });
  it("sair volta ao login", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api);
    await u.click(await screen.findByRole("button", { name: "Sair" }));
    expect(await screen.findByRole("button", { name: "Entrar" })).toBeInTheDocument();
    expect(api.signOut).toHaveBeenCalled();
  });
});

describe("permissões na tela", () => {
  it("viewer não vê ações administrativas, nem Usuários, nem logs; admin vê", async () => {
    const v = makeFakeApi("viewer");
    const { unmount } = show(v, "/execucoes/e3");
    expect(await screen.findByText(/Erro \(EMAIL_ERROR\)/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).not.toBeInTheDocument();
    expect(screen.queryByText("Logs")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Usuários" })).not.toBeInTheDocument();
    unmount();
    show(makeFakeApi("admin"), "/execucoes/e3");
    expect(await screen.findByRole("button", { name: "Tentar novamente" })).toBeInTheDocument();
    expect(screen.getByText("Logs")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Usuários" })).toBeInTheDocument();
  });
  it("viewer não vê '+ Novo cliente' e os formulários vêm desabilitados", async () => {
    const { unmount } = show(makeFakeApi("viewer"), "/clientes");
    await screen.findByText("Supermercado Exemplo");
    expect(screen.queryByRole("button", { name: "+ Novo cliente" })).not.toBeInTheDocument();
    unmount();
    show(makeFakeApi("viewer"), "/clientes/c-a");
    expect(await screen.findByLabelText("Nome")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Testar acesso" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Executar agora" })).not.toBeInTheDocument();
  });
  it("a página de usuários recusa quem não é administrador", async () => {
    show(makeFakeApi("viewer"), "/usuarios");
    expect(await screen.findByRole("alert")).toHaveTextContent("Somente administradores");
  });
});

describe("dashboard e erros", () => {
  it("mostra contadores, alerta de cliente sem regra e botão Tentar novamente que chama a API", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api);
    expect(await screen.findByText(/1 cliente\(s\) ativo\(s\) sem regra de envio/)).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(api.retry).toHaveBeenCalledWith("e3");
    expect(await screen.findByText("Nova tentativa colocada na fila.")).toBeInTheDocument();
  });
  it("página Erros lista só erros e permite filtrar", async () => {
    const api = makeFakeApi("admin");
    show(api, "/erros");
    expect(await screen.findByText("Erro SMTP: temporário")).toBeInTheDocument();
    expect(api.listExecutions).toHaveBeenCalledWith(expect.objectContaining({ status: ["FAILED", "PARTIAL", "RETRY"] }));
  });
  it("tradução de erros do banco em mensagem amigável (já existe execução em andamento)", async () => {
    const api = makeFakeApi("admin", { retry: vi.fn(async () => { throw new Error("DUPLICATE_ACTIVE_EXECUTION"); }) });
    const u = userEvent.setup();
    show(api);
    await u.click(await screen.findByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Já existe uma execução em andamento");
  });
});

describe("clientes", () => {
  it("pesquisa por nome ou CNPJ; mês sem XML não aparece como 'enviado'; regra indefinida é sinalizada", async () => {
    const u = userEvent.setup();
    show(makeFakeApi("admin"), "/clientes");
    await screen.findByText("Supermercado Exemplo");
    expect(screen.getByText("SEM ARQUIVOS NO PERÍODO")).toBeInTheDocument();
    expect(screen.getByText("não definida")).toBeInTheDocument();
    await u.type(screen.getByLabelText("Pesquisar cliente"), "98.765.432");
    expect(screen.queryByText("Supermercado Exemplo")).not.toBeInTheDocument();
    expect(screen.getByText("Oficina Teste")).toBeInTheDocument();
  });
  it("novo cliente: CNPJ inválido é barrado antes de chamar a API; válido cadastra, grava credenciais e abre o cliente", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api, "/clientes");
    await u.click(await screen.findByRole("button", { name: "+ Novo cliente" }));
    const form = screen.getByRole("form", { name: "Novo cliente" });
    await u.type(within(form).getByLabelText("Nome"), "Novo Ltda");
    await u.type(within(form).getByLabelText("CPF/CNPJ"), "11111111111111");
    await u.type(within(form).getByLabelText("Usuário no sistema Fatura"), "usu");
    await u.type(within(form).getByLabelText("Senha no sistema Fatura"), "S3nha!Forte");
    await u.click(within(form).getByRole("button", { name: "Cadastrar cliente" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("CPF/CNPJ inválido");
    expect(api.saveClient).not.toHaveBeenCalled();
    await u.clear(within(form).getByLabelText("CPF/CNPJ"));
    await u.type(within(form).getByLabelText("CPF/CNPJ"), "12.345.678/0001-95");
    await u.click(within(form).getByRole("button", { name: "Cadastrar cliente" }));
    await waitFor(() => expect(api.setCredentials).toHaveBeenCalledWith("c-new", "usu", "S3nha!Forte"));
    expect(api.saveClient).toHaveBeenCalledWith(expect.objectContaining({ name: "Novo Ltda", cnpj: "12345678000195", recipient_source: "REMOTE_PREFERRED" }));
    expect(JSON.stringify((api.saveClient as ReturnType<typeof vi.fn>).mock.calls)).not.toContain("S3nha"); // senha NUNCA vai junto dos dados do cliente
  });
});

describe("cliente: e-mail, credenciais, executar agora", () => {
  it("mostra qual e-mail está em uso e de onde veio, e avisa quando difere do cadastrado", async () => {
    show(makeFakeApi("admin"), "/clientes/c-a");
    expect(await screen.findByText("do-sistema@contab.test", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByText(/lido do sistema do cliente · Dados do contador/)).toBeInTheDocument();
    expect(screen.getByText(/diferente do cadastrado/)).toBeInTheDocument();
  });
  it("sem nenhum e-mail: alerta que o envio falhará", async () => {
    show(makeFakeApi("admin"), "/clientes/c-b");
    expect(await screen.findByText(/Sem e-mail da contabilidade/)).toBeInTheDocument();
  });
  it("a senha aparece sempre mascarada; ao alterar, vai à API e o campo é limpo e fechado", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api, "/clientes/c-a");
    expect(await screen.findByLabelText("senha oculta")).toHaveTextContent("************");
    await u.click(screen.getByRole("button", { name: "Alterar usuário/senha" }));
    const form = screen.getByRole("form", { name: "Credenciais" });
    await u.type(within(form).getByLabelText("Nova senha"), "Outra#123");
    await u.click(within(form).getByRole("button", { name: "Salvar credenciais" }));
    await waitFor(() => expect(api.setCredentials).toHaveBeenCalledWith("c-a", "usuario-fatura", "Outra#123"));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Credenciais" })).not.toBeInTheDocument());
    expect(document.body.textContent).not.toContain("Outra#123");
  });
  it("Testar acesso e Executar agora (mês anterior por padrão)", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api, "/clientes/c-a");
    await u.click(await screen.findByRole("button", { name: "Testar acesso" }));
    expect(api.testAccess).toHaveBeenCalledWith("c-a");
    await u.click(screen.getByRole("button", { name: "Executar agora" }));
    const now = new Date(), prev = now.getMonth() === 0 ? { y: now.getFullYear() - 1, m: 12 } : { y: now.getFullYear(), m: now.getMonth() };
    expect(api.runNow).toHaveBeenCalledWith("c-a", prev.y, prev.m, false);
  });
  it("Executar agora duplicado mostra a mensagem amigável", async () => {
    const api = makeFakeApi("admin", { runNow: vi.fn(async () => { throw new Error("DUPLICATE_ACTIVE_EXECUTION"); }) });
    const u = userEvent.setup();
    show(api, "/clientes/c-a");
    await u.click(await screen.findByRole("button", { name: "Executar agora" }));
    expect(await screen.findByText(/Já existe uma execução em andamento/)).toBeInTheDocument();
  });
  it("configurações: exige ao menos um estado e salva só quando válido", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api, "/clientes/c-a");
    const form = await screen.findByRole("form", { name: "Configurações" });
    await u.click(within(form).getByLabelText("Autorizados"));
    await u.click(within(form).getByLabelText("Cancelados"));
    await u.click(within(form).getByRole("button", { name: "Salvar configurações" }));
    expect(await screen.findByText(/Escolha ao menos um estado/)).toBeInTheDocument();
    expect(api.saveSettings).not.toHaveBeenCalled();
    await u.click(within(form).getByLabelText("Autorizados"));
    await u.click(within(form).getByRole("button", { name: "Salvar configurações" }));
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith("c-a", expect.objectContaining({ states_to_collect: ["APROVADO"] })));
  });
});

describe("detalhe da execução", () => {
  it("linha do tempo em português, arquivos com o nome final, envio com ID do provedor, destino e fonte", async () => {
    show(makeFakeApi("admin"), "/execucoes/e1");
    expect(await screen.findByText("Login")).toBeInTheDocument();
    expect(screen.getByText("Download do ZIP (Autorizado)")).toBeInTheDocument();
    expect(screen.getByText("Download do ZIP (Cancelado)")).toBeInTheDocument();
    expect(screen.getByText("Supermercado Exemplo - 11-2026 - Autorizado.zip")).toBeInTheDocument();
    expect(screen.getByText("<abc@zoho>")).toBeInTheDocument();
    expect(screen.getAllByText(/lido do sistema do cliente/).length).toBeGreaterThan(0);
    expect(screen.getByText(/encontrados 5 · baixados 5 · enviados 5/)).toBeInTheDocument();
  });
  it("baixar pede URL assinada e a abre; arquivo excluído pela retenção não tem botão e diz que o histórico foi mantido", async () => {
    const api = makeFakeApi("viewer");
    const u = userEvent.setup();
    show(api, "/execucoes/e1");
    await screen.findByText("Supermercado Exemplo - 11-2026 - Autorizado.zip");
    expect(screen.getByText(/Arquivo excluído \(retenção\) — histórico mantido/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Baixar" })).toHaveLength(1);
    await u.click(screen.getByRole("button", { name: "Baixar" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith("https://signed.example/arquivo.zip?token=x", "_blank", "noopener"));
    expect(api.downloadUrl).toHaveBeenCalledWith(expect.objectContaining({ id: "a1" }));
  });
  it("aviso do sistema do cliente (plano expirando) aparece na execução", async () => {
    show(makeFakeApi("admin"), "/execucoes/e3");
    expect(await screen.findByText(/Plano do cliente expira em 2 dia/)).toBeInTheDocument();
  });
});
