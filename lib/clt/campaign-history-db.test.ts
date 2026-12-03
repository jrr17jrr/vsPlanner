import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { summarizeClearPreview } from "./clear-results";

/**
 * Migration 20261203100000 com as migrations REAIS num Postgres embutido,
 * como `authenticated` com RLS (dados de TESTE — nunca os dados reais):
 *  - "Limpar resultados": prévia não altera nada; a exclusão apaga SÓ os ids
 *    confirmados no escopo (campanha/conjunto/anúncio, mês ou período),
 *    junto com o histórico de "Atualizar resultados" ligado a eles, e
 *    preserva estrutura, públicos, configurações, histórico e versões;
 *  - isolamento por usuário/empresa;
 *  - importador: campanha existente mantém o período original (datas só ampliam)
 *    e reimportar o mesmo período não duplica.
 */
const root = join(__dirname, "../..");
const migration = (name: string) => readFileSync(join(root, "supabase/migrations", name), "utf8");
const NEW = "20261203100000_clt_campaign_history_versions_clear.sql";
const U1 = "11111111-1111-1111-1111-111111111111";
const U2 = "22222222-2222-2222-2222-222222222222";
let db: PGlite;
const ids: Record<string, string> = {};

async function asUser<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await fn(); } finally { await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false);"); }
}
const one = async (sql: string, params: unknown[] = []) => (await db.query<{ id: string }>(sql, params)).rows[0].id;
const count = async (table: string, where = "true", params: unknown[] = []) => Number((await db.query<{ n: number }>(`select count(*)::int as n from ${table} where ${where}`, params)).rows[0].n);
const clear = (uid: string, args: { campaign: string; set?: string | null; ad?: string | null; from?: string | null; to?: string | null; confirm?: string[] | null; totals?: boolean }) =>
  asUser(uid, async () => (await db.query<{ r: unknown }>("select public.clt_clear_results($1, $2, $3, $4, $5, $6, $7, $8) as r",
    [ids.company, args.campaign, args.set ?? null, args.ad ?? null, args.from ?? null, args.to ?? null, args.confirm ?? null, args.totals ?? false])).rows[0].r);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role authenticated nologin; create role anon nologin;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;
    grant usage on schema public to authenticated, anon;
    alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
    create table public.profiles (id uuid primary key references auth.users(id), name text not null);
    create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
  `);
  await db.exec(migration("014_clt_traffic_management.sql").split("-- Dados iniciais")[0]);
  for (const m of ["025_clt_traffic_management.sql", "20261021_campaign_created_in_meta.sql", "20261030110000_clt_smart_import.sql", "20261104110000_clt_ad_result_updates.sql", "20261105100000_clt_ad_result_period_edit.sql", "20261106100000_clt_ad_engagement_video_metrics.sql", "20261108100000_clt_ad_hook_hold_rates.sql", "20261109100000_clt_registered_info.sql", "20261117110000_clt_ad_post_links_video_metrics.sql"]) await db.exec(migration(m));
  await db.exec(migration(NEW));
  await db.exec(migration(NEW)); // idempotente
  await db.exec(`insert into auth.users values ('${U1}'), ('${U2}'); insert into public.profiles values ('${U1}', 'Dono'), ('${U2}', 'Outro');`);

  ids.company = await one(`insert into clt_companies (user_id, name) values ($1, 'AIV') returning id`, [U1]);
  ids.campaign = await one(`insert into clt_campaigns (user_id, company_id, name, objective, starts_on, ends_on, campaign_status, spent_amount, messages) values ($1, $2, 'Mensagens', 'mensagens', '2026-11-01', '2026-11-30', 'ativa', 999, 9) returning id`, [U1, ids.company]);
  ids.set = await one(`insert into clt_ad_sets (user_id, campaign_id, name, location) values ($1, $2, 'Local', 'Londrina') returning id`, [U1, ids.campaign]);
  ids.ad1 = await one(`insert into clt_ad_creatives (user_id, ad_set_id, name, format) values ($1, $2, 'Vídeo novembro', 'video') returning id`, [U1, ids.set]);
  ids.ad2 = await one(`insert into clt_ad_creatives (user_id, ad_set_id, name) values ($1, $2, 'Imagem') returning id`, [U1, ids.set]);
  const metric = (ad: string, start: string, end: string, spend: number, source = "import") => one(`insert into clt_ad_period_metrics (user_id, company_id, campaign_id, ad_set_id, creative_id, period_start, period_end, spend, conversations, source) values ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9) returning id`, [U1, ids.company, ids.campaign, ids.set, ad, start, end, spend, source]);
  ids.nov = await metric(ids.ad1, "2026-11-01", "2026-11-30", 300);
  ids.cross = await metric(ids.ad2, "2026-11-25", "2026-12-02", 40, "manual_update");
  // Dezembro via "Atualizar resultados" (cria o histórico ligado ao registro).
  ids.dec = await asUser(U1, async () => (await db.query<{ r: { metric_id: string } }>("select public.clt_apply_ad_result_update($1, null, '2026-12-01', '2026-12-02', $2::jsonb, '{}', '{}', $2::jsonb, 'Dono') as r", [ids.ad1, JSON.stringify({ spend: 120, conversations: 20 })])).rows[0].r.metric_id);
  ids.level = await one(`insert into clt_ad_level_results (user_id, campaign_id, ad_set_id, creative_id, entry_date, spent_amount) values ($1, $2, $3, $4, '2026-10-10', 10) returning id`, [U1, ids.campaign, ids.set, ids.ad2]);
  ids.entry = await one(`insert into clt_campaign_result_entries (user_id, campaign_id, entry_date, spent_amount) values ($1, $2, '2026-12-01', 5) returning id`, [U1, ids.campaign]);
  ids.rec = await one(`insert into clt_campaign_reconciliations (user_id, company_id, campaign_id, period_start, period_end, reported_spend) values ($1, $2, $3, '2026-12-01', '2026-12-31', 200) returning id`, [U1, ids.company, ids.campaign]);
  // Histórico e versão (como o Planner grava, com RLS).
  await asUser(U1, async () => {
    ids.version = (await db.query<{ id: string }>(`insert into clt_campaign_versions (user_id, company_id, campaign_id, version_number, label, starts_on) values ($1, $2, $3, 2, 'Dezembro', '2026-12-01') returning id`, [U1, ids.company, ids.campaign])).rows[0].id;
    await db.query(`insert into clt_campaign_changes (user_id, company_id, campaign_id, creative_id, target_level, category, old_value, new_value, changed_on, version_id, origin) values ($1, $2, $3, $4, 'anuncio', 'video', 'Vídeo novembro', 'Vídeo Natal', '2026-12-01', $5, 'meta_ads')`, [U1, ids.company, ids.campaign, ids.ad1, ids.version]);
  });
  // Outro usuário com a própria empresa.
  ids.company2 = await one(`insert into clt_companies (user_id, name) values ($1, 'Outra') returning id`, [U2]);
  ids.campaign2 = await one(`insert into clt_campaigns (user_id, company_id, name, objective, starts_on, ends_on, campaign_status) values ($1, $2, 'Dela', 'mensagens', '2026-11-01', '2026-11-30', 'ativa') returning id`, [U2, ids.company2]);
}, 90_000);

describe("clt_clear_results — prévia e exclusão (dados de teste)", () => {
  it("prévia do mês de dezembro: lista o que será excluído, mostra os parciais e NÃO altera nada", async () => {
    const before = await count("clt_ad_period_metrics");
    const p = summarizeClearPreview(await clear(U1, { campaign: ids.campaign, from: "2026-12-01", to: "2026-12-31" }));
    expect(p.metrics.map((m) => m.id)).toEqual([ids.dec]);
    expect(p.campaignEntries.map((m) => m.id)).toEqual([ids.entry]);
    expect(p.reconciliations.map((m) => m.id)).toEqual([ids.rec]);
    expect(p.partial.map((m) => m.id)).toEqual([ids.cross]);
    expect(p.updates).toBe(1);
    expect(p.ids.sort()).toEqual([ids.dec, ids.entry, ids.rec].sort());
    expect(await count("clt_ad_period_metrics")).toBe(before);
    expect(await count("clt_ad_result_updates")).toBe(1);
  });

  it("exclusão: só os confirmados no escopo; ids fora do escopo são ignorados; estrutura e histórico preservados", async () => {
    const r = await clear(U1, { campaign: ids.campaign, from: "2026-12-01", to: "2026-12-31", confirm: [ids.dec, ids.entry, ids.rec, ids.nov /* fora do mês */] }) as Record<string, number>;
    expect(r).toMatchObject({ metrics: 1, campaign_entries: 1, reconciliations: 1, updates: 1, level_results: 0 });
    expect(await count("clt_ad_period_metrics", "id = $1", [ids.nov])).toBe(1);
    expect(await count("clt_ad_period_metrics", "id = $1", [ids.cross])).toBe(1);
    expect(await count("clt_ad_period_metrics", "id = $1", [ids.dec])).toBe(0);
    expect(await count("clt_ad_result_updates")).toBe(0);
    for (const [t, id] of [["clt_campaigns", ids.campaign], ["clt_ad_sets", ids.set], ["clt_ad_creatives", ids.ad1], ["clt_ad_creatives", ids.ad2], ["clt_campaign_versions", ids.version]] as const) expect(await count(t, "id = $1", [id])).toBe(1);
    expect(await count("clt_campaign_changes", "campaign_id = $1", [ids.campaign])).toBe(1);
    expect(Number((await db.query<{ s: number }>("select spent_amount::float8 as s from clt_campaigns where id = $1", [ids.campaign])).rows[0].s)).toBe(999);
  });

  it("escopo de UM anúncio: limpa só os resultados dele (inclusive lançamento antigo)", async () => {
    const p = summarizeClearPreview(await clear(U1, { campaign: ids.campaign, set: ids.set, ad: ids.ad2 }));
    expect(p.ids.sort()).toEqual([ids.cross, ids.level].sort());
    expect(p.campaignEntries).toEqual([]);
    await clear(U1, { campaign: ids.campaign, set: ids.set, ad: ids.ad2, confirm: p.ids });
    expect(await count("clt_ad_period_metrics", "creative_id = $1", [ids.ad2])).toBe(0);
    expect(await count("clt_ad_level_results")).toBe(0);
    expect(await count("clt_ad_period_metrics", "creative_id = $1", [ids.ad1])).toBe(1);
  });

  it("isolamento: outro usuário não vê nem limpa a campanha; não grava histórico nela", async () => {
    await expect(clear(U2, { campaign: ids.campaign })).rejects.toThrow(/Campanha não encontrada/);
    await expect(asUser(U2, () => db.query(`insert into clt_campaign_changes (user_id, company_id, campaign_id, target_level, category, changed_on) values ($1, $2, $3, 'campanha', 'status', '2026-12-01')`, [U2, ids.company, ids.campaign]))).rejects.toThrow();
    expect(await asUser(U2, async () => (await db.query("select * from clt_campaign_changes")).rows.length)).toBe(0);
    expect(await asUser(U2, async () => (await db.query("select * from clt_campaign_versions")).rows.length)).toBe(0);
    // Sem sessão: recusado.
    await expect(db.query("select public.clt_clear_results($1, $2)", [ids.company, ids.campaign])).rejects.toThrow(/Sessão inválida/);
  });

  it("tudo da campanha + totais digitados (só se pedido): zera e preserva o resto", async () => {
    const p = summarizeClearPreview(await clear(U1, { campaign: ids.campaign }));
    expect(p.campaignTotals).toMatchObject({ spent_amount: 999, messages: 9 });
    expect(p.ids).toEqual([ids.nov]);
    await clear(U1, { campaign: ids.campaign, confirm: p.ids, totals: true });
    expect(await count("clt_ad_period_metrics", "campaign_id = $1", [ids.campaign])).toBe(0);
    expect(Number((await db.query<{ s: number }>("select spent_amount::float8 as s from clt_campaigns where id = $1", [ids.campaign])).rows[0].s)).toBe(0);
    expect(await count("clt_campaign_changes")).toBe(1);
    expect(await count("clt_campaign_versions")).toBe(1);
  });
});

describe("clt_import_bundle — continuidade da campanha", () => {
  it("campanha existente importada em dezembro mantém o início de novembro (datas só ampliam) e reimportar não duplica", async () => {
    const payload = (spend: number) => JSON.stringify({
      source_format: "text", period: { start: "2026-12-01", end: "2026-12-02" }, audiences: [],
      campaigns: [{ existing_id: ids.campaign, name: "Mensagens", starts_on: "2026-12-01", ends_on: "2026-12-31", budget_type: "total", campaign_status: "ativa", status_explicit: false,
        ad_sets: [{ existing_id: ids.set, name: "Local", ads: [{ existing_id: ids.ad1, name: "Vídeo novembro", metrics: { spend, conversations: 3 } }] }] }],
    });
    await asUser(U1, () => db.query("select public.clt_import_bundle($1, $2::jsonb)", [ids.company, payload(80)]));
    await asUser(U1, () => db.query("select public.clt_import_bundle($1, $2::jsonb)", [ids.company, payload(70)]));
    const c = (await db.query<{ s: string; e: string }>("select starts_on::text as s, ends_on::text as e from clt_campaigns where id = $1", [ids.campaign])).rows[0];
    expect(c).toEqual({ s: "2026-11-01", e: "2026-12-31" });
    const rows = (await db.query<{ spend: number }>("select spend::float8 as spend from clt_ad_period_metrics where creative_id = $1 and period_start = '2026-12-01'", [ids.ad1])).rows;
    expect(rows).toEqual([{ spend: 70 }]);
  });
});
