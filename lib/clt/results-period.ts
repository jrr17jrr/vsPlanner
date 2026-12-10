/** Sem dependências de outros módulos do CLT (history/ad-metrics/report-period importam este). */
const shiftMonth = (month: string, delta: number) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7); };
function monthLabel(month: string): string {
  const s = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(month + "-01T12:00:00Z"));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Período dos RESULTADOS (CLT e MKT) — puro, compartilhado por cards de
 * campanha, telas de campanha/conjunto/anúncio, histórico e relatórios.
 *
 * A mesma campanha pode rodar vários meses: os resultados ficam gravados por
 * período (`clt_ad_period_metrics`, uma linha por anúncio e período). Regras,
 * sem ratear, estimar ou inventar nada:
 *
 *  1. Um registro só entra num período se o intervalo dele estiver INTEIRO
 *     dentro do período. Registro que cruza a borda (ex.: 04/11 a 10/12 num
 *     filtro de dezembro) fica de fora e é contado como "parcial" — não há
 *     dado diário para dividir.
 *  2. Antes de decidir, o início do registro é limitado ao início da campanha
 *     (não existe resultado antes de a campanha começar): um export do Meta
 *     de 30/09 a 29/10 de uma campanha que começou em 15/10 é de outubro.
 *  3. Períodos importados que se sobrepõem no MESMO anúncio (ex.: novembro e
 *     o acumulado 04/11 a 10/12) nunca são somados: quando os dois estão no
 *     período escolhido, vale o maior (que já contém o menor). Assim o filtro
 *     de novembro mostra novembro e "campanha completa" mostra o acumulado,
 *     sem dupla contagem.
 *  4. Alcance não é somável entre períodos: o mesmo anúncio com alcance em
 *     mais de um registro → "não somável" (nunca a soma).
 */

export type Span = { start: string; end: string };

export type ResultsPeriod =
  | { kind: "this_month" }
  | { kind: "last_month" }
  | { kind: "month"; month: string }
  | { kind: "all" }
  | { kind: "custom"; from: string; to: string };

export const DEFAULT_RESULTS_PERIOD: ResultsPeriod = { kind: "this_month" };

export type ResultsRange = { all: boolean; from: string; to: string; label: string; error: string | null };

export const ALL_RANGE_FROM = "0000-01-01";
export const ALL_RANGE_TO = "9999-12-31";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const lastDayOf = (month: string) => { const [y, m] = month.split("-").map(Number); return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };
const br = (d: string) => d.split("-").reverse().join("/");
const day = (d: string | null | undefined) => String(d ?? "").slice(0, 10);

/** `currentMonth` (yyyy-MM, São Paulo) define "Este mês" e "Mês anterior". */
export function resolveResultsRange(p: ResultsPeriod, currentMonth: string): ResultsRange {
  const month = (m: string): ResultsRange => ({ all: false, from: `${m}-01`, to: lastDayOf(m), label: monthLabel(m), error: null });
  switch (p.kind) {
    case "this_month": return month(currentMonth);
    case "last_month": return month(shiftMonth(currentMonth, -1));
    case "month": return month(p.month);
    case "all": return { all: true, from: ALL_RANGE_FROM, to: ALL_RANGE_TO, label: "Campanha completa (acumulado)", error: null };
    case "custom": {
      const error = !DATE.test(p.from) || !DATE.test(p.to) ? "Escolha a data inicial e a final." : p.to < p.from ? "A data final não pode ser antes da inicial." : null;
      return { all: false, from: p.from, to: p.to, label: error ? "Período personalizado" : `${br(p.from)} a ${br(p.to)}`, error };
    }
  }
}

/** Valor do `<select>` ↔ período (meses específicos: "m:yyyy-MM"). */
export function resultsPeriodValue(p: ResultsPeriod): string {
  return p.kind === "month" ? `m:${p.month}` : p.kind;
}
export function parseResultsPeriodValue(v: string, custom: { from: string; to: string }): ResultsPeriod {
  if (v.startsWith("m:")) return { kind: "month", month: v.slice(2) };
  if (v === "last_month" || v === "all" || v === "this_month") return { kind: v };
  if (v === "custom") return { kind: "custom", ...custom };
  return DEFAULT_RESULTS_PERIOD;
}

// ------------------------------------------------------------------ registros

type Datable = { entry_date: string; period_start?: string | null; period_end?: string | null };

/** Intervalo real do registro (período importado/atualização ou o dia do lançamento). */
export const spanOf = (r: Datable): Span => {
  const end = day(r.period_end || r.entry_date);
  return { start: day(r.period_start || r.entry_date) || end, end };
};

export const spanInside = (s: Span, from: string, to: string) => s.start >= from && s.end <= to;
const overlaps = (a: Span, b: Span) => a.start <= b.end && b.start <= a.end;

/**
 * Limita o início dos registros por período ao início da campanha (regra 2).
 * Só quando a campanha começou dentro do registro; nada mais muda.
 */
export function clampToCampaignStart<T extends { campaign_id: string; period_start: string; period_end: string }>(rows: T[], campaignStarts: Record<string, string | null | undefined> | undefined): T[] {
  if (!campaignStarts) return rows;
  return rows.map((r) => {
    const start = day(campaignStarts[r.campaign_id]);
    const ps = day(r.period_start), pe = day(r.period_end);
    return start && ps < start && start <= pe ? { ...r, period_start: start } : r;
  });
}

