/**
 * Modelo normalizado do Importador Inteligente (JSON e texto passam pelo
 * MESMO modelo, validação e persistência). `null` = não informado;
 * `0` = zero confirmado.
 */

export type AudienceType = "saved" | "custom" | "lookalike";

/** Valores do banco (`clt_audiences.audience_type`). */
export const AUDIENCE_DB_TYPE: Record<AudienceType, "salvo" | "personalizado" | "semelhante"> = {
  saved: "salvo",
  custom: "personalizado",
  lookalike: "semelhante",
};
export const AUDIENCE_LABEL: Record<AudienceType, string> = { saved: "Salvo", custom: "Personalizado", lookalike: "Semelhante" };

export type MetricKey = "spend" | "conversations" | "sales" | "revenue" | "impressions" | "reach" | "linkClicks" | "leads";
export type Metrics = Record<MetricKey, number | null>;
export const METRIC_KEYS: MetricKey[] = ["spend", "conversations", "sales", "revenue", "impressions", "reach", "linkClicks", "leads"];
export const MONEY_METRICS = new Set<MetricKey>(["spend", "revenue"]);
/** Métricas que NÃO podem ser somadas entre anúncios (pessoas únicas). */
export const NON_ADDITIVE_METRICS = new Set<MetricKey>(["reach"]);
export const METRIC_LABEL: Record<MetricKey, string> = {
  spend: "Investimento", conversations: "Conversas", sales: "Vendas", revenue: "Faturamento",
  impressions: "Impressões", reach: "Alcance", linkClicks: "Cliques no link", leads: "Leads",
};

export const emptyMetrics = (): Metrics => ({ spend: null, conversations: null, sales: null, revenue: null, impressions: null, reach: null, linkClicks: null, leads: null });

/**
 * Métricas de engajamento e vídeo — as MESMAS colunas de
 * `clt_ad_period_metrics` usadas pelo formulário "Atualizar resultados"
 * (lib/clt/ad-result-update.ts). Nenhuma coluna nova.
 */
export const EXTRA_IMPORT_KEYS = ["engagements", "reactions", "comments", "shares", "new_followers", "views", "video_plays_3s", "thruplays", "video_p75", "video_p100", "hook_rate", "hold_rate",
  // Migration 20261117110000.
  "saves", "video_p25", "video_p50", "video_p95", "avg_watch_time"] as const;
/** Percentuais informados (Taxa de Gancho/Retenção): decimais 0–100, nunca somados nem calculados. */
/** Também o tempo médio de reprodução (segundos): informado, nunca somado. */
export const RATE_IMPORT_KEYS = new Set<string>(["hook_rate", "hold_rate", "avg_watch_time"]);
export type ExtraImportKey = (typeof EXTRA_IMPORT_KEYS)[number];
export type ExtraMetrics = Partial<Record<ExtraImportKey, number | null>>;
export const EXTRA_IMPORT_LABEL: Record<ExtraImportKey, string> = {
  engagements: "Interações", reactions: "Reações à publicação", comments: "Comentários", shares: "Compartilhamentos",
  new_followers: "Novos seguidores", views: "Visualizações", video_plays_3s: "Reproduções de 3 segundos", thruplays: "ThruPlays",
  video_p75: "Visualizações de 75%", video_p100: "Visualizações de 100%",
  hook_rate: "Taxa de Gancho (%)", hold_rate: "Taxa de Retenção (%)",
  saves: "Publicações salvas", video_p25: "Reproduções de 25%", video_p50: "Reproduções de 50%", video_p95: "Reproduções de 95%", avg_watch_time: "Tempo médio de reprodução (s)",
};
/** Métrica base do importador → chave do "Atualizar resultados". */
export const BASE_TO_AD_KEY: Record<MetricKey, string> = {
  spend: "spend", conversations: "conversations", sales: "sales", revenue: "revenue", impressions: "impressions", reach: "reach", linkClicks: "link_clicks", leads: "leads",
};
export const hasExtraMetrics = (m: ExtraMetrics | undefined) => !!m && Object.values(m).some((v) => v !== null && v !== undefined);

