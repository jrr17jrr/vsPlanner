import type { ResultType } from "@/lib/clt/history";
import { EXTRA_METRIC_KEYS, NEW_FOLLOWERS_LABEL, type ExtraMetricKey, type MetricSection } from "@/lib/clt/result-metrics";
import { AVG_WATCH_LABEL, isInformedKey, latestRates, parseInformed, type InformedKey } from "@/lib/clt/video-rates";

/**
 * "Atualizar resultados" de UM anúncio — puro (sem I/O), usado pela ação do
 * servidor e pelo formulário.
 *
 * A pessoa informa os NOVOS TOTAIS acumulados do anúncio. O total atual vem
 * de todas as linhas que já contam para o anúncio (importadas, atualizações
 * manuais e lançamentos antigos). Gravamos só a DIFERENÇA:
 *  - normalmente num período novo [dia seguinte ao último dado → hoje]
 *    (`source = 'manual_update'`), que entra nos relatórios como qualquer
 *    período importado — sem ratear entre dias, sem mexer no passado;
 *  - se a última atualização manual é de hoje, ela é ajustada (sem criar
 *    outra linha no mesmo dia);
 *  - se algum total DIMINUI (correção), ajustamos a última atualização
 *    manual; se isso deixaria valor negativo, recusamos (a diferença está em
 *    dados importados — corrija reimportando o período).
 * Campo vazio = "não informado": não muda nada.
 */

export type AdMetricKey = "spend" | "conversations" | "sales" | "revenue" | "impressions" | "reach" | "views" | "thruplays" | "engagements" | "link_clicks" | "leads" | ExtraMetricKey | InformedKey;

/**
 * Campos do "Atualizar resultados", na ordem e na seção em que aparecem.
 * Cliques no link ficam em Engajamento e NUNCA se confundem com conversas.
 */
export const AD_METRICS: Array<{ key: AdMetricKey; label: string; money?: boolean; rate?: boolean; rowKey: string; section: MetricSection }> = [
  { key: "spend", label: "Investimento (R$)", money: true, rowKey: "spent_amount", section: "principal" },
  { key: "conversations", label: "Conversas / mensagens", rowKey: "messages", section: "principal" },
  { key: "sales", label: "Vendas", rowKey: "sales", section: "principal" },
  { key: "revenue", label: "Faturamento (R$)", money: true, rowKey: "generated_revenue", section: "principal" },
  { key: "impressions", label: "Impressões", rowKey: "impressions", section: "principal" },
  { key: "reach", label: "Alcance", rowKey: "reach", section: "principal" },
  { key: "engagements", label: "Interações", rowKey: "engagements", section: "principal" },
  { key: "leads", label: "Leads", rowKey: "leads", section: "principal" },
  { key: "reactions", label: "Reações à publicação", rowKey: "reactions", section: "engajamento" },
  { key: "comments", label: "Comentários", rowKey: "comments", section: "engajamento" },
  { key: "shares", label: "Compartilhamentos", rowKey: "shares", section: "engajamento" },
  { key: "new_followers", label: NEW_FOLLOWERS_LABEL, rowKey: "new_followers", section: "engajamento" },
  { key: "saves", label: "Publicações salvas", rowKey: "saves", section: "engajamento" },
  { key: "link_clicks", label: "Cliques no link", rowKey: "link_clicks", section: "engajamento" },
  { key: "views", label: "Visualizações", rowKey: "views", section: "video" },
  { key: "video_plays_3s", label: "Reproduções de 3 segundos", rowKey: "video_plays_3s", section: "video" },
  { key: "thruplays", label: "ThruPlays", rowKey: "thruplays", section: "video" },
  { key: "video_p25", label: "Reproduções de 25%", rowKey: "video_p25", section: "video" },
  { key: "video_p50", label: "Reproduções de 50%", rowKey: "video_p50", section: "video" },
  { key: "video_p75", label: "Visualizações de 75%", rowKey: "video_p75", section: "video" },
  { key: "video_p95", label: "Reproduções de 95%", rowKey: "video_p95", section: "video" },
  { key: "video_p100", label: "Visualizações de 100%", rowKey: "video_p100", section: "video" },
  // Tempo médio (segundos) INFORMADO: substitui, nunca é somado (como as taxas).
  { key: "avg_watch_time", label: AVG_WATCH_LABEL, rowKey: "avg_watch_time", section: "video", rate: true },
  // Percentuais INFORMADOS (Meta Ads): substituem o valor atual, nunca somados/calculados.
  { key: "hook_rate", label: "Taxa de Gancho (%)", rowKey: "hook_rate", section: "video", rate: true },
  { key: "hold_rate", label: "Taxa de Retenção (%)", rowKey: "hold_rate", section: "video", rate: true },
];

