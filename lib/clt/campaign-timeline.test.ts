import { describe, expect, it } from "vitest";
import { campaignVersions, compareAdRates, compareTotals, compareVerdict, metricValue, monthlyBreakdown, monthOfRow, rowsOfMonth, rowsOfRange, versionAt, versionBuckets } from "./campaign-timeline";
import { detectChanges, changesByVersion, validateChangeInput, type CampaignChange } from "./campaign-changes";
import { clearScopeBounds, summarizeClearPreview } from "./clear-results";
import { levelTotals } from "./result-metrics";
import { periodMetrics, spanInPeriod } from "./report-period";
import { buildHistoryFacts, filterFacts, campaignEvolution } from "./history";

/** Mesma campanha em novembro e dezembro: resultados por mês, versão e comparação — sem inventar nada. */
const row = (id: string, start: string, end: string, spend: number, messages: number, source: "import" | "manual_update" = "import", extra: Record<string, number> = {}) =>
  ({ id: `period:${id}`, campaign_id: "c", ad_set_id: "s", creative_id: "a", entry_date: end, period_start: start, period_end: end, source, spent_amount: spend, messages, ...extra });

const nov = row("n", "2026-11-01", "2026-11-30", 300, 30, "import", { impressions: 10000 });
const dec = row("d", "2026-12-01", "2026-12-02", 120, 20, "manual_update");
const cross = row("x", "2026-11-20", "2026-12-03", 50, 5, "manual_update");
const importCross = row("i", "2026-10-25", "2026-11-05", 70, 7, "import");

describe("mês de cada resultado", () => {
  it("dentro do mês → o mês; importado atravessando meses → mês final; diferença acumulada atravessando meses → sem mês", () => {
    expect(monthOfRow(nov)).toBe("2026-11");
    expect(monthOfRow(dec)).toBe("2026-12");
    expect(monthOfRow(importCross)).toBe("2026-11");
    expect(monthOfRow(cross)).toBeNull();
  });

  it("mês a mês + sem mês definido + acumulado (o acumulado soma tudo uma única vez)", () => {
    const b = monthlyBreakdown([nov, dec, cross]);
    expect(b.months.map((m) => [m.month, m.totals.spent, m.totals.messages])).toEqual([["2026-11", 300, 30], ["2026-12", 120, 20]]);
    expect(b.unattributed.rows).toHaveLength(1);
    expect(b.accumulated.spent).toBe(470);
    expect(b.accumulated.messages).toBe(55);
    expect(rowsOfMonth([nov, dec, cross], "2026-12")).toMatchObject({ rows: [dec], unattributed: [cross] });
  });

  it("intervalo personalizado: só o que está inteiro dentro; o resto é parcial", () => {
    const r = rowsOfRange([nov, dec, cross], "2026-11-15", "2026-12-31");
    expect(r.rows).toEqual([dec, cross]);
    expect(r.partial).toEqual([nov]);
  });
});

