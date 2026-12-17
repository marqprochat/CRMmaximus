import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EasyDentalVagas } from "./_vagas";

const request = vi.fn();
vi.mock("./_api", () => ({
  easydentalRequest: (...a: unknown[]) => request(...a),
  errorText: (e: unknown) => (e instanceof Error ? e.message : "erro"),
}));

const contato = "11111111-1111-4111-8111-111111111111";
const unico = [{ id_paciente: 7, lead_id: null }];
const profissionais = {
  profissionais: [{ id_integracao: "int-1", nomes: ["Dra. Ana"], unidades: ["Centro"] }],
};

function responder(vagas: (corpo: Record<string, unknown>) => unknown) {
  request.mockImplementation(async (_caminho: string, metodo?: string, corpo?: unknown) =>
    metodo === "POST" ? vagas(corpo as Record<string, unknown>) : profissionais,
  );
}

async function escolherProfissional() {
  const lista = await screen.findByLabelText("Profissional");
  await screen.findByRole("option", { name: /Dra\. Ana/ });
  fireEvent.change(lista, { target: { value: "int-1" } });
}

describe("EasyDentalVagas", () => {
  beforeEach(() => request.mockReset());

  it("sem paciente vinculado, não mostra o painel nem chama a Agendei", () => {
    const { container } = render(<EasyDentalVagas contactId={contato} pacientes={[]} />);
    expect(container).toBeEmptyDOMElement();
    expect(request).not.toHaveBeenCalled();
  });

  it("não consulta nada sozinho: só a lista de profissionais carrega", async () => {
    responder(() => ({}));
    render(<EasyDentalVagas contactId={contato} pacientes={unico} />);
    await escolherProfissional();
    expect(request.mock.calls.every((c) => c[1] !== "POST")).toBe(true);
    expect(screen.queryByLabelText("Paciente da consulta")).toBeNull();
  });

  it("botão desligado até escolher o profissional", async () => {
    responder(() => ({}));
    render(<EasyDentalVagas contactId={contato} pacientes={unico} />);
    const botao = await screen.findByRole("button", { name: "Ver datas livres" });
    expect(botao).toBeDisabled();
    await escolherProfissional();
    expect(screen.getByRole("button", { name: "Ver datas livres" })).toBeEnabled();
  });

  it("mostra as datas livres e, ao escolher o dia, os horários — sem perder as datas", async () => {
    responder((corpo) =>
      corpo.dia
        ? { id_integracao: "int-1", datas: [], dia: corpo.dia, horarios: ["08:00", "14:30"] }
        : { id_integracao: "int-1", datas: ["2026-12-18", "2026-12-21"], dia: null, horarios: [] },
    );
    render(<EasyDentalVagas contactId={contato} pacientes={unico} />);
    await escolherProfissional();
    fireEvent.click(screen.getByRole("button", { name: "Ver datas livres" }));
    const datas = await screen.findByRole("region", { name: "Datas livres" });
    expect(datas.querySelectorAll("li")).toHaveLength(2);
    expect(request).toHaveBeenCalledWith("/vagas", "POST", {
      contact_id: contato,
      id_paciente: 7,
      id_integracao: "int-1",
    });

    fireEvent.click(datas.querySelectorAll("button")[1] as HTMLElement);
    const horarios = await screen.findByRole("region", { name: "Horários livres" });
    expect(horarios).toHaveTextContent("08:00");
    expect(horarios).toHaveTextContent("14:30");
    expect(request).toHaveBeenLastCalledWith("/vagas", "POST", {
      contact_id: contato,
      id_paciente: 7,
      id_integracao: "int-1",
      dia: "2026-12-21",
    });
    // A lista de datas segue na tela para a pessoa trocar de dia.
    expect(
      screen.getByRole("region", { name: "Datas livres" }).querySelectorAll("li"),
    ).toHaveLength(2);
  });

  it("sem data livre, diz isso em vez de ficar em branco", async () => {
    responder(() => ({ id_integracao: "int-1", datas: [], dia: null, horarios: [] }));
    render(<EasyDentalVagas contactId={contato} pacientes={unico} />);
    await escolherProfissional();
    fireEvent.click(screen.getByRole("button", { name: "Ver datas livres" }));
    expect(await screen.findByText("Nenhuma data livre nos próximos 30 dias.")).toBeInTheDocument();
  });

  it("erro da consulta aparece como alerta, sem datas", async () => {
    responder(() => {
      throw new Error("A EasyDental não abriu a consulta de horários agora.");
    });
    render(<EasyDentalVagas contactId={contato} pacientes={unico} />);
    await escolherProfissional();
    fireEvent.click(screen.getByRole("button", { name: "Ver datas livres" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A EasyDental não abriu");
    expect(screen.queryByRole("region", { name: "Datas livres" })).toBeNull();
  });

  it("com vários pacientes, exige escolher de quem é a consulta antes de consultar", async () => {
    responder(() => ({ id_integracao: "int-1", datas: ["2026-12-18"], dia: null, horarios: [] }));
    render(
      <EasyDentalVagas
        contactId={contato}
        pacientes={[
          { id_paciente: 7, lead_id: null },
          { id_paciente: 8, lead_id: null },
        ]}
      />,
    );
    await escolherProfissional();
    expect(screen.getByRole("button", { name: "Ver datas livres" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Paciente da consulta"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Ver datas livres" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        "/vagas",
        "POST",
        expect.objectContaining({ id_paciente: 8 }),
      ),
    );
  });
});
