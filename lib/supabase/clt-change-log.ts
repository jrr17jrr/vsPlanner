// Usado só por arquivos "use server" (ações do servidor).
import type { SupabaseClient } from "@supabase/supabase-js";
import { detectChanges, type ChangeLevel, type ChangeOrigin } from "@/lib/clt/campaign-changes";
import { todayKeySaoPaulo } from "@/lib/format";

/**
 * Registro AUTOMÁTICO do histórico de alterações (CLT e MKT): lê as linhas
 * antes e depois de uma gravação feita pelo Planner (formulários, "Editar
 * informações", importação) e grava em `clt_campaign_changes` só o que mudou
 * nas colunas acompanhadas. Nunca derruba a gravação principal: sem a
 * migration 20261203100000 (ou com qualquer erro), só não registra.
 */

export type TrackedSnapshot = { campanha: Map<string, Record<string, unknown>>; conjunto: Map<string, Record<string, unknown>>; anuncio: Map<string, Record<string, unknown>> };
const TABLE: Record<ChangeLevel, string> = { campanha: "clt_campaigns", conjunto: "clt_ad_sets", anuncio: "clt_ad_creatives" };
const NONE = ["00000000-0000-0000-0000-000000000000"];

export async function captureTracked(db: SupabaseClient, userId: string, ids: { campaigns?: string[]; sets?: string[]; ads?: string[] }): Promise<TrackedSnapshot> {
  const snap: TrackedSnapshot = { campanha: new Map(), conjunto: new Map(), anuncio: new Map() };
  const load = async (level: ChangeLevel, list: string[] | undefined) => {
    const unique = [...new Set((list ?? []).filter(Boolean))];
    if (!unique.length) return;
    const { data, error } = await db.from(TABLE[level]).select("*").in("id", unique.length ? unique : NONE).eq("user_id", userId);
    if (error) return;
    // Cópia: o "antes" nunca pode mudar junto com a gravação.
    for (const r of (data ?? []) as Array<Record<string, unknown>>) snap[level].set(String(r.id), { ...r });
  };
  try {
    await Promise.all([load("campanha", ids.campaigns), load("conjunto", ids.sets), load("anuncio", ids.ads)]);
  } catch { /* histórico é complementar */ }
  return snap;
}

export async function logTrackedChanges(db: SupabaseClient, userId: string, before: TrackedSnapshot, after: TrackedSnapshot, origin: ChangeOrigin): Promise<number> {
  try {
    // Públicos vinculados: mostra o nome, não o id.
    const audienceIds = new Set<string>();
    for (const m of [before.conjunto, after.conjunto]) for (const r of m.values()) if (r.saved_audience_id) audienceIds.add(String(r.saved_audience_id));
    const audienceName = new Map<string, string>();
    if (audienceIds.size) {
      const { data } = await db.from("clt_audiences").select("id,name").in("id", [...audienceIds]).eq("user_id", userId);
      for (const a of (data ?? []) as Array<{ id: string; name: string }>) audienceName.set(a.id, a.name);
    }
    const resolve = (column: string, v: unknown) => (column === "saved_audience_id" && v ? audienceName.get(String(v)) ?? null : null);

    // Hierarquia para saber campanha/empresa de conjuntos e anúncios.
    const setOf = new Map<string, Record<string, unknown>>([...before.conjunto, ...after.conjunto]);
    const missingSets = [...new Set([...after.anuncio.values()].map((a) => String(a.ad_set_id)).filter((id) => !setOf.has(id)))];
    if (missingSets.length) {
      const { data } = await db.from("clt_ad_sets").select("id,campaign_id,name").in("id", missingSets).eq("user_id", userId);
      for (const s of (data ?? []) as Array<Record<string, unknown>>) setOf.set(String(s.id), s);
    }
    const campaignOf = new Map<string, Record<string, unknown>>([...before.campanha, ...after.campanha]);
    const missingCampaigns = [...new Set([...setOf.values()].map((s) => String(s.campaign_id)).filter((id) => !campaignOf.has(id)))];
    if (missingCampaigns.length) {
      const { data } = await db.from("clt_campaigns").select("id,company_id,name").in("id", missingCampaigns).eq("user_id", userId);
      for (const c of (data ?? []) as Array<Record<string, unknown>>) campaignOf.set(String(c.id), c);
    }
    const { data: profile } = await db.from("profiles").select("name").eq("id", userId).maybeSingle();
    const actor = (profile as { name?: string } | null)?.name ?? null;
    const today = todayKeySaoPaulo();

    const rows: Array<Record<string, unknown>> = [];
    for (const level of ["campanha", "conjunto", "anuncio"] as const) {
      for (const [id, now] of after[level]) {
        const was = before[level].get(id);
        if (!was) continue;
        const found = detectChanges(level, was, now, resolve);
        if (!found.length) continue;
        const set = level === "anuncio" ? setOf.get(String(now.ad_set_id)) : level === "conjunto" ? now : null;
        const campaignId = level === "campanha" ? id : String(set?.campaign_id ?? "");
        const campaign = campaignOf.get(campaignId);
        if (!campaign?.company_id) continue;
        for (const f of found) rows.push({
          user_id: userId, company_id: campaign.company_id, campaign_id: campaignId,
          ad_set_id: level === "conjunto" ? id : level === "anuncio" ? String(now.ad_set_id) : null,
          creative_id: level === "anuncio" ? id : null,
          target_level: level, target_name: String(now.name ?? ""), category: f.category, field_label: f.field_label,
          old_value: f.old_value, new_value: f.new_value, notes: null, changed_on: today, origin, created_by_name: actor,
        });
      }
    }
    if (!rows.length) return 0;
    const { error } = await db.from("clt_campaign_changes").insert(rows);
    if (error) { if (!["42P01", "PGRST205"].includes(String(error.code))) console.error("Histórico de alterações não registrado", error); return 0; }
    return rows.length;
  } catch (e) {
    console.error("Histórico de alterações não registrado", e);
    return 0;
  }
}
