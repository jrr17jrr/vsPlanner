"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { requireScopedModulePermission } from "@/lib/supabase/dal";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { revalidateFinancialViews } from "@/lib/supabase/finance-core";
import { DEBT_MIGRATION_MESSAGE, isMissingDebtSchema } from "@/lib/supabase/repositories/financial.repository";
import { cancelChargeAction } from "@/lib/supabase/financial-actions";
import type { AmortizeMode, AmortizeRow, CancelMode } from "@/lib/finance/debt-management";
import type { FinancialPaymentMethod } from "@/types/database.types";
import type { FinancialScope } from "@/lib/space-slugs";

/**
 * Cancelar série, quitar, amortizar, pagar parcelas, estornar e vincular
 * categoria à empresa. Cada operação é UMA função no banco (migration
 * 20261222100000): transação única, saldo travado e conferido com o da
 * prévia, e `requestId` — repetir o clique não repete o pagamento.
 */

type ActionState = { error?: string; success?: string };

/** De onde sai o dinheiro. `card` = cartão deste financeiro; `personal_*` = do Pessoal de quem está logado. */
export type PaymentSource = {
  type: "account" | "none" | "card" | "personal_account" | "personal_card";
  id?: string;
  payer?: "junior" | "empresa";
  /** Categoria no Pessoal (vazio = a vinculada à empresa). */
  categoryId?: string;
  /** yyyy-MM-01 da fatura, quando é cartão. */
  firstMonth?: string;
};

export type PaymentDetails = { date: string; method: FinancialPaymentMethod; source: PaymentSource; notes?: string; requestId: string };

type RpcResult = { duplicate?: boolean; paid?: number; discount?: number; addition?: number; balance_after?: number; affected?: number; cancelled?: number };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const METHODS: FinancialPaymentMethod[] = ["pix", "dinheiro", "debito", "credito", "boleto", "transferencia", "outro"];
const brl = (v: number | undefined) => Number(v ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const cents = (v: number) => Math.round(v * 100) / 100;

function detailsError(d: PaymentDetails): string | null {
  if (!DATE_RE.test(d.date)) return "Informe a data do pagamento.";
  if (!METHODS.includes(d.method)) return "Forma de pagamento inválida.";
  if (!UUID_RE.test(d.requestId)) return "Requisição inválida. Feche e abra a janela de novo.";
  if (d.source.type !== "none" && !d.source.id) return "Escolha de onde saiu o dinheiro.";
  return null;
}

const sourceJson = (s: PaymentSource) => ({
  type: s.type,
  id: s.id ?? null,
  payer: s.payer ?? null,
  category_id: s.categoryId || null,
  first_month: s.firstMonth && DATE_RE.test(s.firstMonth) ? s.firstMonth : null,
});

/** Permissão + a origem precisa ser DESTE financeiro (o banco confere de novo). */
async function run(scope: FinancialScope, level: "edit" | "delete" | "view", originId: string, fn: string, args: Record<string, unknown>): Promise<{ error: string } | { data: RpcResult }> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", level);
  const supabase = (await createSupabaseServerClient()) as unknown as SupabaseClient;
  const { data: origin } = await supabase.from("financial_origins").select("id").eq("id", originId).eq("space_id", space.id).maybeSingle();
  if (!origin) return { error: "Dívida não encontrada neste financeiro." };
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return { error: isMissingDebtSchema(error) ? DEBT_MIGRATION_MESSAGE : error.message };
  revalidateFinancialViews(scope);
  return { data: (data ?? {}) as RpcResult };
}

export async function cancelSeriesAction(
  scope: FinancialScope,
  input: { originId: string; chargeId: string | null; mode: CancelMode; refundPayments: boolean; expectedTotal: number; requestId: string; note?: string }
): Promise<ActionState> {
  // O banco exige `delete` (ou `edit`, para parar uma recorrência).
  const r = await run(scope, "view", input.originId, "fin_cancel_series", {
    p_origin_id: input.originId,
    p_charge_id: input.chargeId,
    p_mode: input.mode,
    p_refund_payments: input.refundPayments,
    p_expected_total: cents(input.expectedTotal),
    p_request_id: input.requestId,
    p_note: input.note?.trim() || null,
  });
  if ("error" in r) {
    // Sem a migration, cancelar UMA cobrança continua funcionando como antes.
    if (r.error === DEBT_MIGRATION_MESSAGE && input.mode === "esta" && input.chargeId) return cancelChargeAction(scope, input.chargeId);
    return { error: r.error };
  }
  const n = r.data.affected ?? 0;
  return { success: n === 0 ? "Recorrência encerrada — nada novo será gerado." : `${n} lançamento(s) cancelado(s) · ${brl(r.data.cancelled)}. Os pagamentos já feitos foram preservados${input.refundPayments ? ", exceto os estornados a seu pedido" : ""}.` };
}

