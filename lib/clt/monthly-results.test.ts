import { describe, expect, it } from "vitest";
import { mergeAdLevelResults, type PeriodMetricFullRow } from "./ad-metrics";
import { mergePeriodResults, periodResultsToEntries } from "./period-results";
import { accumulatedResultsPeriod, campaignsWithActivity, costPerMessage, periodMetrics, reachValue, type ReportPeriod } from "./report-period";
import { levelCards, levelTotals } from "./result-metrics";
import { DEFAULT_RESULTS_PERIOD, NO_RESULTS_IN_PERIOD, REACH_NOT_SUMMABLE, accumulatedRows, clampToCampaignStart, markSuperseded, parseResultsPeriodValue, resolveResultsRange, resultsCaption, resultsPeriodValue, selectForRange, type ResultsPeriod } from "./results-period";
import { monthlyBreakdown, monthOfRow } from "./campaign-timeline";

/**
 * Resultados de campanhas por período (cards, telas de campanha/conjunto/
 * anúncio e relatórios) — os cenários obrigatórios, com o exemplo do pedido:
 * novembro R$ 500 / 100 conversas + dezembro R$ 200 / 50 → completo R$ 700 /
 * 150 conversas, custo por conversa R$ 4,67 (700 ÷ 150, nunca média de médias).
 */
const TODAY_MONTH = "2026-12";
const brl = (n: number | null) => (n === null ? "—" : n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/ /g, " "));
let seq = 0;
const row = (over: Partial<PeriodMetricFullRow> & Pick<PeriodMetricFullRow, "campaign_id" | "period_start" | "period_end">): PeriodMetricFullRow => ({
  id: `pm-${++seq}`, ad_set_id: "s1", creative_id: "a1", spend: 0, conversations: 0, sales: null, revenue: null, impressions: null, reach: null, link_clicks: null, leads: null, source: "import", ...over,
});
const NOV = { period_start: "2026-11-01", period_end: "2026-11-30" };
const DEC = { period_start: "2026-12-01", period_end: "2026-12-09" };

// Campanha "prorrogada": começou em novembro, término estendido para dezembro; 2 conjuntos, 3 anúncios.
const STARTS = { c: "2026-11-01", solo: "2026-11-03" };
const multi: PeriodMetricFullRow[] = [
  row({ campaign_id: "c", ad_set_id: "sA", creative_id: "a1", ...NOV, spend: 300, conversations: 60, reach: 4000 }),
  row({ campaign_id: "c", ad_set_id: "sA", creative_id: "a2", ...NOV, spend: 100, conversations: 20, reach: 1500 }),
  row({ campaign_id: "c", ad_set_id: "sB", creative_id: "b1", ...NOV, spend: 100, conversations: 20, reach: 1200 }),
  row({ campaign_id: "c", ad_set_id: "sA", creative_id: "a1", ...DEC, spend: 120, conversations: 30, reach: 2500 }),
  row({ campaign_id: "c", ad_set_id: "sB", creative_id: "b1", ...DEC, spend: 80, conversations: 20, reach: 900 }),
];
// Campanha que começou e terminou no mesmo mês.
const solo = [row({ campaign_id: "solo", ad_set_id: "sS", creative_id: "s1", period_start: "2026-11-03", period_end: "2026-11-20", spend: 90, conversations: 30 })];

const screenRows = (rows: PeriodMetricFullRow[]) => mergeAdLevelResults([], rows, STARTS).rows;
const reportEntries = (rows: PeriodMetricFullRow[]) => periodResultsToEntries(mergePeriodResults([], rows, STARTS).imported);
const onScreen = (rows: PeriodMetricFullRow[], p: ResultsPeriod) => {
  const range = resolveResultsRange(p, TODAY_MONTH);
  const s = selectForRange(screenRows(rows), range);
  return { ...s, totals: levelTotals(s.rows), caption: resultsCaption(range) };
};
const inReport = (rows: PeriodMetricFullRow[], period: ReportPeriod, complete = false, ids = ["c", "solo"]) =>
  periodMetrics({ period, resultsPeriod: complete ? accumulatedResultsPeriod(period) : undefined, campaignIds: new Set(ids), results: reportEntries(rows), messaging: [] });

describe("1–2. campanha no mesmo mês e campanha prorrogada de novembro para dezembro", () => {
  it("1. começou e terminou em novembro: aparece em novembro, some em dezembro, completo = novembro", () => {
    expect(onScreen(solo, { kind: "month", month: "2026-11" }).totals).toMatchObject({ spent: 90, messages: 30 });
    expect(onScreen(solo, { kind: "month", month: "2026-12" }).rows).toHaveLength(0);
    expect(onScreen(solo, { kind: "all" }).totals).toMatchObject({ spent: 90, messages: 30 });
  });

  it("2. prorrogada: é a MESMA campanha nos dois meses; cada mês só com o seu resultado", () => {
    const b = monthlyBreakdown(screenRows(multi));
    expect(b.months.map((m) => [m.month, m.totals.spent, m.totals.messages])).toEqual([["2026-11", 500, 100], ["2026-12", 200, 50]]);
    expect(b.unattributed.rows).toHaveLength(0);
    expect([b.accumulated.spent, b.accumulated.messages]).toEqual([700, 150]);
  });
});

