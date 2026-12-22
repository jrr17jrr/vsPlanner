/**
 * Tipos do banco real (Supabase/Postgres). Espelham as migrations em
 * `supabase/migrations/`, sempre com `type` (não `interface`) — ver o
 * comentário em `Profile` abaixo para o motivo exato.
 */

export type SystemRole = "super_admin" | "user";
export type ProfileStatus = "active" | "blocked";
export type SpaceType = "personal" | "business" | "tiktok" | "other";
export type SpaceRole = "owner" | "admin" | "member" | "viewer";

// IMPORTANTE: `type`, não `interface`. O parser de `select()` do
// @supabase/postgrest-js resolve o tipo de retorno via conditional types
// profundos sobre `Schema['Tables'][T]['Row']`; quando `Row` é uma
// `interface` nomeada (em vez de um `type` com objeto literal — a mesma
// convenção que `supabase gen types typescript` sempre gera), essa cadeia
// de conditional types "trava" e resolve silenciosamente para `never` em
// vez de dar erro de compilação. Não há sinal em lugar nenhum — só builda
// exatamente com o comportamento de sempre até algo tentar ler um campo do
// resultado (`profile.status`, por exemplo), quando aí vira
// "Property 'x' does not exist on type 'never'". Comprovado isolando o
// problema em um arquivo mínimo antes de aplicar esta correção.
export type Profile = {
  id: string; // uuid, = auth.users.id
  name: string;
  avatar_url: string | null;
  phone: string | null;
  system_role: SystemRole;
  clt_access: boolean;
  /** jsonb — leia sempre por resolveNotificationPrefs (lib/notification-prefs.ts). */
  notification_preferences: Record<string, unknown> | null;
  status: ProfileStatus;
  created_at: string;
  updated_at: string;
};

export type Space = {
  id: string; // uuid
  name: string;
  slug: string;
  type: SpaceType;
  owner_id: string; // uuid, references profiles.id
  created_at: string;
  updated_at: string;
};

export type SpaceMember = {
  id: string; // uuid
  space_id: string;
  user_id: string;
  role: SpaceRole;
  created_at: string;
};

/**
 * Módulos/ações do sistema de permissões por módulo (migration 003).
 * Terceiro conceito, separado de `SystemRole` (plataforma) e `SpaceRole`
 * (role bruta no space) — ver `has_module_permission()`.
 */
export type ModulePermissionModule =
  | "visao_geral"
  | "clientes"
  | "servicos"
  | "trabalhos"
  | "reunioes"
  | "vendedores"
  | "financeiro"
  | "sites";

export type ModulePermissionAction = "view" | "create" | "edit" | "delete" | "conclude";

export type MeetingStatus = "agendada" | "em_andamento" | "realizada" | "cancelada";