export async function settleDebtAction(scope: FinancialScope, input: PaymentDetails & { originId: string; amount: number; expectedBalance: number }): Promise<ActionState> {
  const invalid = detailsError(input);
  if (invalid) return { error: invalid };
  if (!Number.isFinite(input.amount) || input.amount <= 0) return { error: "Informe o valor pago na quitação." };
  const r = await run(scope, "edit", input.originId, "fin_debt_settle", {
    p_origin_id: input.originId,
    p_amount: cents(input.amount),
    p_date: input.date,
    p_method: input.method,
    p_source: sourceJson(input.source),
    p_expected_balance: cents(input.expectedBalance),
    p_request_id: input.requestId,
    p_notes: input.notes?.trim() || null,
  });
  if ("error" in r) return { error: r.error };
  const extra = Number(r.data.discount) > 0 ? ` com desconto de ${brl(r.data.discount)}` : Number(r.data.addition) > 0 ? ` com acréscimo de ${brl(r.data.addition)}` : "";
  return { success: `Dívida quitada: ${brl(r.data.paid)} pagos${extra}.` };
}

export async function amortizeDebtAction(
  scope: FinancialScope,
  input: PaymentDetails & { originId: string; amount: number; expectedBalance: number; mode: AmortizeMode; rows: AmortizeRow[]; allowDifference: boolean }
): Promise<ActionState> {
  const invalid = detailsError(input);
  if (invalid) return { error: invalid };
  if (!Number.isFinite(input.amount) || input.amount <= 0) return { error: "Informe quanto foi pago." };
  const r = await run(scope, "edit", input.originId, "fin_debt_amortize", {
    p_origin_id: input.originId,
    p_amount: cents(input.amount),
    p_date: input.date,
    p_method: input.method,
    p_source: sourceJson(input.source),
    p_mode: input.mode,
    p_rows: input.rows.map((row) => ({ id: row.id, amount: cents(row.amount), due_date: row.dueDate })),
    p_allow_difference: input.allowDifference,
    p_expected_balance: cents(input.expectedBalance),
    p_request_id: input.requestId,
    p_notes: input.notes?.trim() || null,
  });
  if ("error" in r) return { error: r.error };
  return { success: `Amortização de ${brl(r.data.paid)} registrada — novo saldo devedor: ${brl(r.data.balance_after)}.` };
}

export async function payInstallmentsAction(
  scope: FinancialScope,
  input: PaymentDetails & { originId: string; chargeIds: string[]; amount: number | null; settle: boolean; expectedTotal: number }
): Promise<ActionState> {
  const invalid = detailsError(input);
  if (invalid) return { error: invalid };
  if (input.chargeIds.length === 0) return { error: "Escolha a parcela." };
  const r = await run(scope, "edit", input.originId, "fin_debt_pay_charges", {
    p_origin_id: input.originId,
    p_charge_ids: input.chargeIds,
    p_amount: input.amount === null ? null : cents(input.amount),
    p_settle: input.settle,
    p_date: input.date,
    p_method: input.method,
    p_source: sourceJson(input.source),
    p_expected_total: cents(input.expectedTotal),
    p_request_id: input.requestId,
    p_notes: input.notes?.trim() || null,
  });
  if ("error" in r) return { error: r.error };
  const n = r.data.affected ?? 1;
  return { success: `${n === 1 ? "Pagamento registrado" : `${n} parcelas pagas`}: ${brl(r.data.paid)}.` };
}

export async function reverseDebtEventAction(scope: FinancialScope, originId: string, eventId: string, note?: string): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  const supabase = (await createSupabaseServerClient()) as unknown as SupabaseClient;
  const { data: event } = await supabase.from("financial_debt_events").select("id, event_type").eq("id", eventId).eq("origin_id", originId).eq("space_id", space.id).maybeSingle();
  if (!event) return { error: "Operação não encontrada." };
  const r = await run(scope, "edit", originId, "fin_debt_reverse_event", { p_event_id: eventId, p_note: note?.trim() || null });
  if ("error" in r) return { error: r.error };
  return { success: event.event_type === "cancelamento" ? "Cancelamento desfeito — as parcelas voltaram como estavam." : "Operação estornada — o valor voltou para a origem e as parcelas foram restauradas." };
}

// -----------------------------------------------------------------------------
// Categoria pessoal ↔ empresa
// -----------------------------------------------------------------------------

export type CategoryLinkEntry = { id: string; description: string; date: string; amount: number; categoryName: string };
export type CategoryLinkPreview = {
  autoCategoryName: string;
  /** Vão junto ao unificar (estão na categoria automática da empresa). */
  auto: CategoryLinkEntry[];
  /** Pagamentos desta empresa que você classificou em outra categoria — só vão se escolhidos. */
  other: CategoryLinkEntry[];
  /** Total que a categoria já tem hoje. */
  currentTotal: number;
  currentCount: number;
};