describe("3–5. filtro “Período dos resultados” (cards e telas)", () => {
  it("padrão é “Este mês”; Limpar filtros volta para ele", () => {
    expect(DEFAULT_RESULTS_PERIOD).toEqual({ kind: "this_month" });
    expect(resolveResultsRange(DEFAULT_RESULTS_PERIOD, TODAY_MONTH)).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
    expect(resolveResultsRange({ kind: "last_month" }, "2027-01")).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
    expect(parseResultsPeriodValue(resultsPeriodValue({ kind: "month", month: "2026-10" }), { from: "", to: "" })).toEqual({ kind: "month", month: "2026-10" });
  });

  it("3. só novembro: R$ 500 / 100 conversas / R$ 5,00", () => {
    const nov = onScreen(multi, { kind: "last_month" });
    expect([nov.totals.spent, nov.totals.messages]).toEqual([500, 100]);
    expect(brl(nov.totals.spent / nov.totals.messages)).toBe("R$ 5,00");
    expect(nov.caption).toMatch(/Novembro de 2026/i);
  });

  it("4. só dezembro: R$ 200 / 50 conversas / R$ 4,00 (novembro não vaza para dezembro)", () => {
    const dec = onScreen(multi, { kind: "this_month" });
    expect([dec.totals.spent, dec.totals.messages]).toEqual([200, 50]);
    expect(brl(dec.totals.spent / dec.totals.messages)).toBe("R$ 4,00");
  });

  it("5. campanha completa: R$ 700 / 150 conversas; custo = 700 ÷ 150 = R$ 4,67 (não a média de R$ 5,00 e R$ 4,00)", () => {
    const all = onScreen(multi, { kind: "all" });
    expect([all.totals.spent, all.totals.messages]).toEqual([700, 150]);
    expect(brl(all.totals.spent / all.totals.messages)).toBe("R$ 4,67");
    expect(all.caption).toMatch(/acumulado/i);
  });

  it("alcance único não é somado entre períodos do mesmo anúncio (mostra “não somável”)", () => {
    const nov = onScreen(multi, { kind: "month", month: "2026-11" });
    expect(nov.totals.reachNotSummable).toBe(false); // um registro por anúncio no mês
    const all = onScreen(multi, { kind: "all" });
    expect(all.totals.reachNotSummable).toBe(true); // a1 e b1 têm alcance em novembro E dezembro
    const reachCard = Object.values(levelCards(all.totals)).flat().find((c) => c.key === "reach");
    expect(reachCard).toMatchObject({ value: REACH_NOT_SUMMABLE, muted: true });
    expect(reachValue(inReport(multi, { kind: "all" }))).toBeNull();
  });

  it("personalizado: só registros inteiros dentro; os que cruzam a borda ficam fora (sem rateio) e são avisados", () => {
    const r = onScreen(multi, { kind: "custom", from: "2026-11-15", to: "2026-12-31" });
    expect([r.totals.spent, r.partial.length]).toEqual([200, 3]);
    expect(onScreen(multi, { kind: "custom", from: "2026-12-10", to: "2026-12-01" }).caption).toBeTruthy();
    expect(resolveResultsRange({ kind: "custom", from: "2026-12-10", to: "2026-12-01" }, TODAY_MONTH).error).toMatch(/final/);
  });
});