describe("relatórios respeitam o período", () => {
  it("diferença acumulada que atravessa meses NÃO entra no mês final (fica em partial)", () => {
    expect(spanInPeriod({ start: "2026-11-20", end: "2026-12-03" }, { kind: "month", month: "2026-12" })).toBe("in");
    expect(spanInPeriod({ start: "2026-11-20", end: "2026-12-03" }, { kind: "month", month: "2026-12" }, { strict: true })).toBe("partial");
    const results = [
      { id: "update:c:2026-11-20:2026-12-03", campaign_id: "c", entry_date: "2026-12-03", period_start: "2026-11-20", spent_amount: 50, generated_revenue: 0, views: 0, impressions: 0, thruplays: 0, messages: 5, sales: 0 },
      { id: "update:c:2026-12-01:2026-12-02", campaign_id: "c", entry_date: "2026-12-02", period_start: "2026-12-01", spent_amount: 120, generated_revenue: 0, views: 0, impressions: 0, thruplays: 0, messages: 20, sales: 0 },
      { id: "import:c:2026-10-25:2026-11-05", campaign_id: "c", entry_date: "2026-11-05", period_start: "2026-10-25", spent_amount: 70, generated_revenue: 0, views: 0, impressions: 0, thruplays: 0, messages: 7, sales: 0 },
    ];
    const m = periodMetrics({ period: { kind: "month", month: "2026-12" }, campaignIds: new Set(["c"]), results, messaging: [] });
    expect(m).toMatchObject({ gasto: 120, messages: 20, partial: 1 });
    // Importado atravessando meses segue a regra de sempre (mês final).
    expect(periodMetrics({ period: { kind: "month", month: "2026-11" }, campaignIds: new Set(["c"]), results, messaging: [] })).toMatchObject({ gasto: 70, partial: 1 });
    // Nov–Dez inteiros: tudo entra uma vez.
    expect(periodMetrics({ period: { kind: "months", from: "2026-10", to: "2026-12" }, campaignIds: new Set(["c"]), results, messaging: [] }).gasto).toBe(240);
    expect(periodMetrics({ period: { kind: "all" }, campaignIds: new Set(["c"]), results, messaging: [] }).gasto).toBe(240);
  });

  it("histórico mensal: atualização que atravessa meses fica fora do mês e da evolução", () => {
    const input = {
      campaigns: [{ id: "c", company_id: "co", name: "C", objective: "mensagens", starts_on: "2026-11-01", ends_on: "2026-12-31", campaign_status: "ativa" }],
      adSets: [{ id: "s", campaign_id: "c", name: "S", result_type: null }],
      periodMetrics: [
        { campaign_id: "c", ad_set_id: "s", creative_id: "a", period_start: "2026-11-20", period_end: "2026-12-03", spend: 50, conversations: 5, sales: null, revenue: null, impressions: null, source: "manual_update" },
        { campaign_id: "c", ad_set_id: "s", creative_id: "a", period_start: "2026-12-01", period_end: "2026-12-02", spend: 120, conversations: 20, sales: null, revenue: null, impressions: null, source: "manual_update" },
      ],
      adLevelEntries: [], campaignEntries: [],
    };
    const { facts } = buildHistoryFacts(input as never);
    const dec2 = filterFacts(facts, { kind: "month", month: "2026-12" });
    expect(dec2.facts.map((f) => f.m.spend)).toEqual([120]);
    expect(dec2.partial).toHaveLength(1);
    expect(campaignEvolution(facts, "c").map((e) => [e.month, e.summary.totals.spend])).toEqual([["2026-12", 120]]);
    expect(filterFacts(facts, { kind: "all" }).facts).toHaveLength(2);
  });
});

describe("versões da mesma campanha", () => {
  const versions = campaignVersions("2026-11-01", [{ id: "v2", version_number: 2, label: "Dezembro: vídeo novo + público 25-55", starts_on: "2026-12-01" }]);

  it("versão 1 = período original; cada versão termina na véspera da seguinte", () => {
    expect(versions.map((v) => [v.number, v.start, v.end])).toEqual([[1, "2026-11-01", "2026-11-30"], [2, "2026-12-01", null]]);
    expect(versionAt(versions, "2026-11-15")?.number).toBe(1);
    expect(versionAt(versions, "2026-12-02")?.number).toBe(2);
    expect(campaignVersions("2026-11-01", []).map((v) => v.label)).toEqual(["Versão 1 (original)"]);
  });

  it("resultados por versão usam só os períodos correspondentes; o que atravessa a troca fica à parte", () => {
    const b = versionBuckets([nov, dec, cross], versions);
    expect(b.buckets.map((x) => [x.version.number, x.totals.spent])).toEqual([[1, 300], [2, 120]]);
    expect(b.crossing).toEqual([cross]);
  });

  it("comparação entre versões: variação % e 'sem dados' quando não há base (nada estimado)", () => {
    const b = versionBuckets([nov, dec], versions);
    const t = compareTotals({ totals: b.buckets[0].totals, rows: b.buckets[0].rows }, { totals: b.buckets[1].totals, rows: b.buckets[1].rows });
    const get = (k: string) => t.find((r) => r.key === k)!;
    expect(get("spent")).toMatchObject({ a: 300, b: 120, diff: -180, pct: -60 });
    expect(get("messages")).toMatchObject({ a: 30, b: 20, pct: -33.3 });
    expect(get("impressions")).toMatchObject({ a: 10000 });
    // Selecão sem nenhum registro: tudo "—" (null), nunca 0 inventado.
    const empty = compareTotals({ totals: levelTotals([]), rows: 0 }, { totals: b.buckets[1].totals, rows: 1 });
    expect(empty.every((r) => r.a === null && r.pct === null)).toBe(true);
    expect(metricValue(levelTotals([]), "spent", 0)).toBeNull();
  });
});

