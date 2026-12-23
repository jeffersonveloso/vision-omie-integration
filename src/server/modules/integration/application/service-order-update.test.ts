import { describe, expect, it } from "vitest";
import type { ServiceOrderDetails } from "./ports";
import { planServiceOrderUpdate } from "./service-order-update";

const A = { nCodServico: 10577130004, nQtde: 159.0079, nValUnit: 6.34 };
const B = { nCodServico: 10577130005, nQtde: 1, nValUnit: 50 };
const itemA = { seq: 1, idItem: 101, serviceId: A.nCodServico };
const itemB = { seq: 2, idItem: 102, serviceId: B.nCodServico };

const body = (...lines: Array<Record<string, unknown>>) => ({
  Cabecalho: { cCodIntOS: "VIS-15168-OS", nCodCli: 10605890773, cEtapa: "10", dDtPrevisao: "23/12/2026", cCodParc: "T54" },
  InformacoesAdicionais: { cDadosAdicNF: "Autorização Nº 003968/2026" },
  Departamentos: [] as unknown[],
  ServicosPrestados: lines.map((line, i) => ({ ...line, nSeqItem: i + 1 })),
});
const details = (over: Partial<ServiceOrderDetails> = {}): ServiceOrderDetails => ({ invoiced: false, canceled: false, stage: "20", forecastDate: "22/12/2026", items: [itemA, itemB], ...over });

function payloadOf(b: Record<string, unknown>, d: ServiceOrderDetails) {
  const plan = planServiceOrderUpdate(b, 999, d);
  if (plan.action !== "UPDATE") throw new Error("esperava UPDATE");
  return plan.payload;
}

describe("planServiceOrderUpdate", () => {
  it("altera os itens existentes com nIdItem e cAcaoItem A", () => {
    expect(payloadOf(body(A, B), details()).ServicosPrestados).toEqual([
      { ...A, nSeqItem: 1, nIdItem: 101, cAcaoItem: "A" },
      { ...B, nSeqItem: 2, nIdItem: 102, cAcaoItem: "A" },
    ]);
  });

  it("item novo no Vision é incluído (I), sem nIdItem e na próxima sequência livre", () => {
    expect(payloadOf(body(B, A), details({ items: [itemA] })).ServicosPrestados).toEqual([
      { ...B, nSeqItem: 2, cAcaoItem: "I" },
      { ...A, nSeqItem: 1, nIdItem: 101, cAcaoItem: "A" },
    ]);
  });

  it("item retirado do pedido é excluído (E) e o que ficou mantém o próprio nIdItem", () => {
    expect(payloadOf(body(B), details()).ServicosPrestados).toEqual([
      { ...B, nSeqItem: 2, nIdItem: 102, cAcaoItem: "A" },
      { nSeqItem: 1, nIdItem: 101, cAcaoItem: "E" },
    ]);
  });

  it("o mesmo serviço em duas linhas usa um nIdItem para cada", () => {
    const items = [itemA, { ...itemA, seq: 2, idItem: 103 }];
    const lines = payloadOf(body(A, { ...A, nQtde: 5 }), details({ items })).ServicosPrestados as Array<Record<string, unknown>>;
    expect(lines.map((l) => [l.nIdItem, l.nQtde])).toEqual([[101, 159.0079], [103, 5]]);
  });

  it("identifica a OS só pelo nCodOS: a Omie recusa nCodOS e cCodIntOS juntos", () => {
    expect(payloadOf(body(A), details()).Cabecalho).not.toHaveProperty("cCodIntOS");
  });

  it("mantém a etapa e a previsão da OS no Omie e leva os demais dados do Vision", () => {
    const payload = payloadOf(body(A, B), details());
    expect(payload.Cabecalho).toEqual({ nCodCli: 10605890773, nCodOS: 999, cEtapa: "20", dDtPrevisao: "22/12/2026", cCodParc: "T54" });
    expect(payload.InformacoesAdicionais).toEqual({ cDadosAdicNF: "Autorização Nº 003968/2026" });
  });

  it("observação mapeada que ficou vazia no Vision vai como \"\" para limpar o texto no Omie", () => {
    const plan = planServiceOrderUpdate({ ...body(A), InformacoesAdicionais: { cNumPedido: "15168" } }, 999, details(), ["InformacoesAdicionais.cDadosAdicNF", "Email.cEnviarPara"]);
    if (plan.action !== "UPDATE") throw new Error("esperava UPDATE");
    expect(plan.payload.InformacoesAdicionais).toEqual({ cNumPedido: "15168", cDadosAdicNF: "" });
    expect(plan.payload).not.toHaveProperty("Observacoes"); // sem regra: não mexe no que está no Omie
    expect(plan.payload).not.toHaveProperty("Email"); // só as observações são limpas
  });

  it("só envia Departamentos quando há rateio mapeado", () => {
    expect(payloadOf(body(A), details())).not.toHaveProperty("Departamentos");
    const rateio = [{ cCodDepto: "1", nPerc: 100 }];
    expect(payloadOf({ ...body(A), Departamentos: rateio }, details()).Departamentos).toEqual(rateio);
  });

  it("OS faturada ou cancelada não é alterada", () => {
    expect(planServiceOrderUpdate(body(A), 1, details({ invoiced: true }))).toEqual({ action: "SKIP", reason: "INVOICED" });
    expect(planServiceOrderUpdate(body(A), 1, details({ canceled: true }))).toEqual({ action: "SKIP", reason: "CANCELED" });
  });
});
