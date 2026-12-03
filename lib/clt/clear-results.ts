/**
 * "Limpar resultados" (CLT e MKT) — puro: escopo, limites do período e
 * leitura da prévia devolvida por `clt_clear_results` (migration
 * 20261203100000). A exclusão em si acontece só no banco, numa transação, e
 * só dos ids confirmados na prévia.
 */

export type ClearMode = "all" | "month" | "range";
export type ClearScope = {
  campaignId: string;
  adSetId?: string | null;
  creativeId?: string | null;
  mode: ClearMode;
  /** yyyy-MM (mode = month). */
  month?: string;
  /** yyyy-MM-dd (mode = range). */
  from?: string;
  to?: string;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const lastDay = (month: string) => { const [y, m] = month.split("-").map(Number); return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };

/** null = sem limite (tudo); undefined = escopo inválido. */
export function clearScopeBounds(s: ClearScope): { from: string; to: string } | null | undefined {
  if (s.mode === "all") return null;
  if (s.mode === "month") return s.month && MONTH.test(s.month) ? { from: `${s.month}-01`, to: lastDay(s.month) } : undefined;
  if (s.mode === "range") return s.from && s.to && DATE.test(s.from) && DATE.test(s.to) && s.from <= s.to ? { from: s.from, to: s.to } : undefined;
  return undefined;
}

export type ClearPreviewMetric = { id: string; ad_set_id: string | null; creative_id: string | null; period_start: string; period_end: string; source: string; spend: number | null; conversations: number | null; impressions: number | null; sales: number | null; revenue: number | null };
export type ClearPreviewDaily = { id: string; ad_set_id?: string | null; creative_id?: string | null; entry_date: string; spend: number | null; conversations: number | null; sales: number | null };
export type ClearPreview = {
  metrics: ClearPreviewMetric[];
  levelResults: ClearPreviewDaily[];
  campaignEntries: ClearPreviewDaily[];
  reconciliations: Array<{ id: string; period_start: string; period_end: string; reported_spend: number | null; reported_conversations: number | null }>;
  /** Registros de "Atualizar resultados" ligados aos registros excluídos. */
  updates: number;
  /** Registros que cruzam a borda do período — NÃO serão excluídos. */
  partial: Array<{ id: string; creative_id: string | null; period_start: string; period_end: string; source: string; spend: number | null }>;
  /** Totais digitados direto na campanha (formato antigo), só no escopo "tudo da campanha". */
  campaignTotals: { spent_amount: number; messages: number; sales: number; views: number } | null;
  /** Ids a confirmar (exatamente os listados acima, exceto `partial`). */
  ids: string[];
  totals: { records: number; spend: number; conversations: number };
};

const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const day = (v: unknown) => String(v ?? "").slice(0, 10);
const arr = (v: unknown) => (Array.isArray(v) ? (v as Array<Record<string, unknown>>) : []);

export function summarizeClearPreview(raw: unknown): ClearPreview {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const metrics = arr(r.metrics).map((m) => ({ id: String(m.id), ad_set_id: (m.ad_set_id as string) ?? null, creative_id: (m.creative_id as string) ?? null, period_start: day(m.period_start), period_end: day(m.period_end), source: String(m.source ?? "import"), spend: num(m.spend), conversations: num(m.conversations), impressions: num(m.impressions), sales: num(m.sales), revenue: num(m.revenue) }));
  const daily = (list: unknown) => arr(list).map((x) => ({ id: String(x.id), ad_set_id: (x.ad_set_id as string) ?? null, creative_id: (x.creative_id as string) ?? null, entry_date: day(x.entry_date), spend: num(x.spend), conversations: num(x.conversations), sales: num(x.sales) }));
  const levelResults = daily(r.level_results);
  const campaignEntries = daily(r.campaign_entries);
  const reconciliations = arr(r.reconciliations).map((x) => ({ id: String(x.id), period_start: day(x.period_start), period_end: day(x.period_end), reported_spend: num(x.reported_spend), reported_conversations: num(x.reported_conversations) }));
  const partial = arr(r.partial).map((x) => ({ id: String(x.id), creative_id: (x.creative_id as string) ?? null, period_start: day(x.period_start), period_end: day(x.period_end), source: String(x.source ?? "import"), spend: num(x.spend) }));
  const ct = r.campaign_totals && typeof r.campaign_totals === "object" ? (r.campaign_totals as Record<string, unknown>) : null;
  const campaignTotals = ct ? { spent_amount: Number(ct.spent_amount ?? 0), messages: Number(ct.messages ?? 0), sales: Number(ct.sales ?? 0), views: Number(ct.views ?? 0) } : null;
  const counted = [...metrics, ...levelResults, ...campaignEntries];
  return {
    metrics, levelResults, campaignEntries, reconciliations, partial,
    updates: Number(r.updates ?? 0),
    campaignTotals: campaignTotals && (campaignTotals.spent_amount || campaignTotals.messages || campaignTotals.sales || campaignTotals.views) ? campaignTotals : null,
    ids: [...metrics, ...levelResults, ...campaignEntries, ...reconciliations].map((x) => x.id),
    totals: {
      records: metrics.length + levelResults.length + campaignEntries.length + reconciliations.length,
      spend: Math.round(counted.reduce((a, x) => a + (x.spend ?? 0), 0) * 100) / 100,
      conversations: counted.reduce((a, x) => a + (x.conversations ?? 0), 0),
    },
  };
}
