import { setPath } from "@/server/modules/mappings/domain/object-path";
import type { ServiceOrderDetails } from "./ports";

type Obj = Record<string, unknown>;

export type ServiceOrderUpdatePlan = { action: "UPDATE"; payload: Obj } | { action: "SKIP"; reason: "INVOICED" | "CANCELED" };

/** Observações da OS: tag não enviada mantém o texto antigo no Omie, então o vazio precisa ir explícito. */
const OBSERVATION_FIELDS = ["InformacoesAdicionais.cDadosAdicNF", "Observacoes.cObsOS"];

/**
 * Monta o AlterarOS de uma OS já enviada a partir do payload atual do Vision.
 *
 * Itens (cAcaoItem): "A" altera o item existente (com nIdItem), "I" inclui o que é novo no Vision
 * (sem nIdItem) e "E" exclui o que saiu do pedido. O par é feito pelo serviço, não pela posição:
 * se o 1º de dois itens sai do pedido, o 2º continua sendo o mesmo item no Omie.
 *
 * Etapa e data de previsão ficam como estão no Omie: a OS pode ter avançado no funil, e os
 * valores do mapeamento (padrão "10" e hoje) valem para a inclusão.
 *
 * `emptyFields`: campos com regra que vieram vazios do Vision. As observações entre eles vão como ""
 * para limpar o texto no Omie; observação sem regra não é tocada (pode ter sido escrita no Omie).
 */
export function planServiceOrderUpdate(body: Obj, omieId: number, details: ServiceOrderDetails, emptyFields: string[] = []): ServiceOrderUpdatePlan {
  if (details.canceled) return { action: "SKIP", reason: "CANCELED" };
  if (details.invoiced) return { action: "SKIP", reason: "INVOICED" };

  const { Departamentos: departments, ...rest } = body;
  // A OS é identificada só pelo nCodOS: com nCodOS e cCodIntOS juntos a Omie recusa a alteração
  // ("Informe a Tag [nCodOS] ou [cCodIntOS] na alteração!").
  const { cCodIntOS: _integrationCode, ...mappedHeader } = body.Cabecalho as Obj;
  const header: Obj = { ...mappedHeader, nCodOS: omieId };
  if (details.stage) header.cEtapa = details.stage;
  if (details.forecastDate) header.dDtPrevisao = details.forecastDate;

  const payload: Obj = {
    ...structuredClone(rest),
    Cabecalho: header,
    // Lista vazia não é enviada: poderia apagar um rateio feito no Omie.
    ...(Array.isArray(departments) && departments.length > 0 ? { Departamentos: departments } : {}),
    ServicosPrestados: planItems((body.ServicosPrestados as Obj[] | undefined) ?? [], details.items),
  };
  for (const field of OBSERVATION_FIELDS) if (emptyFields.includes(field)) setPath(payload, field, "");
  return { action: "UPDATE", payload };
}

function planItems(lines: Obj[], current: ServiceOrderDetails["items"]): Obj[] {
  const remaining = [...current];
  let lastSeq = Math.max(0, ...current.map((item) => item.seq));
  const planned = lines.map((line) => {
    const index = remaining.findIndex((item) => item.serviceId === Number(line.nCodServico));
    if (index < 0) return { ...line, nSeqItem: ++lastSeq, cAcaoItem: "I" };
    const [item] = remaining.splice(index, 1);
    return { ...line, nSeqItem: item.seq, nIdItem: item.idItem, cAcaoItem: "A" };
  });
  return [...planned, ...remaining.map((item) => ({ nSeqItem: item.seq, nIdItem: item.idItem, cAcaoItem: "E" }))];
}
