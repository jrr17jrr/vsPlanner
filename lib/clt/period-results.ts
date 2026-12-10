import type { CltCampaignResultEntry } from "@/types/database.types";
import { effectivePeriodRows, isManualUpdate } from "@/lib/clt/ad-metrics";
import { EXTRA_METRIC_KEYS, addRatio, emptyRatio, ratioFromValues, type ExtraMetricKey, type RatioBase } from "@/lib/clt/result-metrics";
import { clampToCampaignStart, markSuperseded, type Span } from "@/lib/clt/results-period";

/**
 * Consolida as métricas importadas por período (`clt_ad_period_metrics`,
 * nível anúncio) com os lançamentos antigos (`clt_campaign_result_entries`,
 * por campanha/dia), SEM contar duas vezes:
 *
 *  - anúncios → somados por campanha e período (só valores informados;
 *    `null` não vira zero na origem, mas não soma nada);
 *  - cada período importado vira UMA linha de resultado da campanha,
 *    datada no ÚLTIMO dia do período (é nesse mês que ela entra nos
 *    relatórios mensais);
 *  - lançamentos antigos da MESMA campanha com data dentro de um período
 *    importado são descartados (o importado prevalece);
 *  - alcance não entra (não é somável entre anúncios).
 */

export type PeriodMetricRow = {
  campaign_id: string;
  period_start: string;
  period_end: string;
  spend: number | string | null;
  conversations: number | null;
  sales: number | null;
  revenue: number | string | null;
  impressions: number | null;
  /** Migration 20261104110000 (opcionais: sem ela, seguem ausentes). */
  creative_id?: string;
  source?: string | null;
  views?: number | null;
  thruplays?: number | null;
  engagements?: number | null;
  reach?: number | null;
  link_clicks?: number | null;
  leads?: number | null;
} & Partial<Record<ExtraMetricKey, number | null>>;

export type LegacyResultRow = { campaign_id: string; entry_date: string };

export type PeriodResult = {
  campaign_id: string;
  entry_date: string;
  period_start: string;
  period_end: string;
  spent_amount: number;
  messages: number;
  sales: number;
  generated_revenue: number;
  impressions: number;
  views: number;
  thruplays: number;
  engagements: number;
  /** Somado entre anúncios/períodos (não é alcance único). */
  reach: number;
  link_clicks: number;
  leads: number;
  /** 'import' substitui lançamentos antigos no período; 'manual_update' só soma a diferença. */
  source: "import" | "manual_update";
  /** Base de CPC/CTR/CPM (só anúncios que informaram as duas pontas). */
  ratio: RatioBase;
  /** Períodos maiores (do mesmo anúncio) que prevalecem sobre este grupo quando também estão no período escolhido. */
  superseded_by?: Span[];
  /** Anúncios que informaram alcance neste grupo (alcance não é somável entre períodos do mesmo anúncio). */
  reach_keys: string[];
} & Record<ExtraMetricKey, number>;

const n = (v: number | string | null | undefined) => (v === null || v === undefined || v === "" ? 0 : Number(v));
const opt = (v: number | string | null | undefined) => (v === null || v === undefined || v === "" ? null : Number(v));

/**
 * `campaignStarts` (id → início da campanha): o início de cada período é
 * limitado ao início da campanha antes de atribuir a meses. Períodos
 * importados sobrepostos do mesmo anúncio ficam em grupos separados, com
 * `superseded_by` (lib/clt/results-period.ts) — nunca somados em dobro.
 */