describe("6–9. importação mês a mês, reimportação, sobreposição e prorrogação", () => {
  it("6. importar dezembro numa campanha existente não altera novembro", () => {
    const onlyNov = multi.filter((r) => r.period_start === NOV.period_start);
    expect(onScreen(onlyNov, { kind: "month", month: "2026-11" }).totals.spent).toBe(500);
    expect(onScreen(multi, { kind: "month", month: "2026-11" }).totals.spent).toBe(500);
  });

  it("7. o mesmo período de novo é UM registro por anúncio (chave anúncio + início + fim no banco): o total não dobra", () => {
    // O banco faz upsert por (creative_id, period_start, period_end); aqui, a última versão substitui a anterior.
    const reimported = multi.map((r) => (r.creative_id === "a1" && r.period_start === DEC.period_start ? { ...r, spend: 130 } : r));
    expect(onScreen(reimported, { kind: "this_month" }).totals.spent).toBe(210);
    expect(onScreen(reimported, { kind: "all" }).totals.spent).toBe(710);
  });

  it("8. período sobreposto (01/11–09/12 com novembro e dezembro já registrados): vale o maior, sem contar em dobro", () => {
    const big = row({ campaign_id: "c", ad_set_id: "sA", creative_id: "a1", period_start: "2026-11-01", period_end: "2026-12-09", spend: 420, conversations: 90 });
    const rows = [...multi, big];
    const marked = markSuperseded(rows);
    expect(marked.filter((r) => r.superseded_by?.length).map((r) => r.creative_id)).toEqual(["a1", "a1"]);
    // Novembro / dezembro continuam com os registros mensais (o grande atravessa meses → fora de cada mês).
    expect(onScreen(rows, { kind: "month", month: "2026-11" }).totals.spent).toBe(500);
    expect(onScreen(rows, { kind: "month", month: "2026-12" }).totals.spent).toBe(200);
    // Completo: a1 conta 420 (o maior) em vez de 300 + 120 + 420.
    expect(onScreen(rows, { kind: "all" }).totals.spent).toBe(420 + 100 + 100 + 80);
    expect(inReport(rows, { kind: "all" }).gasto).toBe(700);
    // Sobreposição parcial (nenhum contém o outro) é sinalizada.
    const partial = markSuperseded([row({ campaign_id: "c", period_start: "2026-11-01", period_end: "2026-11-20" }), row({ campaign_id: "c", period_start: "2026-11-10", period_end: "2026-11-30" })]);
    expect(partial.some((r) => r.overlap_conflict)).toBe(true);
  });

  it("9. prorrogar o término não perde histórico e limita o período ao início real da campanha", () => {
    // Importação 30/10–29/11 de uma campanha que só começou em 01/11 → conta em novembro.
    const early = [row({ campaign_id: "c", period_start: "2026-10-30", period_end: "2026-11-29", spend: 50, conversations: 5 })];
    expect(clampToCampaignStart(early, STARTS)[0].period_start).toBe("2026-11-01");
    expect(monthOfRow({ entry_date: "2026-11-29", period_start: "2026-11-01", period_end: "2026-11-29" })).toBe("2026-11");
    expect(onScreen(early, { kind: "month", month: "2026-11" }).totals.spent).toBe(50);
    // Sem o início, atravessa meses e não é atribuído (nunca rateado).
    expect(selectForRange(mergeAdLevelResults([], early).rows, resolveResultsRange({ kind: "month", month: "2026-11" }, TODAY_MONTH)).partial).toHaveLength(1);
    expect(accumulatedRows(mergeAdLevelResults([], early).rows)).toHaveLength(1);
  });
});

describe("10–12. relatórios", () => {
  it("10. relatório mensal: só o mês, igual às telas", () => {
    const dec = inReport(multi, { kind: "month", month: "2026-12" });
    expect([dec.gasto, dec.messages]).toEqual([200, 50]);
    const nov = inReport(multi.concat(solo), { kind: "month", month: "2026-11" });
    expect([nov.gasto, nov.messages]).toEqual([590, 130]); // c (500/100) + solo (90/30)
  });

  it("11. resultados completos: acumulado do início até o fim do mês do relatório; custo 700 ÷ 150", () => {
    const m = inReport(multi, { kind: "month", month: "2026-12" }, true, ["c"]);
    expect([m.gasto, m.messages]).toEqual([700, 150]);
    expect(brl(m.gasto / m.messages)).toBe("R$ 4,67");
    // Completo até novembro não inclui dezembro.
    expect(inReport(multi, { kind: "month", month: "2026-11" }, true, ["c"]).gasto).toBe(500);
    // Custo por mensagem do relatório usa pontos de mensagens (sem eles: null, nunca inventado).
    expect(costPerMessage(m)).toBeNull();
  });

  it("12. campanha em execução sem resultado no período: listada, com “Sem resultados registrados neste período”", () => {
    const campaigns = [{ id: "c", starts_on: "2026-11-01", ends_on: "2026-12-31" }, { id: "solo", starts_on: "2026-11-03", ends_on: "2026-11-20" }];
    const dec = campaignsWithActivity(campaigns, { kind: "month", month: "2026-12" }, "2026-12-10", reportEntries(multi.concat(solo)));
    expect(dec.map((c) => c.id)).toEqual(["c"]);
    const quiet = periodMetrics({ period: { kind: "month", month: "2026-12" }, campaignIds: new Set(["solo"]), results: reportEntries(solo), messaging: [] });
    expect([quiet.records, quiet.gasto]).toEqual([0, 0]);
    expect(NO_RESULTS_IN_PERIOD).toBe("Sem resultados registrados neste período");
  });
});

describe("13. múltiplos conjuntos e anúncios", () => {
  it("campanha = soma dos conjuntos = soma dos anúncios, em cada período", () => {
    const rows = screenRows(multi);
    for (const p of [{ kind: "month", month: "2026-11" }, { kind: "month", month: "2026-12" }, { kind: "all" }] as ResultsPeriod[]) {
      const range = resolveResultsRange(p, TODAY_MONTH);
      const pick = (f: (r: (typeof rows)[number]) => boolean) => levelTotals(selectForRange(rows.filter(f), range).rows).spent;
      const campaign = pick(() => true);
      expect(pick((r) => r.ad_set_id === "sA") + pick((r) => r.ad_set_id === "sB")).toBe(campaign);
      expect(pick((r) => r.creative_id === "a1") + pick((r) => r.creative_id === "a2") + pick((r) => r.creative_id === "b1")).toBe(campaign);
    }
    expect(levelTotals(selectForRange(rows.filter((r) => r.creative_id === "a2"), resolveResultsRange({ kind: "this_month" }, TODAY_MONTH)).rows).spent).toBe(0);
  });
});
