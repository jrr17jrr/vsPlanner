import { versionAt, type CampaignVersion } from "@/lib/clt/campaign-timeline";

/**
 * Histórico de alterações das campanhas (CLT e MKT) — puro.
 *
 * Cada alteração tem: data, valor anterior, novo valor, observações, alvo
 * (campanha, conjunto ou anúncio) e a versão em vigor (calculada pela data —
 * nunca fica desatualizada quando uma versão nova é criada depois).
 */

export const CHANGE_CATEGORIES = [
  ["publico", "Público e segmentação"],
  ["localizacao", "Localização"],
  ["faixa_etaria", "Faixa etária"],
  ["orcamento", "Orçamento"],
  ["imagem", "Imagem"],
  ["video", "Vídeo"],
  ["texto", "Texto do anúncio"],
  ["objetivo", "Objetivo"],
  ["estrategia", "Estratégia"],
  ["status", "Status"],
  ["config_conjunto", "Configuração do conjunto"],
  ["config_anuncio", "Configuração do anúncio"],
  ["outro", "Outra alteração"],
] as const;
export type ChangeCategory = (typeof CHANGE_CATEGORIES)[number][0];
export const CATEGORY_LABEL = Object.fromEntries(CHANGE_CATEGORIES) as Record<ChangeCategory, string>;
export const isChangeCategory = (v: unknown): v is ChangeCategory => typeof v === "string" && v in CATEGORY_LABEL;

export type ChangeLevel = "campanha" | "conjunto" | "anuncio";
export const LEVEL_LABEL: Record<ChangeLevel, string> = { campanha: "Campanha", conjunto: "Conjunto", anuncio: "Anúncio" };
export type ChangeOrigin = "planner" | "meta_ads" | "importacao" | "manual";
export const ORIGIN_LABEL: Record<ChangeOrigin, string> = { planner: "Alterado no Planner", meta_ads: "Alterado no Meta Ads", importacao: "Importação", manual: "Registrado manualmente" };

export type CampaignChange = {
  id: string;
  campaign_id: string;
  ad_set_id: string | null;
  creative_id: string | null;
  target_level: ChangeLevel;
  target_name: string | null;
  category: ChangeCategory;
  field_label: string | null;
  old_value: string | null;
  new_value: string | null;
  notes: string | null;
  changed_on: string;
  version_id: string | null;
  origin: ChangeOrigin;
  created_by_name: string | null;
  created_at: string;
};

/** Campos acompanhados automaticamente em cada nível (coluna → categoria e rótulo). */
type Tracked = { column: string; label: string; category: ChangeCategory | ((row: Record<string, unknown>) => ChangeCategory) };
const creativeCategory = (row: Record<string, unknown>): ChangeCategory => (row.format === "video" ? "video" : "imagem");

export const TRACKED_FIELDS: Record<ChangeLevel, Tracked[]> = {
  campanha: [
    { column: "name", label: "Nome", category: "outro" },
    { column: "objective", label: "Objetivo", category: "objetivo" },
    { column: "campaign_status", label: "Status", category: "status" },
    { column: "budget_type", label: "Tipo de orçamento", category: "orcamento" },
    { column: "daily_budget", label: "Orçamento diário", category: "orcamento" },
    { column: "planned_amount", label: "Investimento total previsto", category: "orcamento" },
    { column: "bid_strategy", label: "Estratégia de lances", category: "estrategia" },
    { column: "buying_type", label: "Tipo de compra", category: "estrategia" },
    { column: "starts_on", label: "Início", category: "outro" },
    { column: "ends_on", label: "Término", category: "outro" },
  ],
  conjunto: [
    { column: "name", label: "Nome do conjunto", category: "config_conjunto" },
    { column: "saved_audience_id", label: "Público vinculado", category: "publico" },
    { column: "audience", label: "Público", category: "publico" },
    { column: "gender", label: "Gênero", category: "publico" },
    { column: "languages", label: "Idioma", category: "publico" },
    { column: "location", label: "Localização", category: "localizacao" },
    { column: "radius_km", label: "Raio (km)", category: "localizacao" },
    { column: "age_min", label: "Idade mínima", category: "faixa_etaria" },
    { column: "age_max", label: "Idade máxima", category: "faixa_etaria" },
    { column: "budget_amount", label: "Orçamento do conjunto", category: "orcamento" },
    { column: "daily_budget", label: "Orçamento diário do conjunto", category: "orcamento" },
    { column: "reported_status", label: "Status do conjunto", category: "status" },
    { column: "placements", label: "Posicionamentos", category: "config_conjunto" },
    { column: "conversion_location", label: "Local da conversão", category: "config_conjunto" },
    { column: "performance_goal", label: "Objetivo de desempenho", category: "estrategia" },
    { column: "result_type", label: "Tipo de resultado", category: "objetivo" },
  ],
  anuncio: [
    { column: "name", label: "Nome do anúncio", category: "config_anuncio" },
    { column: "format", label: "Formato do criativo", category: creativeCategory },
    { column: "asset_url", label: "Link do criativo/publicação", category: creativeCategory },
    { column: "instagram_url", label: "Publicação do Instagram", category: creativeCategory },
    { column: "reels_url", label: "Reels", category: creativeCategory },
    { column: "facebook_url", label: "Publicação do Facebook", category: creativeCategory },
    { column: "post_id", label: "ID da publicação", category: creativeCategory },
    { column: "primary_text", label: "Texto principal", category: "texto" },
    { column: "headline", label: "Título", category: "texto" },
    { column: "description", label: "Descrição", category: "texto" },
    { column: "call_to_action", label: "Chamada para ação", category: "texto" },
    { column: "destination", label: "Destino do anúncio", category: "config_anuncio" },
    { column: "destination_url", label: "URL de destino", category: "config_anuncio" },
  ],
};

