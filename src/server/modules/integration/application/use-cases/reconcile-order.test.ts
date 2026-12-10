import { describe, expect, it } from "vitest";
import { parcelasSemBoleto } from "./reconcile-order";

const titulos = [
  { omieTitleId: 1, parcelNumber: 1 },
  { omieTitleId: 2, parcelNumber: 2 },
];

describe("parcelasSemBoleto", () => {
  it("sem exigência de boleto na carteira, nenhuma parcela segura o retorno", () => {
    expect(parcelasSemBoleto(titulos, new Map(), false)).toEqual([]);
  });

  it("com exigência, lista as parcelas que ainda não têm boleto", () => {
    expect(parcelasSemBoleto(titulos, new Map([[1, "PDF"]]), true)).toEqual([2]);
  });

  it("com exigência e todos os boletos emitidos, não segura", () => {
    expect(parcelasSemBoleto(titulos, new Map([[1, "PDF"], [2, "PDF"]]), true)).toEqual([]);
  });
});