describe("histórico de alterações", () => {
  it("detecta só os campos que mudaram, com categoria (público, localização, faixa etária, vídeo, texto…)", () => {
    const set = detectChanges("conjunto", { name: "S", location: "Londrina", age_min: 25, age_max: 45, saved_audience_id: "a1" }, { name: "S", location: "Curitiba", age_min: 25, age_max: "55", saved_audience_id: "a2" }, (c, v) => (c === "saved_audience_id" ? (v === "a1" ? "Público Nov" : "Público Dez") : null));
    expect(set).toEqual([
      { category: "publico", field_label: "Público vinculado", old_value: "Público Nov", new_value: "Público Dez" },
      { category: "localizacao", field_label: "Localização", old_value: "Londrina", new_value: "Curitiba" },
      { category: "faixa_etaria", field_label: "Idade máxima", old_value: "45", new_value: "55" },
    ]);
    const ad = detectChanges("anuncio", { format: "video", asset_url: "https://a/1", primary_text: "A" }, { format: "video", asset_url: "https://a/2", primary_text: "B" });
    expect(ad.map((c) => c.category)).toEqual(["video", "texto"]);
    const cmp = detectChanges("campanha", { campaign_status: "ativa", daily_budget: "30.00", objective: "mensagens" }, { campaign_status: "pausada", daily_budget: 30, objective: "mensagens" });
    expect(cmp).toEqual([{ category: "status", field_label: "Status", old_value: "Ativa", new_value: "Pausada" }]);
  });

  it("agrupa por versão pela data (versão em vigor) e valida o registro manual", () => {
    const versions = campaignVersions("2026-11-01", [{ id: "v2", version_number: 2, label: null, starts_on: "2026-12-01" }]);
    const base = { campaign_id: "c", ad_set_id: null, creative_id: null, target_level: "campanha" as const, target_name: "C", field_label: null, old_value: null, new_value: "x", notes: null, origin: "meta_ads" as const, created_by_name: null, created_at: "2026-12-01T00:00:00Z" };
    const changes: CampaignChange[] = [{ ...base, id: "1", category: "video", changed_on: "2026-12-01", version_id: "v2" }, { ...base, id: "2", category: "publico", changed_on: "2026-11-10", version_id: null }];
    expect(changesByVersion(changes, versions).map((g) => [g.version.number, g.changes.map((c) => c.id)])).toEqual([[2, ["1"]], [1, ["2"]]]);
    expect(validateChangeInput({ category: "video", level: "anuncio", changedOn: "2026-12-01", newValue: "Vídeo novo" }, "2026-12-03")).toBeNull();
    expect(validateChangeInput({ category: "video", level: "anuncio", changedOn: "2026-12-09", newValue: "x" }, "2026-12-03")).toMatch(/futuro/);
    expect(validateChangeInput({ category: "xx", level: "anuncio", changedOn: "2026-12-01", newValue: "x" }, "2026-12-03")).toMatch(/tipo/);
    expect(validateChangeInput({ category: "video", level: "anuncio", changedOn: "2026-12-01" }, "2026-12-03")).toMatch(/Descreva/);
  });
});