type PeriodRowLike = { creative_id?: string | null; period_start: string; period_end: string; source?: string | null };
const isImport = (r: { source?: string | null }) => r.source !== "manual_update";
const rank = (s: Span) => [Date.parse(s.end) - Date.parse(s.start), s.end, s.start] as const;
const outranks = (a: Span, b: Span) => {
  const ra = rank(a), rb = rank(b);
  return ra[0] !== rb[0] ? ra[0] > rb[0] : ra[1] !== rb[1] ? ra[1] > rb[1] : ra[2] > rb[2];
};

/**
 * Regra 3: para cada registro IMPORTADO, os intervalos de outros registros
 * importados do MESMO anúncio que têm prioridade sobre ele (sobrepostos e
 * maiores). Atualizações manuais ("Atualizar resultados") guardam diferenças
 * — nunca substituem nem são substituídas aqui (ver `effectivePeriodRows`).
 * `conflict`: sobreposição parcial (nenhum contém o outro) — avisar.
 */
export function supersession<T extends PeriodRowLike>(rows: T[]): Map<T, { by: Span[]; conflict: boolean }> {
  const out = new Map<T, { by: Span[]; conflict: boolean }>();
  const byCreative = new Map<string, T[]>();
  for (const r of rows) if (r.creative_id && isImport(r)) byCreative.set(r.creative_id, [...(byCreative.get(r.creative_id) ?? []), r]);
  for (const list of byCreative.values()) {
    if (list.length < 2) continue;
    for (const a of list) {
      const sa = { start: day(a.period_start), end: day(a.period_end) };
      const by: Span[] = [];
      let conflict = false;
      for (const b of list) {
        if (a === b) continue;
        const sb = { start: day(b.period_start), end: day(b.period_end) };
        if (sa.start === sb.start && sa.end === sb.end) continue;
        if (!overlaps(sa, sb) || !outranks(sb, sa)) continue;
        by.push(sb);
        if (!(sb.start <= sa.start && sb.end >= sa.end)) conflict = true;
      }
      if (by.length) out.set(a, { by, conflict });
    }
  }
  return out;
}

/** Marca `superseded_by` (e `overlap_conflict`) nos registros importados que têm um maior sobreposto no mesmo anúncio. */
export function markSuperseded<T extends PeriodRowLike>(rows: T[]): Array<T & { superseded_by?: Span[]; overlap_conflict?: boolean }> {
  const s = supersession(rows);
  return rows.map((r) => { const x = s.get(r); return x ? { ...r, superseded_by: x.by, ...(x.conflict ? { overlap_conflict: true } : {}) } : r; });
}

export type Selectable = Datable & { superseded_by?: Span[] | null };

/**
 * Registros do período (regras 1 e 3). `partial` = cruzam a borda (não
 * entram); `superseded` = contidos num registro maior do mesmo anúncio que
 * também está no período (não entram, para não contar duas vezes).
 */
export function selectForRange<T extends Selectable>(rows: T[], range: { all?: boolean; from: string; to: string }): { rows: T[]; partial: T[]; superseded: T[] } {
  const inRange = (s: Span) => range.all || spanInside(s, range.from, range.to);
  const inside: T[] = [], partial: T[] = [], superseded: T[] = [];
  for (const r of rows) {
    const s = spanOf(r);
    if (!inRange(s)) { if (!range.all && overlaps(s, { start: range.from, end: range.to })) partial.push(r); continue; }
    if (r.superseded_by?.some(inRange)) { superseded.push(r); continue; }
    inside.push(r);
  }
  return { rows: inside, partial, superseded };
}

/** Registros que contam no acumulado (campanha completa). */
export const accumulatedRows = <T extends Selectable>(rows: T[]) => selectForRange(rows, { all: true, from: ALL_RANGE_FROM, to: ALL_RANGE_TO }).rows;

// ------------------------------------------------------------------ alcance

/**
 * Regra 4: alcance é único por pessoa — não se soma o MESMO anúncio (ou
 * conjunto/campanha de lançamentos antigos) em períodos diferentes. Entre
 * anúncios diferentes do mesmo período continua a soma rotulada "Alcance (soma)".
 */
export function reachSummable(rows: object[]): boolean {
  const seen = new Set<string>();
  for (const r of rows) {
    const x = r as Record<string, unknown>;
    if (Array.isArray(x.unknown) && (x.unknown as string[]).includes("reach")) continue;
    const keys = Array.isArray(x.reach_keys) ? (x.reach_keys as string[]) : Number(x.reach ?? 0) > 0 ? [String(x.creative_id || x.ad_set_id || `c:${x.campaign_id ?? ""}`)] : [];
    for (const k of keys) { if (seen.has(k)) return false; seen.add(k); }
  }
  return true;
}

export const REACH_NOT_SUMMABLE = "não somável entre períodos";

// ------------------------------------------------------------------ textos

/** "Resultados de dezembro de 2026" · "Resultados acumulados (campanha completa)" · "Resultados de 01/12/2026 a 10/12/2026". */
export function resultsCaption(range: ResultsRange): string {
  if (range.all) return "Resultados acumulados (campanha completa)";
  if (range.error) return "Período dos resultados incompleto";
  return range.from.slice(0, 7) === range.to.slice(0, 7) && range.from.endsWith("-01") && range.to === lastDayOf(range.from.slice(0, 7))
    ? `Resultados de ${range.label.toLocaleLowerCase("pt-BR")}`
    : `Resultados de ${range.label}`;
}

export const NO_RESULTS_IN_PERIOD = "Sem resultados registrados neste período";

/** Aviso dos registros que cruzam a borda (null se não houver). */
export function partialNote(n: number): string | null {
  if (!n) return null;
  return `${n} registro(s) de resultados começam antes ou terminam depois deste período e não foram incluídos — os valores não são divididos entre dias. Para separar por mês, importe os resultados de cada mês.`;
}
