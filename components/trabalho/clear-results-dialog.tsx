"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Eraser, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { clearResultsAction, previewClearResultsAction } from "@/lib/supabase/clt-campaign-history-actions";
import { clearScopeBounds, type ClearMode, type ClearPreview, type ClearScope } from "@/lib/clt/clear-results";
import { formatMoneyPrecise } from "@/lib/format";

const br = (d: string) => d.split("-").reverse().join("/");
const money = (n: number | null) => (n === null ? "—" : formatMoneyPrecise(n));

/**
 * "Limpar resultados" de uma campanha, conjunto ou anúncio (CLT e MKT).
 * 1) escolher o que limpar → 2) prévia dos registros afetados (nada muda) →
 * 3) confirmar. Só os resultados listados são excluídos.
 */
export function ClearResultsButton({ campaignId, adSetId, creativeId, targetLabel, adNames = {}, defaultMonth }: {
  campaignId: string;
  adSetId?: string | null;
  creativeId?: string | null;
  /** Ex.: "campanha X", "conjunto Y". */
  targetLabel: string;
  adNames?: Record<string, string>;
  defaultMonth: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<ClearMode>("all");
  const [month, setMonth] = useState(defaultMonth);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [preview, setPreview] = useState<ClearPreview | null>(null);
  const [ack, setAck] = useState(false);
  const [withTotals, setWithTotals] = useState(false);
  const [error, setError] = useState("");
  const [busy, start] = useTransition();

  const scope: ClearScope = { campaignId, adSetId: adSetId ?? null, creativeId: creativeId ?? null, mode, month, from, to };
  const reset = () => { setPreview(null); setAck(false); setWithTotals(false); setError(""); };
  const bounds = clearScopeBounds(scope);

  function loadPreview() {
    if (bounds === undefined) { setError(mode === "month" ? "Escolha o mês." : "Escolha a data inicial e a final (a final não pode ser antes da inicial)."); return; }
    setError("");
    start(async () => {
      const r = await previewClearResultsAction(scope);
      if (r.error || !r.preview) { setPreview(null); setError(r.error ?? "Falha ao preparar a prévia."); return; }
      setPreview(r.preview); setAck(false); setWithTotals(false);
    });
  }

  function confirm() {
    if (!preview) return;
    start(async () => {
      const r = await clearResultsAction(scope, preview.ids, withTotals);
      if (r.error) { setError(r.error); toast.error(r.error); return; }
      toast.success(r.success ?? "Resultados limpos.");
      setOpen(false); reset(); router.refresh();
    });
  }

  const nothing = preview && !preview.ids.length && !preview.campaignTotals;
  const scopeText = mode === "all" ? "todos os resultados" : mode === "month" ? `os resultados de ${month ? br(month + "-01").slice(3) : "…"}` : `os resultados de ${from ? br(from) : "…"} a ${to ? br(to) : "…"}`;

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => { reset(); setOpen(true); }}><Eraser className="h-4 w-4" />Limpar resultados</Button>
      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Limpar resultados</DialogTitle>
            <DialogDescription>Exclui só os resultados de {targetLabel}. Campanhas, conjuntos, anúncios, públicos, configurações, histórico de alterações e versões são preservados.</DialogDescription>
          </DialogHeader>

          <fieldset className="space-y-2" disabled={busy}>
            <legend className="text-sm font-medium">O que limpar</legend>
            <div className="grid gap-2 sm:grid-cols-3" role="radiogroup">
              {([["all", "Todos os resultados"], ["month", "Um mês"], ["range", "Período personalizado"]] as const).map(([v, l]) => (
                <Button key={v} type="button" role="radio" aria-checked={mode === v} variant={mode === v ? "default" : "outline"} className="h-11" onClick={() => { setMode(v); reset(); }}>{l}</Button>
              ))}
            </div>
            {mode === "month" && <div className="space-y-1"><Label htmlFor="clear-month">Mês</Label><Input id="clear-month" type="month" className="h-11" value={month} onChange={(e) => { setMonth(e.target.value); reset(); }} /></div>}
            {mode === "range" && <div className="grid grid-cols-2 gap-2"><div className="space-y-1"><Label htmlFor="clear-from">De</Label><Input id="clear-from" type="date" className="h-11" value={from} onChange={(e) => { setFrom(e.target.value); reset(); }} /></div><div className="space-y-1"><Label htmlFor="clear-to">Até</Label><Input id="clear-to" type="date" className="h-11" value={to} onChange={(e) => { setTo(e.target.value); reset(); }} /></div></div>}
            {mode !== "all" && <p className="text-xs text-muted-foreground">Só entram registros inteiramente dentro do período. Registros que atravessam a borda aparecem na prévia e não são excluídos (nada é cortado nem rateado).</p>}
          </fieldset>

          {!preview && <Button type="button" className="h-11 w-full sm:w-auto" disabled={busy} onClick={loadPreview}>{busy ? "Preparando…" : "Ver prévia dos registros"}</Button>}
          {error && <p className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{error}</p>}

          {preview && (
            <section className="space-y-3" aria-label="Prévia da limpeza">
              <div className="grid grid-cols-3 gap-2 text-sm">
                <div className="rounded-lg border p-2"><p className="text-xs text-muted-foreground">Registros</p><p className="font-semibold">{preview.totals.records}</p></div>
                <div className="rounded-lg border p-2"><p className="text-xs text-muted-foreground">Investimento</p><p className="font-semibold">{money(preview.totals.spend)}</p></div>
                <div className="rounded-lg border p-2"><p className="text-xs text-muted-foreground">Conversas</p><p className="font-semibold">{preview.totals.conversations.toLocaleString("pt-BR")}</p></div>
              </div>
              {nothing && <p className="rounded-md border p-3 text-sm text-muted-foreground">Nenhum resultado encontrado para {scopeText}. Nada será excluído.</p>}
              {preview.metrics.length > 0 && <List title={`Resultados por período (${preview.metrics.length})`} items={preview.metrics.map((m) => ({ id: m.id, text: `${br(m.period_start)} a ${br(m.period_end)}${m.creative_id && adNames[m.creative_id] ? ` · ${adNames[m.creative_id]}` : ""}`, tag: m.source === "manual_update" ? "atualização (diferença)" : "importado", value: `${money(m.spend)} · ${m.conversations ?? "—"} conversas` }))} />}
              {preview.levelResults.length > 0 && <List title={`Lançamentos diários por conjunto/anúncio (${preview.levelResults.length})`} items={preview.levelResults.map((m) => ({ id: m.id, text: br(m.entry_date) + (m.creative_id && adNames[m.creative_id] ? ` · ${adNames[m.creative_id]}` : ""), value: `${money(m.spend)} · ${m.conversations ?? 0} conversas` }))} />}
              {preview.campaignEntries.length > 0 && <List title={`Lançamentos da campanha (${preview.campaignEntries.length})`} items={preview.campaignEntries.map((m) => ({ id: m.id, text: br(m.entry_date), value: `${money(m.spend)} · ${m.conversations ?? 0} conversas` }))} />}
              {preview.reconciliations.length > 0 && <List title={`Totais informados para reconciliação (${preview.reconciliations.length})`} items={preview.reconciliations.map((m) => ({ id: m.id, text: `${br(m.period_start)} a ${br(m.period_end)}`, value: `${money(m.reported_spend)} · ${m.reported_conversations ?? "—"} conversas` }))} />}
              {preview.updates > 0 && <p className="text-xs text-muted-foreground">{preview.updates} registro(s) do histórico de “Atualizar resultados” ligados a esses resultados também serão excluídos.</p>}
              {preview.partial.length > 0 && <List muted title={`Não serão excluídos — atravessam a borda do período (${preview.partial.length})`} items={preview.partial.map((m) => ({ id: m.id, text: `${br(m.period_start)} a ${br(m.period_end)}${m.creative_id && adNames[m.creative_id] ? ` · ${adNames[m.creative_id]}` : ""}`, tag: m.source === "manual_update" ? "atualização" : "importado", value: money(m.spend) }))} />}
              {preview.campaignTotals && (
                <label className="flex min-h-11 items-start gap-2 rounded-md border p-3 text-sm">
                  <input type="checkbox" className="mt-1 h-4 w-4 accent-primary" checked={withTotals} onChange={(e) => setWithTotals(e.target.checked)} />
                  <span>Zerar também os totais digitados direto na campanha (formato antigo): {money(preview.campaignTotals.spent_amount)} · {preview.campaignTotals.messages} conversas · {preview.campaignTotals.sales} vendas · {preview.campaignTotals.views} visualizações.</span>
                </label>
              )}
              {!nothing && (
                <label className="flex min-h-11 items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                  <input type="checkbox" className="mt-1 h-4 w-4 accent-primary" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                  <span>Confirmo a exclusão de {scopeText} de {targetLabel} listados acima. Esta ação não pode ser desfeita.</span>
                </label>
              )}
              <p className="flex items-start gap-1.5 text-xs text-emerald-400"><ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0" />Preservados: campanha, conjuntos, anúncios, públicos, configurações, histórico de alterações e versões. Os indicadores são recalculados automaticamente.</p>
            </section>
          )}

          <DialogFooter className="gap-2">
            {preview && <Button type="button" variant="outline" className="h-11" disabled={busy} onClick={reset}>Voltar</Button>}
            {preview && !nothing && <Button type="button" variant="destructive" className="h-11" disabled={busy || !ack || (!preview.ids.length && !withTotals)} onClick={confirm}>{busy ? "Limpando…" : `Limpar ${preview.totals.records} registro(s)`}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function List({ title, items, muted }: { title: string; items: Array<{ id: string; text: string; tag?: string; value: string }>; muted?: boolean }) {
  return (
    <div className={muted ? "opacity-80" : ""}>
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      <ul className="mt-1 max-h-48 divide-y overflow-y-auto rounded-md border text-sm">
        {items.map((i) => (
          <li key={i.id} className="flex flex-col gap-0.5 p-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="break-words">{i.text}{i.tag && <span className="ml-1.5 text-[11px] text-muted-foreground">({i.tag})</span>}</span>
            <span className="tabular-nums text-muted-foreground">{i.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
