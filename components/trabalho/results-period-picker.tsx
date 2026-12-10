"use client";

import { AlertTriangle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NO_RESULTS_IN_PERIOD, parseResultsPeriodValue, partialNote, resultsPeriodValue, type ResultsPeriod, type ResultsRange } from "@/lib/clt/results-period";
import { monthLabel, shiftMonth } from "@/lib/clt/history";

/**
 * "Período dos resultados" (CLT e MKT): Este mês, Mês anterior, Campanha
 * completa, Período personalizado e — quando há dados — os demais meses.
 * Só muda QUAIS resultados aparecem; as datas da campanha nunca mudam.
 */
export function ResultsPeriodPicker({ id, value, onChange, custom, onCustom, currentMonth, months = [], label = "Período dos resultados", compact = false }: {
  id: string;
  value: ResultsPeriod;
  onChange: (p: ResultsPeriod) => void;
  custom: { from: string; to: string };
  onCustom: (c: { from: string; to: string }) => void;
  /** yyyy-MM (São Paulo) — "Este mês". */
  currentMonth: string;
  /** Meses com resultados (yyyy-MM), oferecidos além de este mês e do anterior. */
  months?: string[];
  label?: string;
  compact?: boolean;
}) {
  const fixed = new Set([currentMonth, shiftMonth(currentMonth, -1)]);
  const extra = [...new Set(months)].filter((m) => /^\d{4}-\d{2}$/.test(m) && !fixed.has(m)).sort().reverse();
  const select = (
    <select id={id} className="h-10 w-full min-w-0 rounded-md border bg-background px-2 text-sm" value={resultsPeriodValue(value)} onChange={(e) => onChange(parseResultsPeriodValue(e.target.value, custom))}>
      <option value="this_month">Este mês</option>
      <option value="last_month">Mês anterior</option>
      <option value="all">Campanha completa (acumulado)</option>
      <option value="custom">Período personalizado</option>
      {extra.length > 0 && <optgroup label="Outros meses com resultados">{extra.map((m) => <option key={m} value={`m:${m}`}>{monthLabel(m)}</option>)}</optgroup>}
    </select>
  );
  const dates = value.kind === "custom" && (
    <div className="grid grid-cols-2 gap-2">
      <div className="min-w-0 space-y-1"><Label htmlFor={`${id}-from`} className="text-xs">Data inicial</Label><Input id={`${id}-from`} type="date" value={custom.from} max={custom.to || undefined} onChange={(e) => { const c = { ...custom, from: e.target.value }; onCustom(c); onChange({ kind: "custom", ...c }); }} /></div>
      <div className="min-w-0 space-y-1"><Label htmlFor={`${id}-to`} className="text-xs">Data final</Label><Input id={`${id}-to`} type="date" value={custom.to} min={custom.from || undefined} onChange={(e) => { const c = { ...custom, to: e.target.value }; onCustom(c); onChange({ kind: "custom", ...c }); }} /></div>
    </div>
  );
  if (compact) return <div className="flex flex-col gap-2 text-sm sm:flex-row sm:flex-wrap sm:items-end"><div className="min-w-0 space-y-1 sm:w-72"><Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>{select}</div>{dates && <div className="sm:w-80">{dates}</div>}</div>;
  return <div className="min-w-0 space-y-1"><Label htmlFor={id}>{label}</Label>{select}{dates && <div className="pt-1">{dates}</div>}</div>;
}

/** Selo discreto do período dos resultados (cards e telas de campanha/conjunto/anúncio). */
export function ResultsPeriodBadge({ caption }: { caption: string }) {
  return <span className="inline-flex max-w-full items-center rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground"><span className="truncate">{caption}</span></span>;
}

/**
 * Avisos do período: sem resultados, registros que cruzam a borda (não
 * entram) e períodos importados sobrepostos no mesmo anúncio (sem dupla contagem).
 */
export function ResultsPeriodNotes({ range, rows, partial, superseded = 0, conflicts = 0 }: { range: ResultsRange; rows: number; partial: number; superseded?: number; conflicts?: number }) {
  if (range.error) return <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">{range.error}</p>;
  const pn = partialNote(partial);
  return <>
    {!rows && <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{NO_RESULTS_IN_PERIOD}.</p>}
    {pn && <p className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-muted-foreground"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />{pn}</p>}
    {superseded > 0 && <p className="text-[11px] text-muted-foreground">{superseded} período(s) importado(s) estão contidos em outro período maior do mesmo anúncio também incluído aqui — vale o maior, sem somar em dobro.</p>}
    {conflicts > 0 && <p className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-muted-foreground"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />Há períodos importados que se sobrepõem parcialmente no mesmo anúncio. Para não contar em dobro, vale o período maior quando os dois estão no filtro. Corrija reimportando os resultados por mês (sem sobreposição).</p>}
  </>;
}
