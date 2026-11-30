import { z } from "zod";
import { handler, json, readJson } from "@/server/infrastructure/http/route-handler";

const schema = z.object({
  days: z.coerce.number().int().min(1).max(92).default(30),
  codes: z.array(z.coerce.number().int().min(0)).max(10).optional(),
});

/** Situações do Vision já vistas nos pedidos lidos (sem chamar o Vision). */
export const GET = handler(async (_req, c) => json({ seen: await c.queries.visionStatusesSeen() }));

/**
 * Pergunta ao Vision quais situações existem nos pedidos atualizados dos últimos dias e, se pedido,
 * quantos pedidos há em cada código informado. Só consulta: não grava nem mexe na coleta.
 */
export const POST = handler(async (request, c) => json(await c.useCases.discoverStatuses.execute(await readJson(request, schema))));
