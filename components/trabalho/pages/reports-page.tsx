import type { SupabaseClient } from "@supabase/supabase-js";
import { PageHeader } from "@/components/shared/page-header";
import { CltReportClient } from "@/components/trabalho/clt-report-client";
import { ModulePendingNotice } from "@/components/trabalho/pages/module-pending-notice";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { withImportedPeriodResults } from "@/lib/supabase/clt-period-results";
import { importedPeriodStart } from "@/lib/clt/period-results";
import { loadHistoryInput } from "@/lib/supabase/clt-history-data";
import { getModuleScope, inList } from "@/lib/supabase/clt-scope";
import { buildHistoryFacts, messagingPoints } from "@/lib/clt/history";
import type { CltModule } from "@/lib/clt/module";
import type { CltCampaignResultEntry } from "@/types/database.types";
import type { FollowerRecord } from "@/lib/clt/followers";
import { sanitizeReportMetrics } from "@/lib/clt/report-metrics";
import type { AdRateRow } from "@/lib/clt/video-rates";

/**
 * Relatórios (PDF) do módulo. Empresas, campanhas, resultados, movimentações
 * e comparativos vêm SÓ das empresas do módulo — relatório do MKT nunca
 * inclui dados do CLT e vice-versa.
 */
export async function CltReportsPage({ module }: { module: CltModule }) {
  const s = await createSupabaseServerClient();
  const db = s as unknown as SupabaseClient;
  const { data: { user } } = await s.auth.getUser();
  if (!user) return <p>Faça login.</p>;
  const scope = await getModuleScope(s, user.id, module);
  const ids = inList(scope.companyIds);
  const [campaigns, movements, comparisons, followers, prefs] = await Promise.all([
    s.from("clt_campaigns").select("id,company_id,name,objective,starts_on,ends_on,planned_amount,campaign_status").eq("user_id", user.id).in("company_id", ids),
    db.from("clt_ad_account_movements").select("company_id,movement_date,kind,amount").eq("user_id", user.id).in("company_id", ids),
    db.from("clt_campaign_comparisons").select("company_id,old_campaign_ids,new_campaign_ids").eq("user_id", user.id).in("company_id", ids),
    // Seguidores do Instagram (contagem manual) — sem a migration, o relatório segue sem essa seção.
    db.from("clt_instagram_followers").select("id,company_id,followers,recorded_at").eq("user_id", user.id).in("company_id", ids),
    // Métricas escolhidas por empresa ("Personalizar relatório") — migration 20261106100000; sem ela, vale o padrão.
    db.from("clt_report_preferences").select("company_id,metrics").eq("user_id", user.id).in("company_id", ids),
  ]);
  const preferences: Record<string, string[]> = {};
  for (const p of (prefs.error ? [] : prefs.data || []) as { company_id: string; metrics: unknown }[]) { const clean = sanitizeReportMetrics(p.metrics); if (clean) preferences[p.company_id] = clean; }
  const campaignIds = (campaigns.data || []).map(c => c.id);
  const results = campaignIds.length
    ? await s.from("clt_campaign_result_entries").select("campaign_id,entry_date,spent_amount,generated_revenue,views,impressions,thruplays,messages,sales,reach,link_clicks,leads,engagements").eq("user_id", user.id).in("campaign_id", campaignIds)
    : { data: [], error: null };
  const movementError = movements.error?.message || "";
  // Resultados importados por anúncio/período entram no mês do FIM do período; lançamentos antigos da mesma campanha dentro do período não são somados de novo.
  const merged = await withImportedPeriodResults(s, campaignIds, (results.data || []) as CltCampaignResultEntry[], Object.fromEntries((campaigns.data || []).map(c => [c.id, c.starts_on])));
  // Custo por mensagem: só investimento elegível (conjuntos/campanhas de mensagens).
  const history = await loadHistoryInput(s, (campaigns.data || []).map(c => ({ id: c.id, company_id: c.company_id, name: c.name, objective: c.objective, starts_on: c.starts_on, ends_on: c.ends_on, campaign_status: c.campaign_status ?? null })));
  const messaging = messagingPoints(buildHistoryFacts(history).facts);
  const note = merged.crossMonthPeriods ? " Resultados registrados num período que atravessa meses não entram num mês específico (só no acumulado ou em intervalos que os contenham)." : "";
  // Início real de cada resultado importado por período: o intervalo de dias não rateia períodos que cruzam a borda.
  const reportResults = merged.results.map(r => ({ ...r, period_start: importedPeriodStart(r) }));
  // Taxas de Gancho/Retenção informadas (migration 20261108100000) — por anúncio; sem a migration, o bloco fica vazio.
  const rateRows = campaignIds.length
    ? await db.from("clt_ad_period_metrics").select("creative_id,campaign_id,period_start,period_end,hook_rate,hold_rate").eq("user_id", user.id).in("campaign_id", campaignIds).or("hook_rate.not.is.null,hold_rate.not.is.null")
    : { data: [], error: null };
  const rateData = (rateRows.error ? [] : rateRows.data || []) as AdRateRow[];
  const rateAdIds = [...new Set(rateData.map(r => r.creative_id))];
  const rateAds = rateAdIds.length ? await db.from("clt_ad_creatives").select("id,name").eq("user_id", user.id).in("id", rateAdIds) : { data: [], error: null };
  const adNames = Object.fromEntries(((rateAds.data || []) as { id: string; name: string }[]).map(a => [a.id, a.name]));
  const companies = scope.companies.filter(c => c.is_active).map(c => ({ id: c.id, name: c.name, current_ad_balance: c.current_ad_balance }));
  const title = module === "mkt" ? "Relatórios MKT" : "Relatórios CLT";
  return <div className="space-y-5"><PageHeader title={title} description={"Selecione empresas e período (mês, intervalo de dias, intervalo de meses ou ano), registre movimentações e gere um PDF com resultados reais." + note} /><ModulePendingNotice module={module} ready={scope.ready} /><CltReportClient companies={companies} campaigns={campaigns.data || []} results={reportResults} movements={(movements.data || []) as { company_id: string; movement_date: string; kind: string; amount: number }[]} movementError={movementError} comparisons={(comparisons.data || []) as { company_id: string; old_campaign_ids: string[]; new_campaign_ids: string[] }[]} messaging={messaging} followers={(followers.error ? [] : followers.data || []) as FollowerRecord[]} preferences={preferences} preferencesAvailable={!prefs.error} adRates={rateData} adNames={adNames} /></div>;
}
