import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EasyDentalNoPainel } from "./EasyDentalNoPainel";

const { request, pin, FakeUiError } = vi.hoisted(() => {
  class FakeUiError extends Error {
    constructor(
      public code: string,
      public safeMessage?: string,
      public status?: number,
    ) {
      super(code);
    }
  }
  return { request: vi.fn(), pin: vi.fn(), FakeUiError };
});
vi.mock("@/app/app/integrations/easydental/_api", () => ({
  easydentalRequest: (...a: unknown[]) => request(...a),
  errorText: (e: unknown) => (e instanceof Error ? `erro:${e.message}` : "erro"),
  pinEasyDentalConnection: (...a: unknown[]) => pin(...a),
  EasyDentalUiError: FakeUiError,
}));
vi.mock("@/app/app/integrations/easydental/_vagas", () => ({
  EasyDentalVagas: ({ podeMarcar, onFeito }: { podeMarcar?: boolean; onFeito?: () => void }) => (
    <div data-testid="vagas" data-pode-marcar={String(!!podeMarcar)}>
      <button onClick={onFeito}>simular-marcacao</button>
    </div>
  ),
}));

const contato = "11111111-1111-4111-8111-111111111111";
const CONFIG = {
  configured: true,
  active: true,
  connection_id: "33333333-3333-4333-8333-333333333333",
  timezone: "America/Sao_Paulo",
};
const consulta = (over: Record<string, unknown> = {}) => ({
  id_agenda_item: 1,
  id_paciente: 7,
  starts_at: "2027-01-12T17:30:00.000Z",
  ends_at: "2027-01-12T18:00:00.000Z",
  prestador: "Dra. Ana",
  unidade: "Unidade Centro",
  cd_status: "PEN",
  situacao: "pending",
  synced_at: null,
  ...over,
});
const LINKS = (over: Record<string, unknown> = {}) => ({
  links: [{ id_paciente: 7, lead_id: null }],
  proximas: [consulta()],
  historico: [],
  sincronizado_em: null,
  ...over,
});

function responder(rotas: Record<string, unknown | (() => unknown)>) {
  request.mockImplementation(async (caminho: string) => {
    const chave = Object.keys(rotas).find((k) => caminho === k || caminho.startsWith(`${k}?`));
    if (chave === undefined) throw new Error(`rota inesperada ${caminho}`);
    const v = rotas[chave];
    return typeof v === "function" ? (v as () => unknown)() : v;
  });
}