/** Campos que só existem após a migration 20261106100000. */
export const isExtraMetric = (k: AdMetricKey): k is ExtraMetricKey => (EXTRA_METRIC_KEYS as readonly string[]).includes(k);

/** Campos mostrados primeiro conforme o tipo de resultado do conjunto/campanha (os demais ficam em "mais indicadores"). */
export function primaryMetrics(type: ResultType | "misto" | null): AdMetricKey[] {
  const base: AdMetricKey[] = ["spend", "impressions", "reach"];
  const specific: Partial<Record<ResultType, AdMetricKey[]>> = {
    mensagens: ["conversations", "sales", "revenue"],
    vendas: ["sales", "revenue"],
    visualizacoes: ["views", "thruplays"],
    engajamento: ["engagements"],
    trafego: ["link_clicks"],
    leads: ["leads"],
  };
  const extra = type && type !== "misto" ? specific[type] ?? [] : ["conversations", "sales", "revenue"];
  return [...base.slice(0, 1), ...extra, ...base.slice(1)] as AdMetricKey[];
}

export type Totals = Record<AdMetricKey, number | null>;

/** Linha que conta para o anúncio (formato das telas: `AdLevelRow`). */
export type CountedRow = Record<string, unknown> & { entry_date: string; period_start?: string; period_end?: string; source?: string; unknown?: string[] };

const round2 = (n: number) => Math.round(n * 100) / 100;
const isMoney = (k: AdMetricKey) => k === "spend" || k === "revenue";

/** Totais atuais do anúncio; null = nenhuma linha informou aquele campo. Taxas: a do registro mais recente (nunca soma). */
export function currentTotals(allRows: CountedRow[]): Totals {
  // Período importado contido num maior do mesmo anúncio não conta de novo no total (lib/clt/results-period.ts).
  const rows = allRows.filter((r) => !(Array.isArray(r.superseded_by) && r.superseded_by.length));
  const out = Object.fromEntries(AD_METRICS.map((m) => [m.key, null])) as Totals;
  const latest = latestRates(rows as Parameters<typeof latestRates>[0]);
  for (const m of AD_METRICS) {
    if (isInformedKey(m.key)) { out[m.key] = latest[m.key]?.value ?? null; continue; }
    for (const r of rows) {
      if (r.unknown?.includes(m.rowKey)) continue;
      const v = Number(r[m.rowKey] ?? 0);
      // Lançamentos antigos guardam 0 quando o campo não foi usado: só contam como "informado" se > 0 (exceto investimento/conversas/vendas/faturamento).
      if (!r.period_end && !["spent_amount", "messages", "sales", "generated_revenue"].includes(m.rowKey) && !v) continue;
      out[m.key] = (out[m.key] ?? 0) + v;
    }
    if (out[m.key] !== null && isMoney(m.key)) out[m.key] = round2(out[m.key]!);
  }
  return out;
}

export type UpdateRow = { id: string; period_start: string; period_end: string; source?: string | null } & Partial<Record<AdMetricKey, number | string | null>>;

