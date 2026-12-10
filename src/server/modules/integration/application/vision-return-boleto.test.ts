import { describe, expect, it } from "vitest";
import type { IntegrationOrder } from "../domain/integration-order";
import type { FiscalSnapshot, OmieDocument } from "../domain/omie-document";
import { VisionReturnBuilder } from "./vision-return-builder";

const conventions = {
  codigoIntegracao: "ECO",
  tipoProduto: "P",
  tipoServico: "S",
  tipoNotaFiscalProduto: 0,
  tipoNotaFiscalServico: 1,
  especieProduto: "NFE",
  especieServico: "NFSE",
  modeloProduto: "55",
  modeloServico: "NFS",
  serieNotaFiscalServico: "1",
  origemParcela: 1,
} as never;

const order = { visionOrderCode: 14102, visionCompanyCode: 1, visionPayload: { codigoCarteira: 12 } } as unknown as IntegrationOrder;
const doc = {
  kind: "SERVICE_ORDER",
  titles: [{ omieTitleId: 10649155938, parcelNumber: 1, amount: 104.88, openAmount: 104.88, titleNumber: "RPS 2259", visionParcelCode: 7, payments: [] }],
} as unknown as OmieDocument;
const fiscal = {
  protocol: null,
  verificationCode: "VER1",
  invoiceNumber: "2259",
  series: "1",
  rpsNumber: "2259",
  accessKey: null,
  authorizedAt: "2026-12-09T10:15:00.000Z",
} as unknown as FiscalSnapshot;
const now = new Date("2026-12-10T12:00:00Z");

describe("PDF do boleto na parcela da autorização", () => {
  const builder = new VisionReturnBuilder(conventions);

  it("parcela com boleto emitido leva o PDF em pdfBoletoBase64", () => {
    const boletos = new Map([[10649155938, "UERGRg=="]]);
    const payload = builder.authorization(order, doc, fiscal, { boletoBase64ByTitle: boletos }, now);
    expect(payload.parcelas[0].pdfBoletoBase64).toBe("UERGRg==");
    expect(payload.parcelas[0].codigoCarteira).toBe(12);
  });

  it("sem boleto, o campo pdfBoletoBase64 não vai no envio", () => {
    const payload = builder.authorization(order, doc, fiscal, {}, now);
    expect("pdfBoletoBase64" in payload.parcelas[0]).toBe(false);
  });

  it("o PDF da nota segue em pdfNotaBase64, separado do boleto", () => {
    const boletos = new Map([[10649155938, "BOLETO"]]);
    const payload = builder.authorization(order, doc, fiscal, { pdfBase64: "NOTA", boletoBase64ByTitle: boletos }, now);
    expect(payload.pdfNotaBase64).toBe("NOTA");
    expect(payload.parcelas[0].pdfBoletoBase64).toBe("BOLETO");
  });
});
