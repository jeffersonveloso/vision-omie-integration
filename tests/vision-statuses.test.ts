/**
 * Situações do Vision: lista das já vistas, varredura no Vision e conferência de um código digitado.
 */
process.env.AUTH_MODE = "proxy";

import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startOmieSimulator, type OmieSimulator } from "../scripts/simulators/omie-simulator";
import { startVisionSimulator, type VisionSimulator } from "../scripts/simulators/vision-simulator";
import * as statusRoute from "@/app/api/settings/vision-statuses/route";
import { type AppContainer, buildContainer } from "@/server/container";
import { OmieGatewayFactoryImpl } from "@/server/infrastructure/omie/omie-gateway";
import { OmieRateLimiter } from "@/server/infrastructure/omie/omie-rate-limiter";
import { VisionApiClient } from "@/server/infrastructure/vision/vision-api-client";
import { createTestDatabase } from "./support/test-database";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type Handler = (r: NextRequest, c: unknown) => Promise<Response>;

describe("situações do Vision", () => {
  let vision: VisionSimulator;
  let omie: OmieSimulator;
  let app: AppContainer;
  let database: Awaited<ReturnType<typeof createTestDatabase>>;

  const call = async (method: "GET" | "POST", body?: unknown) => {
    const request = new NextRequest("http://localhost/api/settings/vision-statuses", { method, headers: { "content-type": "application/json", "x-forwarded-email": "ana@ecolife.com.br" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const response = await (statusRoute as unknown as Record<string, Handler>)[method](request, { params: Promise.resolve({}) });
    return { status: response.status, body: (await response.json()) as Json };
  };

  beforeAll(async () => {
    vision = await startVisionSimulator(0);
    omie = await startOmieSimulator(0);
    // Dois pedidos pendentes (situação 1), o resto concluído (situação 2).
    for (const o of vision.orders.slice(0, 2)) Object.assign(o, { codigoStatus: 1, descricaoStatus: "PENDENTE" });
    app = await buildContainer({
      databaseUrl: (database = await createTestDatabase()).url,
      vision: new VisionApiClient({ baseUrl: vision.url, username: "OMIE", password: "simulador", timeoutMs: 5000, timeZone: "America/Sao_Paulo" }),
      omie: new OmieGatewayFactoryImpl({ baseUrl: omie.url, timeoutMs: 5000, maxInlineRetries: 0, readCacheTtlMs: 0 }, new OmieRateLimiter({ readConcurrency: 2, minIntervalMs: 0 })),
    });
    (globalThis as unknown as { __visionOmieContainer?: Promise<AppContainer> }).__visionOmieContainer = Promise.resolve(app);
  });

  afterAll(async () => {
    await vision?.close();
    await omie?.close();
    await app?.database.close();
    await database?.drop();
  });

  it("sem pedidos lidos ainda a lista de situações já vistas vem vazia", async () => {
    expect((await call("GET")).body).toEqual({ seen: [] });
  });

  it("a varredura no Vision lista as situações com a quantidade de pedidos e confere o código digitado", async () => {
    const r = await call("POST", { days: 30, codes: [1, 77] });
    expect(r.status).toBe(200);
    expect(r.body.scanned).toBe(vision.orders.length);
    expect(r.body.truncated).toBe(false);
    expect(r.body.statuses).toEqual([
      { code: 2, description: "CONCLUÍDO / FATURADO", orders: vision.orders.length - 2 },
      { code: 1, description: "PENDENTE", orders: 2 },
    ]);
    expect(r.body.probes).toEqual([
      { code: 1, description: "PENDENTE", orders: 2 },
      { code: 77, description: null, orders: 0 },
    ]);
  });

  it("depois da coleta as situações aparecem na lista de já vistas", async () => {
    await app.useCases.collect.execute({ runId: null });
    const { seen } = (await call("GET")).body;
    expect(seen).toEqual([
      { code: 1, description: "PENDENTE", orders: 2 },
      { code: 2, description: "CONCLUÍDO / FATURADO", orders: vision.orders.length - 2 },
    ]);
  });

  it("a coleta com a situação escolhida traz só os pendentes", async () => {
    const current = await app.settings.get();
    await app.settings.update({ ...current, sync: { ...current.sync, eligibleStatusCodes: [1] } });
    const result = await app.useCases.collect.execute({ runId: null, from: "2000-01-01", updateCheckpoint: false });
    expect(result.fetched).toBe(2);
    await app.settings.update({ ...current, sync: { ...current.sync, eligibleStatusCodes: [] } });
  });

  it("valida o período", async () => {
    expect((await call("POST", { days: 500 })).status).toBe(422);
  });
});