/** Campo inválido detectado na leitura (valor que não deu para interpretar). */
export type ParseProblem = { path: string; message: string; level?: "error" | "warning" };

export type ImportAudience = {
  externalKey: string | null;
  name: string;
  type: AudienceType | null;
  rawType: string | null;
  companyKey: string | null;
  sourceAudienceKey: string | null;
  sourceAudienceName: string | null;
  percentage: number | null;
  retentionDays: number | null;
  location: Record<string, unknown> | null;
  ageMin: number | null;
  ageMax: number | null;
  interests: string[] | null;
  estimatedSize: [number, number] | null;
  notes: string | null;
  /** Demais detalhes informados (preservados em `settings`). */
  extra: Record<string, unknown>;
};

/**
 * Informações cadastradas informadas na importação (coluna do banco → valor;
 * lib/clt/registered-info.ts). Só o que veio no arquivo — campo omitido não
 * entra e nunca apaga o valor salvo.
 */
export type ImportInfo = Record<string, string | number>;
/** Outras configurações sem coluna própria (gravadas em `details`, mescladas). */
export type ImportDetails = Record<string, string | number | boolean | Array<string | number>>;

export type ImportAd = {
  info?: ImportInfo;
  details?: ImportDetails;
  metaId: string | null;
  name: string;
  format: "imagem" | "video" | "carrossel" | "outro";
  postId: string | null;
  notes: string | null;
  metrics: Metrics;
  /** Engajamento/vídeo (opcional; ausente = nada informado). */
  extraMetrics?: ExtraMetrics;
  extra: Record<string, unknown>;
};

export type ImportAdSet = {
  info?: ImportInfo;
  details?: ImportDetails;
  metaId: string | null;
  name: string;
  /** Nome inventado pelo parser (texto sem "Conjunto:") — exige revisão. */
  nameInferred?: boolean;
  audienceKey: string | null;
  audienceName: string | null;
  dailyBudget: number | null;
  startAt: string | null;
  endAt: string | null;
  status: string | null;
  placements: string | null;
  notes: string | null;
  /** Tipo de resultado do conjunto (opcional: result_type/optimization_goal no JSON). */
  resultType?: string | null;
  ads: ImportAd[];
};

export type ReportedTotals = {
  spend: number | null;
  conversations: number | null;
  impressions: number | null;
  unallocatedSpend: number | null;
  unallocatedConversations: number | null;
};

export type ImportCampaign = {
  info?: ImportInfo;
  details?: ImportDetails;
  metaId: string | null;
  name: string;
  objective: string | null;
  dailyBudget: number | null;
  startsOn: string | null;
  endsOn: string | null;
  status: string | null;
  notes: string | null;
  reportedTotals: ReportedTotals | null;
  adSets: ImportAdSet[];
};

export type ImportSourceFormat = "vsplanner_v1" | "legacy_publicos" | "legacy_campanhas" | "text";

export type ImportBundle = {
  sourceFormat: ImportSourceFormat;
  company: { name: string | null; externalKey: string | null };
  metricsPeriod: { start: string; end: string } | null;
  timezone: string | null;
  audiences: ImportAudience[];
  campaigns: ImportCampaign[];
  dataQualityNotes: string[];
  problems: ParseProblem[];
};

/** Registros já existentes na empresa (para casar novo × existente). */
export type ExistingSnapshot = {
  company: { id: string; name: string };
  audiences: Array<{ id: string; name: string; audience_type: string; external_key: string | null }>;
  campaigns: Array<{ id: string; name: string; meta_campaign_id: string | null }>;
  adSets: Array<{ id: string; campaign_id: string; name: string; meta_adset_id: string | null }>;
  ads: Array<{ id: string; ad_set_id: string; name: string; meta_ad_id: string | null }>;
  /** Campanhas com resultados lançados nas tabelas antigas (diárias/agregadas). */
  legacyResultCampaignIds: string[];
  /** Métricas por período já gravadas (para não duplicar nem sobrepor períodos). */
  periodMetrics: Array<{ creative_id: string; period_start: string; period_end: string; source?: string | null }>;
};
