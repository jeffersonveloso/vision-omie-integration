import { describe, expect, it } from "vitest";
import { planServiceOrderUpdate } from "./service-order-update";

const body = {
  Cabecalho: { cCodIntOS: "VIS-15168-OS", nCodCli: 10605890773 },
  InformacoesAdicionais: { cDadosAdicNF: "Autorização de Fornecimento/Execução Nº 003968/2026" },
  ServicosPrestados: [
    { nSeqItem: 1, nCodServico: 10577130004, nQtde: 159.0079, nValUnit: 6.34 },
    { nSeqItem: 2, nCodServico: 10577130005, nQtde: 1, nValUnit: 50 },
  ],
};

describe("planServiceOrderUpdate", () => {
  it("usa o nCodOS da OS e o nIdItem de cada item (pelo nSeqItem), sem duplicar itens", () => {
    const plan = planServiceOrderUpdate(body, 10655823472, {
      invoiced: false,
      canceled: false,
      items: [
        { seq: 1, idItem: 10655823473 },
        { seq: 2, idItem: 10655823474 },
      ],
    });
    expect(plan.action).toBe("UPDATE");
    if (plan.action !== "UPDATE") return;
    expect(plan.payload.Cabecalho).toEqual({ cCodIntOS: "VIS-15168-OS", nCodCli: 10605890773, nCodOS: 10655823472 });
    expect(plan.payload.ServicosPrestados).toEqual([
      { nSeqItem: 1, nCodServico: 10577130004, nQtde: 159.0079, nValUnit: 6.34, nIdItem: 10655823473 },
      { nSeqItem: 2, nCodServico: 10577130005, nQtde: 1, nValUnit: 50, nIdItem: 10655823474 },
    ]);
    expect(plan.payload.InformacoesAdicionais).toEqual(body.InformacoesAdicionais);
  });

  it("item novo, sem correspondente na OS, vai sem nIdItem", () => {
    const plan = planServiceOrderUpdate(body, 1, { invoiced: false, canceled: false, items: [{ seq: 1, idItem: 100 }] });
    if (plan.action !== "UPDATE") throw new Error("esperava UPDATE");
    expect(plan.payload.ServicosPrestados).toEqual([
      { nSeqItem: 1, nCodServico: 10577130004, nQtde: 159.0079, nValUnit: 6.34, nIdItem: 100 },
      { nSeqItem: 2, nCodServico: 10577130005, nQtde: 1, nValUnit: 50 },
    ]);
  });

  it("OS faturada não é alterada", () => {
    expect(planServiceOrderUpdate(body, 1, { invoiced: true, canceled: false, items: [] })).toEqual({ action: "SKIP", reason: "INVOICED" });
  });

  it("OS cancelada não é alterada", () => {
    expect(planServiceOrderUpdate(body, 1, { invoiced: false, canceled: true, items: [] })).toEqual({ action: "SKIP", reason: "CANCELED" });
  });

  it("não altera o payload original", () => {
    const copia = structuredClone(body);
    planServiceOrderUpdate(body, 1, { invoiced: false, canceled: false, items: [{ seq: 1, idItem: 5 }] });
    expect(body).toEqual(copia);
  });
});
