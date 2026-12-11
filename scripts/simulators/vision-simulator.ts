import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildVisionOrders } from "./fixtures";
import { readJsonBody, send } from "./http-utils";

export interface VisionSimulator {
  url: string;
  server: Server;
  orders: Array<Record<string, unknown>>;
  /** Tudo que a integração devolveu ao Vision (autorizações, rejeições, baixas...). */
  returns: Array<{ endpoint: string; body: Record<string, unknown>; at: string }>;
  close(): Promise<void>;
}

const BASE = "/ControllerAPI";

/** Siglas que o Vision devolve inteiras em maiúsculas (CPFCNPJ, CEP, UF...). */
const UPPER_KEYS: Record<string, string> = { cpfcnpj: "CPFCNPJ", cep: "CEP", uf: "UF", ie: "IE", im: "IM", rg: "RG" };

/** O Vision responde em PascalCase: `{ Codigo, Cliente: { CPFCNPJ }, Servicos: [...] }`. */
export function toVisionWire(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toVisionWire);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [UPPER_KEYS[k] ?? k.charAt(0).toUpperCase() + k.slice(1), toVisionWire(v)]));
  }
  return value;
}

/** JWT com as mesmas claims do Vision (unique_name, role, nbf, exp, iat; validade de 120 min). Assinatura fictícia. */
function simulatedJwt(usuario: string): string {
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const iat = Math.floor(Date.now() / 1000);
  const nonce = Math.random().toString(36).slice(2);
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ unique_name: usuario, role: "Usuario", nbf: iat, exp: iat + 7200, iat })}.sim-${nonce}`;
}

/**
 * Simulador da ControllerAPI do Vision: login com Bearer token, consulta incremental
 * paginada, pedido completo e os 5 endpoints de retorno.
 */
export async function startVisionSimulator(port = 0, credentials = { usuario: "OMIE", senha: "simulador" }): Promise<VisionSimulator> {
  const orders: Array<Record<string, unknown>> = buildVisionOrders();
  const returns: VisionSimulator["returns"] = [];
  const tokens = new Set<string>();
  let baixaSeq = 70_000;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length) : url.pathname;

    if (req.method === "POST" && path === "/api/login") {
      const body = (await readJsonBody(req)) as Record<string, string> | null;
      if (body?.usuario !== credentials.usuario || body?.senha !== credentials.senha) return send(res, 401, { Message: "Usuário ou senha inválidos." });
      // Mesmo formato da ControllerAPI real: o corpo é o JWT como string JSON ("eyJ...").
      const token = simulatedJwt(body.usuario);
      tokens.add(token);
      return send(res, 200, token);
    }

    const auth = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!auth || !tokens.has(auth)) return send(res, 401, { Message: "Authorization has been denied for this request." });

    if (req.method === "GET" && path === "/api/pedido/busca/atualizados") {
      const from = url.searchParams.get("dataInicial");
      const to = url.searchParams.get("dataFinal");
      if (!from || !to) return send(res, 400, { Message: "dataInicial e dataFinal são obrigatórios." });
      const status = url.searchParams.get("codigoStatus");
      const page = Number(url.searchParams.get("pagina") ?? 1);
      const lines = Number(url.searchParams.get("linhas") ?? 50);
      const filtered = orders
        // Igual ao Vision real: a data final não entra (o cliente pede o dia seguinte).
        .filter((o) => String(o.dataAtualizacao).slice(0, 10) >= from && String(o.dataAtualizacao).slice(0, 10) < to)
        .filter((o) => !status || String(o.codigoStatus) === status)
        .sort((a, b) => String(a.dataAtualizacao).localeCompare(String(b.dataAtualizacao)) || Number(a.codigo) - Number(b.codigo));
      // Envelope real: { Pagina, Linhas, TotalRegistros, TotalPaginas, Pedidos: [...] }
      const pageItems = filtered.slice((page - 1) * lines, page * lines).map((o) => ({
        CodigoPedido: o.codigo,
        CodigoEmpresa: o.codigoEmpresa,
        DataCadastro: o.dataCadastro,
        DataAtualizacao: o.dataAtualizacao,
        CodigoStatus: o.codigoStatus,
        DescricaoStatus: o.descricaoStatus,
      }));
      return send(res, 200, { Pagina: page, Linhas: lines, TotalRegistros: filtered.length, TotalPaginas: Math.ceil(filtered.length / lines), Pedidos: pageItems });
    }

    const detail = /^\/api\/pedido\/busca\/(\d+)$/.exec(path);
    if (req.method === "GET" && detail) {
      const found = orders.find((o) => String(o.codigo) === detail[1]);
      return found ? send(res, 200, toVisionWire(found)) : send(res, 404, { Message: `Pedido ${detail[1]} não encontrado.` });
    }

    const returnEndpoints = ["/api/pedido/nota/autorizacao", "/api/pedido/nota/rejeicao", "/api/pedido/nota/cancelamento", "/api/pedido/parcela/baixa", "/api/pedido/parcela/baixa/cancelar"];
    if (req.method === "POST" && returnEndpoints.includes(path)) {
      const body = ((await readJsonBody(req)) ?? {}) as Record<string, unknown>;
      if (!body.codigoPedido) return send(res, 400, { Message: "codigoPedido é obrigatório." });
      returns.push({ endpoint: path, body, at: new Date().toISOString() });
      if (path === "/api/pedido/parcela/baixa") return send(res, 200, { sucesso: true, codigoBaixa: ++baixaSeq });
      return send(res, 200, { sucesso: true });
    }

    return send(res, 404, { Message: `Rota não simulada: ${req.method} ${path}` });
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const { port: actual } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${actual}${BASE}`,
    server,
    orders,
    returns,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
