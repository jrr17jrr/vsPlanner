import { levelTotals, type LevelTotals } from "@/lib/clt/result-metrics";
import { isCumulativeDiff } from "@/lib/clt/report-period";
import { latestRates } from "@/lib/clt/video-rates";

/**
 * Continuidade de UMA campanha entre meses (CLT e MKT) — puro.
 *
 * A campanha é sempre a mesma (mesmo id); os resultados ficam separados pelo
 * período de cada registro:
 *  - registro dentro de um único mês → aquele mês;
 *  - importado por período que atravessa meses → mês em que termina (regra de
 *    sempre dos relatórios; o período importado é um dado fechado);
 *  - DIFERENÇA ACUMULADA ("Atualizar resultados"/totais acumulados) que
 *    atravessa meses → "sem mês definido": conta no acumulado e em intervalos
 *    que a contenham inteira, mas nunca é atribuída a um mês sem informação.
 * Nada é rateado, estimado ou inventado.
 */

export type TimelineRow = { id?: string | null; entry_date: string; period_start?: string | null; period_end?: string | null; source?: string | null } & object;

const day = (d: string | null | undefined) => String(d ?? "").slice(0, 10);
export const rowSpan = (r: TimelineRow) => {
  const end = day(r.period_end || r.entry_date);
  const start = day(r.period_start || r.entry_date) || end;
  return { start, end };
};

/** Mês do registro (yyyy-MM) ou null quando não dá para atribuir com segurança. */
export function monthOfRow(r: TimelineRow): string | null {
  const s = rowSpan(r);
  if (s.start.slice(0, 7) === s.end.slice(0, 7)) return s.end.slice(0, 7);
  return isCumulativeDiff(r) ? null : s.end.slice(0, 7);
}

/** O registro entra no intervalo [from, to]? Inteiro dentro = "in"; cruza a borda = "partial". */
export function rowInRange(r: TimelineRow, from: string, to: string): "in" | "out" | "partial" {
  const s = rowSpan(r);
  if (s.start >= from && s.end <= to) return "in";
  return s.start <= to && s.end >= from ? "partial" : "out";
}

/** Linhas de um mês (mesma regra de `monthOfRow`) + as que cobrem o mês mas não podem ser atribuídas. */
export function rowsOfMonth<T extends TimelineRow>(rows: T[], month: string): { rows: T[]; unattributed: T[] } {
  const from = `${month}-01`, to = `${month}-31`;
  const inMonth: T[] = [], unattributed: T[] = [];
  for (const r of rows) {
    const m = monthOfRow(r);
    if (m === month) inMonth.push(r);
    else if (m === null && rowInRange(r, from, to) !== "out") unattributed.push(r);
  }
  return { rows: inMonth, unattributed };
}

/**
 * Linhas de um intervalo de datas. Importado que cruza a borda fica de fora
 * (como nos relatórios com intervalo de dias) e é devolvido em `partial`.
 */
export function rowsOfRange<T extends TimelineRow>(rows: T[], from: string, to: string): { rows: T[]; partial: T[] } {
  const inside: T[] = [], partial: T[] = [];
  for (const r of rows) {
    const w = rowInRange(r, from, to);
    if (w === "in") inside.push(r);
    else if (w === "partial") partial.push(r);
  }
  return { rows: inside, partial };
}

export type MonthBucket = { month: string; rows: number; totals: LevelTotals };

/** Mês a mês (mais antigo primeiro), o que ficou sem mês definido e o acumulado. */
export function monthlyBreakdown<T extends TimelineRow>(rows: T[], eligible?: (r: object) => boolean): { months: MonthBucket[]; unattributed: { rows: T[]; totals: LevelTotals }; accumulated: LevelTotals } {
  const byMonth = new Map<string, T[]>();
  const unattributed: T[] = [];
  for (const r of rows) {
    const m = monthOfRow(r);
    if (m === null) unattributed.push(r);
    else byMonth.set(m, [...(byMonth.get(m) ?? []), r]);
  }
  const months = [...byMonth.keys()].sort().map((month) => ({ month, rows: byMonth.get(month)!.length, totals: levelTotals(byMonth.get(month)!, eligible) }));
  return { months, unattributed: { rows: unattributed, totals: levelTotals(unattributed, eligible) }, accumulated: levelTotals(rows, eligible) };
}

// ------------------------------------------------------------------ versões

export type StoredVersion = { id: string; version_number: number; label: string | null; starts_on: string; notes?: string | null };
export type CampaignVersion = { id: string | null; number: number; label: string; start: string; end: string | null; notes: string | null };

