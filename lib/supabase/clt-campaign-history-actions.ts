"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { todayKeySaoPaulo } from "@/lib/format";
import { validateChangeInput, type ChangeCategory, type ChangeLevel } from "@/lib/clt/campaign-changes";
import { clearScopeBounds, summarizeClearPreview, type ClearPreview, type ClearScope } from "@/lib/clt/clear-results";

/**
 * Histórico de alterações, versões e "Limpar resultados" (CLT e MKT).
 * Tudo conferido no servidor: a campanha precisa ser do usuário logado (e a
 * RLS/função do banco confere de novo).
 */

type State = { error?: string; success?: string };
const MIGRATION = "Aplique no Supabase a migration supabase/migrations/20261203100000_clt_campaign_history_versions_clear.sql para usar o histórico de alterações, as versões e a limpeza de resultados.";
const missing = (code?: string) => ["42P01", "PGRST205", "PGRST202", "42883", "42703", "PGRST204"].includes(String(code));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "") || null;

async function ctx() {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error("Sessão expirada. Entre novamente.");
  return { db: supabase as unknown as SupabaseClient, userId: data.user.id };
}

function refresh() {
  ["/trabalho", "/trabalho/empresas", "/trabalho/campanhas", "/trabalho/relatorios", "/trabalho/analises"].forEach((p) => revalidatePath(p));
  revalidatePath("/trabalho/empresas/[id]", "page");
  revalidatePath("/visionario/mkt", "layout");
}

/** Campanha do usuário (+ conjunto/anúncio, se informados, precisam ser dela). */
async function loadTarget(db: SupabaseClient, userId: string, i: { campaignId: string; adSetId?: string | null; creativeId?: string | null }) {
  if (!UUID.test(i.campaignId) || (i.adSetId && !UUID.test(i.adSetId)) || (i.creativeId && !UUID.test(i.creativeId))) return { error: "Dados inválidos." } as const;
  const { data: campaign } = await db.from("clt_campaigns").select("id,company_id,name,starts_on").eq("id", i.campaignId).eq("user_id", userId).maybeSingle();
  if (!campaign) return { error: "Campanha não encontrada." } as const;
  type Ad = { id: string; name: string; ad_set_id: string };
  let set: { id: string; name: string } | null = null;
  let ad: Ad | null = null;
  if (i.creativeId) {
    const { data } = await db.from("clt_ad_creatives").select("id,name,ad_set_id").eq("id", i.creativeId).eq("user_id", userId).maybeSingle();
    if (!data) return { error: "Anúncio não encontrado." } as const;
    ad = data as unknown as Ad;
  }
  const setId = i.adSetId || ad?.ad_set_id || null;
  if (setId) {
    const { data } = await db.from("clt_ad_sets").select("id,name,campaign_id").eq("id", setId).eq("user_id", userId).maybeSingle();
    if (!data || (data as { campaign_id: string }).campaign_id !== i.campaignId) return { error: "Conjunto não encontrado nesta campanha." } as const;
    if (ad && ad.ad_set_id !== (data as { id: string }).id) return { error: "Anúncio não pertence ao conjunto." } as const;
    set = data as { id: string; name: string };
  }
  return { campaign: campaign as { id: string; company_id: string; name: string; starts_on: string }, set, ad } as const;
}

async function actorName(db: SupabaseClient, userId: string) {
  const { data } = await db.from("profiles").select("name").eq("id", userId).maybeSingle();
  return (data as { name?: string } | null)?.name ?? null;
}

/**
 * Cria (ou reaproveita, se já existir uma começando nesse dia) a versão que
 * começa em `startsOn`. A versão 1 é o período original da campanha (implícita).
 */
