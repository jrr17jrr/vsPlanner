import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Importador (CLT e MKT) de ponta a ponta com banco em memória que imita
 * `clt_apply_ad_result_update`: totais acumulados gravam só a diferença,
 * importar de novo não duplica, correção para menos ajusta, período existente
 * é substituído, e o histórico de alterações é registrado automaticamente.
 */
type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
let seq = 0;

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let single = false;
  let op: "select" | "insert" | "update" | "delete" = "select";
  let payload: Row | Row[] | null = null;
  const rows = () => (tables[table] ??= []);
  const b = {
    select: () => b,
    insert: (p: Row | Row[]) => { op = "insert"; payload = p; return b; },
    update: (p: Row) => { op = "update"; payload = p; return b; },
    delete: () => { op = "delete"; return b; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
    in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return b; },
    order: () => b,
    limit: () => b,
    single: () => { single = true; return b; },
    maybeSingle: () => { single = true; return b; },
    then: (resolve: (v: unknown) => void) => {
      if (op === "insert") {
        const list = (Array.isArray(payload) ? payload : [payload!]).map((p) => ({ id: `${table}-${++seq}`, ...p }));
        rows().push(...list);
        return resolve({ data: single ? list[0] : list, error: null });
      }
      const out = rows().filter((r) => filters.every((f) => f(r)));
      if (op === "update") { out.forEach((r) => Object.assign(r, payload)); return resolve({ data: single ? out[0] ?? null : out, error: null }); }
      if (op === "delete") { tables[table] = rows().filter((r) => !out.includes(r)); return resolve({ data: out, error: null }); }
      resolve({ data: single ? out[0] ?? null : out, error: null });
    },
  };
  return b;
}
const USER = "user-1";
const SET = "5e7a0000-0000-4000-8000-000000000001";
const fakeDb = {
  auth: { getUser: async () => ({ data: { user: { id: USER } } }) },
  from: (t: string) => query(t),
  rpc: async (name: string, args: Record<string, unknown>) => {
    rpcCalls.push({ name, args });
    if (name === "clt_apply_ad_result_update") {
      const values = args.p_values as Row;
      const metrics = (tables.clt_ad_period_metrics ??= []);
      if (args.p_metric_id) Object.assign(metrics.find((r) => r.id === args.p_metric_id)!, values);
      else metrics.push({ id: `pm-u${++seq}`, user_id: USER, company_id: "co", campaign_id: "cmp-1", ad_set_id: SET, creative_id: args.p_creative_id, period_start: args.p_period_start, period_end: args.p_period_end, source: "manual_update", ...values });
    }
    return { data: {}, error: null };
  },
};
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => fakeDb }));
vi.mock("@/lib/supabase/clt-scope", () => ({ assertCompanyInModule: async () => true }));

const { previewSmartImportAction, confirmSmartImportAction } = await import("@/lib/supabase/clt-import-actions");
const { updateCltRegisteredInfoAction } = await import("@/lib/supabase/clt-info-actions");
const { currentTotals } = await import("@/lib/clt/ad-result-update");
const { mergeAdLevelResults } = await import("@/lib/clt/ad-metrics");

const AD = "AIV | Vídeo local | Engajamento";
const totalsOfAd = () => currentTotals(mergeAdLevelResults([], tables.clt_ad_period_metrics as never).rows.filter((r) => r.creative_id === "ad-1") as never);
const text = (spend: number, conversations: number) => `Empresa: AIV\nCampanha: AIV | Mensagens\nAnúncio: ${AD}\nInvestimento: ${spend}\nConversas: ${conversations}`;
const NOV = { start: "2026-11-01", end: "2026-11-30" };

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  rpcCalls.length = 0;
  tables.clt_companies = [{ id: "co", name: "AIV", user_id: USER }];
  tables.clt_campaigns = [{ id: "cmp-1", company_id: "co", user_id: USER, name: "AIV | Mensagens", meta_campaign_id: null, starts_on: "2026-10-01", objective: "mensagens" }];
  tables.clt_ad_sets = [{ id: SET, campaign_id: "cmp-1", user_id: USER, name: "Público local", meta_adset_id: null, location: "Londrina", age_min: 25, age_max: 45 }];
  tables.clt_ad_creatives = [{ id: "ad-1", ad_set_id: SET, user_id: USER, name: AD, meta_ad_id: null, format: "video", primary_text: "Texto de novembro" }];
  // Outubro importado por período: 100 de investimento e 10 conversas.
  tables.clt_ad_period_metrics = [{ id: "pm-oct", company_id: "co", campaign_id: "cmp-1", ad_set_id: SET, creative_id: "ad-1", user_id: USER, period_start: "2026-10-01", period_end: "2026-10-31", source: "import", spend: 100, conversations: 10, impressions: 5000 }];
  tables.profiles = [{ id: USER, name: "Gestor" }];
});

