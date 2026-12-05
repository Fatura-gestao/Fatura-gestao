import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../panel/src/App";
import type { PanelApi } from "../../panel/src/api/types";
import { makeFakeApi } from "./fake-api";

function show(api: PanelApi, path = "/envios") {
  const Router = ({ children }: { children?: React.ReactNode }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>;
  return render(<App api={api} Router={Router} />);
}
beforeEach(() => { vi.stubGlobal("confirm", vi.fn(() => true)); });

describe("Envios: arquivos coletados aguardando o comando", () => {
  it("lista cada cliente com arquivos e o destinatário correto (do sistema do cliente ou o cadastrado); sem e-mail pede um", async () => {
    show(makeFakeApi("admin"));
    const a = (await screen.findByText("Supermercado Exemplo")).closest("tr")!;
    expect(within(a).getByText(/120 XML · 2 ZIP \+ 2 relatórios/)).toBeInTheDocument();
    expect(within(a).getByText("do-sistema@contab.test")).toBeInTheDocument();
    expect(within(a).getByText(/lido no sistema do cliente/)).toBeInTheDocument();
    const b = screen.getByText("Oficina Teste").closest("tr")!;
    expect(within(b).getByText(/sem e-mail — informe um/)).toBeInTheDocument();
    expect(within(b).getByRole("alert")).toHaveTextContent("Último envio falhou: Erro SMTP: temporário");
    expect(within(b).getByRole("button", { name: "Enviar" })).toBeDisabled(); // sem e-mail não envia sem informar um
  });

  it("'Enviar' manda só aquele cliente", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api);
    const a = (await screen.findByText("Supermercado Exemplo")).closest("tr")!;
    await u.click(within(a).getByRole("button", { name: "Enviar" }));
    expect(api.requestSend).toHaveBeenCalledWith("c-a", 2026, 11, undefined);
    expect(await screen.findByRole("status")).toHaveTextContent("Envio de Supermercado Exemplo colocado na fila");
  });

  it("'Outro e-mail…' permite informar o destinatário do envio (e só aceita e-mail válido)", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api);
    const b = (await screen.findByText("Oficina Teste")).closest("tr")!;
    await u.click(within(b).getByRole("button", { name: "Outro e-mail…" }));
    const send = within(b).getByRole("button", { name: "Enviar para este e-mail" });
    expect(send).toBeDisabled();
    await u.type(within(b).getByLabelText(/E-mail de destino para Oficina Teste/), "contador@novo.test");
    expect(send).toBeEnabled();
    await u.click(send);
    expect(api.requestSend).toHaveBeenCalledWith("c-b", 2026, 11, "contador@novo.test");
  });

  it("'Outro e-mail…' aceita vários e-mails (vírgula): botão mostra a quantidade; repetido/inválido bloqueia", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api);
    const b = (await screen.findByText("Oficina Teste")).closest("tr")!;
    await u.click(within(b).getByRole("button", { name: "Outro e-mail…" }));
    const input = within(b).getByLabelText(/E-mail de destino para Oficina Teste/);
    await u.clear(input);
    await u.type(input, "a@x.test, b@x.test; c@x.test");
    const send = within(b).getByRole("button", { name: "Enviar para estes 3 e-mails" });
    expect(send).toBeEnabled();
    await u.click(send);
    expect(api.requestSend).toHaveBeenCalledWith("c-b", 2026, 11, "a@x.test, b@x.test, c@x.test");
    await u.clear(input);
    await u.type(input, "a@x.test, lixo");
    expect(within(b).getByText(/e-mail inválido ou repetido/)).toBeInTheDocument();
    expect(within(b).getByRole("button", { name: "Enviar para este e-mail" })).toBeDisabled();
  });

  it("'Enviar todos' pede confirmação e envia tudo; se o administrador cancelar, não envia", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api);
    vi.stubGlobal("confirm", vi.fn(() => false));
    await u.click(await screen.findByRole("button", { name: "Enviar todos (2)" }));
    expect(api.requestSendAll).not.toHaveBeenCalled();
    vi.stubGlobal("confirm", vi.fn(() => true));
    await u.click(screen.getByRole("button", { name: "Enviar todos (2)" }));
    expect(api.requestSendAll).toHaveBeenCalledTimes(1);
  });

  it("usuário somente leitura vê a lista, mas não tem botões de envio", async () => {
    show(makeFakeApi("viewer"));
    await screen.findByText("Supermercado Exemplo");
    expect(screen.queryByRole("button", { name: /Enviar/ })).not.toBeInTheDocument();
  });

  it("o painel inicial avisa que há arquivos aguardando envio e leva para a tela", async () => {
    show(makeFakeApi("admin"), "/");
    expect(await screen.findByText(/aguardando o seu comando de envio/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ir para Envios" })).toHaveAttribute("href", "/envios");
  });

  it("mostra os anexos extras; 'Anexar arquivo' sobe o SPED escolhido; 'remover' tira", async () => {
    const api = makeFakeApi("admin");
    const u = userEvent.setup();
    show(api);
    const a = (await screen.findByText("Supermercado Exemplo")).closest("tr")!;
    expect(within(a).getByText(/SPED Fiscal 11-2026\.txt/)).toBeInTheDocument();
    const sped = new File(["x"], "SPED Contribuições.txt", { type: "text/plain" });
    await u.upload(within(a).getByLabelText("Anexar arquivo para Supermercado Exemplo"), sped);
    expect(api.addAttachment).toHaveBeenCalledWith("c-a", 2026, 11, sped);
    expect(await screen.findByRole("status")).toHaveTextContent("1 arquivo(s) anexado(s)");
    await u.click(within(a).getByRole("button", { name: /Remover anexo SPED Fiscal/ }));
    expect(api.removeAttachment).toHaveBeenCalledWith("x1");
  });

  it("somente leitura não anexa nem remove", async () => {
    show(makeFakeApi("viewer"));
    const a = (await screen.findByText("Supermercado Exemplo")).closest("tr")!;
    expect(within(a).getByText(/SPED Fiscal 11-2026\.txt/)).toBeInTheDocument();
    expect(within(a).queryByLabelText(/Anexar arquivo/)).not.toBeInTheDocument();
    expect(within(a).queryByRole("button", { name: /Remover anexo/ })).not.toBeInTheDocument();
  });
});
