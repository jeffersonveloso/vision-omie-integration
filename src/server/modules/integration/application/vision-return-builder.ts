import { parseFlexibleDate } from "@/server/shared/domain/dates";
import type { IntegrationSettings } from "@/server/modules/settings/domain/integration-settings";
import { IntegrationError } from "../domain/integration-error";
import type { IntegrationOrder } from "../domain/integration-order";
import type { FinancialPayment, FinancialTitle, FiscalSnapshot, OmieDocument } from "../domain/omie-document";
import type {
  VisionAuthorizationPayload,
  VisionCancellationPayload,
  VisionPaymentCancellationPayload,
  VisionPaymentPayload,
  VisionRejectionPayload,
} from "./ports";

type Conventions = IntegrationSettings["visionReturn"];

function kindConventions(doc: OmieDocument, c: Conventions) {
  const product = doc.kind === "SALES_ORDER";
  return {
    tipo: product ? c.tipoProduto : c.tipoServico,
    tipoNotaFiscal: product ? c.tipoNotaFiscalProduto : c.tipoNotaFiscalServico,
    especie: product ? c.especieProduto : c.especieServico,
    modelo: product ? c.modeloProduto : c.modeloServico,
  };
}

function isoOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = parseFlexibleDate(value);
  return parsed ? parsed.toISOString() : null;
}

/** Monta os payloads da ControllerAPI do Vision (retornos fiscais e financeiros). */
export class VisionReturnBuilder {
  constructor(private readonly conventions: Conventions) {}

  authorization(
    order: IntegrationOrder,
    doc: OmieDocument,
    fiscal: FiscalSnapshot,
    attachments: { pdfBase64?: string; xmlBase64?: string; boletoBase64ByTitle?: ReadonlyMap<number, string> },
    now: Date,
  ): VisionAuthorizationPayload {
    // O Vision exige o protocolo. Na NFS-e, o cProtocolo do Omie é só o protocolo do lote enviado à prefeitura
    // e pode vir vazio com a nota autorizada: nesse caso usa o código de verificação da NFS-e.
    // Na NF-e o protocolo vem sempre com a autorização; sem ele não envia, e a próxima tentativa busca de novo.
    const protocolo = fiscal.protocol || (doc.kind === "SERVICE_ORDER" ? fiscal.verificationCode : null);
    if (!protocolo) {
      throw new IntegrationError({
        category: "OMIE_BUSINESS",
        code: "PROTOCOLO_AUTORIZACAO_AUSENTE",
        message: `O Omie ainda não informou o protocolo de autorização da nota ${fiscal.invoiceNumber ?? ""}.`,
        hint: "O Vision exige o protocolo (numeroProtocoloAutorizacao). A integração tenta de novo; se persistir, confira a situação da nota no Omie.",
        retryable: true,
        step: "RETURN_FISCAL",
      });
    }
    // O Vision exige a série. O Omie nem sempre informa (a NFS-e costuma vir sem série): nesse caso usa a
    // convenção configurada em Configurações › Retorno. Sem série nenhuma, não envia.
    const serie = fiscal.series || (doc.kind === "SERVICE_ORDER" ? this.conventions.serieNotaFiscalServico : "") || "";
    if (!serie) {
      throw new IntegrationError({
        category: "VALIDATION",
        code: "SERIE_NOTA_AUSENTE",
        message: `A série da nota ${fiscal.invoiceNumber ?? ""} não foi informada. O Omie não devolveu a série e a convenção está vazia.`,
        hint: "Informe a série da NFS-e em Configurações › Retorno (Série da NFS-e). A integração tenta de novo depois disso, ou use Reenviar agora.",
        retryable: true,
        step: "RETURN_FISCAL",
      });
    }
    const k = kindConventions(doc, this.conventions);
    const payload = order.visionPayload ?? {};
    return {
      codigoPedido: order.visionOrderCode,
      numeroProtocoloAutorizacao: protocolo,
      numeroNotaFiscal: fiscal.invoiceNumber ?? "",
      numeroRPS: fiscal.rpsNumber ?? "",
      especieNotaFiscal: k.especie,
      modeloNotaFiscal: k.modelo,
      serieNotaFiscal: serie,
      chaveAcesso: fiscal.accessKey ?? fiscal.verificationCode ?? "",
      tipo: k.tipo,
      dataAutorizacao: isoOrNull(fiscal.authorizedAt) ?? now.toISOString(),
      ...(attachments.pdfBase64 ? { pdfNotaBase64: attachments.pdfBase64 } : {}),
      ...(attachments.xmlBase64 ? { xmlNotaBase64: attachments.xmlBase64 } : {}),
      parcelas: doc.titles.map((t) => this.parcel(order, t, Number(payload.codigoCarteira ?? 0) || 0, attachments.boletoBase64ByTitle?.get(t.omieTitleId))),
      codigoIntegracao: this.conventions.codigoIntegracao,
      tipoNotaFiscal: k.tipoNotaFiscal,
    };
  }

