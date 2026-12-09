import { describe, expect, it } from "vitest";
import type { IntegrationOrder } from "../domain/integration-order";
import { IntegrationError } from "../domain/integration-error";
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
} as never;

const order = { visionOrderCode: 14102, visionPayload: {} } as unknown as IntegrationOrder;
const doc = { kind: "SERVICE_ORDER", titles: [] } as unknown as OmieDocument;
const fiscal = {
  protocol: "131260000012345",
  invoiceNumber: "55",
  series: "1",
  rpsNumber: null,
  accessKey: null,
  verificationCode: "VER1",
  authorizedAt: "2026-12-09T10:15:00.000Z",
} as unknown as FiscalSnapshot;

describe("autorização enviada ao Vision", () => {
  const builder = new VisionReturnBuilder(conventions);

  it("preenche numeroProtocoloAutorizacao com o protocolo do Omie", () => {
    const payload = builder.authorization(order, doc, fiscal, {}, new Date("2026-12-09T12:00:00Z"));
    expect(payload.numeroProtocoloAutorizacao).toBe("131260000012345");
  });

  it("NFS-e com cProtocolo vazio usa o código de verificação no campo do protocolo", () => {
    const semProtocolo = { ...fiscal, protocol: null, verificationCode: "31405302212628257000171000000000225926129392487672" } as unknown as FiscalSnapshot;
    const payload = builder.authorization(order, doc, semProtocolo, {}, new Date("2026-12-09T12:00:00Z"));
    expect(payload.numeroProtocoloAutorizacao).toBe("31405302212628257000171000000000225926129392487672");
  });

  it("NF-e sem protocolo não envia: erro repetível, sem mandar o campo vazio", () => {
    const nfe = { kind: "SALES_ORDER", titles: [] } as unknown as OmieDocument;
    const semProtocolo = { ...fiscal, protocol: null } as unknown as FiscalSnapshot;
    let erro: unknown = null;
    try {
      builder.authorization(order, nfe, semProtocolo, {}, new Date("2026-12-09T12:00:00Z"));
    } catch (error) {
      erro = error;
    }
    expect(erro).toBeInstanceOf(IntegrationError);
    expect((erro as IntegrationError).code).toBe("PROTOCOLO_AUTORIZACAO_AUSENTE");
    expect((erro as IntegrationError).retryable).toBe(true);
  });

  it("NFS-e sem protocolo nem código de verificação não envia", () => {
    const semNada = { ...fiscal, protocol: null, verificationCode: null } as unknown as FiscalSnapshot;
    expect(() => builder.authorization(order, doc, semNada, {}, new Date("2026-12-09T12:00:00Z"))).toThrow(IntegrationError);
  });
});
