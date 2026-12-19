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

  it("com vários profissionais, o botão fica desligado até a pessoa escolher um", async () => {
    request.mockImplementation(async () => ({
      profissionais: [
        { id_integracao: "int-1", nomes: ["Dra. Ana"], unidades: ["Centro"] },
        { id_integracao: "int-2", nomes: ["Dr. Beto"], unidades: ["Norte"] },
      ],
    }));
    render(<EasyDentalVagas contactId={contato} pacientes={unico} />);
    await screen.findByRole("option", { name: /Dr\. Beto/ });
    // O CRM não adivinha em nome de quem marca: com mais de um, nada vem escolhido.
    expect(screen.getByRole("button", { name: "Ver datas livres" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Profissional"), { target: { value: "int-2" } });
    expect(screen.getByRole("button", { name: "Ver datas livres" })).toBeEnabled();
  });

  it("com um profissional só, ele já vem escolhido — e a consulta continua sendo um clique", async () => {
    responder(() => ({}));
    render(<EasyDentalVagas contactId={contato} pacientes={unico} />);
    await screen.findByRole("option", { name: /Dra\. Ana/ });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Ver datas livres" })).toBeEnabled(),
    );
    expect((screen.getByLabelText("Profissional") as HTMLSelectElement).value).toBe("int-1");
    expect(request.mock.calls.every((c) => c[1] !== "POST")).toBe(true);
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

describe("EasyDentalVagas — marcar", () => {
  beforeEach(() => request.mockReset());
  const dia = { id_integracao: "int-1", datas: ["2026-12-21"], dia: "2026-12-21", horarios: ["08:30"] };

  async function ateOHorario(extras: Record<string, unknown> = {}) {
    render(<EasyDentalVagas contactId={contato} pacientes={unico} podeMarcar {...extras} />);
    await escolherProfissional();
    fireEvent.click(screen.getByRole("button", { name: "Ver datas livres" }));
    const datas = await screen.findByRole("region", { name: "Datas livres" });
    fireEvent.click(datas.querySelector("button") as HTMLElement);
    return screen.findByRole("button", { name: "08:30" });
  }
  function responderComEscrita(escrita: (c: string, corpo: unknown) => unknown) {
    request.mockImplementation(async (caminho: string, metodo?: string, corpo?: unknown) => {
      if (metodo !== "POST") return profissionais;
      if (caminho === "/vagas") return dia;
      return escrita(caminho, corpo);
    });
  }

  it("sem papel de escrita, o horário é só texto: nada para clicar", async () => {
    responderComEscrita(() => ({}));
    render(<EasyDentalVagas contactId={contato} pacientes={unico} />);
    await escolherProfissional();
    fireEvent.click(screen.getByRole("button", { name: "Ver datas livres" }));
    const datas = await screen.findByRole("region", { name: "Datas livres" });
    fireEvent.click(datas.querySelector("button") as HTMLElement);
    await screen.findByRole("region", { name: "Horários livres" });
    expect(screen.queryByRole("button", { name: "08:30" })).toBeNull();
  });

  it("clicar no horário só abre a pergunta: NADA é marcado até confirmar", async () => {
    responderComEscrita(() => ({ situacao: "confirmado", recibo_id: "r-1" }));
    fireEvent.click(await ateOHorario());
    expect(screen.getByRole("button", { name: "Confirmar marcação" })).toBeInTheDocument();
    expect(request.mock.calls.some((c) => c[0] === "/marcar")).toBe(false);
  });

  it("confirmando, marca com paciente, profissional, dia e hora; avisa e pede a releitura", async () => {
    const aoFeito = vi.fn();
    responderComEscrita(() => ({ situacao: "confirmado", recibo_id: "r-1" }));
    fireEvent.click(await ateOHorario({ onFeito: aoFeito }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar marcação" }));
    expect(await screen.findByText("Consulta marcada na EasyDental.")).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith("/marcar", "POST", {
      contact_id: contato,
      id_paciente: 7,
      id_integracao: "int-1",
      dia: "2026-12-21",
      hora: "08:30",
    });
    expect(aoFeito).toHaveBeenCalledTimes(1);
    // O horário que acabou de ser marcado não continua na tela como se estivesse livre.
    expect(screen.queryByRole("button", { name: "08:30" })).toBeNull();
  });

  it("recusa da EasyDental: diz que nada foi gravado e NÃO pede releitura", async () => {
    const aoFeito = vi.fn();
    responderComEscrita(() => ({ situacao: "nao_gravou", recibo_id: "r-1" }));
    fireEvent.click(await ateOHorario({ onFeito: aoFeito }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar marcação" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nada foi alterado");
    expect(aoFeito).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "08:30" })).toBeInTheDocument();
  });

  it("sem resposta: não diz que falhou nem que gravou — manda conferir, e pede releitura", async () => {
    const aoFeito = vi.fn();
    responderComEscrita(() => ({ situacao: "incerto", recibo_id: "r-1" }));
    fireEvent.click(await ateOHorario({ onFeito: aoFeito }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar marcação" }));
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("ainda não dá para saber");
    expect(alerta).toHaveTextContent("Conferir na agenda");
    expect(aoFeito).toHaveBeenCalledTimes(1);
  });

  it("remarcando: usa o paciente da consulta, chama a remarcação e some o seletor de paciente", async () => {
    const consulta = {
      id_agenda_item: 55,
      id_paciente: 8,
      starts_at: "2026-12-22T11:30:00.000Z",
      ends_at: "2026-12-22T12:00:00.000Z",
      prestador: null,
      unidade: null,
      cd_status: "PEN",
      situacao: "pending" as const,
      synced_at: null,
    };
    responderComEscrita(() => ({ situacao: "confirmado", recibo_id: "r-2", etapa: "completa" }));
    render(
      <EasyDentalVagas
        contactId={contato}
        pacientes={[
          { id_paciente: 7, lead_id: null },
          { id_paciente: 8, lead_id: null },
        ]}
        podeMarcar
        remarcando={consulta}
      />,
    );
    expect(screen.queryByLabelText("Paciente da consulta")).toBeNull();
    await escolherProfissional();
    fireEvent.click(screen.getByRole("button", { name: "Ver datas livres" }));
    const datas = await screen.findByRole("region", { name: "Datas livres" });
    fireEvent.click(datas.querySelector("button") as HTMLElement);
    fireEvent.click(await screen.findByRole("button", { name: "08:30" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar remarcação" }));
    expect(await screen.findByText("Consulta remarcada na EasyDental.")).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith("/consultas", "POST", {
      contact_id: contato,
      id_agenda_item: 55,
      acao: "remarcar",
      id_integracao: "int-1",
      dia: "2026-12-21",
      hora: "08:30",
    });
    expect(request.mock.calls.some((c) => c[0] === "/marcar")).toBe(false);
  });

  it("a nova marcada e a antiga que não saiu: aviso de duas consultas", async () => {
    responderComEscrita(() => ({ situacao: "duas_consultas", recibo_id: "r-3" }));
    fireEvent.click(await ateOHorario());
    fireEvent.click(screen.getByRole("button", { name: "Confirmar marcação" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("a antiga não saiu da agenda");
  });
});