export function mergePeriodResults<T extends LegacyResultRow>(legacy: T[], periodMetrics: PeriodMetricRow[], campaignStarts?: Record<string, string | null | undefined>) {
  const groups = new Map<string, PeriodResult>();
  const clamped = clampToCampaignStart(periodMetrics.map(m => ({ ...m, period_start: String(m.period_start).slice(0, 10), period_end: String(m.period_end).slice(0, 10) })), campaignStarts);
  // Atualização manual coberta por período importado do mesmo anúncio não conta (o importado prevalece).
  const counted = clamped.every(m => m.creative_id) ? markSuperseded(effectivePeriodRows(clamped as Array<PeriodMetricRow & { creative_id: string }>)) : clamped as Array<PeriodMetricRow & { superseded_by?: Span[] }>;
  for (const m of counted) {
    const start = String(m.period_start).slice(0, 10), end = String(m.period_end).slice(0, 10);
    const source = isManualUpdate(m) ? "manual_update" as const : "import" as const;
    const sig = (m.superseded_by ?? []).map(s => `${s.start}~${s.end}`).sort().join(",");
    const key = `${m.campaign_id}|${start}|${end}|${source}|${sig}`;
    const g = groups.get(key) ?? { campaign_id: m.campaign_id, entry_date: end, period_start: start, period_end: end, spent_amount: 0, messages: 0, sales: 0, generated_revenue: 0, impressions: 0, views: 0, thruplays: 0, engagements: 0, reach: 0, link_clicks: 0, leads: 0, source, ratio: emptyRatio(), reach_keys: [] as string[], ...(m.superseded_by ? { superseded_by: m.superseded_by } : {}), ...Object.fromEntries(EXTRA_METRIC_KEYS.map(k => [k, 0])) } as unknown as PeriodResult;
    if (m.reach !== null && m.reach !== undefined && (m.reach as unknown) !== "") g.reach_keys = [...g.reach_keys, m.creative_id ?? `c:${m.campaign_id}`];
    g.spent_amount = Math.round((g.spent_amount + n(m.spend)) * 100) / 100;
    g.messages += n(m.conversations);
    g.sales += n(m.sales);
    g.generated_revenue = Math.round((g.generated_revenue + n(m.revenue)) * 100) / 100;
    g.impressions += n(m.impressions);
    g.views += n(m.views);
    g.thruplays += n(m.thruplays);
    g.engagements += n(m.engagements);
    g.reach += n(m.reach);
    g.link_clicks += n(m.link_clicks);
    g.leads += n(m.leads);
    for (const k of EXTRA_METRIC_KEYS) g[k] += n(m[k]);
    g.ratio = addRatio(g.ratio, ratioFromValues(opt(m.spend), opt(m.link_clicks), opt(m.impressions)));
    groups.set(key, g);
  }
  const periods = [...groups.values()];
  const covered = (r: LegacyResultRow) => periods.some(p => p.source === "import" && p.campaign_id === r.campaign_id && r.entry_date >= p.period_start && r.entry_date <= p.period_end);
  const kept = legacy.filter(r => !covered(r));
  return {
    legacy: kept,
    imported: periods,
    excludedLegacy: legacy.length - kept.length,
    crossMonthPeriods: periods.filter(p => p.source === "import" && p.period_start.slice(0, 7) !== p.period_end.slice(0, 7)).length,
  };
}

/** Início do período de um resultado por período (id `import:`/`update:<campanha>:<início>:<fim>`); null para lançamentos de um dia. */
export function importedPeriodStart(entry: { id?: string | null }): string | null {
  const parts = /^(import|update):/.test(entry.id ?? "") ? entry.id!.split(":") : null;
  // 5ª parte (opcional): assinatura dos períodos maiores do mesmo anúncio (grupos distintos, mesmo intervalo).
  return parts && (parts.length === 4 || parts.length === 5) ? parts[2] : null;
}

/** Períodos importados no formato de `clt_campaign_result_entries` (o que dashboards, análises e o PDF já usam). */
export type PeriodEntry = CltCampaignResultEntry & Partial<Record<ExtraMetricKey, number>> & { ratio?: RatioBase; period_start?: string | null; superseded_by?: Span[]; reach_keys?: string[] };

export function periodResultsToEntries(imported: PeriodResult[]): PeriodEntry[] {
  return imported.map(p => ({
    id: `${p.source === "manual_update" ? "update" : "import"}:${p.campaign_id}:${p.period_start}:${p.period_end}${p.superseded_by?.length ? ":" + p.superseded_by.map(s => `${s.start}~${s.end}`).sort().join(",") : ""}`,
    period_start: p.period_start,
    ...(p.superseded_by ? { superseded_by: p.superseded_by } : {}),
    reach_keys: p.reach_keys,
    user_id: "",
    campaign_id: p.campaign_id,
    entry_date: p.entry_date,
    spent_amount: p.spent_amount,
    messages: p.messages,
    sales: p.sales,
    views: p.views ?? 0,
    appointments: 0,
    impressions: p.impressions,
    reach: p.reach ?? 0,
    profile_visits: 0,
    link_clicks: p.link_clicks ?? 0,
    engagements: p.engagements ?? 0,
    thruplays: p.thruplays ?? 0,
    leads: p.leads ?? 0,
    generated_revenue: p.generated_revenue,
    ...Object.fromEntries(EXTRA_METRIC_KEYS.map(k => [k, p[k] ?? 0])),
    ratio: p.ratio,
    notes: p.source === "manual_update"
      ? `Atualização manual dos anúncios — período ${p.period_start} a ${p.period_end} (diferença para o total anterior).`
      : `Importado por anúncio — período ${p.period_start} a ${p.period_end} (soma dos valores informados).`,
  }));
}