describe("Totais acumulados (com período): só a diferença, sem duplicar", () => {
  it("prévia mostra 'Adicionar' e a diferença vai para o período informado (novembro)", async () => {
    const p = await previewSmartImportAction({ companyId: "co", content: text(150, 16), period: NOV, valueMode: "acumulado" });
    expect(p.error).toBeUndefined();
    expect(p.preview!.mode).toBe("metrics_update");
    expect(p.preview!.canImport).toBe(true);
    const [m] = p.preview!.metricChanges!;
    expect(m).toMatchObject({ action: "adicionar", periodStart: "2026-11-01", periodEnd: "2026-11-30" });
    expect(m.changes.find((c) => c.key === "spend")).toMatchObject({ before: 100, after: 150 });
    expect(rpcCalls).toEqual([]);
  });

  it("confirmar 2x com os mesmos totais: a segunda não grava nada (sem duplicar)", async () => {
    const first = await confirmSmartImportAction({ companyId: "co", content: text(150, 16), period: NOV, valueMode: "acumulado", confirmed: [] });
    expect(first.error).toBeUndefined();
    expect((rpcCalls[0].args.p_values as Row).spend).toBe(50);
    expect(totalsOfAd()).toMatchObject({ spend: 150, conversations: 16, impressions: 5000 });

    const again = await confirmSmartImportAction({ companyId: "co", content: text(150, 16), period: NOV, valueMode: "acumulado", confirmed: [] });
    expect(again.error).toMatch(/Há erros/);
    expect(rpcCalls).toHaveLength(1);
    expect(tables.clt_ad_period_metrics).toHaveLength(2);
    expect(totalsOfAd()).toMatchObject({ spend: 150, conversations: 16 });
  });

  it("correção para MENOS no mesmo período: 'Atualizar' ajusta o registro (sem novo registro)", async () => {
    await confirmSmartImportAction({ companyId: "co", content: text(150, 16), period: NOV, valueMode: "acumulado", confirmed: [] });
    const p = await previewSmartImportAction({ companyId: "co", content: text(130, 14), period: NOV, valueMode: "acumulado" });
    expect(p.preview!.metricChanges![0]).toMatchObject({ action: "atualizar" });
    const r = await confirmSmartImportAction({ companyId: "co", content: text(130, 14), period: NOV, valueMode: "acumulado", confirmed: [] });
    expect(r.error).toBeUndefined();
    expect(tables.clt_ad_period_metrics).toHaveLength(2);
    expect(totalsOfAd()).toMatchObject({ spend: 130, conversations: 14 });
  });

  it("métrica não informada é preservada (impressões continuam 5000)", async () => {
    await confirmSmartImportAction({ companyId: "co", content: text(150, 16), period: NOV, valueMode: "acumulado", confirmed: [] });
    expect((rpcCalls[0].args.p_values as Row).impressions).toBeNull();
    expect(totalsOfAd().impressions).toBe(5000);
  });

  it("totais desde o início com período que começa num mês já registrado: a diferença vai só para depois do último dado (novembro não muda)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T12:00:00-03:00"));
    try {
      // Novembro já importado: R$ 500 / 100 conversas. Totais desde o início em 09/12: 100 + 500 + 200 = 800 / 160.
      tables.clt_ad_period_metrics.push({ id: "pm-nov", company_id: "co", campaign_id: "cmp-1", ad_set_id: SET, creative_id: "ad-1", user_id: USER, period_start: "2026-11-01", period_end: "2026-11-30", source: "import", spend: 500, conversations: 100 });
      const period = { start: "2026-11-01", end: "2026-12-09" };
      const p = await previewSmartImportAction({ companyId: "co", content: text(800, 160), period, valueMode: "acumulado" });
      expect(p.preview!.metricChanges![0]).toMatchObject({ action: "adicionar", periodStart: "2026-12-01", periodEnd: "2026-12-09" });
      expect(p.preview!.issues.some((i) => i.id.startsWith("metrics-cross-month"))).toBe(false);
      const r = await confirmSmartImportAction({ companyId: "co", content: text(800, 160), period, valueMode: "acumulado", confirmed: [] });
      expect(r.error).toBeUndefined();
      expect(rpcCalls[0].args).toMatchObject({ p_period_start: "2026-12-01", p_period_end: "2026-12-09" });
      expect(rpcCalls[0].args.p_values as Row).toMatchObject({ spend: 200, conversations: 50 });
      expect(tables.clt_ad_period_metrics.find((m) => m.id === "pm-nov")).toMatchObject({ spend: 500, conversations: 100 });
      // Os mesmos totais de novo: nada a gravar (sem duplicar).
      const again = await confirmSmartImportAction({ companyId: "co", content: text(800, 160), period, valueMode: "acumulado", confirmed: [] });
      expect(again.error).toMatch(/Há erros/);
      expect(rpcCalls).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("totais acumulados com item NOVO: bloqueado (não há total anterior para comparar)", async () => {
    const p = await previewSmartImportAction({ companyId: "co", content: `Campanha: AIV | Mensagens\nConjunto: Público local\nAnúncio: Anúncio novo\nInvestimento: 10`, period: NOV, valueMode: "acumulado" });
    expect(p.preview!.canImport).toBe(false);
    expect(p.preview!.issues.some((i) => i.id.startsWith("cumulative-new"))).toBe(true);
  });
});