/**
 * Versões da campanha em ordem. Sem versões gravadas: uma única "Versão 1"
 * desde o início da campanha. A versão 1 implícita começa no início da
 * campanha; cada versão termina no dia anterior ao início da seguinte.
 */
export function campaignVersions(campaignStart: string, stored: StoredVersion[]): CampaignVersion[] {
  const list = [...stored].sort((a, b) => a.starts_on.localeCompare(b.starts_on) || a.version_number - b.version_number);
  const out: CampaignVersion[] = [];
  if (!list.length || day(list[0].starts_on) > day(campaignStart)) {
    out.push({ id: null, number: 1, label: "Versão 1 (original)", start: day(campaignStart), end: null, notes: null });
  }
  for (const v of list) {
    out.push({ id: v.id, number: v.version_number, label: v.label?.trim() || `Versão ${v.version_number}`, start: day(v.starts_on), end: null, notes: v.notes ?? null });
  }
  for (let i = 0; i < out.length - 1; i++) out[i].end = addDays(out[i + 1].start, -1);
  return out;
}

const addDays = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

/** Versão em vigor numa data (a última que começou até ela). */
export function versionAt(versions: CampaignVersion[], date: string): CampaignVersion | null {
  const d = day(date);
  return [...versions].reverse().find((v) => v.start <= d) ?? versions[0] ?? null;
}

/**
 * Resultados de cada versão: só registros INTEIRAMENTE dentro do período da
 * versão. Registros que atravessam a troca de versão ficam em `crossing` (não
 * são divididos entre as versões).
 */
export function versionBuckets<T extends TimelineRow>(rows: T[], versions: CampaignVersion[], eligible?: (r: object) => boolean) {
  const buckets = versions.map((v) => {
    const { rows: own } = rowsOfRange(rows, v.start, v.end ?? "9999-12-31");
    return { version: v, rows: own.length, totals: levelTotals(own, eligible) };
  });
  // Antes do início da 1ª versão (dados anteriores à data de início cadastrada) também ficam à parte.
  const counted = new Set(versions.flatMap((v) => rowsOfRange(rows, v.start, v.end ?? "9999-12-31").rows));
  const crossing = rows.filter((r) => !counted.has(r));
  return { buckets, crossing, crossingTotals: levelTotals(crossing, eligible) };
}

// -------------------------------------------------------------- comparação

export type CompareMetric = { key: string; label: string; format: "money" | "int" | "ratio"; lowerIsBetter?: boolean };
export const COMPARE_METRICS: CompareMetric[] = [
  { key: "spent", label: "Investimento", format: "money" },
  { key: "messages", label: "Conversas", format: "int" },
  { key: "cpmsg", label: "Custo por conversa", format: "money", lowerIsBetter: true },
  { key: "impressions", label: "Impressões", format: "int" },
  { key: "reach", label: "Alcance (soma)", format: "int" },
  { key: "engagements", label: "Engajamento (interações)", format: "int" },
  { key: "reactions", label: "Reações", format: "int" },
  { key: "comments", label: "Comentários", format: "int" },
  { key: "shares", label: "Compartilhamentos", format: "int" },
  { key: "saves", label: "Salvamentos", format: "int" },
  { key: "link_clicks", label: "Cliques no link", format: "int" },
  { key: "new_followers", label: "Novos seguidores (anúncios)", format: "int" },
  { key: "views", label: "Visualizações", format: "int" },
  { key: "video_plays_3s", label: "Reproduções de 3s", format: "int" },
  { key: "thruplays", label: "ThruPlays", format: "int" },
  { key: "video_p25", label: "Reproduções de 25%", format: "int" },
  { key: "video_p50", label: "Reproduções de 50%", format: "int" },
  { key: "video_p75", label: "Visualizações de 75%", format: "int" },
  { key: "video_p95", label: "Reproduções de 95%", format: "int" },
  { key: "video_p100", label: "Visualizações de 100%", format: "int" },
  { key: "cpthru", label: "Custo por ThruPlay", format: "money", lowerIsBetter: true },
  { key: "sales", label: "Vendas", format: "int" },
  { key: "revenue", label: "Faturamento", format: "money" },
  { key: "roas", label: "ROAS", format: "ratio" },
];

/** Valor de uma métrica; null = sem dados suficientes (nunca 0 inventado). */
export function metricValue(t: LevelTotals, key: string, rows: number): number | null {
  if (!rows) return null;
  const unknown = (k: string) => t.unknown.has(k);
  switch (key) {
    case "spent": return unknown("spent_amount") ? null : t.spent;
    case "revenue": return unknown("generated_revenue") ? null : t.revenue;
    case "cpmsg": return t.msgMessages > 0 && t.msgSpent > 0 ? Math.round((t.msgSpent / t.msgMessages) * 100) / 100 : null;
    case "cpthru": return !unknown("thruplays") && t.thruplays > 0 && t.spent > 0 ? Math.round((t.spent / t.thruplays) * 100) / 100 : null;
    case "roas": return !unknown("generated_revenue") && t.spent > 0 ? Math.round((t.revenue / t.spent) * 100) / 100 : null;
    default: {
      const v = (t as unknown as Record<string, number>)[key];
      return unknown(key) || typeof v !== "number" ? null : v;
    }
  }
}

