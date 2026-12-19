import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EasyDentalGestao } from "./_gestao";

const request = vi.fn();
vi.mock("./_api", () => ({
  easydentalRequest: (...a: unknown[]) => request(...a),
  errorText: (e: unknown) => (e instanceof Error ? e.message : "erro"),
}));

const TABELA = {
  relatorio: "agendamentos",
  colunas: ["unidade", "tx_doc_nro"],
  linhas: [["Centro", "***.***.*89-01"]],
  total: 1,
  truncado: false,
  buscado_em: "2026-12-18T12:00:00.000Z",
  do_cache: false,
};

describe("EasyDentalGestao", () => {
  beforeEach(() => {
    request.mockReset();
  });

  it("não consulta nada sozinho: só o clique em Consultar chama o servidor", () => {
    render(<EasyDentalGestao />);
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Consultar" })).toBeEnabled();
  });

  it("consulta o relatório escolhido com o período e mostra a tabela que a API devolveu", async () => {
    request.mockResolvedValue(TABELA);
    render(<EasyDentalGestao />);
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("Até"), { target: { value: "2026-12-07" } });
    fireEvent.change(screen.getByLabelText("Unidade (nome, opcional)"), {
      target: { value: "Centro" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Consultar" }));
    expect(await screen.findByText("Centro")).toBeInTheDocument();
    expect(screen.getByText("tx_doc_nro")).toBeInTheDocument();
    expect(screen.getByText("***.***.*89-01")).toBeInTheDocument();
    expect(request).toHaveBeenCalledTimes(1);
    const caminho = String(request.mock.calls[0]?.[0]);
    expect(caminho).toContain("relatorio=agendamentos");
    expect(caminho).toContain("dt_inicio=2026-12-01");
    expect(caminho).toContain("dt_termino=2026-12-07");
    expect(caminho).toContain("nm_unidade=Centro");
    // É leitura: sem método de escrita, sem corpo.
    expect(request.mock.calls[0]?.[1]).toBeUndefined();
  });

  it("unidades não manda período; produção oferece o campo do profissional", () => {
    render(<EasyDentalGestao />);
    expect(screen.queryByLabelText("Profissional (nome, opcional)")).toBeNull();
    fireEvent.change(screen.getByLabelText("Relatório"), { target: { value: "producao" } });
    expect(screen.getByLabelText("Profissional (nome, opcional)")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Relatório"), { target: { value: "unidades" } });
    expect(screen.queryByLabelText("De")).toBeNull();
  });

  it("unidades: a chamada leva só o relatório", async () => {
    request.mockResolvedValue({
      ...TABELA,
      relatorio: "unidades",
      colunas: ["nome"],
      linhas: [["Centro"]],
    });
    render(<EasyDentalGestao />);
    fireEvent.change(screen.getByLabelText("Relatório"), { target: { value: "unidades" } });
    fireEvent.click(screen.getByRole("button", { name: "Consultar" }));
    await screen.findByText("Centro");
    expect(request.mock.calls[0]?.[0]).toBe("/gestao?relatorio=unidades");
  });

  it("sem registros: diz isso em vez de uma tabela vazia", async () => {
    request.mockResolvedValue({ ...TABELA, linhas: [], colunas: [], total: 0 });
    render(<EasyDentalGestao />);
    fireEvent.click(screen.getByRole("button", { name: "Consultar" }));
    expect(await screen.findByText("Nenhum registro neste período.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("lista cortada e resultado em cache aparecem como aviso", async () => {
    request.mockResolvedValue({ ...TABELA, total: 900, truncado: true, do_cache: true });
    render(<EasyDentalGestao />);
    fireEvent.click(screen.getByRole("button", { name: "Consultar" }));
    expect(await screen.findByText(/Lista cortada/)).toBeInTheDocument();
    expect(screen.getByText(/guardado há menos de 5 minutos/)).toBeInTheDocument();
  });

  it("erro do servidor aparece como mensagem e a tabela some; dá para tentar de novo", async () => {
    request.mockResolvedValueOnce(TABELA);
    render(<EasyDentalGestao />);
    fireEvent.click(screen.getByRole("button", { name: "Consultar" }));
    await screen.findByText("Centro");
    request.mockRejectedValueOnce(new Error("Cadastre a chave."));
    fireEvent.click(screen.getByRole("button", { name: "Consultar" }));
    expect(await screen.findByText("Cadastre a chave.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Centro")).toBeNull());
    expect(screen.getByRole("button", { name: "Consultar" })).toBeEnabled();
  });
});