describe("Resultados do período: substituir sem duplicar", () => {
  it("mesmo período já importado → 'Substituir', inclusive para menos; continua UM registro", async () => {
    const oct = { start: "2026-10-01", end: "2026-10-31" };
    const p = await previewSmartImportAction({ companyId: "co", content: text(90, 9), period: oct });
    expect(p.preview!.mode).toBe("period_update");
    expect(p.preview!.periodTargets![0]).toMatchObject({ action: "substituir", kind: "update_row" });
    const r = await confirmSmartImportAction({ companyId: "co", content: text(90, 9), period: oct, confirmed: [] });
    expect(r.error).toBeUndefined();
    const again = await confirmSmartImportAction({ companyId: "co", content: text(90, 9), period: oct, confirmed: [] });
    expect(again.error).toMatch(/Há erros/);
    expect(tables.clt_ad_period_metrics).toHaveLength(1);
    expect(tables.clt_ad_period_metrics[0]).toMatchObject({ spend: 90, conversations: 9, impressions: 5000 });
  });

  it("período novo (novembro, sem registro) → 'Adicionar' um registro", async () => {
    const p = await previewSmartImportAction({ companyId: "co", content: text(40, 4), period: NOV });
    expect(p.preview!.periodTargets![0]).toMatchObject({ action: "adicionar", kind: "insert_row" });
  });
});

describe("Histórico de alterações automático (Planner)", () => {
  it("editar localização e faixa etária do conjunto registra antes → depois", async () => {
    const r = await updateCltRegisteredInfoAction({ level: "adSet", id: SET, values: { location: "Curitiba", age_min: "25", age_max: "55" } });
    expect(r.error).toBeUndefined();
    const log = tables.clt_campaign_changes ?? [];
    expect(log.map((c) => [c.category, c.old_value, c.new_value])).toEqual(expect.arrayContaining([["localizacao", "Londrina", "Curitiba"], ["faixa_etaria", "45", "55"]]));
    expect(log.every((c) => c.campaign_id === "cmp-1" && c.company_id === "co" && c.origin === "planner" && c.target_level === "conjunto")).toBe(true);
    // Idade mínima não mudou: não entra no histórico.
    expect(log.some((c) => c.field_label === "Idade mínima")).toBe(false);
  });
});