export type UpdatePlan = {
  mode: "novo_periodo" | "ajuste";
  /** Linha manual a ajustar (modo ajuste). */
  metricId: string | null;
  periodStart: string;
  periodEnd: string;
  /** Valores ABSOLUTOS da linha gravada (null = não informado). */
  values: Record<AdMetricKey, number | null>;
  previous: Partial<Totals>;
  updated: Partial<Record<AdMetricKey, number>>;
  delta: Partial<Record<AdMetricKey, number>>;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const br = (d: string) => d.split("-").reverse().join("/");

/**
 * Período de referência válido? Recusa datas futuras e períodos TOTALMENTE
 * dentro de um período importado do mesmo anúncio (o importado prevalece e o
 * valor sumiria dos totais). Usado também por "Editar período".
 */
export function validateReference(ref: { start: string; end: string }, today: string, rows: CountedRow[]): string | null {
  if (!DATE_RE.test(ref.start) || !DATE_RE.test(ref.end)) return "Escolha o período dos resultados.";
  if (ref.end < ref.start) return "A data final do período não pode ser antes da inicial.";
  if (ref.end > today) return "O período dos resultados não pode terminar no futuro.";
  const imp = rows.find((r) => r.source === "import" && typeof r.period_start === "string" && r.period_end && String(r.period_start) <= ref.start && String(r.period_end) >= ref.end);
  if (imp) return `Esse período está dentro da importação de ${br(String(imp.period_start))} a ${br(String(imp.period_end))}, que prevalece — os valores não contariam. Escolha um período fora dela ou reimporte o arquivo atualizado.`;
  return null;
}

/** "Mês de referência" → do dia 1 até o último dia (ou até hoje, no mês atual). */
export function monthReference(month: string, today: string): { start: string; end: string } {
  const [y, m] = month.split("-").map(Number);
  const last = `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
  return { start: `${month}-01`, end: last > today ? today : last };
}

const addDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const num = (v: number | string | null | undefined) => (v === null || v === undefined || v === "" ? null : Number(v));

export function planAdResultUpdate(input: {
  /** Linhas que contam hoje para o anúncio (já sem as descartadas). */
  rows: CountedRow[];
  /** Linhas `manual_update` do anúncio (as que podem ser ajustadas). */
  updateRows: UpdateRow[];
  /** Novos totais; undefined/null = não informado (mantém). */
  values: Partial<Record<AdMetricKey, number | null>>;
  today: string;
  campaignStart?: string | null;
  /**
   * Período de REFERÊNCIA (quando os resultados aconteceram), escolhido no
   * formulário. A data do registro fica no histórico (created_at). Sem ele,
   * vale a regra antiga: do dia seguinte ao último dado até hoje.
   */
  reference?: { start: string; end: string } | null;
  /**
   * Totais acumulados do Importador ("desde o início do anúncio"): a
   * diferença só pode ser do que aconteceu DEPOIS do último dado já
   * registrado. Se o período informado começa antes disso (ex.: 04/11 a
   * 10/12 com novembro já registrado), o período gravado passa a começar no
   * dia seguinte ao último dado (01/12 a 10/12) — a diferença fica no mês
   * certo e novembro não muda.
   */
  fromLastData?: boolean;
}): { error: string } | UpdatePlan {
  if (input.reference && input.fromLastData) {
    const lastDay = input.rows.map((r) => String(r.period_end ?? r.entry_date).slice(0, 10)).sort().at(-1);
    const ref = input.reference;
    // Reimportação do mesmo acumulado (corrigido): ajusta a diferença já gravada que termina na mesma data.
    const same = input.updateRows.find((u) => u.period_end === ref.end && u.period_start >= ref.start);
    if (same) input = { ...input, reference: { start: same.period_start, end: same.period_end } };
    else if (lastDay && lastDay >= ref.start && lastDay < ref.end) input = { ...input, reference: { start: addDays(lastDay, 1), end: ref.end } };
  }
  if (input.reference) {
    const err = validateReference(input.reference, input.today, input.rows);
    if (err) return { error: err };
  }
  const prev = currentTotals(input.rows);
  const delta: Partial<Record<AdMetricKey, number>> = {};
  const updated: Partial<Record<AdMetricKey, number>> = {};
  const previous: Partial<Totals> = {};
  for (const m of AD_METRICS) {
    const v = input.values[m.key];
    if (v === undefined || v === null) continue;
    if (!Number.isFinite(v) || v < 0) return { error: `${m.label}: valor inválido.` };
    if (isInformedKey(m.key)) {
      // Percentual informado: substitui (em `delta` fica o valor novo, não uma diferença).
      if (parseInformed(m.key, v) === undefined) return { error: m.key === "avg_watch_time" ? `${m.label}: informe os segundos (até 2 casas decimais).` : `${m.label}: informe um percentual entre 0 e 100 (até 2 casas decimais).` };
      if (prev[m.key] === v) continue;
      delta[m.key] = v; updated[m.key] = v; previous[m.key] = prev[m.key];
      continue;
    }
    if (!isMoney(m.key) && !Number.isInteger(v)) return { error: `${m.label}: use um número inteiro.` };
    const before = prev[m.key];
    const d = isMoney(m.key) ? round2(v - (before ?? 0)) : v - (before ?? 0);
    if (d === 0 && before !== null) continue;
    delta[m.key] = d; updated[m.key] = v; previous[m.key] = before;
  }
  if (!Object.keys(updated).length) return { error: "Nenhum valor mudou." };

  // Taxa menor que a anterior não é "redução de total" (não há o que subtrair).
  const decreasing = (Object.keys(delta) as AdMetricKey[]).some((k) => !isInformedKey(k) && delta[k]! < 0);
  let adjust: UpdateRow | null;
  if (input.reference) {
    // Com período escolhido: só ajusta a atualização do MESMO período (nunca mexe em outro período sem você escolher).
    const ref = input.reference;
    adjust = input.updateRows.find((u) => u.period_start === ref.start && u.period_end === ref.end) ?? null;
    if (!adjust && decreasing) {
      const k = (Object.keys(delta) as AdMetricKey[]).find((x) => delta[x]! < 0)!;
      return { error: `${AD_METRICS.find((m) => m.key === k)!.label}: o novo total é menor do que o atual. Para corrigir para baixo, escolha o MESMO período da atualização que deseja corrigir (ou use "Editar período" no histórico).` };
    }
  } else {
    const latestUpdate = [...input.updateRows].sort((a, b) => b.period_end.localeCompare(a.period_end) || b.id.localeCompare(a.id))[0];
    adjust = latestUpdate && (latestUpdate.period_end === input.today || decreasing) ? latestUpdate : null;
  }

  if (adjust) {
    const values = {} as Record<AdMetricKey, number | null>;
    for (const m of AD_METRICS) {
      const base = num(adjust[m.key]);
      if (delta[m.key] === undefined) { values[m.key] = base; continue; }
      if (isInformedKey(m.key)) { values[m.key] = delta[m.key]!; continue; }
      const next = (base ?? 0) + delta[m.key]!;
      if (next < 0) return { error: `${m.label}: o novo total (${updated[m.key]}) é menor do que o já registrado por importações/lançamentos anteriores. Para reduzir, corrija a origem (reimporte o período).` };
      values[m.key] = isMoney(m.key) ? round2(next) : next;
    }
    return { mode: "ajuste", metricId: adjust.id, periodStart: adjust.period_start, periodEnd: adjust.period_end, values, previous, updated, delta };
  }
  if (decreasing) {
    const k = (Object.keys(delta) as AdMetricKey[]).find((x) => delta[x]! < 0)!;
    return { error: `${AD_METRICS.find((m) => m.key === k)!.label}: o novo total é menor do que o já registrado (${prev[k]}). Esses valores vêm de importação ou lançamentos anteriores — corrija a origem (reimporte o período).` };
  }

  if (input.reference) {
    const values = Object.fromEntries(AD_METRICS.map((m) => [m.key, delta[m.key] ?? null])) as Record<AdMetricKey, number | null>;
    return { mode: "novo_periodo", metricId: null, periodStart: input.reference.start, periodEnd: input.reference.end, values, previous, updated, delta };
  }
  // Sem período escolhido: do dia seguinte ao último dado do anúncio até hoje (sem dados: desde o início da campanha).
  const lastDay = input.rows.map((r) => String(r.period_end ?? r.entry_date).slice(0, 10)).sort().at(-1);
  let start = lastDay ? addDays(lastDay, 1) : input.campaignStart && input.campaignStart <= input.today ? input.campaignStart : input.today;
  if (start > input.today) start = input.today;
  const values = Object.fromEntries(AD_METRICS.map((m) => [m.key, delta[m.key] ?? null])) as Record<AdMetricKey, number | null>;
  return { mode: "novo_periodo", metricId: null, periodStart: start, periodEnd: input.today, values, previous, updated, delta };
}
