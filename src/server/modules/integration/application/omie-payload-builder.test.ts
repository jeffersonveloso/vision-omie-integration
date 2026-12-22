import { describe, expect, it } from "vitest";
import type { MappingResult } from "@/server/modules/mappings/domain/mapping-engine";
import type { VisionOrderPayload } from "../domain/vision-order";
import { type BuildContext, OmiePayloadBuilder } from "./omie-payload-builder";

const parcels = [
  { amount: 60, dueDate: "2026-12-23" },
  { amount: 40, dueDate: "2027-01-23" },
] as unknown as BuildContext["parcels"];

const ctx = (): BuildContext => ({
  customerId: 996,
  integrationCode: "VIS-15143",
  visionOrderCode: 15143,
  visionOrder: {} as VisionOrderPayload,
  parcels,
  sendInstallments: true,
  timeZone: "America/Sao_Paulo",
});

const mapping = (header: Record<string, unknown>): MappingResult => ({
  header: { "Cabecalho.cCodParc": "999", ...header },
  emptyHeaderKeys: [],
  items: [{ nCodServico: 1, nQtde: 1, nValUnit: 100 }],
  issues: [],
  trace: [],
});

describe("OmiePayloadBuilder: campos de parcela da OS", () => {
  const builder = new OmiePayloadBuilder();

  it("aplica tipo_documento, meio_pagamento e nao_gerar_boleto em cada parcela", () => {
    const payload = builder.serviceOrder(
      mapping({ "Parcelas.tipo_documento": "BOL", "Parcelas.meio_pagamento": "15", "Parcelas.nao_gerar_boleto": "N" }),
      ctx(),
    );
    const parcelas = payload.Parcelas as Array<Record<string, unknown>>;
    expect(parcelas.map((p) => [p.tipo_documento, p.meio_pagamento, p.nao_gerar_boleto])).toEqual([
      ["BOL", "15", "N"],
      ["BOL", "15", "N"],
    ]);
    expect(parcelas.map((p) => p.nParcela)).toEqual([1, 2]);
  });

  it("sem regra, as parcelas saem sem esses campos", () => {
    const payload = builder.serviceOrder(mapping({}), ctx());
    const parcelas = payload.Parcelas as Array<Record<string, unknown>>;
    for (const p of parcelas) {
      expect(p).not.toHaveProperty("tipo_documento");
      expect(p).not.toHaveProperty("meio_pagamento");
      expect(p).not.toHaveProperty("nao_gerar_boleto");
    }
  });

  it("não cria campos com ponto no cabeçalho da OS", () => {
    const payload = builder.serviceOrder(mapping({ "Parcelas.tipo_documento": "BOL" }), ctx());
    expect(payload).not.toHaveProperty("Parcelas.tipo_documento");
    expect(Array.isArray(payload.Parcelas)).toBe(true);
  });

  it("sem parcelas do Vision (outra condição), os campos não saem na OS", () => {
    const payload = builder.serviceOrder(mapping({ "Cabecalho.cCodParc": "1", "Parcelas.tipo_documento": "BOL" }), ctx());
    expect(payload.Parcelas).toBeUndefined();
    expect(payload).not.toHaveProperty("Parcelas.tipo_documento");
  });
});