export async function previewCategoryLinkAction(categoryId: string, companyId: string): Promise<{ error?: string; preview?: CategoryLinkPreview }> {
  const { space } = await requireScopedModulePermission("pessoal", "financeiro", "edit");
  const supabase = (await createSupabaseServerClient()) as unknown as SupabaseClient;
  const { data: company } = await supabase.from("spaces").select("id, name, slug, type").eq("id", companyId).maybeSingle();
  if (!company || company.type === "personal") return { error: "Empresa não encontrada." };
  // Mesmo nome de fin_auto_category_name (migration 20261222100000).
  const autoCategoryName = company.slug === "visionario-dev" ? "Pagamentos da Visionário Dev" : `Pagamentos da ${company.name}`;

  const [cats, charges, links, purchases] = await Promise.all([
    supabase.from("financial_categories").select("id, name, kind").eq("space_id", space.id),
    supabase.from("financial_charges").select("id, description, due_date, competency_date, amount, category_id").eq("space_id", space.id).eq("kind", "saida").eq("status", "ativo"),
    supabase.from("financial_personal_links").select("personal_charge_id").eq("personal_space_id", space.id).eq("business_space_id", companyId).eq("status", "ativo"),
    supabase.from("credit_card_purchases").select("id, description, purchase_date, total_amount, category_id, status").eq("space_id", space.id),
  ]);
  const failed = cats.error ?? charges.error ?? links.error;
  if (failed) return { error: failed.message };
  const names = new Map((cats.data ?? []).map((c) => [c.id as string, c.name as string]));
  if (!names.has(categoryId)) return { error: "Categoria não encontrada no seu Financeiro Pessoal." };
  const autoId = (cats.data ?? []).find((c) => c.kind === "saida" && c.name === autoCategoryName && c.id !== categoryId)?.id ?? null;
  const linked = new Set((links.data ?? []).map((l) => l.personal_charge_id as string));
  const entry = (c: { id: string; description: string; amount: unknown; category_id: string | null }, date: string): CategoryLinkEntry => ({
    id: c.id, description: c.description, date, amount: Number(c.amount), categoryName: c.category_id ? names.get(c.category_id) ?? "—" : "Sem categoria",
  });
  const chargeRows = (charges.data ?? []).map((c) => ({ row: c, e: entry(c as never, (c.competency_date ?? c.due_date) as string) }));
  const purchaseRows = (purchases.error ? [] : purchases.data ?? []).map((p) => ({ row: p, e: entry({ ...p, amount: p.total_amount } as never, p.purchase_date as string) }));
  const current = [...chargeRows, ...purchaseRows.filter((p) => p.row.status === "ativa")].filter((r) => r.row.category_id === categoryId);
  return {
    preview: {
      autoCategoryName,
      auto: autoId ? [...chargeRows, ...purchaseRows].filter((r) => r.row.category_id === autoId).map((r) => r.e) : [],
      other: chargeRows.filter((r) => linked.has(r.row.id) && r.row.category_id !== categoryId && r.row.category_id !== autoId).map((r) => r.e),
      currentTotal: cents(current.reduce((s, r) => s + r.e.amount, 0)),
      currentCount: current.length,
    },
  };
}

/** `companyId = null` desvincula (os lançamentos ficam na categoria). `expectedMoved` = o que a prévia mostrou. */
export async function linkCategoryAction(
  categoryId: string,
  companyId: string | null,
  options: { merge: boolean; extraIds: string[]; expectedMoved: number | null }
): Promise<ActionState> {
  await requireScopedModulePermission("pessoal", "financeiro", "edit");
  const supabase = (await createSupabaseServerClient()) as unknown as SupabaseClient;
  const { data, error } = await supabase.rpc("fin_link_category", {
    p_category_id: categoryId,
    p_space_id: companyId,
    p_merge_auto: options.merge,
    p_extra_charge_ids: options.merge ? options.extraIds : [],
    p_expected_count: options.merge ? options.expectedMoved : null,
  });
  if (error) return { error: isMissingDebtSchema(error) ? DEBT_MIGRATION_MESSAGE : error.message };
  revalidateFinancialViews("pessoal");
  if (!companyId) return { success: "Categoria desvinculada. Os lançamentos continuam nela; novos pagamentos voltam para a categoria automática." };
  const moved = Number((data as { moved?: number } | null)?.moved ?? 0);
  return { success: moved > 0 ? `Categoria vinculada e ${moved} lançamento(s) unificado(s) — nenhum valor, data ou conta mudou.` : "Categoria vinculada. Os próximos pagamentos desta empresa entram nela automaticamente." };
}
