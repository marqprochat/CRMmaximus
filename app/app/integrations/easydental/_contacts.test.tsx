import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ContactPicker } from "./_contacts";

const get = vi.fn();
vi.mock("@/lib/api/client", () => ({ apiClient: { get: (...a: unknown[]) => get(...a) } }));

// Achado na prova pela tela da fase C: a busca devolvia UM contato, a lista o
// exibia como se já estivesse escolhido, e escolhê-lo não fazia nada — o valor
// não mudava, o `change` não disparava e a aba Pacientes seguia pedindo contato.
describe("ContactPicker — escolher o contato da busca", () => {
  const contato = {
    id: "11111111-1111-4111-8111-111111111111",
    name: null,
    phone_number: "+5519999888123",
  };

  async function buscar() {
    get.mockResolvedValueOnce({ data: [contato] });
    const onSelect = vi.fn();
    render(<ContactPicker selected={null} onSelect={onSelect} />);
    fireEvent.change(screen.getByPlaceholderText("Nome ou telefone do contato"), {
      target: { value: "Edmar" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Buscar contato" }));
    const lista = await screen.findByRole("combobox");
    return { lista, onSelect };
  }

  it("com um resultado só, a lista começa sem contato escolhido", async () => {
    const { lista } = await buscar();
    expect(lista).toHaveDisplayValue("Selecione…");
  });

  it("escolher o único contato avisa quem usa o seletor", async () => {
    const { lista, onSelect } = await buscar();
    fireEvent.change(lista, { target: { value: contato.id } });
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(contato));
  });
});
