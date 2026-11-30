import type { Clock } from "@/server/shared/application/ports";
import { addDays, toIsoDate } from "@/server/shared/domain/dates";
import type { VisionGateway } from "../ports";

const PAGE_SIZE = 100;
/** Teto de páginas por varredura: o suficiente para listar as situações sem pesar no Vision. */
const MAX_PAGES = 10;

export interface VisionStatusFinding {
  code: number | null;
  description: string | null;
  orders: number;
}

export interface DiscoverVisionStatusesResult {
  from: string;
  to: string;
  /** Pedidos olhados na varredura sem filtro. */
  scanned: number;
  /** A varredura parou no teto de páginas: pode haver situações que não apareceram. */
  truncated: boolean;
  statuses: VisionStatusFinding[];
  /** Resultado da consulta de cada código pedido (quantos pedidos o Vision tem naquela situação no período). */
  probes: Array<VisionStatusFinding & { code: number }>;
}

/**
 * Descobre as situações (CodigoStatus) que o Vision usa de verdade, para a tela de configurações oferecer
 * uma lista em vez de pedir o código decorado. Não grava nada e não mexe na coleta.
 *  - varredura: pedidos atualizados no período, sem filtro, agrupados por situação;
 *  - códigos pedidos: uma consulta por código, para descobrir o nome da situação e quantos pedidos há nela.
 */
export class DiscoverVisionStatuses {
  constructor(private readonly deps: { vision: VisionGateway; clock: Clock; timeZone: string }) {}

  async execute(input: { days: number; codes?: number[] }): Promise<DiscoverVisionStatusesResult> {
    const { vision, clock, timeZone } = this.deps;
    const now = clock.now();
    const to = toIsoDate(now, timeZone);
    const from = toIsoDate(addDays(now, -input.days), timeZone);

    const found = new Map<number | null, VisionStatusFinding>();
    let scanned = 0;
    let truncated = false;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = await vision.listUpdatedOrders({ dataInicial: from, dataFinal: to, codigoStatus: null, pagina: page, linhas: PAGE_SIZE });
      for (const order of result.orders) {
        scanned++;
        const current = found.get(order.statusCode) ?? { code: order.statusCode, description: null, orders: 0 };
        current.orders++;
        current.description ??= order.statusDescription;
        found.set(order.statusCode, current);
      }
      const last = result.totalPages !== null ? page >= result.totalPages : result.orders.length < (result.pageSize ?? PAGE_SIZE);
      if (last || result.orders.length === 0) break;
      if (page === MAX_PAGES) truncated = true;
    }

    const probes: DiscoverVisionStatusesResult["probes"] = [];
    for (const code of [...new Set(input.codes ?? [])].slice(0, 10)) {
      const result = await vision.listUpdatedOrders({ dataInicial: from, dataFinal: to, codigoStatus: code, pagina: 1, linhas: PAGE_SIZE });
      probes.push({ code, description: result.orders.find((o) => o.statusDescription)?.statusDescription ?? null, orders: result.totalRecords ?? result.orders.length });
    }

    const statuses = [...found.values()].sort((a, b) => b.orders - a.orders);
    return { from, to, scanned, truncated, statuses, probes };
  }
}