async function ensureVersion(db: SupabaseClient, userId: string, campaign: { id: string; company_id: string; starts_on: string }, startsOn: string, label: string | null, notes: string | null, actor: string | null) {
  const { data: list, error } = await db.from("clt_campaign_versions").select("id,version_number,starts_on").eq("campaign_id", campaign.id).eq("user_id", userId);
  if (error) return { error: missing(error.code) ? MIGRATION : error.message } as const;
  const rows = (list ?? []) as Array<{ id: string; version_number: number; starts_on: string }>;
  const sameDay = rows.find((v) => String(v.starts_on).slice(0, 10) === startsOn);
  if (sameDay) return { id: sameDay.id, number: sameDay.version_number, reused: true } as const;
  if (startsOn <= String(campaign.starts_on).slice(0, 10)) return { error: "Uma nova versão precisa começar depois do início da campanha (a versão 1 é o período original)." } as const;
  // Numeração pela ordem das datas: versões inseridas "no meio" são renumeradas para manter a sequência.
  const ordered = [...rows.map((v) => ({ ...v, starts_on: String(v.starts_on).slice(0, 10) })), { id: "", version_number: 0, starts_on: startsOn }].sort((a, b) => a.starts_on.localeCompare(b.starts_on));
  const number = ordered.findIndex((v) => v.id === "") + 2;
  const later = ordered.filter((v) => v.id && v.starts_on > startsOn).sort((a, b) => b.version_number - a.version_number);
  for (const v of later) {
    const { error: e } = await db.from("clt_campaign_versions").update({ version_number: v.version_number + 1000 }).eq("id", v.id).eq("user_id", userId);
    if (e) return { error: e.message } as const;
  }
  const { data: created, error: insErr } = await db.from("clt_campaign_versions").insert({ user_id: userId, company_id: campaign.company_id, campaign_id: campaign.id, version_number: number, label, starts_on: startsOn, notes, created_by_name: actor }).select("id").single();
  if (insErr) return { error: insErr.code === "23505" ? "Já existe uma versão com esse número ou data. Recarregue a página." : insErr.message } as const;
  for (const v of later) {
    const finalNumber = ordered.findIndex((o) => o.id === v.id) + 2;
    await db.from("clt_campaign_versions").update({ version_number: finalNumber }).eq("id", v.id).eq("user_id", userId);
  }
  return { id: (created as { id: string }).id, number, reused: false } as const;
}

export type RegisterChangeInput = {
  campaignId: string;
  level: ChangeLevel;
  adSetId?: string | null;
  creativeId?: string | null;
  category: ChangeCategory;
  fieldLabel?: string;
  oldValue?: string;
  newValue?: string;
  notes?: string;
  changedOn: string;
  /** Marca o início de uma NOVA VERSÃO da estratégia nesta data. */
  newVersion?: { label?: string; notes?: string } | null;
};

/** "Registrar alteração": mudanças feitas direto no Meta Ads (ou qualquer registro manual). */
export async function registerCampaignChangeAction(input: RegisterChangeInput): Promise<State> {
  try {
    const { db, userId } = await ctx();
    const err = validateChangeInput(input, todayKeySaoPaulo());
    if (err) return { error: err };
    if (input.level === "conjunto" && !input.adSetId) return { error: "Escolha o conjunto alterado." };
    if (input.level === "anuncio" && !input.creativeId) return { error: "Escolha o anúncio alterado." };
    const t = await loadTarget(db, userId, { campaignId: input.campaignId, adSetId: input.level === "campanha" ? null : input.adSetId, creativeId: input.level === "anuncio" ? input.creativeId : null });
    if ("error" in t) return { error: t.error };
    const actor = await actorName(db, userId);
    let versionId: string | null = null, versionMsg = "";
    if (input.newVersion) {
      const v = await ensureVersion(db, userId, t.campaign, input.changedOn, clean(input.newVersion.label, 120), clean(input.newVersion.notes, 2000), actor);
      if ("error" in v) return { error: v.error ?? "Não foi possível criar a versão." };
      versionId = v.id;
      versionMsg = v.reused ? ` Vinculada à versão ${v.number}, que já começava nessa data.` : ` Nova versão ${v.number} a partir dessa data — a campanha continua a mesma, com os resultados separados por versão.`;
    }
    const { error } = await db.from("clt_campaign_changes").insert({
      user_id: userId, company_id: t.campaign.company_id, campaign_id: t.campaign.id,
      ad_set_id: input.level === "campanha" ? null : t.set?.id ?? null, creative_id: input.level === "anuncio" ? t.ad?.id ?? null : null,
      target_level: input.level, target_name: input.level === "campanha" ? t.campaign.name : input.level === "conjunto" ? t.set?.name ?? null : t.ad?.name ?? null,
      category: input.category, field_label: clean(input.fieldLabel, 200), old_value: clean(input.oldValue, 4000), new_value: clean(input.newValue, 4000),
      notes: clean(input.notes, 4000), changed_on: input.changedOn, version_id: versionId, origin: "meta_ads", created_by_name: actor,
    });
    if (error) return { error: missing(error.code) ? MIGRATION : error.message };
    refresh();
    return { success: `Alteração registrada.${versionMsg}` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Erro ao registrar a alteração." };
  }
}

/** Nova versão sem detalhar uma alteração específica. */
export async function createCampaignVersionAction(input: { campaignId: string; startsOn: string; label?: string; notes?: string }): Promise<State> {
  try {
    const { db, userId } = await ctx();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startsOn) || input.startsOn > todayKeySaoPaulo()) return { error: "Informe uma data de início válida (até hoje)." };
    const t = await loadTarget(db, userId, { campaignId: input.campaignId });
    if ("error" in t) return { error: t.error };
    const v = await ensureVersion(db, userId, t.campaign, input.startsOn, clean(input.label, 120), clean(input.notes, 2000), await actorName(db, userId));
    if ("error" in v) return { error: v.error ?? "Não foi possível criar a versão." };
    refresh();
    return { success: v.reused ? `Já existia a versão ${v.number} começando nessa data.` : `Versão ${v.number} criada.` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Erro ao criar a versão." };
  }
}

