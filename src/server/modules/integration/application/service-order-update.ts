import type { ServiceOrderDetails } from "./ports";

export type ServiceOrderUpdatePlan = { action: "UPDATE"; payload: Record<string, unknown> } | { action: "SKIP"; reason: "INVOICED" | "CANCELED" };

/**
 * Monta a alteração de uma OS já enviada a partir do payload atual do Vision.
 * Os itens recebem o nIdItem da OS no Omie (pelo nSeqItem), para o Omie atualizar o item
 * existente em vez de incluir outro. OS faturada ou cancelada não é alterada.
 */
export function planServiceOrderUpdate(body: Record<string, unknown>, omieId: number, details: ServiceOrderDetails): ServiceOrderUpdatePlan {
  if (details.canceled) return { action: "SKIP", reason: "CANCELED" };
  if (details.invoiced) return { action: "SKIP", reason: "INVOICED" };
  const idByOrder = new Map(details.items.filter((item) => item.idItem !== null).map((item) => [item.seq, item.idItem as number]));
  const lines = (body.ServicosPrestados as Array<Record<string, unknown>> | undefined) ?? [];
  return {
    action: "UPDATE",
    payload: {
      ...body,
      Cabecalho: { ...(body.Cabecalho as Record<string, unknown>), nCodOS: omieId },
      ServicosPrestados: lines.map((line) => {
        const idItem = idByOrder.get(Number(line.nSeqItem));
        return idItem ? { ...line, nIdItem: idItem } : line;
      }),
    },
  };
}