  rejection(order: IntegrationOrder, doc: OmieDocument): VisionRejectionPayload {
    const k = kindConventions(doc, this.conventions);
    return {
      codigoPedido: order.visionOrderCode,
      codigoMotivoRejeicao: doc.fiscal?.rejectionCode ?? "",
      descricaoMotivoRejeicao: doc.fiscal?.rejectionMessage ?? "Nota rejeitada no Omie",
      codigoIntegracao: this.conventions.codigoIntegracao,
      tipo: k.tipo,
      tipoNotaFiscal: k.tipoNotaFiscal,
    };
  }

  cancellation(order: IntegrationOrder, doc: OmieDocument, attachments: { pdfBase64?: string; xmlBase64?: string }): VisionCancellationPayload {
    const k = kindConventions(doc, this.conventions);
    const f = doc.fiscal;
    return {
      codigoPedido: order.visionOrderCode,
      justificativaCancelamento: "Documento cancelado no Omie",
      protocoloCancelamento: "",
      ...(attachments.pdfBase64 ? { pdfNotaBase64: attachments.pdfBase64 } : {}),
      ...(attachments.xmlBase64 ? { xmlCancelamentoBase64: attachments.xmlBase64 } : {}),
      codigoIntegracao: this.conventions.codigoIntegracao,
      tipo: k.tipo,
      tipoNotaFiscal: k.tipoNotaFiscal,
      dataAutorizacao: isoOrNull(f?.authorizedAt),
      chaveAcesso: f?.accessKey ?? f?.verificationCode ?? "",
      numeroNotaFiscal: f?.invoiceNumber ?? "",
      numeroProtocoloAutorizacao: f?.protocol ?? "",
      serieNotaFiscal: f?.series ?? "",
      numeroRPS: f?.rpsNumber ?? "",
      especieNotaFiscal: k.especie,
      modeloNotaFiscal: k.modelo,
    };
  }

  payment(order: IntegrationOrder, title: FinancialTitle, payment: FinancialPayment, visionBankAccount: number): VisionPaymentPayload {
    return {
      codigoPedido: order.visionOrderCode,
      codigoParcela: title.visionParcelCode ?? 0,
      dataPagamento: isoOrNull(payment.paidAt) ?? new Date().toISOString(),
      valorPagamento: payment.amount,
      valorJuros: payment.interest + payment.fine,
      valorDesconto: payment.discount,
      codigoContaCorrente: visionBankAccount,
      codigoIntegracao: this.conventions.codigoIntegracao,
    };
  }

  paymentCancellation(order: IntegrationOrder, payment: FinancialPayment): VisionPaymentCancellationPayload {
    return {
      codigoPedido: order.visionOrderCode,
      codigoBaixa: payment.visionBaixaCode ?? payment.omieBaixaId,
      codigoIntegracao: this.conventions.codigoIntegracao,
    };
  }

  private parcel(order: IntegrationOrder, t: FinancialTitle, codigoCarteira: number, boletoBase64?: string) {
    return {
      codigoLancamento: t.omieTitleId,
      dataCadastroLancamento: null,
      codigoParcela: t.visionParcelCode ?? 0,
      codigoEmpresa: order.visionCompanyCode ?? 0,
      numeroParcela: t.parcelNumber ?? 0,
      origemParcela: this.conventions.origemParcela,
      valorSaldo: t.openAmount ?? t.amount,
      valorParcela: t.amount,
      numeroDocumento: t.titleNumber ?? "",
      codigoCarteira,
      // Só vai o boleto de verdade, emitido no Omie. Sem boleto, o campo não é enviado.
      ...(boletoBase64 ? { pdfBoletoBase64: boletoBase64 } : {}),
    };
  }
}

