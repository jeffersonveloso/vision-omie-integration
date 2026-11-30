"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboOption } from "@/components/ui/combobox";
import { Label } from "@/components/ui/form-controls";
import { api } from "@/lib/api";
import type { DiscoverVisionStatusesResult } from "@/server/modules/integration/application/use-cases/discover-vision-statuses";

interface Known {
  description: string | null;
  orders: number;
  source: "seen" | "vision";
}

const DISCOVERY_DAYS = 30;

/**
 * Escolha das situações do Vision que a coleta busca. Vazio = a coleta não filtra e pede todas ao Vision.
 * As situações vêm de duas fontes: os pedidos já lidos e uma consulta ao Vision (últimos 30 dias).
 * Um código que não aparece na lista pode ser digitado; a tela confere no Vision quantos pedidos ele tem.
 */
export function VisionStatusPicker({ value, onChange, error }: { value: number[]; onChange: (codes: number[]) => void; error?: string | null }) {
  const seen = useQuery({ queryKey: ["vision-statuses"], queryFn: () => api.get<{ seen: Array<{ code: number; description: string | null; orders: number }> }>("/api/settings/vision-statuses") });
  const [discovered, setDiscovered] = useState<DiscoverVisionStatusesResult | null>(null);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Record<number, { description: string | null; orders: number }>>({});

  const discover = useMutation({
    mutationFn: (codes?: number[]) => api.post<DiscoverVisionStatusesResult>("/api/settings/vision-statuses", { days: DISCOVERY_DAYS, codes }),
    onError: (e) => setDiscoverError(e.message),
  });

  const known = useMemo(() => {
    const map = new Map<number, Known>();
    for (const s of seen.data?.seen ?? []) map.set(s.code, { description: s.description, orders: s.orders, source: "seen" });
    for (const s of discovered?.statuses ?? []) if (s.code !== null) map.set(s.code, { description: s.description ?? map.get(s.code)?.description ?? null, orders: s.orders, source: "vision" });
    for (const [code, c] of Object.entries(checked)) {
      const current = map.get(Number(code));
      map.set(Number(code), { description: c.description ?? current?.description ?? null, orders: c.orders, source: "vision" });
    }
    return map;
  }, [seen.data, discovered, checked]);

  const label = (code: number) => known.get(code)?.description ?? "Situação sem nome conhecido";
  const options: ComboOption[] = [...known.entries()]
    .filter(([code]) => !value.includes(code))
    .map(([code, k]) => ({
      value: String(code),
      label: k.description ?? `Situação ${code}`,
      description: `${k.orders} pedido(s) ${k.source === "vision" ? `nos últimos ${DISCOVERY_DAYS} dias no Vision` : "já lidos pela integração"}`,
    }));

  const add = async (raw: string) => {
    const code = Number(raw.trim());
    if (!Number.isInteger(code) || code < 0 || value.includes(code)) return;
    onChange([...value, code].sort((a, b) => a - b));
    // Código digitado: confere no Vision o nome e a quantidade, para a pessoa saber se acertou.
    if (!known.has(code)) {
      setDiscoverError(null);
      try {
        const r = await discover.mutateAsync([code]);
        const probe = r.probes.find((p) => p.code === code);
        if (probe) setChecked((c) => ({ ...c, [code]: { description: probe.description, orders: probe.orders } }));
        setDiscovered((d) => d ?? r);
      } catch {
        /* a mensagem de erro já aparece abaixo */
      }
    }
  };

  const checkedHere = (code: number) => checked[code];

  return (
    <div className="grid min-w-0 gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor="vision-status-add">Situações do Vision que a coleta busca</Label>
        <Button type="button" variant="outline" size="sm" disabled={discover.isPending} onClick={() => { setDiscoverError(null); discover.mutate(undefined, { onSuccess: setDiscovered }); }}>
          {discover.isPending ? <Loader2 className="animate-spin" /> : <Search />} Procurar situações no Vision
        </Button>
      </div>

      {value.length ? (
        <ul className="flex flex-wrap gap-2" aria-label="Situações escolhidas">
          {value.map((code) => (
            <li key={code} className="flex max-w-full items-center gap-1.5 rounded-control border border-border-strong bg-surface-sunken py-1 pr-1 pl-2.5 text-[13px]">
              <span className="min-w-0 truncate font-semibold" title={label(code)}>{label(code)}</span>
              <span className="shrink-0 font-mono text-[12px] text-muted-foreground">código {code}</span>
              {checkedHere(code) ? <span className="shrink-0 text-[12px] text-muted-foreground">· {checkedHere(code)!.orders} pedido(s) em {DISCOVERY_DAYS} dias</span> : null}
              <button type="button" onClick={() => onChange(value.filter((c) => c !== code))} className="rounded-[5px] p-1 text-muted-foreground hover:bg-border hover:text-foreground" aria-label={`Remover situação ${code}`}>
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-control bg-surface-sunken px-3 py-2 text-[13px] text-muted-foreground">
          Nenhuma situação escolhida: a coleta pede ao Vision todos os pedidos atualizados, sem filtro. Se os pedidos pendentes não chegam assim, escolha a situação deles abaixo.
        </p>
      )}

      <div className="max-w-md">
        <Combobox
          id="vision-status-add"
          value={null}
          onChange={(v) => void add(v)}
          options={options}
          loading={seen.isLoading || discover.isPending}
          allowCustom
          placeholder="Adicionar situação"
          searchPlaceholder="Buscar pelo nome ou digitar o código"
          emptyText="Nenhuma situação conhecida ainda. Use “Procurar situações no Vision” ou digite o código."
        />
      </div>

      {discovered ? (
        <p className="text-[13px] text-muted-foreground">
          Vision, {discovered.from} a {discovered.to}: {discovered.scanned} pedido(s) em {discovered.statuses.length} situação(ões){discovered.truncated ? " (varredura parcial; digite o código se a sua não apareceu)" : ""}.
        </p>
      ) : null}
      {discoverError ? <p className="text-[13px] text-error">Não foi possível consultar o Vision: {discoverError}</p> : null}
      {error ? <p className="text-[13px] text-error">{error}</p> : null}
      <p className="text-[13px] text-muted-foreground">Valem para a coleta automática e para “Trazer pedidos do Vision”. Pedidos fora dessas situações não entram na fila.</p>
    </div>
  );
}