/**
 * Resumo "melhorou ou piorou" de B em relação a A, pelo indicador principal
 * disponível nos DOIS lados (custo por conversa → conversas → faturamento →
 * custo por ThruPlay). Sem dado dos dois lados: null (nada é concluído).
 */
export function compareVerdict(rows: CompareRow[]): { tone: "melhor" | "pior" | "igual"; text: string } | null {
  for (const key of ["cpmsg", "messages", "revenue", "cpthru"]) {
    const r = rows.find((x) => x.key === key);
    if (!r || r.a === null || r.b === null || r.diff === null) continue;
    if (key !== "cpmsg" && key !== "cpthru" && r.a === 0 && r.b === 0) continue;
    if (r.diff === 0) return { tone: "igual", text: `${r.label}: sem variação entre A e B.` };
    const pct = r.pct === null ? "" : ` (${r.pct > 0 ? "+" : ""}${r.pct.toLocaleString("pt-BR")}%)`;
    const tone = r.better === "b" ? "melhor" : "pior";
    return { tone, text: `${r.label} ${r.diff > 0 ? "subiu" : "caiu"} em B${pct}: o desempenho ${tone === "melhor" ? "melhorou" : "piorou"} por este indicador. Confira as outras métricas antes de concluir.` };
  }
  return null;
}

export type AdRateCompare ={ creativeId: string; name: string; hook: { a: number | null; b: number | null; diff: number | null }; hold: { a: number | null; b: number | null; diff: number | null } };

/**
 * Taxa de Gancho/Retenção por anúncio em A × B: valor INFORMADO mais recente
 * dentro de cada seleção (nunca somado nem tirado média entre anúncios).
 * Diferença em pontos percentuais; null quando um dos lados não tem dado.
 */
export function compareAdRates(rowsA: TimelineRow[], rowsB: TimelineRow[], adNames: Record<string, string>): AdRateCompare[] {
  const byAd = (rows: TimelineRow[]) => {
    const m = new Map<string, TimelineRow[]>();
    for (const r of rows) { const id = (r as { creative_id?: string | null }).creative_id; if (id) m.set(id, [...(m.get(id) ?? []), r]); }
    return new Map([...m].map(([id, list]) => [id, latestRates(list as Parameters<typeof latestRates>[0])]));
  };
  const A = byAd(rowsA), B = byAd(rowsB);
  const pair = (a: number | null, b: number | null) => ({ a, b, diff: a === null || b === null ? null : Math.round((b - a) * 100) / 100 });
  return [...new Set([...A.keys(), ...B.keys()])]
    .map((id) => {
      const ra = A.get(id), rb = B.get(id);
      return { creativeId: id, name: adNames[id] ?? "Anúncio", hook: pair(ra?.hook_rate?.value ?? null, rb?.hook_rate?.value ?? null), hold: pair(ra?.hold_rate?.value ?? null, rb?.hold_rate?.value ?? null) };
    })
    .filter((x) => x.hook.a !== null || x.hook.b !== null || x.hold.a !== null || x.hold.b !== null)
    .sort((x, y) => x.name.localeCompare(y.name, "pt-BR"));
}

export type CompareRow ={ key: string; label: string; format: CompareMetric["format"]; a: number | null; b: number | null; diff: number | null; pct: number | null; better: "a" | "b" | null };

/** A × B (B = o mais recente, em geral). Variação % só quando A existe e é diferente de zero. */
export function compareTotals(a: { totals: LevelTotals; rows: number }, b: { totals: LevelTotals; rows: number }): CompareRow[] {
  return COMPARE_METRICS.map((m) => {
    const va = metricValue(a.totals, m.key, a.rows), vb = metricValue(b.totals, m.key, b.rows);
    const diff = va === null || vb === null ? null : Math.round((vb - va) * 100) / 100;
    const pct = diff === null || !va ? null : Math.round((diff / Math.abs(va)) * 1000) / 10;
    const better = diff === null || diff === 0 ? null : (diff > 0) !== !!m.lowerIsBetter ? "b" : "a";
    return { key: m.key, label: m.label, format: m.format, a: va, b: vb, diff, pct, better };
  });
}