describe("limpar resultados — escopo e prévia", () => {
  it("limites: tudo, mês (último dia correto) e período; inválido = undefined", () => {
    expect(clearScopeBounds({ campaignId: "c", mode: "all" })).toBeNull();
    expect(clearScopeBounds({ campaignId: "c", mode: "month", month: "2026-02" })).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(clearScopeBounds({ campaignId: "c", mode: "range", from: "2026-12-05", to: "2026-12-01" })).toBeUndefined();
    expect(clearScopeBounds({ campaignId: "c", mode: "month" })).toBeUndefined();
  });

  it("prévia: ids confirmáveis não incluem os parciais; totais somados", () => {
    const p = summarizeClearPreview({
      metrics: [{ id: "m1", period_start: "2026-12-01", period_end: "2026-12-02", source: "manual_update", spend: "120.50", conversations: 20 }],
      level_results: [{ id: "l1", entry_date: "2026-12-01", spend: 10, conversations: 1 }],
      campaign_entries: [], reconciliations: [{ id: "r1", period_start: "2026-12-01", period_end: "2026-12-31", reported_spend: 200 }],
      updates: 2, partial: [{ id: "x1", period_start: "2026-11-20", period_end: "2026-12-03", spend: 50 }], campaign_totals: { spent_amount: 0, messages: 0, sales: 0, views: 0 },
    });
    expect(p.ids).toEqual(["m1", "l1", "r1"]);
    expect(p.totals).toEqual({ records: 3, spend: 130.5, conversations: 21 });
    expect(p.partial.map((x) => x.id)).toEqual(["x1"]);
    expect(p.campaignTotals).toBeNull();
    expect(p.updates).toBe(2);
  });
});

describe("comparação: engajamento, taxas por anúncio e conclusão", () => {
  const a1 = { ...row("a1", "2026-11-01", "2026-11-30", 300, 30, "import", { reactions: 100, comments: 10, shares: 5, saves: 4, new_followers: 3 }), hook_rate: 30, hold_rate: 10 };
  const b1 = { ...row("b1", "2026-12-01", "2026-12-15", 200, 40, "import", { reactions: 150, comments: 8, shares: 5, saves: 6, new_followers: 9 }), hook_rate: 35.5, hold_rate: null, unknown: ["hold_rate"] };
  const elig = () => true;

  it("reações, comentários, compartilhamentos, salvamentos e seguidores aparecem com variação", () => {
    const t = compareTotals({ totals: levelTotals([a1], elig), rows: 1 }, { totals: levelTotals([b1], elig), rows: 1 });
    const get = (k: string) => t.find((r) => r.key === k)!;
    expect(get("reactions")).toMatchObject({ a: 100, b: 150, pct: 50, better: "b" });
    expect(get("comments")).toMatchObject({ a: 10, b: 8, better: "a" });
    expect(get("shares")).toMatchObject({ diff: 0, better: null });
    expect(get("saves").b).toBe(6);
    expect(get("new_followers")).toMatchObject({ a: 3, b: 9, pct: 200 });
  });

  it("taxas por anúncio: valor informado (nunca somado), diferença só com os dois lados", () => {
    const r = compareAdRates([a1], [b1], { a: "Vídeo original" });
    expect(r).toEqual([{ creativeId: "a", name: "Vídeo original", hook: { a: 30, b: 35.5, diff: 5.5 }, hold: { a: 10, b: null, diff: null } }]);
    expect(compareAdRates([], [], {})).toEqual([]);
  });

  it("conclusão pelo custo por conversa; sem dados dos dois lados, nada é concluído", () => {
    const t = compareTotals({ totals: levelTotals([a1], elig), rows: 1 }, { totals: levelTotals([b1], elig), rows: 1 });
    expect(compareVerdict(t)).toMatchObject({ tone: "melhor" }); // 10,00 → 5,00
    const worse = compareTotals({ totals: levelTotals([b1], elig), rows: 1 }, { totals: levelTotals([a1], elig), rows: 1 });
    expect(compareVerdict(worse)).toMatchObject({ tone: "pior" });
    const empty = compareTotals({ totals: levelTotals([]), rows: 0 }, { totals: levelTotals([b1], elig), rows: 1 });
    expect(compareVerdict(empty)).toBeNull();
  });
});
