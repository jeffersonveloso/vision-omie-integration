import { describe, expect, it } from "vitest";
import { catalogFor, isValidTargetKey, TARGET_FIELD_CATALOG } from "./target-field-catalog";
import { DOCUMENT_TYPES } from "./types";

describe("catálogo de campos do Omie", () => {
  it("não repete chaves dentro de um documento", () => {
    for (const type of DOCUMENT_TYPES) {
      const keys = catalogFor(type).map((f) => f.key);
      expect(keys.filter((k, i) => keys.indexOf(k) !== i), type).toEqual([]);
    }
  });

  it("todas as chaves são caminhos válidos do documento", () => {
    for (const f of TARGET_FIELD_CATALOG) expect(isValidTargetKey(f.documentType, f.key), `${f.documentType} ${f.key}`).toBe(true);
  });

  it("impostos: OS e pedido de venda oferecem os campos no grupo Impostos, sem regra padrão", () => {
    const taxes = (type: "SERVICE_ORDER" | "SALES_ORDER") => catalogFor(type).filter((f) => f.group === "Impostos");
    const os = taxes("SERVICE_ORDER").map((f) => f.key);
    expect(os).toEqual(expect.arrayContaining(["ServicosPrestados[].impostos.nAliqISS", "ServicosPrestados[].cRetemISS", "ServicosPrestados[].impostos.nAliqPIS", "ServicosPrestados[].impostos.cRetemIRRF", "ServicosPrestados[].cTribServ"]));
    const pv = taxes("SALES_ORDER").map((f) => f.key);
    expect(pv).toEqual(expect.arrayContaining(["det[].produto.cfop", "det[].produto.ncm", "det[].imposto.icms.aliq_icms"]));
    // Nenhum imposto é enviado sem o usuário configurar: o Omie calcula pelo cenário de impostos.
    for (const f of [...taxes("SERVICE_ORDER"), ...taxes("SALES_ORDER")]) expect(f.defaultRule, f.key).toBeNull();
  });
});