const STATUS: Record<string, string> = { planejada: "Planejada", ativa: "Ativa", pausada: "Pausada", finalizada: "Finalizada" };

/** Valor em texto para o histórico (null = "não informado"). */
export function changeText(v: unknown, column?: string): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") { const t = v.trim(); return t ? (column === "campaign_status" ? STATUS[t] ?? t : column?.endsWith("_on") && /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10).split("-").reverse().join("/") : t) : null; }
  if (typeof v === "number") return Number.isFinite(v) ? v.toLocaleString("pt-BR") : null;
  if (typeof v === "boolean") return v ? "Sim" : "Não";
  return JSON.stringify(v);
}

const same = (a: unknown, b: unknown) => {
  const norm = (v: unknown) => (v === null || v === undefined || (typeof v === "string" && !v.trim()) ? null : typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) ? Number(v) : String(v).trim());
  return norm(a) === norm(b);
};

export type DetectedChange = { category: ChangeCategory; field_label: string; old_value: string | null; new_value: string | null };

/**
 * O que mudou entre a linha antes e depois de uma gravação feita pelo Planner
 * (só colunas acompanhadas; `resolve` traduz ids, ex.: público vinculado).
 */
export function detectChanges(level: ChangeLevel, before: Record<string, unknown> | null, after: Record<string, unknown> | null, resolve?: (column: string, v: unknown) => string | null): DetectedChange[] {
  if (!before || !after) return [];
  const out: DetectedChange[] = [];
  for (const f of TRACKED_FIELDS[level]) {
    if (!(f.column in after) || !(f.column in before)) continue;
    if (same(before[f.column], after[f.column])) continue;
    const text = (v: unknown) => resolve?.(f.column, v) ?? changeText(v, f.column);
    out.push({ category: typeof f.category === "function" ? f.category(after) : f.category, field_label: f.label, old_value: text(before[f.column]), new_value: text(after[f.column]) });
  }
  return out;
}

/** Versão de cada alteração (a que estava em vigor na data). */
export function changeVersion(change: Pick<CampaignChange, "changed_on" | "version_id">, versions: CampaignVersion[]): CampaignVersion | null {
  if (change.version_id) { const own = versions.find((v) => v.id === change.version_id); if (own) return own; }
  return versionAt(versions, change.changed_on);
}

/** Linha do tempo agrupada por versão (mais recente primeiro). */
export function changesByVersion(changes: CampaignChange[], versions: CampaignVersion[]) {
  const sorted = [...changes].sort((a, b) => b.changed_on.localeCompare(a.changed_on) || b.created_at.localeCompare(a.created_at));
  return [...versions].reverse().map((v) => ({ version: v, changes: sorted.filter((c) => changeVersion(c, versions)?.number === v.number) }));
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Validação do "Registrar alteração" (texto livre com limites). */
export function validateChangeInput(i: { category: unknown; changedOn: unknown; oldValue?: unknown; newValue?: unknown; notes?: unknown; fieldLabel?: unknown; level: unknown }, today: string): string | null {
  if (!isChangeCategory(i.category)) return "Escolha o tipo da alteração.";
  if (i.level !== "campanha" && i.level !== "conjunto" && i.level !== "anuncio") return "Escolha o que foi alterado (campanha, conjunto ou anúncio).";
  if (typeof i.changedOn !== "string" || !DATE_RE.test(i.changedOn)) return "Informe a data da alteração.";
  if (i.changedOn > today) return "A data da alteração não pode estar no futuro.";
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  if (!text(i.newValue) && !text(i.notes)) return "Descreva a nova informação ou as observações.";
  for (const [v, max] of [[i.oldValue, 4000], [i.newValue, 4000], [i.notes, 4000], [i.fieldLabel, 200]] as const) if (text(v).length > max) return "Texto longo demais.";
  return null;
}