describe("EasyDentalNoPainel", () => {
  beforeEach(() => {
    request.mockReset();
    pin.mockReset();
  });

  it("mostra que o paciente está agendado: dia, hora (no fuso da clínica) e unidade", async () => {
    responder({ "": CONFIG, "/links": LINKS() });
    render(<EasyDentalNoPainel contactId={contato} podeMarcar />);
    const bloco = await screen.findByTestId("inbox-easydental");
    expect(bloco).toHaveTextContent("Agendado");
    expect(bloco).toHaveTextContent("Unidade Centro");
    expect(bloco).toHaveTextContent("Dra. Ana");
    // 17:30Z em São Paulo (UTC-3) = 14:30
    expect(bloco).toHaveTextContent("14:30");
    expect(bloco).toHaveTextContent("Aguardando confirmação");
    expect(pin).toHaveBeenCalledWith(CONFIG.connection_id);
  });

  it("sem consulta aberta: diz 'sem consulta marcada' e mostra a última", async () => {
    responder({
      "": CONFIG,
      "/links": LINKS({
        proximas: [consulta({ situacao: "cancelled", cd_status: "DCA" })],
        historico: [consulta({ id_agenda_item: 2, starts_at: "2026-11-03T13:00:00.000Z" })],
      }),
    });
    render(<EasyDentalNoPainel contactId={contato} podeMarcar />);
    const bloco = await screen.findByTestId("inbox-easydental");
    expect(bloco).toHaveTextContent("Sem consulta marcada");
    expect(bloco).not.toHaveTextContent("Agendado");
    expect(bloco).toHaveTextContent("Última consulta");
  });

  it("sem paciente ligado: avisa e leva à tela para procurar, sem oferecer marcar", async () => {
    responder({ "": CONFIG, "/links": LINKS({ links: [], proximas: [] }) });
    render(<EasyDentalNoPainel contactId={contato} podeMarcar />);
    const bloco = await screen.findByTestId("inbox-easydental");
    expect(bloco).toHaveTextContent("Nenhum paciente da EasyDental ligado a este contato.");
    expect(screen.getByRole("link", { name: "Procurar paciente" })).toHaveAttribute(
      "href",
      `/app/integrations/easydental?contact=${contato}`,
    );
    expect(screen.queryByRole("button", { name: "Marcar próxima consulta" })).toBeNull();
  });

  it("módulo desligado (404) ou sem acesso (403): não desenha NADA, nem o título", async () => {
    for (const status of [404, 403]) {
      request.mockReset();
      request.mockRejectedValue(new FakeUiError("not_found", undefined, status));
      const { container, unmount } = render(<EasyDentalNoPainel contactId={contato} podeMarcar />);
      await waitFor(() => expect(request).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 20));
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it("sem conexão configurada: não desenha nada e não consulta o contato", async () => {
    responder({ "": { ...CONFIG, configured: false, connection_id: null } });
    const { container } = render(<EasyDentalNoPainel contactId={contato} podeMarcar />);
    await waitFor(() => expect(request).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
    expect(request.mock.calls.some((c) => String(c[0]).startsWith("/links"))).toBe(false);
  });

  it("falha sem resposta do servidor (rede) não vira aviso: o bloco some", async () => {
    request.mockRejectedValue(new TypeError("Failed to fetch"));
    const { container } = render(<EasyDentalNoPainel contactId={contato} podeMarcar />);
    await waitFor(() => expect(request).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
  });

  it("falha que não é 404/403 aparece, com como tentar de novo", async () => {
    request.mockRejectedValue(new FakeUiError("boom", undefined, 500));
    render(<EasyDentalNoPainel contactId={contato} podeMarcar />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });

  it("'Marcar próxima consulta' abre as vagas, repassa o papel e relê a agenda depois de marcar", async () => {
    responder({ "": CONFIG, "/links": LINKS() });
    render(<EasyDentalNoPainel contactId={contato} podeMarcar={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Marcar próxima consulta" }));
    const vagas = await screen.findByTestId("vagas");
    expect(vagas).toHaveAttribute("data-pode-marcar", "false");
    const antes = request.mock.calls.filter((c) => String(c[0]).startsWith("/links")).length;
    fireEvent.click(screen.getByRole("button", { name: "simular-marcacao" }));
    await waitFor(() =>
      expect(request.mock.calls.filter((c) => String(c[0]).startsWith("/links")).length).toBe(
        antes + 1,
      ),
    );
    // A releitura não desmonta o bloco no meio do aviso da marcação.
    expect(screen.getByTestId("vagas")).toBeInTheDocument();
  });

  it("'Dados do paciente' só lê a EasyDental quando a pessoa pede, e mostra convênio e CPF mascarado", async () => {
    responder({
      "": CONFIG,
      "/links": LINKS(),
      "/ficha": {
        pacientes: [
          {
            id_paciente: 7,
            nome: "Paciente Fictício",
            nascimento: "2018-03-04",
            cpf_mascarado: "***.***.*78-90",
            convenios: ["Plano A"],
            convenios_lidos: true,
          },
        ],
        nao_encontrados: [],
      },
    });
    render(<EasyDentalNoPainel contactId={contato} podeMarcar />);
    const botao = await screen.findByRole("button", { name: "Dados do paciente" });
    expect(request.mock.calls.some((c) => String(c[0]).startsWith("/ficha"))).toBe(false);
    fireEvent.click(botao);
    const ficha = await screen.findByTestId("inbox-easydental-ficha");
    expect(ficha).toHaveTextContent("Paciente Fictício");
    expect(ficha).toHaveTextContent("***.***.*78-90");
    expect(ficha).toHaveTextContent("Plano A");
  });

  it("convênio que não pôde ser lido não vira 'sem convênio'", async () => {
    responder({
      "": CONFIG,
      "/links": LINKS(),
      "/ficha": {
        pacientes: [
          {
            id_paciente: 7,
            nome: "Paciente Fictício",
            nascimento: null,
            cpf_mascarado: null,
            convenios: [],
            convenios_lidos: false,
          },
        ],
        nao_encontrados: [],
      },
    });
    render(<EasyDentalNoPainel contactId={contato} podeMarcar />);
    fireEvent.click(await screen.findByRole("button", { name: "Dados do paciente" }));
    const ficha = await screen.findByTestId("inbox-easydental-ficha");
    expect(ficha).toHaveTextContent("não foi possível ler agora");
    expect(ficha).not.toHaveTextContent("sem convênio");
  });
});
