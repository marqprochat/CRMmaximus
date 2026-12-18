import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EasyDentalAgenda } from "./_agenda";
import type { LinksDoContato } from "./_types";

const request = vi.fn();
vi.mock("./_api", () => ({
  easydentalRequest: (...a: unknown[]) => request(...a),
  errorText: (e: unknown) => (e instanceof Error ? e.message : "erro"),
}));

const contato = "11111111-1111-4111-8111-111111111111";
const consulta = (id: number, situacao: "pending" | "confirmed" | "cancelled") => ({
  id_agenda_item: id,
  id_paciente: 7,
  starts_at: "2026-12-22T11:30:00.000Z",
  ends_at: "2026-12-22T12:00:00.000Z",
  prestador: "Dra. Ana",
  unidade: "Centro",
  cd_status: "PEN",
  situacao,
  synced_at: null,
});
const dados = (proximas: ReturnType<typeof consulta>[]): LinksDoContato => ({
  links: [{ id_paciente: 7, lead_id: null }],
  proximas,
  historico: [],
  sincronizado_em: null,
});
const pendente = {
  id: "55555555-5555-4555-8555-555555555555",
  operation: "marcar",
  state: "uncertain",
  criada_em: "2026-12-18T12:00:00.000Z",
  dia: "2026-12-21",
  hora: "08:30",
};

function responder(opts: {
  pendentes?: unknown[];
  escrita?: (caminho: string, corpo: unknown) => unknown;
}) {
  request.mockImplementation(async (caminho: string, metodo?: string, corpo?: unknown) => {
    if (caminho.startsWith("/operacoes") && metodo !== "POST")
      return { operacoes: opts.pendentes ?? [] };
    return opts.escrita?.(caminho, corpo) ?? { situacao: "confirmado", recibo_id: "r-1" };
  });
}

function montar(
  proximas: ReturnType<typeof consulta>[],
  extras: Partial<React.ComponentProps<typeof EasyDentalAgenda>> = {},
) {
  const onRefreshed = vi.fn();
  render(
    <EasyDentalAgenda
      contactId={contato}
      data={dados(proximas)}
      timezone="America/Sao_Paulo"
      canRefresh
      canWrite
      onRefreshed={onRefreshed}
      {...extras}
    />,
  );
  return { onRefreshed };
}

describe("EasyDentalAgenda — escrita", () => {
  beforeEach(() => {
    request.mockReset();
  });

  it("sem papel de escrita, só consulta: nenhum botão de ação e nem lê as pendências", async () => {
    responder({});
    montar([consulta(55, "pending")], { canWrite: false });
    expect(screen.queryByRole("button", { name: "Confirmar presença" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancelar consulta" })).toBeNull();
    expect(request.mock.calls.some((c) => String(c[0]).startsWith("/operacoes"))).toBe(false);
  });

  it("consulta aguardando: confirmar, remarcar e cancelar; confirmada: sem confirmar; cancelada: nada", async () => {
    responder({});
    montar([consulta(55, "pending"), consulta(56, "confirmed"), consulta(57, "cancelled")]);
    expect(await screen.findAllByRole("button", { name: "Remarcar" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Confirmar presença" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancelar consulta" })).toHaveLength(2);
  });

  it("confirmar presença chama a rota com a ação e relê a agenda", async () => {
    responder({});
    const { onRefreshed } = montar([consulta(55, "pending")]);
    fireEvent.click(await screen.findByRole("button", { name: "Confirmar presença" }));
    expect(await screen.findByText("Presença confirmada na EasyDental.")).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith("/consultas", "POST", {
      contact_id: contato,
      id_agenda_item: 55,
      acao: "confirmar",
    });
    expect(onRefreshed).toHaveBeenCalled();
  });

  it("cancelar pede confirmação: o primeiro clique não cancela, 'Voltar' desiste", async () => {
    responder({});
    montar([consulta(55, "pending")]);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar consulta" }));
    expect(screen.getByText("Cancelar esta consulta?")).toBeInTheDocument();
    expect(request.mock.calls.some((c) => c[0] === "/consultas")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(screen.queryByText("Cancelar esta consulta?")).toBeNull();
    expect(request.mock.calls.some((c) => c[0] === "/consultas")).toBe(false);
  });

  it("'Sim, cancelar' cancela e avisa", async () => {
    responder({});
    montar([consulta(55, "pending")]);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar consulta" }));
    fireEvent.click(screen.getByRole("button", { name: "Sim, cancelar" }));
    expect(await screen.findByText("Consulta cancelada na EasyDental.")).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith("/consultas", "POST", {
      contact_id: contato,
      id_agenda_item: 55,
      acao: "cancelar",
    });
  });

  it("cancelamento sem resposta: avisa que não dá para saber e manda conferir", async () => {
    responder({ escrita: () => ({ situacao: "incerto", recibo_id: "r-9" }) });
    montar([consulta(55, "pending")]);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar consulta" }));
    fireEvent.click(screen.getByRole("button", { name: "Sim, cancelar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("ainda não dá para saber");
  });

  it("remarcar entrega a consulta para quem monta a tela das vagas", async () => {
    responder({});
    const onRemarcar = vi.fn();
    montar([consulta(55, "pending")], { onRemarcar });
    fireEvent.click(await screen.findByRole("button", { name: "Remarcar" }));
    expect(onRemarcar).toHaveBeenCalledWith(expect.objectContaining({ id_agenda_item: 55 }));
  });

  it("operação sem resposta: mostra, e 'Conferir na agenda' chama a rota e relê", async () => {
    responder({
      pendentes: [pendente],
      escrita: () => ({ situacao: "confirmado", recibo_id: pendente.id, id_agenda_item: 702 }),
    });
    const { onRefreshed } = montar([]);
    const lista = await screen.findByRole("region", { name: "Sem resposta da EasyDental" });
    expect(lista).toHaveTextContent("2026-12-21 08:30");
    fireEvent.click(screen.getByRole("button", { name: "Conferir na agenda" }));
    expect(await screen.findByText("Consulta marcada na EasyDental.")).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith("/operacoes", "POST", {
      contact_id: contato,
      operation_id: pendente.id,
      acao: "conferir",
    });
    expect(onRefreshed).toHaveBeenCalled();
  });

  it("'Liberar' só aparece para a gestão", async () => {
    responder({ pendentes: [pendente] });
    montar([], { canManage: false });
    await screen.findByRole("button", { name: "Conferir na agenda" });
    expect(screen.queryByRole("button", { name: /Liberar/ })).toBeNull();
  });

  it("gestão libera a operação que ficou sem resposta, com o aviso de conferir antes de repetir", async () => {
    responder({
      pendentes: [pendente],
      escrita: () => ({ situacao: "nao_gravou", recibo_id: "x" }),
    });
    montar([], { canManage: true });
    fireEvent.click(await screen.findByRole("button", { name: /Liberar/ }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("/operacoes", "POST", {
        contact_id: contato,
        operation_id: pendente.id,
        acao: "liberar",
      }),
    );
    expect(
      await screen.findByText(/Confira na EasyDental antes de tentar de novo/),
    ).toBeInTheDocument();
  });
});