/** Exclui uma alteração registrada (não mexe em resultados nem em versões). */
export async function deleteCampaignChangeAction(id: string): Promise<State> {
  try {
    const { db, userId } = await ctx();
    if (!UUID.test(id)) return { error: "Registro inválido." };
    const { data, error } = await db.from("clt_campaign_changes").delete().eq("id", id).eq("user_id", userId).select("id");
    if (error) return { error: missing(error.code) ? MIGRATION : error.message };
    if (!data?.length) return { error: "Registro não encontrado." };
    refresh();
    return { success: "Registro removido do histórico." };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Erro ao remover." };
  }
}

// ------------------------------------------------------------ limpar resultados

function rpcArgs(scope: ClearScope, companyId: string) {
  const b = clearScopeBounds(scope);
  return { p_company_id: companyId, p_campaign_id: scope.campaignId, p_ad_set_id: scope.adSetId ?? null, p_creative_id: scope.creativeId ?? null, p_from: b?.from ?? null, p_to: b?.to ?? null };
}

/** Prévia: NADA é excluído. */
export async function previewClearResultsAction(scope: ClearScope): Promise<{ error?: string; preview?: ClearPreview }> {
  try {
    const { db, userId } = await ctx();
    const b = clearScopeBounds(scope);
    if (b === undefined) return { error: "Escolha o mês ou o período." };
    const t = await loadTarget(db, userId, scope);
    if ("error" in t) return { error: t.error };
    const { data, error } = await db.rpc("clt_clear_results", { ...rpcArgs(scope, t.campaign.company_id), p_confirm_ids: null, p_include_campaign_totals: false });
    if (error) return { error: missing(error.code) ? MIGRATION : error.message };
    return { preview: summarizeClearPreview(data) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Erro ao preparar a prévia." };
  }
}

/** Exclui SÓ os registros confirmados na prévia (o que entrou depois não é tocado). */
export async function clearResultsAction(scope: ClearScope, confirmIds: string[], includeCampaignTotals = false): Promise<State> {
  try {
    const { db, userId } = await ctx();
    if (clearScopeBounds(scope) === undefined) return { error: "Escolha o mês ou o período." };
    const ids = Array.isArray(confirmIds) ? confirmIds.filter((x) => typeof x === "string" && UUID.test(x)) : [];
    if (!ids.length && !includeCampaignTotals) return { error: "Nenhum registro confirmado para limpar." };
    const t = await loadTarget(db, userId, scope);
    if ("error" in t) return { error: t.error };
    const { data, error } = await db.rpc("clt_clear_results", { ...rpcArgs(scope, t.campaign.company_id), p_confirm_ids: ids, p_include_campaign_totals: !!includeCampaignTotals });
    if (error) return { error: missing(error.code) ? MIGRATION : error.message };
    const r = (data ?? {}) as Record<string, number | boolean>;
    refresh();
    const total = Number(r.metrics ?? 0) + Number(r.level_results ?? 0) + Number(r.campaign_entries ?? 0) + Number(r.reconciliations ?? 0);
    return { success: `Resultados limpos: ${total} registro(s) excluído(s)${Number(r.updates ?? 0) ? ` e ${r.updates} registro(s) de atualização` : ""}${r.campaign_totals_cleared ? "; totais digitados na campanha zerados" : ""}. Campanhas, conjuntos, anúncios, públicos, configurações, histórico e versões foram preservados; os indicadores foram recalculados.` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Erro ao limpar os resultados." };
  }
}