/** Espelha `public.meetings` (migration 003 + `client_id` da migration 005). */
export type Meeting = {
  id: string;
  space_id: string;
  title: string;
  description: string | null;
  agenda: string | null;
  notes: string | null;
  client_id: string | null;
  client_name: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  meeting_date: string; // date (yyyy-mm-dd)
  start_time: string; // time (HH:mm:ss)
  end_time: string | null;
  location: string | null;
  meeting_link: string | null;
  status: MeetingStatus;
  responsible_id: string;
  summary: string | null;
  decisions: string | null;
  final_notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** Espelha `public.meeting_participants` (migration 003). */
export type MeetingParticipant = {
  id: string;
  meeting_id: string;
  space_id: string;
  user_id: string;
  created_at: string;
};

/** Retorno de `space_member_profiles()` (migration 004). */
export type SpaceMemberProfile = {
  id: string;
  name: string;
  avatar_url: string | null;
};

/**
 * Espelha `public.space_module_permissions` (migration 003) — overrides
 * pontuais de permissão por módulo/ação, por membership. Ausência de linha
 * pra um (space_member, module, action) = usa o padrão da role (ver
 * `defaultModulePermission()` em `lib/module-permissions.ts`, espelho em
 * JS de `default_module_permission()` no Postgres).
 */
export type SpaceModulePermission = {
  id: string;
  space_member_id: string;
  module: ModulePermissionModule;
  action: ModulePermissionAction;
  allowed: boolean;
  created_at: string;
  updated_at: string;
};

/** Espelha `public.clients` (migration 005). */
export type ClientStatus = "ativo" | "inativo";

export type Client = {
  id: string;
  space_id: string;
  name: string;
  company: string | null;
  status: ClientStatus;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  instagram: string | null;
  tiktok: string | null;
  facebook: string | null;
  website: string | null;
  notes: string | null;
  joined_at: string; // date
  responsible_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** Espelha `public.services` (migration 005). */
export type ServiceBillingType = "unico" | "mensal";
export type ServiceStatus = "ativo" | "inativo";

export type Service = {
  id: string;
  space_id: string;
  name: string;
  description: string | null;
  default_price: number;
  billing_type: ServiceBillingType;
  status: ServiceStatus;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** Espelha `public.client_services` (migration 005) — o "contrato". */
export type ClientServiceBillingType = "unico" | "recorrente" | "parcelado";
export type ClientServiceFrequency = "semanal" | "mensal" | "anual";
/** `inativo` é exibido como "Pausado" e `cancelado` como "Encerrado" (migration 009). */
export type ClientServiceStatus = "ativo" | "inativo" | "cancelado";

export type ClientService = {
  id: string;
  client_id: string;
  service_id: string;
  space_id: string;
  price: number;
  billing_type: ClientServiceBillingType;
  frequency: ClientServiceFrequency | null;
  due_day: number | null;
  start_date: string;
  /** Migration 009 — só para parcelado (price = valor total). */
  installment_count: number | null;
  /** Migration 009 — vencimento do único / 1º vencimento do parcelado. */
  first_due_date: string | null;
  status: ClientServiceStatus;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/**
 * Espelha `public.work_items` (migration 006 — ainda NÃO executada).
 * "Responsáveis" não é campo nenhum aqui: é a relação real em
 * `WorkItemAssignee` (múltiplos, mesma arquitetura de `MeetingParticipant`).
 * `source_meeting_id` liga a reunião que gerou este trabalho, quando
 * aplicável (seção "Atividades geradas" da tela de reunião).
 */
export type WorkItemPriority = "baixa" | "media" | "alta";
export type WorkItemStatus = "pendente" | "em_andamento" | "aguardando_cliente" | "concluido";

export type WorkItem = {
  id: string;
  space_id: string;
  title: string;
  description: string | null;
  client_id: string | null;
  service_id: string | null;
  source_meeting_id: string | null;
  due_date: string | null; // date (yyyy-mm-dd)
  priority: WorkItemPriority;
  status: WorkItemStatus;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** Espelha `public.work_item_assignees` (migration 006). */
export type WorkItemAssignee = {
  id: string;
  work_item_id: string;
  space_id: string;
  user_id: string;
  created_at: string;
};

/**
 * Financeiro real (migration 007). Três camadas, nunca uma tabela só:
 * origem (a decisão) → cobrança (o que é devido, valor congelado) →
 * pagamento (o que de fato mexeu o caixa, N por cobrança). Pendente/
 * parcial/pago NUNCA é campo — é sempre calculado a partir da soma de
 * `FinancialPayment` ligados a cada `FinancialCharge` (ver
 * `lib/financial-calc.ts`).
 */
export type FinancialKind = "entrada" | "saida";
export type FinancialOriginType = "unico" | "parcelado" | "recorrente";
export type FinancialRecurrenceFrequency =
  | "semanal"
  | "mensal"
  | "a_cada_x_meses"
  | "trimestral"
  | "semestral"
  | "anual"
  | "customizado";
export type FinancialRecurrenceEndType = "nunca" | "em_data" | "apos_ocorrencias";
export type FinancialChargeStatus = "ativo" | "cancelado";
export type FinancialPaymentMethod = "pix" | "dinheiro" | "debito" | "credito" | "boleto" | "transferencia" | "outro";

export type FinancialAccount = {
  id: string;
  space_id: string;
  name: string;
  initial_balance: number;
  initial_balance_date: string;
  is_active: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type FinancialCategory = {
  id: string;
  space_id: string;
  kind: FinancialKind;
  name: string;
  is_active: boolean;
  /** Empresa (space) vinculada — só categorias de saída do Pessoal (migration 20261222100000). */
  linked_space_id?: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type FinancialReferenceType = {
  id: string;
  space_id: string;
  name: string;
  is_active: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type FinancialOrigin = {
  id: string;
  space_id: string;
  kind: FinancialKind;
  origin_type: FinancialOriginType;
  description: string;
  client_id: string | null;
  client_service_id: string | null;
  reference_type_id: string | null;
  category_id: string | null;
  supplier_name: string | null;
  installment_count: number | null;
  recurrence_frequency: FinancialRecurrenceFrequency | null;
  recurrence_interval: number | null;
  recurrence_end_type: FinancialRecurrenceEndType | null;
  recurrence_end_date: string | null;
  recurrence_end_occurrences: number | null;
  /** Migration 011 — dia fixo de vencimento (1..31); mês curto usa o último dia. */
  recurrence_day?: number | null;
  /** Migration 011 — valor ATUAL de cada nova competência. */
  recurrence_amount?: number | null;
  /** Migration 011 — observações da recorrência. */
  notes?: string | null;
  /** Migration 012 — 1º vencimento da recorrência: nenhuma ocorrência pode vencer antes. */
  recurrence_start_date?: string | null;
  is_active: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type FinancialCharge = {
  id: string;
  space_id: string;
  origin_id: string;
  kind: FinancialKind;
  description: string;
  client_id: string | null;
  client_service_id: string | null;
  reference_type_id: string | null;
  category_id: string | null;
  supplier_name: string | null;
  installment_number: number | null;
  installment_total: number | null;
  original_amount: number;
  discount_amount: number;
  addition_amount: number;
  amount: number;
  due_date: string;
  competency_date: string | null;
  status: FinancialChargeStatus;
  /** Cobrança que representa a fatura de um cartão (migration 20261113100000). */
  card_invoice_id?: string | null;
  /** Operação que encerrou/ajustou esta parcela (migration 20261222100000). */
  closure_event_id?: string | null;
  notes: string | null;
  created_by: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type FinancialPayment = {
  id: string;
  space_id: string;
  charge_id: string;
  amount: number;
  payment_date: string;
  payment_method: FinancialPaymentMethod;
  account_id: string | null;
  payer_label?: "junior" | "guilherme" | "empresa" | null;
  /** Desconto/acréscimo que ESTE pagamento aplicou ao quitar (migration 20261111100000; 0 nos antigos). */
  settle_discount?: number | null;
  settle_addition?: number | null;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/**
 * Pagamento de despesa empresarial feito com dinheiro pessoal (migration
 * 20261110100000). Escrito somente pelas funções do banco.
 */
export type FinancialPersonalLinkStatus = "ativo" | "estornado" | "desvinculado";
export type FinancialPersonalLink = {
  id: string;
  business_space_id: string;
  business_charge_id: string | null;
  business_payment_id: string | null;
  business_account_id_before: string | null;
  personal_space_id: string;
  personal_account_id: string | null;
  personal_charge_id: string | null;
  personal_payment_id: string | null;
  link_mode: "novo" | "retroativo" | "existente";
  amount: number;
  payment_date: string;
  description: string;
  account_name: string;
  status: FinancialPersonalLinkStatus;
  created_by: string;
  created_at: string;
  reversed_by: string | null;
  reversed_at: string | null;
  reversal_note: string | null;
};

/** Pagamento desfeito (migration 20261111100000) — com ou sem devolução à conta. */
export type FinancialPaymentReversal = {
  id: string;
  space_id: string;
  charge_id: string | null;
  payment_id: string;
  mode: "devolvido" | "sem_devolucao";
  amount: number;
  payment_date: string;
  payment_method: string | null;
  account_id: string | null;
  account_name: string | null;
  charge_description: string | null;
  discount_reverted: number;
  addition_reverted: number;
  adjustment_charge_id: string | null;
  personal_link_id: string | null;
  note: string | null;
  created_by: string | null;
  created_at: string;
};

/**
 * Quitação, amortização, pagamento de parcela(s) ou cancelamento de uma
 * dívida/série (migration 20261222100000). Escrito só pelas funções do banco.
 */
export type FinancialDebtEventType = "quitacao" | "amortizacao" | "pagamento" | "cancelamento";
export type FinancialDebtEvent = {
  id: string;
  space_id: string;
  origin_id: string;
  event_type: FinancialDebtEventType;
  mode: string | null;
  contract_total: number;
  balance_before: number;
  balance_after: number;
  paid_amount: number;
  discount_amount: number;
  addition_amount: number;
  cancelled_amount: number;
  affected_count: number;
  payment_date: string | null;
  payment_method: FinancialPaymentMethod | null;
  source_label: string | null;
  payment_id: string | null;
  payment_charge_id: string | null;
  card_purchase_id: string | null;
  notes: string | null;
  created_at: string;
  reversed_at: string | null;
  reversal_note: string | null;
};

/** Conta do Financeiro Pessoal oferecida no Financeiro da empresa (com saldo atual). */
export type PersonalAccountOption = { id: string; name: string; balance: number; initial_balance_date: string };

/**
 * Módulos pessoais reais (migration 008) — Tarefas, Rotina, Trabalho/CLT,
 * Metas. RLS é `user_id = auth.uid()` direto (space Pessoal é sempre de
 * um usuário só, sem papéis/permissão por módulo).
 */
export type TaskPriority = "normal" | "importante";
export type TaskStatus = "pendente" | "concluida";
/**
 * 'prazo' = concluir ATÉ `due_date`; 'dia' = fazer NAQUELE dia (migration 013);
 * 'organizadora' = sem dia fixo e sem recorrência — só agrupa subtarefas
 * (migration 20261112100000). Nunca gera execução nem fica atrasada.
 */
export type TaskKind = "prazo" | "dia" | "organizadora";
export type TaskRecurrence = "none" | "weekly";

export type Task = {
  id: string;
  space_id: string;
  user_id: string;
  title: string;
  description: string | null;
  kind: TaskKind;
  /** Prazo (kind 'prazo') ou o dia da tarefa (kind 'dia' sem repetição). */
  due_date: string | null;
  scheduled_time: string | null;
  location: string | null;
  priority: TaskPriority;
  /** Só vale para tarefas NÃO recorrentes — recorrentes usam `TaskOccurrence` por dia. */
  status: TaskStatus;
  category: string | null;
  notes: string | null;
  recurrence: TaskRecurrence;
  /** 0=domingo .. 6=sábado (Date.getDay()), igual à Rotina. */
  weekdays: number[];
  recurrence_start: string | null;
  recurrence_until: string | null;
  archived_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  /**
   * Prazo final de tarefas com execução (kind 'dia') — migration 20261102100000.
   * Opcionais: antes da migration a coluna não vem. Leia execução/prazo
   * sempre por `lib/task-schedule.ts`, nunca por `due_date` direto.
   */
  deadline_date?: string | null;
  deadline_time?: string | null;
  /** Minutos antes da execução: 0, 15, 30, 60, 1440. */
  reminder_offsets?: number[] | null;
};

/**
 * Espelha `public.task_occurrences` — estado de UM dia de uma tarefa
 * recorrente, com snapshot (título/horário/local/prioridade) daquele dia.
 * Nunca existe linha para dia futuro.
 */
export type TaskOccurrence = {
  id: string;
  task_id: string;
  space_id: string;
  user_id: string;
  occurrence_date: string;
  status: TaskStatus;
  completed_at: string | null;
  title: string;
  scheduled_time: string | null;
  location: string | null;
  priority: TaskPriority;
  created_at: string;
  updated_at: string;
};

/**
 * Espelha `public.activities` — rotina recorrente. "Concluída" nunca é
 * campo aqui, é sempre uma linha em `ActivityCompletion` por data (ver
 * abaixo) — marcar hoje nunca afeta ontem/amanhã.
 */
export type Activity = {
  id: string;
  space_id: string;
  user_id: string;
  title: string;
  category: string | null;
  /** 0=domingo .. 6=sábado (Date.getDay()). */
  weekdays: number[];
  start_time: string;
  end_time: string | null;
  is_active: boolean;
  sort_order: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
  /** Tarefa original vinculada (migration 20261102100000) — nunca uma cópia. */
  task_id?: string | null;
  /** Ocorrência única nesse dia (ignora `weekdays`). */
  specific_date?: string | null;
  reminder_offsets?: number[] | null;
  /** Dias excluídos só naquele dia (migration 20261107100000). Ausente = migration não aplicada. */
  skipped_dates?: string[] | null;
};

export type ActivityCompletion = {
  id: string;
  activity_id: string;
  user_id: string;
  occurrence_date: string;
  completed_at: string;
};

export type PersonalWorkTaskPriority = "baixa" | "normal" | "alta" | "urgente";
export type PersonalWorkTaskStatus = "pendente" | "concluida";

/** Espelha `public.personal_work_tasks` — Trabalho/CLT pessoal, nunca confundir com `WorkItem` (Visionário Dev). */
export type PersonalWorkTask = {
  id: string;
  space_id: string;
  user_id: string;
  title: string;
  description: string | null;
  due_date: string | null;
  scheduled_time: string | null;
  priority: PersonalWorkTaskPriority;
  status: PersonalWorkTaskStatus;
  notes: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};


export type CltResponsible = { id: string; user_id: string; name: string; created_at: string };
export type CltCompany = { id: string; user_id: string; responsible_id: string | null; name: string; email: string | null; instagram: string | null; responsible_phone: string | null; company_phone: string | null; website: string | null; notes: string | null; current_ad_balance: number; is_active: boolean; created_at: string; updated_at: string; module?: "clt" | "mkt"; company_kind?: "propria" | "cliente" | null; client_id?: string | null; client_name?: string | null };
export type CltCampaign = { id: string; user_id: string; company_id: string; name: string; objective: string | null; description: string | null; starts_on: string; ends_on: string; spent_amount: number; messages: number; sales: number; views: number; generated_revenue: number | null; notes: string | null; created_at: string; updated_at: string; budget_type?: "daily"|"total"; planned_amount?: number; daily_budget?: number|null; campaign_status?: "planejada"|"ativa"|"pausada"|"finalizada"; created_in_meta?:boolean; meta_campaign_id?:string|null; manager_url?:string|null; appointments?:number; impressions?:number; reach?:number; profile_visits?:number; link_clicks?:number; engagements?:number; thruplays?:number; leads?:number; bid_strategy?:string|null; buying_type?:string|null; details?:Record<string,unknown>|null };
export type CltMonthlyBudget = {id:string;user_id:string;company_id:string;month_key:string;budget_amount:number;reserve_target:number};
export type CltAdSet = {id:string;user_id:string;campaign_id:string;name:string;audience:string|null;saved_audience_id:string|null;location:string|null;budget_amount:number;notes:string|null;meta_adset_id?:string|null;daily_budget?:number|null;starts_at_local?:string|null;ends_at_local?:string|null;reported_status?:string|null;placements?:string|null;result_type?:string|null;radius_km?:number|null;age_min?:number|null;age_max?:number|null;gender?:string|null;languages?:string|null;conversion_location?:string|null;performance_goal?:string|null;details?:Record<string,unknown>|null};
export type CltAdCreative = {id:string;user_id:string;ad_set_id:string;name:string;format:string;asset_url:string|null;notes:string|null;meta_ad_id?:string|null;post_id?:string|null;primary_text?:string|null;headline?:string|null;description?:string|null;call_to_action?:string|null;destination?:string|null;details?:Record<string,unknown>|null;instagram_url?:string|null;reels_url?:string|null;facebook_url?:string|null;destination_url?:string|null};
export type CltCampaignComparison = {id:string;user_id:string;company_id:string;old_campaign_ids:string[];new_campaign_ids:string[];created_at:string;updated_at:string};
export type CltCampaignResultEntry = {id:string;user_id:string;campaign_id:string;entry_date:string;spent_amount:number;messages:number;sales:number;views:number;appointments:number;impressions:number;reach:number;profile_visits:number;link_clicks:number;engagements:number;thruplays:number;leads:number;generated_revenue:number;notes:string|null};
export type CltTask = { id: string; user_id: string; company_id: string | null; title: string; description: string | null; kind: "prazo"|"dia"; due_date: string | null; scheduled_time: string | null; priority: "normal" | "importante"; status: "pendente" | "concluida"; notes: string | null; recurrence: "none"|"weekly"; weekdays: number[]; recurrence_start: string|null; recurrence_until: string|null; archived_at: string|null; completed_at: string | null; created_at: string; updated_at: string; module?: "clt" | "mkt" };
export type CltCompanyNote = { id: string; user_id: string; company_id: string; note_date: string; content: string; created_at: string };
export type CltTaskOccurrence = { id:string; task_id:string; user_id:string; occurrence_date:string; status:"pendente"|"concluida"; completed_at:string|null; created_at:string };

export type GoalStatus = "em_andamento" | "concluida" | "cancelada";

export type Goal = {
  id: string;
  space_id: string;
  user_id: string;
  title: string;
  description: string | null;
  category: string | null;
  target_value: number | null;
  current_value: number;
  target_date: string | null;
  status: GoalStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

/**
 * Vendedores/Vendas/Comissões (migration 008) — colaborativo, Visionário
 * Dev, RLS via `has_module_permission(space_id, 'vendedores', ação)`.
 */
export type VendorStatus = "ativo" | "inativo";

export type Vendor = {
  id: string;
  space_id: string;
  name: string;
  contact_name: string | null;
  whatsapp: string | null;
  email: string | null;
  status: VendorStatus;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type SaleStatus = "pendente" | "confirmada" | "cancelada";

/** Registro comercial — NUNCA gera `financial_charges` automático (evita contar receita duas vezes). */
export type Sale = {
  id: string;
  space_id: string;
  vendor_id: string;
  client_id: string | null;
  service_id: string | null;
  amount: number;
  sale_date: string;
  status: SaleStatus;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type CommissionStatus = "pendente" | "paga";

export type Commission = {
  id: string;
  space_id: string;
  sale_id: string;
  vendor_id: string;
  percentage: number | null;
  amount: number;
  status: CommissionStatus;
  due_date: string | null;
  paid_date: string | null;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** Espelha `public.client_sites` (migration 008) — Sites & Domínios, colaborativo, módulo `sites`. */
export type ClientSiteStatus = "ativo" | "desenvolvimento" | "aguardando_cliente" | "vencendo" | "expirado" | "cancelado";

export type ClientSite = {
  id: string;
  space_id: string;
  client_id: string | null;
  project_name: string;
  url: string | null;
  domain: string | null;
  registrar: string | null;
  hosting_provider: string | null;
  plan: string | null;
  contracted_at: string | null;
  due_date: string | null;
  price: number | null;
  status: ClientSiteStatus;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/**
 * Espelha `public.domains` (migration 009) — domínios que o space possui.
 * Custos de renovação ficam no Financeiro via `financial_origin_id`.
 */
export type DomainStatus = "ativo" | "expirado" | "cancelado" | "transferido";

export type Domain = {
  id: string;
  space_id: string;
  domain: string;
  registrar: string | null;
  purchase_date: string | null;
  purchase_price: number | null;
  period_months: number;
  renewal_date: string | null;
  renewal_price: number | null;
  status: DomainStatus;
  /** Migration 010 — decisão de renovar no próximo vencimento (independente do status). */
  will_renew: boolean;
  notes: string | null;
  client_id: string | null;
  site_id: string | null;
  financial_origin_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/**
 * Retorno de `admin_list_users()` (migration 002) — profile + `email` e
 * `last_sign_in_at` de `auth.users` (inacessíveis diretamente pelo client,
 * mesmo com RLS, por isso vêm de uma função `security definer`).
 */
export type AdminUserRow = {
  id: string;
  name: string;
  avatar_url: string | null;
  phone: string | null;
  system_role: SystemRole;
  status: ProfileStatus;
  created_at: string;
  updated_at: string;
  email: string | null;
  last_sign_in_at: string | null;
};

/**
 * Formato mínimo esperado pelo `@supabase/ssr` / `@supabase/supabase-js`
 * para tipar `createClient<Database>()`. Cobre só as tabelas da Fase 1 —
 * cresce conforme novos módulos forem migrados do mock.
 */
export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: Profile;
        Insert: Partial<Profile> & { id: string; name: string };
        Update: Partial<Omit<Profile, "id">>;
        Relationships: [];
      };
      spaces: {
        Row: Space;
        Insert: Partial<Space> & { name: string; slug: string; type: SpaceType; owner_id: string };
        Update: Partial<Omit<Space, "id">>;
        Relationships: [];
      };
      space_members: {
        Row: SpaceMember;
        Insert: Partial<SpaceMember> & { space_id: string; user_id: string; role: SpaceRole };
        Update: Partial<Omit<SpaceMember, "id">>;
        Relationships: [];
      };
      meetings: {
        Row: Meeting;
        Insert: Partial<Meeting> & {
          space_id: string;
          title: string;
          meeting_date: string;
          start_time: string;
          responsible_id: string;
          created_by: string;
        };
        Update: Partial<Omit<Meeting, "id">>;
        Relationships: [];
      };
      meeting_participants: {
        Row: MeetingParticipant;
        Insert: Partial<MeetingParticipant> & { meeting_id: string; user_id: string };
        Update: Partial<Omit<MeetingParticipant, "id">>;
        Relationships: [];
      };
      space_module_permissions: {
        Row: SpaceModulePermission;
        Insert: Partial<SpaceModulePermission> & {
          space_member_id: string;
          module: ModulePermissionModule;
          action: ModulePermissionAction;
          allowed: boolean;
        };
        Update: Partial<Omit<SpaceModulePermission, "id">>;
        Relationships: [];
      };
      clients: {
        Row: Client;
        Insert: Partial<Client> & { space_id: string; name: string; created_by: string };
        Update: Partial<Omit<Client, "id">>;
        Relationships: [];
      };
      services: {
        Row: Service;
        Insert: Partial<Service> & {
          space_id: string;
          name: string;
          billing_type: ServiceBillingType;
          created_by: string;
        };
        Update: Partial<Omit<Service, "id">>;
        Relationships: [];
      };
      client_services: {
        Row: ClientService;
        Insert: Partial<ClientService> & {
          client_id: string;
          service_id: string;
          price: number;
          billing_type: ClientServiceBillingType;
          created_by: string;
        };
        Update: Partial<Omit<ClientService, "id">>;
        Relationships: [];
      };
      work_items: {
        Row: WorkItem;
        Insert: Partial<WorkItem> & { space_id: string; title: string; created_by: string };
        Update: Partial<Omit<WorkItem, "id">>;
        Relationships: [];
      };
      work_item_assignees: {
        Row: WorkItemAssignee;
        Insert: Partial<WorkItemAssignee> & { work_item_id: string; user_id: string };
        Update: Partial<Omit<WorkItemAssignee, "id">>;
        Relationships: [];
      };
      financial_accounts: {
        Row: FinancialAccount;
        Insert: Partial<FinancialAccount> & { space_id: string; name: string; created_by: string };
        Update: Partial<Omit<FinancialAccount, "id">>;
        Relationships: [];
      };
      financial_categories: {
        Row: FinancialCategory;
        Insert: Partial<FinancialCategory> & { space_id: string; kind: FinancialKind; name: string; created_by: string };
        Update: Partial<Omit<FinancialCategory, "id">>;
        Relationships: [];
      };
      financial_reference_types: {
        Row: FinancialReferenceType;
        Insert: Partial<FinancialReferenceType> & { space_id: string; name: string; created_by: string };
        Update: Partial<Omit<FinancialReferenceType, "id">>;
        Relationships: [];
      };
      financial_origins: {
        Row: FinancialOrigin;
        Insert: Partial<FinancialOrigin> & {
          space_id: string;
          kind: FinancialKind;
          origin_type: FinancialOriginType;
          description: string;
          created_by: string;
        };
        Update: Partial<Omit<FinancialOrigin, "id">>;
        Relationships: [];
      };
      financial_charges: {
        Row: FinancialCharge;
        Insert: Partial<FinancialCharge> & {
          origin_id: string;
          kind: FinancialKind;
          description: string;
          original_amount: number;
          due_date: string;
          created_by: string;
        };
        Update: Partial<Omit<FinancialCharge, "id">>;
        Relationships: [];
      };
      financial_payments: {
        Row: FinancialPayment;
        Insert: Partial<FinancialPayment> & {
          charge_id: string;
          amount: number;
          payment_date: string;
          payment_method: FinancialPaymentMethod;
          account_id: string | null;
          created_by: string;
        };
        Update: Partial<Omit<FinancialPayment, "id">>;
        Relationships: [];
      };
      tasks: {
        Row: Task;
        Insert: Partial<Task> & { space_id: string; user_id: string; title: string };
        Update: Partial<Omit<Task, "id">>;
        Relationships: [];
      };
      task_occurrences: {
        Row: TaskOccurrence;
        Insert: Partial<TaskOccurrence> & { task_id: string; space_id: string; user_id: string; occurrence_date: string; title: string };
        Update: Partial<Omit<TaskOccurrence, "id">>;
        Relationships: [];
      };
      activities: {
        Row: Activity;
        Insert: Partial<Activity> & { space_id: string; user_id: string; title: string; start_time: string };
        Update: Partial<Omit<Activity, "id">>;
        Relationships: [];
      };
      activity_completions: {
        Row: ActivityCompletion;
        Insert: Partial<ActivityCompletion> & { activity_id: string; user_id: string; occurrence_date: string };
        Update: Partial<Omit<ActivityCompletion, "id">>;
        Relationships: [];
      };
      personal_work_tasks: {
        Row: PersonalWorkTask;
        Insert: Partial<PersonalWorkTask> & { space_id: string; user_id: string; title: string };
        Update: Partial<Omit<PersonalWorkTask, "id">>;
        Relationships: [];
      };
      clt_responsibles: { Row: CltResponsible; Insert: Partial<CltResponsible> & { user_id: string; name: string }; Update: Partial<Omit<CltResponsible, "id">>; Relationships: [] };
      clt_companies: { Row: CltCompany; Insert: Partial<CltCompany> & { user_id: string; name: string }; Update: Partial<Omit<CltCompany, "id">>; Relationships: [] };
      tiktok_project_entries: { Row: {id:string;space_id:string;user_id:string;project:string;entry_date:string;description:string;kind:string;amount:number;created_at:string}; Insert: {space_id:string;user_id:string;project:string;entry_date:string;description:string;kind:string;amount:number;id?:string}; Update: Partial<{project:string;entry_date:string;description:string;kind:string;amount:number}>; Relationships: [] };
      clt_campaign_comparisons: { Row: CltCampaignComparison; Insert: Partial<CltCampaignComparison> & {user_id:string;company_id:string;old_campaign_ids:string[];new_campaign_ids:string[]}; Update: Partial<Omit<CltCampaignComparison,"id">>; Relationships: [] };
      clt_campaigns: { Row: CltCampaign; Insert: Partial<CltCampaign> & { user_id: string; company_id: string; name: string; starts_on: string; ends_on: string }; Update: Partial<Omit<CltCampaign, "id">>; Relationships: [] };
      clt_monthly_budgets: { Row: CltMonthlyBudget; Insert: Partial<CltMonthlyBudget> & {user_id:string;company_id:string;month_key:string}; Update: Partial<Omit<CltMonthlyBudget,"id">>; Relationships: [] };
      clt_campaign_result_entries: { Row: CltCampaignResultEntry; Insert: Partial<CltCampaignResultEntry> & {user_id:string;campaign_id:string;entry_date:string}; Update: Partial<Omit<CltCampaignResultEntry,"id">>; Relationships: [] };
      clt_audiences: { Row: CltAudience; Insert: Partial<CltAudience> & {user_id:string;company_id:string;name:string;audience_type:string}; Update: Partial<Omit<CltAudience,"id">>; Relationships: [] };
      clt_ad_sets: { Row: CltAdSet; Insert: Partial<CltAdSet> & {user_id:string;campaign_id:string;name:string}; Update: Partial<Omit<CltAdSet,"id">>; Relationships: [] };
      clt_ad_creatives: { Row: CltAdCreative; Insert: Partial<CltAdCreative> & {user_id:string;ad_set_id:string;name:string}; Update: Partial<Omit<CltAdCreative,"id">>; Relationships: [] };
      clt_ad_level_results: { Row: CltAdLevelResult; Insert: Partial<CltAdLevelResult> & {user_id:string;campaign_id:string;ad_set_id:string;entry_date:string}; Update: Partial<Omit<CltAdLevelResult,"id">>; Relationships: [] };
      clt_tasks: { Row: CltTask; Insert: Partial<CltTask> & { user_id: string; title: string }; Update: Partial<Omit<CltTask, "id">>; Relationships: [] };
      clt_task_occurrences: { Row: CltTaskOccurrence; Insert: Partial<CltTaskOccurrence> & { task_id:string; user_id:string; occurrence_date:string }; Update: Partial<Omit<CltTaskOccurrence, "id">>; Relationships: [] };
      clt_company_notes: { Row: CltCompanyNote; Insert: Partial<CltCompanyNote> & { user_id: string; company_id: string; content: string }; Update: Partial<Omit<CltCompanyNote, "id">>; Relationships: [] };
      goals: {
        Row: Goal;
        Insert: Partial<Goal> & { space_id: string; user_id: string; title: string };
        Update: Partial<Omit<Goal, "id">>;
        Relationships: [];
      };
      vendors: {
        Row: Vendor;
        Insert: Partial<Vendor> & { space_id: string; name: string; created_by: string };
        Update: Partial<Omit<Vendor, "id">>;
        Relationships: [];
      };
      sales: {
        Row: Sale;
        Insert: Partial<Sale> & { space_id: string; vendor_id: string; amount: number; sale_date: string; created_by: string };
        Update: Partial<Omit<Sale, "id">>;
        Relationships: [];
      };
      commissions: {
        Row: Commission;
        Insert: Partial<Commission> & { space_id: string; sale_id: string; vendor_id: string; amount: number; created_by: string };
        Update: Partial<Omit<Commission, "id">>;
        Relationships: [];
      };
      client_sites: {
        Row: ClientSite;
        Insert: Partial<ClientSite> & { space_id: string; project_name: string; created_by: string };
        Update: Partial<Omit<ClientSite, "id">>;
        Relationships: [];
      };
      domains: {
        Row: Domain;
        Insert: Partial<Domain> & { space_id: string; domain: string; created_by: string };
        Update: Partial<Omit<Domain, "id">>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      admin_list_users: {
        Args: Record<string, never>;
        Returns: AdminUserRow[];
      };
      has_module_permission: {
        Args: { p_space_id: string; p_module: string; p_action: string };
        Returns: boolean;
      };
      space_member_profiles: {
        Args: { p_space_id: string };
        Returns: SpaceMemberProfile[];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};

export type CltAudience = {id:string;user_id:string;company_id:string;name:string;audience_type:string;settings:Record<string,unknown>;source_audience_id:string|null;included_audience_ids:string[];excluded_audience_ids:string[];external_key?:string|null;created_at:string;updated_at:string};
export type CltAdLevelResult = {id:string;user_id:string;campaign_id:string;ad_set_id:string;creative_id:string|null;entry_date:string;spent_amount:number;messages:number;sales:number;generated_revenue:number;views:number;impressions:number;reach:number;engagements:number;link_clicks:number;thruplays:number;leads:number;profile_visits:number;appointments:number};
