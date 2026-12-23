"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { requireScopedModulePermission } from "@/lib/supabase/dal";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { listFinancialChargesByOrigin } from "@/lib/supabase/repositories/financial.repository";
import {
  assertUsableAccount,
  createOriginWithCharges,
  materializeOccurrence,
  resumeRecurringOrigin,
  revalidateFinancialViews,
  type Supa,
} from "@/lib/supabase/finance-core";
import { payChargeWithPersonalAccountCore } from "@/lib/supabase/finance-personal-core";
import type { FinancialScope } from "@/lib/space-slugs";
import { todayKeySaoPaulo } from "@/lib/format";
import { FORMER_PARTNER_DEBT_DESCRIPTION } from "@/lib/financial-calc";
import { isDebtCharge } from "@/lib/finance/debts";
import {
  addMonthsKey,
  firstDueOnOrAfter,
  isOnOrAfterRecurrenceStart,
  makeDateKey,
  nextOccurrence,
  normalizedInterval,
  occurrenceCompetency,
  parseDateKey,
  recurrenceAnchorDay,
  recurrenceStartDate,
} from "@/lib/recurrence";
import type {
  FinancialChargeStatus,
  FinancialKind,
  FinancialOriginType,
  FinancialPaymentMethod,
  FinancialRecurrenceEndType,
  FinancialRecurrenceFrequency,
} from "@/types/database.types";

type ActionState = { error?: string; success?: string; id?: string };

/**
 * Financeiro é a mesma arquitetura (migration 007) nos três espaços —
 * `scope` decide qual space é resolvido (`requireScopedModulePermission`,
 * sempre no servidor) e quais telas são revalidadas. Nenhuma action aceita
 * `space_id` vindo do browser: toda escrita usa o `space.id` resolvido
 * aqui, e todo UPDATE/DELETE filtra por ele além da RLS.
 */

const PAYMENT_METHODS: FinancialPaymentMethod[] = ["pix", "dinheiro", "debito", "credito", "boleto", "transferencia", "outro"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isForeignKeyRestrictError(error: { code?: string } | null): boolean {
  return error?.code === "23503";
}

function isUniqueViolation(error: { code?: string } | null): boolean {
  return error?.code === "23505";
}

/** Função SQL ainda não criada (migration pendente)? */
function isMissingFunctionError(error: { code?: string; message?: string } | null, fn: string): boolean {
  if (!error) return false;
  if (error.code === "PGRST202" || error.code === "42883") return true;
  return new RegExp(fn).test(error.message ?? "") && /Could not find|does not exist|schema cache/i.test(error.message ?? "");
}

const UNDO_MIGRATION_MESSAGE =
  "Desfazer sem devolver o dinheiro ainda não está ativo no banco: execute a migração 20261111100000_financial_payment_undo.sql no Supabase (SQL Editor).";

// -----------------------------------------------------------------------------
// Contas / Categorias / Referente a
// -----------------------------------------------------------------------------

export async function createFinancialAccountAction(
  scope: FinancialScope,
  name: string,
  initialBalance: number,
  initialBalanceDate: string
): Promise<ActionState> {
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "create");
  if (!name.trim()) return { error: "Dê um nome para a conta." };
  if (!Number.isFinite(initialBalance)) return { error: "Saldo inicial inválido." };
  if (!DATE_RE.test(initialBalanceDate)) return { error: "Data do saldo inicial inválida." };
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("financial_accounts")
    .insert({
      space_id: space.id,
      name: name.trim(),
      initial_balance: initialBalance,
      initial_balance_date: initialBalanceDate,
      created_by: profile.id,
    })
    .select("id")
    .single();
  if (error) {
    if (isUniqueViolation(error)) return { error: "Já existe uma conta com esse nome neste espaço." };
    return { error: error.message };
  }
  revalidateFinancialViews(scope);
  return { success: "Conta criada.", id: data.id };
}

export async function updateFinancialAccountAction(
  scope: FinancialScope,
  id: string,
  updates: { name?: string; isActive?: boolean; initialBalance?: number; initialBalanceDate?: string }
): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  if (updates.name !== undefined && !updates.name.trim()) return { error: "Dê um nome para a conta." };
  if (updates.initialBalance !== undefined && !Number.isFinite(updates.initialBalance)) return { error: "Saldo inicial inválido." };
  if (updates.initialBalanceDate !== undefined && !DATE_RE.test(updates.initialBalanceDate)) return { error: "Data inválida." };

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("financial_accounts")
    .update({
      ...(updates.name !== undefined && { name: updates.name.trim() }),
      ...(updates.isActive !== undefined && { is_active: updates.isActive }),
      ...(updates.initialBalance !== undefined && { initial_balance: updates.initialBalance }),
      ...(updates.initialBalanceDate !== undefined && { initial_balance_date: updates.initialBalanceDate }),
    })
    .eq("id", id)
    .eq("space_id", space.id)
    .select("id")
    .maybeSingle();
  if (error) {
    if (isUniqueViolation(error)) return { error: "Já existe uma conta com esse nome neste espaço." };
    return { error: error.message };
  }
  if (!data) return { error: "Conta não encontrada." };
  revalidateFinancialViews(scope);
  return {
    success:
      updates.isActive === undefined ? "Conta atualizada." : updates.isActive ? "Conta ativada." : "Conta desativada.",
  };
}

export async function deleteFinancialAccountAction(scope: FinancialScope, id: string): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "delete");
  const supabase = await createSupabaseServerClient();

  // Checagem explícita antes do DELETE (a FK de financial_payments.account_id
  // também bloqueia, mas assim a mensagem é clara mesmo sem depender do código de erro).
  const { count, error: countError } = await supabase
    .from("financial_payments")
    .select("id", { count: "exact", head: true })
    .eq("account_id", id)
    .eq("space_id", space.id);
  if (countError) return { error: countError.message };
  if ((count ?? 0) > 0) {
    return { error: `Esta conta tem ${count} movimentação(ões) registrada(s) — desative em vez de excluir.` };
  }

  const { error } = await supabase.from("financial_accounts").delete().eq("id", id).eq("space_id", space.id);
  if (error) {
    if (isForeignKeyRestrictError(error)) return { error: "Esta conta já tem pagamentos registrados — desative em vez de excluir." };
    return { error: error.message };
  }
  revalidateFinancialViews(scope);
  return { success: "Conta excluída." };
}

export async function createFinancialCategoryAction(scope: FinancialScope, kind: FinancialKind, name: string): Promise<ActionState> {
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "create");
  if (!name.trim()) return { error: "Dê um nome para a categoria." };
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.from("financial_categories").insert({ space_id: space.id, kind, name: name.trim(), created_by: profile.id }).select("id").single();
  if (error) {
    if (isUniqueViolation(error)) return { error: "Já existe uma categoria com esse nome." };
    return { error: error.message };
  }
  revalidateFinancialViews(scope);
  return { success: "Categoria criada.", id: data.id };
}

export async function updateFinancialCategoryAction(scope: FinancialScope, id: string, name: string, isActive: boolean): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  if (!name.trim()) return { error: "Dê um nome para a categoria." };
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("financial_categories").update({ name: name.trim(), is_active: isActive }).eq("id", id).eq("space_id", space.id);
  if (error) return { error: error.message };
  revalidateFinancialViews(scope);
  return { success: "Categoria atualizada." };
}

export async function deleteFinancialCategoryAction(scope: FinancialScope, id: string): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "delete");
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("financial_categories").delete().eq("id", id).eq("space_id", space.id);
  if (error) {
    if (isForeignKeyRestrictError(error)) return { error: "Esta categoria já está em uso — desative em vez de excluir." };
    return { error: error.message };
  }
  revalidateFinancialViews(scope);
  return { success: "Categoria excluída." };
}

export async function createFinancialReferenceTypeAction(scope: FinancialScope, name: string): Promise<ActionState> {
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "create");
  if (!name.trim()) return { error: "Dê um nome." };
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("financial_reference_types").insert({ space_id: space.id, name: name.trim(), created_by: profile.id });
  if (error) {
    if (isUniqueViolation(error)) return { error: "Já existe um item com esse nome." };
    return { error: error.message };
  }
  revalidateFinancialViews(scope);
  return { success: '"Referente a" criado.' };
}

export async function updateFinancialReferenceTypeAction(scope: FinancialScope, id: string, name: string, isActive: boolean): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("financial_reference_types").update({ name: name.trim(), is_active: isActive }).eq("id", id).eq("space_id", space.id);
  if (error) return { error: error.message };
  revalidateFinancialViews(scope);
  return { success: "Atualizado." };
}

export async function deleteFinancialReferenceTypeAction(scope: FinancialScope, id: string): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "delete");
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("financial_reference_types").delete().eq("id", id).eq("space_id", space.id);
  if (error) {
    if (isForeignKeyRestrictError(error)) return { error: 'Este "referente a" já está em uso — desative em vez de excluir.' };
    return { error: error.message };
  }
  revalidateFinancialViews(scope);
  return { success: "Excluído." };
}

// -----------------------------------------------------------------------------
// Nova movimentação / conta a pagar / conta a receber — entrada ou saída,
// único/parcelado/recorrente. Pendente não exige conta; já liquidado exige.
// -----------------------------------------------------------------------------

export type MovementFormInput = {
  kind: FinancialKind;
  description: string;
  clientId?: string;
  clientServiceId?: string;
  referenceTypeId?: string;
  categoryId?: string;
  supplierName?: string;

  originalAmount: number;
  discountAmount?: number;
  additionAmount?: number;

  dueDate: string;
  competencyDate?: string;

  tipo: FinancialOriginType;
  installmentCount?: number;
  /**
   * Parcelado: valor exato de cada parcela, como mostrado na prévia (modo
   * "valor de cada parcela" = todas iguais; total = soma). Sem ele, o total
   * é dividido com os centavos na última parcela.
   */
  installmentAmounts?: number[];

  recurrenceFrequency?: FinancialRecurrenceFrequency;
  recurrenceInterval?: number;
  recurrenceEndType?: FinancialRecurrenceEndType;
  recurrenceEndDate?: string;
  recurrenceEndOccurrences?: number;
  /**
   * Recorrente: dia fixo de vencimento (1..31). Com ele, `dueDate` é a DATA
   * DE INÍCIO e o 1º vencimento é o primeiro "dia N" a partir dela (mês
   * curto → último dia do mês).
   */
  recurrenceDay?: number;

  /** true = já recebido/pago (cria o pagamento junto); false = pendente (A receber / A pagar). */
  settled: boolean;
  paymentMethod?: FinancialPaymentMethod;
  accountId?: string;
  payerLabel?: "junior" | "guilherme";
  recordOnly?: boolean;
  /**
   * Pago pelo Ricardo Júnior descontando de uma conta do Financeiro
   * PESSOAL (migration 20261110100000) — a empresa não movimenta conta.
   */
  personalAccountId?: string;
  /** Categoria da saída no Pessoal (vazio = a vinculada à empresa ou a automática). */
  personalCategoryId?: string;
  /** Data real do pagamento quando `settled` (padrão: a própria data da movimentação). */
  paymentDate?: string;

  notes?: string;
};

async function assertBelongsToSpace(
  supabase: Supa,
  table: "clients" | "client_services" | "financial_categories" | "financial_reference_types",
  id: string | undefined,
  spaceId: string,
  label: string
): Promise<string | null> {
  if (!id) return null;
  const { data, error } = await supabase.from(table).select("id").eq("id", id).eq("space_id", spaceId).maybeSingle();
  if (error) return error.message;
  if (!data) return `${label} selecionado não pertence a este espaço.`;
  return null;
}

export async function createMovementAction(scope: FinancialScope, input: MovementFormInput): Promise<ActionState> {
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "create");

  if (!input.description?.trim()) return { error: "Descrição é obrigatória." };
  if (!Number.isFinite(input.originalAmount) || input.originalAmount <= 0) return { error: "Informe um valor válido." };
  if ((input.discountAmount ?? 0) < 0 || (input.additionAmount ?? 0) < 0) return { error: "Desconto/acréscimo não podem ser negativos." };
  if (input.originalAmount - (input.discountAmount ?? 0) + (input.additionAmount ?? 0) <= 0) {
    return { error: "O valor final precisa ser maior que zero." };
  }
  if (!input.dueDate || !DATE_RE.test(input.dueDate)) return { error: "Escolha a data/vencimento." };
  if (input.tipo === "parcelado" && (!input.installmentCount || input.installmentCount < 2 || input.installmentCount > 120)) {
    return { error: "Parcelamento precisa ter de 2 a 120 parcelas." };
  }
  if (input.tipo === "parcelado" && input.installmentAmounts) {
    const amounts = input.installmentAmounts.map((a) => Math.round(a * 100) / 100);
    if (amounts.length !== input.installmentCount || amounts.some((a) => !Number.isFinite(a) || a <= 0)) return { error: "Valores das parcelas inválidos." };
    const sum = Math.round(amounts.reduce((s, a) => s + a, 0) * 100) / 100;
    const expected = Math.round((input.originalAmount - (input.discountAmount ?? 0) + (input.additionAmount ?? 0)) * 100) / 100;
    if (Math.abs(sum - expected) >= 0.01) return { error: "A soma das parcelas não confere com o total. Revise a prévia." };
    input = { ...input, installmentAmounts: amounts };
  }
  if (input.tipo === "recorrente" && !input.recurrenceFrequency) return { error: "Escolha a frequência da recorrência." };
  const usesDay = input.tipo === "recorrente" && input.recurrenceFrequency !== "semanal" && input.recurrenceDay !== undefined;
  if (usesDay && !(Number.isInteger(input.recurrenceDay) && input.recurrenceDay! >= 1 && input.recurrenceDay! <= 31)) {
    return { error: "Dia do vencimento precisa ser entre 1 e 31." };
  }
  if (input.tipo === "recorrente" && input.recurrenceEndType === "em_data") {
    if (!input.recurrenceEndDate || !DATE_RE.test(input.recurrenceEndDate)) return { error: "Informe a data de término." };
    if (input.recurrenceEndDate < input.dueDate) return { error: "A data de término precisa ser depois do início." };
  }
  const firstDueDate = usesDay ? firstDueOnOrAfter(input.dueDate, input.recurrenceDay!) : input.dueDate;
  const settled = input.tipo === "parcelado" ? false : input.settled;
  if (settled && (!input.paymentMethod || !PAYMENT_METHODS.includes(input.paymentMethod))) {
    return { error: "Informe a forma de pagamento." };
  }

  const supabase = await createSupabaseServerClient();

  for (const [table, id, label] of [
    ["clients", input.clientId, "Cliente"],
    ["client_services", input.clientServiceId, "Serviço contratado"],
    ["financial_categories", input.categoryId, "Categoria"],
    ["financial_reference_types", input.referenceTypeId, "Referente a"],
  ] as const) {
    const err = await assertBelongsToSpace(supabase, table, id, space.id, label);
    if (err) return { error: err };
  }

  if (input.payerLabel && (scope === "pessoal" || input.kind !== "saida" || input.tipo !== "unico")) return { error: "“Quem pagou” só existe em saída única do financeiro de uma empresa." };
  const personalPayment = settled && !input.recordOnly && input.payerLabel === "junior" && !!input.personalAccountId && input.kind === "saida" && scope !== "pessoal";
  if (settled && !input.recordOnly && input.payerLabel === "junior" && !personalPayment) {
    return { error: "Escolha a conta pessoal de onde saiu o dinheiro ou desligue \"Descontar de uma conta\"." };
  }
  if (settled && !input.recordOnly && input.payerLabel !== "guilherme" && !personalPayment) {
    const accountError = await assertUsableAccount(supabase, input.accountId, space.id);
    if (accountError) return { error: accountError };
  }

  const created = await createOriginWithCharges(supabase, space.id, profile.id, {
    kind: input.kind,
    tipo: input.tipo,
    description: input.description,
    clientId: input.clientId,
    clientServiceId: input.clientServiceId,
    referenceTypeId: input.referenceTypeId,
    categoryId: input.categoryId,
    supplierName: input.supplierName,
    amount: input.originalAmount,
    discountAmount: input.discountAmount,
    additionAmount: input.additionAmount,
    firstDueDate,
    competencyDate: input.competencyDate || null,
    installmentCount: input.installmentCount,
    installmentAmounts: input.tipo === "parcelado" ? input.installmentAmounts : undefined,
    recurrenceFrequency: input.recurrenceFrequency,
    recurrenceInterval: input.recurrenceInterval,
    recurrenceEndType: input.recurrenceEndType,
    recurrenceEndDate: input.recurrenceEndDate,
    recurrenceEndOccurrences: input.recurrenceEndOccurrences,
    recurrenceDay: usesDay ? input.recurrenceDay : null,
    notes: input.notes,
  });
  if (created.error || !created.charges) return { error: created.error ?? "Não foi possível criar a movimentação." };

  if (settled && personalPayment) {
    const first = created.charges[0];
    const paid = await payChargeWithPersonalAccountCore(first.id, {
      amount: Number(first.amount),
      paymentDate: input.paymentDate && DATE_RE.test(input.paymentDate) ? input.paymentDate : input.dueDate,
      paymentMethod: input.paymentMethod!,
      personalAccountId: input.personalAccountId!,
      personalCategoryId: input.personalCategoryId || undefined,
      settle: true,
    });
    revalidateFinancialViews(scope);
    if (paid.error) return { error: `Despesa criada como pendente (nenhum saldo foi alterado), mas o pagamento falhou: ${paid.error}`, id: created.originId };
    return { success: "Despesa paga e descontada da conta pessoal.", id: created.originId };
  }

  if (settled) {
    // Único (ou 1ª competência de recorrente) já liquidado na criação.
    const first = created.charges[0];
    const { error: paymentError } = await supabase.from("financial_payments").insert({
      space_id: space.id,
      charge_id: first.id,
      amount: Number(first.amount),
      payment_date: input.paymentDate && DATE_RE.test(input.paymentDate) ? input.paymentDate : input.dueDate,
      payment_method: input.paymentMethod!,
      account_id: input.recordOnly || input.payerLabel === "guilherme" ? null : input.accountId!,
      ...(input.payerLabel ? { payer_label: input.payerLabel } : {}),
      created_by: profile.id,
    });
    if (paymentError) {
      revalidateFinancialViews(scope);
      return { error: `Movimentação criada como pendente, mas o pagamento falhou: ${paymentError.message}` };
    }
  }

  revalidateFinancialViews(scope);
  const label = input.kind === "entrada" ? "a receber" : "a pagar";
  return { success: settled ? "Movimentação registrada." : `Lançado em ${label}.`, id: created.originId };
}

// -----------------------------------------------------------------------------
// Pagamentos — "Marcar como recebido/pago" (suporta valor diferente do
// cobrado e pagamento parcial), desfazer.
// -----------------------------------------------------------------------------

export type RegisterPaymentInput = {
  amount: number;
  paymentDate: string;
  paymentMethod: FinancialPaymentMethod;
  accountId: string;
  payerLabel?: "junior" | "guilherme" | "empresa";
  recordOnly?: boolean;
  /** Pago pelo Ricardo Júnior descontando de uma conta do Financeiro Pessoal. */
  personalAccountId?: string;
  /** Categoria da saída no Pessoal (vazio = a vinculada à empresa ou a automática). */
  personalCategoryId?: string;
  notes?: string;
  /**
   * true = este pagamento QUITA a cobrança mesmo com valor diferente do
   * restante: a diferença vira desconto (recebeu menos) ou acréscimo
   * (recebeu mais/juros) na própria cobrança — o valor cobrado original
   * continua registrado em `original_amount`. false = pagamento parcial
   * (a cobrança continua em aberto pelo restante).
   */
  settle: boolean;
};

export async function registerPaymentAction(scope: FinancialScope, chargeId: string, input: RegisterPaymentInput): Promise<ActionState> {
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  if (!Number.isFinite(input.amount) || input.amount <= 0) return { error: "Informe um valor válido." };
  if (!input.paymentDate || !DATE_RE.test(input.paymentDate)) return { error: "Informe a data real do pagamento." };
  if (!PAYMENT_METHODS.includes(input.paymentMethod)) return { error: "Forma de pagamento inválida." };

  const supabase = await createSupabaseServerClient();

  const { data: charge, error: chargeError } = await supabase
    .from("financial_charges")
    .select("id, kind, description, status, original_amount, discount_amount, addition_amount, amount")
    .eq("id", chargeId)
    .eq("space_id", space.id)
    .maybeSingle();
  if (chargeError) return { error: chargeError.message };
  if (!charge) return { error: "Cobrança não encontrada." };
  if (charge.status === "cancelado") return { error: "Esta cobrança foi cancelada." };
  // Dívida: pagamento é SEMPRE parcial/exato. "Quitar" com valor menor
  // transformava o restante em desconto (R$ 1.000 virava R$ 525) — nunca mais.
  if (isDebtCharge(charge)) input = { ...input, settle: false };

  const externalPartner = scope === "visionario" && charge.kind === "saida" && input.payerLabel === "guilherme";
  const noAccountMovement = externalPartner || input.recordOnly === true;
  if (input.payerLabel && scope === "pessoal") return { error: "“Quem pagou” só existe no financeiro de uma empresa." };
  const juniorPaying = scope !== "pessoal" && charge.kind === "saida" && input.payerLabel === "junior";
  if (juniorPaying && !input.recordOnly) {
    // Dinheiro do Júnior sai do Financeiro PESSOAL dele — nunca de uma conta
    // da empresa (senão o gasto contaria duas vezes). Atômico no banco.
    if (!input.personalAccountId) return { error: "Escolha a conta pessoal de onde saiu o dinheiro ou desligue \"Descontar de uma conta\"." };
    const paid = await payChargeWithPersonalAccountCore(chargeId, {
      amount: input.amount,
      paymentDate: input.paymentDate,
      paymentMethod: input.paymentMethod,
      personalAccountId: input.personalAccountId,
      personalCategoryId: input.personalCategoryId || undefined,
      settle: input.settle,
      notes: input.notes,
    });
    if (paid.error) return { error: paid.error };
    revalidateFinancialViews(scope);
    return { success: paid.success };
  }
  if (!noAccountMovement && !juniorPaying) {
    const accountError = await assertUsableAccount(supabase, input.accountId, space.id);
    if (accountError) return { error: accountError };
  }

  // Caminho atômico (migration 20261111100000): ajuste do "quitar" +
  // pagamento numa transação, guardando o desconto/acréscimo DESTE
  // pagamento para um desfazer exato. Sem a migration, segue o caminho antigo.
  {
    const verb = charge.kind === "entrada" ? "Recebimento" : "Pagamento";
    const { data: rpcData, error: rpcError } = await (supabase as unknown as SupabaseClient).rpc("fin_register_payment", {
      p_charge_id: chargeId,
      p_amount: Math.round(input.amount * 100) / 100,
      p_payment_date: input.paymentDate,
      p_payment_method: input.paymentMethod,
      p_account_id: noAccountMovement ? null : input.accountId,
      p_settle: input.settle,
      p_notes: input.notes?.trim() || null,
      p_payer_label: scope !== "pessoal" && charge.kind === "saida" && input.payerLabel ? input.payerLabel : null,
    });
    if (!rpcError) {
      revalidateFinancialViews(scope);
      const r = (rpcData ?? {}) as { discount?: number; addition?: number; remaining?: number };
      const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
      if (Number(r.discount) > 0) return { success: `${verb} registrado e quitado com desconto de ${brl(Number(r.discount))}.` };
      if (Number(r.addition) > 0) return { success: `${verb} registrado e quitado com acréscimo de ${brl(Number(r.addition))}.` };
      if (Number(r.remaining) > 0) return { success: `${verb} parcial registrado — restam ${brl(Number(r.remaining))} em aberto.` };
      return { success: `${verb} registrado.` };
    }
    if (!isMissingFunctionError(rpcError, "fin_register_payment")) return { error: rpcError.message };
  }

  const { data: existingPayments, error: paymentsError } = await supabase
    .from("financial_payments")
    .select("amount")
    .eq("charge_id", chargeId);
  if (paymentsError) return { error: paymentsError.message };

  const cents = (v: number) => Math.round(v * 100) / 100;
  const paid = cents((existingPayments ?? []).reduce((s, p) => s + Number(p.amount), 0));
  const remaining = cents(Number(charge.amount) - paid);
  if (remaining <= 0) return { error: "Esta cobrança já está quitada." };

  const amount = cents(input.amount);
  if (!input.settle && amount > remaining) {
    return { error: `Valor maior que o restante (${remaining.toFixed(2).replace(".", ",")}). Marque "quitar" para registrar a diferença como acréscimo.` };
  }

  if (input.settle && amount !== remaining) {
    const diff = cents(amount - remaining);
    const patch =
      diff < 0
        ? { discount_amount: cents(Number(charge.discount_amount) + -diff) }
        : { addition_amount: cents(Number(charge.addition_amount) + diff) };
    if (diff < 0 && cents(Number(charge.discount_amount) - diff) > Number(charge.original_amount) + Number(charge.addition_amount)) {
      return { error: "Desconto maior que o valor da cobrança." };
    }
    const { error: adjustError } = await supabase
      .from("financial_charges")
      .update({ ...patch, updated_by: profile.id })
      .eq("id", chargeId)
      .eq("space_id", space.id);
    if (adjustError) return { error: adjustError.message };
  }

  const { error } = await supabase.from("financial_payments").insert({
    space_id: space.id,
    charge_id: chargeId,
    amount,
    payment_date: input.paymentDate,
    payment_method: input.paymentMethod,
    account_id: noAccountMovement ? null : input.accountId,
    ...(scope !== "pessoal" && charge.kind === "saida" && input.payerLabel ? { payer_label: input.payerLabel } : {}),
    notes: input.notes?.trim() || null,
    created_by: profile.id,
  });
  if (error) return { error: error.message };

  revalidateFinancialViews(scope);
  const verb = charge.kind === "entrada" ? "Recebimento" : "Pagamento";
  const partial = !input.settle && amount < remaining;
  return { success: partial ? `${verb} parcial registrado.` : `${verb} registrado.` };
}

export async function deletePaymentAction(scope: FinancialScope, paymentId: string): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("financial_payments")
    .delete()
    .eq("id", paymentId)
    .eq("space_id", space.id)
    .select("id")
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data) return { error: "Pagamento não encontrado." };
  revalidateFinancialViews(scope);
  return { success: "Pagamento desfeito — a cobrança voltou a ficar em aberto." };
}

/**
 * "Desfazer pagamento" de UM pagamento (migration 20261111100000), numa
 * transação no banco:
 *  - refund = true: o lançamento sai do caixa, o valor efetivamente pago
 *    volta à conta de origem (pagamento com conta pessoal: volta à mesma
 *    conta pessoal) e o desconto/acréscimo aplicado por ele é revertido;
 *  - refund = false: a cobrança reabre, mas o MESMO lançamento de caixa passa
 *    para a saída "Sem devolução · …" (saldo igual, travado para sempre).
 * Um pagamento só pode ser desfeito uma vez.
 */
export async function undoPaymentAction(scope: FinancialScope, paymentId: string, refund: boolean, note?: string): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  const supabase = await createSupabaseServerClient();
  const { data: payment } = await supabase.from("financial_payments").select("id").eq("id", paymentId).eq("space_id", space.id).maybeSingle();
  if (!payment) return { error: "Pagamento não encontrado (talvez já tenha sido desfeito). Recarregue a página." };

  const { data, error } = await (supabase as unknown as SupabaseClient).rpc("fin_undo_payment", {
    p_payment_id: paymentId,
    p_refund: refund,
    p_note: note?.trim() || null,
  });
  if (error) {
    if (!isMissingFunctionError(error, "fin_undo_payment")) return { error: error.message };
    if (!refund) return { error: UNDO_MIGRATION_MESSAGE };
    return deletePaymentAction(scope, paymentId);
  }
  revalidateFinancialViews(scope);
  const r = (data ?? {}) as { discount_reverted?: number; addition_reverted?: number };
  const adj = Number(r.discount_reverted) > 0 ? " O desconto aplicado foi revertido." : Number(r.addition_reverted) > 0 ? " O acréscimo aplicado foi revertido." : "";
  return {
    success: refund
      ? `Pagamento desfeito — o valor voltou para a conta de origem e a cobrança está em aberto.${adj}`
      : `Pagamento desfeito sem devolução — a cobrança está em aberto e o saldo da conta não mudou (registrado em "Sem devolução").${adj}`,
  };
}

/**
 * "Marcar novamente como pendente" (pagamento registrado por engano):
 * remove TODOS os pagamentos da cobrança — ela volta para A receber/A
 * pagar e o saldo da conta volta ao que era. Em cobranças de contrato
 * (que nascem sem desconto/acréscimo), também desfaz o ajuste feito pelo
 * "Quitar" com valor diferente, devolvendo o valor original.
 */
export async function undoChargePaymentsAction(scope: FinancialScope, chargeId: string): Promise<ActionState> {
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  const supabase = await createSupabaseServerClient();

  const { data: charge, error: chargeError } = await supabase
    .from("financial_charges")
    .select("id, kind, client_service_id, discount_amount, addition_amount")
    .eq("id", chargeId)
    .eq("space_id", space.id)
    .maybeSingle();
  if (chargeError) return { error: chargeError.message };
  if (!charge) return { error: "Cobrança não encontrada." };

  const { data: removed, error } = await supabase
    .from("financial_payments")
    .delete()
    .eq("charge_id", chargeId)
    .eq("space_id", space.id)
    .select("id");
  if (error) return { error: error.message };
  if (!removed || removed.length === 0) return { error: "Esta cobrança não tem pagamento registrado." };

  if (charge.client_service_id && (Number(charge.discount_amount) !== 0 || Number(charge.addition_amount) !== 0)) {
    await supabase
      .from("financial_charges")
      .update({ discount_amount: 0, addition_amount: 0, updated_by: profile.id })
      .eq("id", chargeId)
      .eq("space_id", space.id);
  }

  revalidateFinancialViews(scope);
  return { success: charge.kind === "entrada" ? "Cobrança voltou para pendente." : "Despesa voltou para pendente." };
}

export async function cancelChargeAction(scope: FinancialScope, chargeId: string): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "delete");
  const supabase = await createSupabaseServerClient();
  const { data: payments } = await supabase.from("financial_payments").select("id").eq("charge_id", chargeId).limit(1);
  if ((payments?.length ?? 0) > 0) return { error: "Esta cobrança já tem pagamento — desfaça o pagamento antes de cancelar." };
  const { error } = await supabase
    .from("financial_charges")
    .update({ status: "cancelado" as FinancialChargeStatus })
    .eq("id", chargeId)
    .eq("space_id", space.id);
  if (error) return { error: error.message };
  revalidateFinancialViews(scope);
  return { success: "Cobrança cancelada." };
}

/**
 * Encerra uma recorrência (ex.: cancelou a assinatura): para de gerar
 * novas competências e cancela as futuras ainda não pagas. Competências já
 * pagas/atrasadas continuam como estão (histórico e dívidas reais).
 */
/**
 * Recorrências controladas por outro módulo (contrato de cliente,
 * renovação de domínio) só podem ser editadas/canceladas por lá — senão
 * contrato/domínio e Financeiro deixariam de bater.
 */
async function managedElsewhereError(supabase: Supa, originId: string, clientServiceId: string | null): Promise<string | null> {
  if (clientServiceId) return "Esta recorrência vem de um serviço contratado — edite, pause ou encerre o serviço na ficha do cliente.";
  const { data } = await supabase.from("domains").select("domain").eq("financial_origin_id", originId).limit(1);
  if (data && data.length > 0) return `Esta recorrência é a renovação do domínio ${data[0].domain} — altere na página Domínios.`;
  return null;
}

export async function stopRecurrenceAction(scope: FinancialScope, originId: string): Promise<ActionState> {
  const { space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  const supabase = await createSupabaseServerClient();

  const { data: origin, error } = await supabase
    .from("financial_origins")
    .select("id, client_service_id, origin_type")
    .eq("id", originId)
    .eq("space_id", space.id)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!origin || origin.origin_type !== "recorrente") return { error: "Recorrência não encontrada." };
  const managed = await managedElsewhereError(supabase, originId, origin.client_service_id);
  if (managed) return { error: managed };

  const { error: stopError } = await supabase
    .from("financial_origins")
    .update({ is_active: false })
    .eq("id", originId)
    .eq("space_id", space.id);
  if (stopError) return { error: stopError.message };

  const today = todayKeySaoPaulo();
  const siblings = await listFinancialChargesByOrigin(originId);
  const futureIds = siblings.filter((c) => c.status === "ativo" && c.due_date > today).map((c) => c.id);
  if (futureIds.length > 0) {
    const { data: paid } = await supabase.from("financial_payments").select("charge_id").in("charge_id", futureIds);
    const paidIds = new Set((paid ?? []).map((p) => p.charge_id));
    const toCancel = futureIds.filter((id) => !paidIds.has(id));
    if (toCancel.length > 0) {
      await supabase.from("financial_charges").update({ status: "cancelado" }).in("id", toCancel).eq("space_id", space.id);
    }
  }

  revalidateFinancialViews(scope);
  return { success: "Recorrência cancelada. Nenhum novo vencimento será gerado; o histórico foi mantido." };
}

/** Reativa uma recorrência cancelada: volta a gerar a partir da próxima competência (sem cobrar os meses parados). */
export async function resumeRecurrenceAction(scope: FinancialScope, originId: string): Promise<ActionState> {
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  const supabase = await createSupabaseServerClient();

  const { data: origin, error } = await supabase
    .from("financial_origins")
    .select("id, client_service_id, origin_type, recurrence_end_type, recurrence_end_date")
    .eq("id", originId)
    .eq("space_id", space.id)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!origin || origin.origin_type !== "recorrente") return { error: "Recorrência não encontrada." };
  const managed = await managedElsewhereError(supabase, originId, origin.client_service_id);
  if (managed) return { error: managed };
  if (origin.recurrence_end_type === "em_data" && origin.recurrence_end_date && origin.recurrence_end_date < todayKeySaoPaulo()) {
    return { error: "A data de término desta recorrência já passou — edite o término antes de reativar." };
  }

  const resumeError = await resumeRecurringOrigin(supabase, space.id, profile.id, originId);
  if (resumeError) return { error: resumeError };

  revalidateFinancialViews(scope);
  return { success: "Recorrência reativada a partir do próximo vencimento." };
}

/**
 * Só ao CONFIRMAR o pagamento antecipado de um mês ainda sem cobrança
 * gerada (navegar entre os meses nunca grava nada). Devolve a cobrança
 * daquela competência — a existente ou a recém-criada, nunca duas.
 */
export async function prepareRecurrencePaymentAction(scope: FinancialScope, originId: string, dueDate: string): Promise<ActionState> {
  if (!DATE_RE.test(dueDate)) return { error: "Vencimento inválido." };
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "create");
  return materializeOccurrence(await createSupabaseServerClient(), space.id, profile.id, originId, dueDate);
}

export type RecurrenceUpdateInput = {
  description: string;
  amount: number;
  frequency: FinancialRecurrenceFrequency;
  interval?: number | null;
  /** Dia fixo de vencimento (1..31); ignorado em semanal. */
  dueDay?: number | null;
  categoryId?: string | null;
  notes?: string | null;
  /** null = sem data de término. */
  endDate?: string | null;
};

/**
 * Edita a RECORRÊNCIA (não uma ocorrência): descrição, valor, dia,
 * frequência, categoria, observações e término. Vale só daqui pra frente:
 *  - competências já pagas (ou com pagamento parcial) nunca mudam;
 *  - competências vencidas e não pagas continuam como estão (dívida real);
 *  - competências futuras em aberto recebem o novo valor/dia;
 *  - mudar a frequência substitui as futuras em aberto pela nova série.
 */
export async function updateRecurrenceAction(scope: FinancialScope, originId: string, input: RecurrenceUpdateInput): Promise<ActionState> {
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  if (!input.description?.trim()) return { error: "Informe a descrição." };
  if (!Number.isFinite(input.amount) || input.amount <= 0) return { error: "Informe um valor válido." };
  const weekly = input.frequency === "semanal";
  if (!weekly && !(Number.isInteger(input.dueDay) && input.dueDay! >= 1 && input.dueDay! <= 31)) {
    return { error: "Dia do vencimento precisa ser entre 1 e 31." };
  }
  if (input.endDate && !DATE_RE.test(input.endDate)) return { error: "Data de término inválida." };

  const supabase = await createSupabaseServerClient();
  const { data: origin, error } = await supabase
    .from("financial_origins")
    .select("*")
    .eq("id", originId)
    .eq("space_id", space.id)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!origin || origin.origin_type !== "recorrente") return { error: "Recorrência não encontrada." };
  const managed = await managedElsewhereError(supabase, originId, origin.client_service_id);
  if (managed) return { error: managed };
  if (input.categoryId) {
    const err = await assertBelongsToSpace(supabase, "financial_categories", input.categoryId, space.id, "Categoria");
    if (err) return { error: err };
  }

  const amount = Math.round(input.amount * 100) / 100;
  const dueDay = weekly ? null : input.dueDay!;
  // Intervalo só conta em "a cada N meses": recorrências mensais antigas foram gravadas com
  // recurrence_interval = 2 (padrão do formulário) e a edição manda null — comparar cru fazia
  // QUALQUER edição parecer troca de frequência (cancelava a 1ª competência e recriava a série
  // a partir de hoje, antes do início).
  const interval = normalizedInterval(input.frequency, input.interval);
  const frequencyChanged =
    origin.recurrence_frequency !== input.frequency ||
    normalizedInterval(origin.recurrence_frequency, origin.recurrence_interval) !== interval;

  const { error: updateError } = await supabase
    .from("financial_origins")
    .update({
      description: input.description.trim(),
      category_id: input.categoryId || null,
      recurrence_frequency: input.frequency,
      recurrence_interval: interval,
      recurrence_day: dueDay,
      recurrence_amount: amount,
      notes: input.notes?.trim() || null,
      recurrence_end_type: input.endDate ? "em_data" : "nunca",
      recurrence_end_date: input.endDate || null,
    })
    .eq("id", originId)
    .eq("space_id", space.id);
  if (updateError) {
    const hint = /recurrence_day|recurrence_amount|notes/.test(updateError.message)
      ? " — execute a migration 011_recurring_payables.sql no Supabase."
      : "";
    return { error: `${updateError.message}${hint}` };
  }

  const today = todayKeySaoPaulo();
  const { data: charges } = await supabase
    .from("financial_charges")
    .select("*")
    .eq("origin_id", originId)
    .eq("space_id", space.id)
    .order("due_date", { ascending: true });
  const all = charges ?? [];
  const ids = all.map((c) => c.id);
  const { data: paid } = ids.length > 0 ? await supabase.from("financial_payments").select("charge_id").in("charge_id", ids) : { data: [] };
  const paidIds = new Set((paid ?? []).map((p) => p.charge_id));
  const openFuture = all.filter((c) => c.status === "ativo" && c.due_date >= today && !paidIds.has(c.id));
  // Barreira mínima: nenhuma ocorrência pode vencer antes do início da recorrência.
  const start = recurrenceStartDate(origin, all);

  if (!frequencyChanged) {
    for (const c of openFuture) {
      const { y, m } = parseDateKey(c.due_date);
      // Mesmo mês/competência, novo dia (mês curto → último dia válido).
      const newDue = weekly ? c.due_date : addMonthsKey(makeDateKey(y, m, 1), 0, dueDay!);
      await supabase
        .from("financial_charges")
        .update({
          description: input.description.trim(),
          category_id: input.categoryId || null,
          original_amount: amount,
          due_date: newDue >= today && isOnOrAfterRecurrenceStart(newDue, start) ? newDue : c.due_date,
          updated_by: profile.id,
        })
        .eq("id", c.id)
        .eq("space_id", space.id);
    }
  } else {
    if (openFuture.length > 0) {
      await supabase
        .from("financial_charges")
        .update({ status: "cancelado", updated_by: profile.id })
        .in("id", openFuture.map((c) => c.id))
        .eq("space_id", space.id);
    }
    // Próxima ocorrência da NOVA série, a partir de hoje — mas nunca antes do
    // início: se a recorrência só começa no mês que vem, a nova série também.
    const past = all.filter((c) => c.due_date < today && isOnOrAfterRecurrenceStart(c.due_date, start));
    const anchorDay = dueDay ?? recurrenceAnchorDay(origin, all[0]?.due_date);
    const from = start && start > today ? start : today;
    let next = past.length > 0 ? past[past.length - 1].due_date : weekly ? from : firstDueOnOrAfter(from, dueDay!);
    for (let guard = 0; guard < 2000 && (next < today || !isOnOrAfterRecurrenceStart(next, start)); guard++) {
      next = nextOccurrence(next, input.frequency, interval, anchorDay);
    }
    if (past.length > 0 && next === past[past.length - 1].due_date) {
      next = nextOccurrence(next, input.frequency, interval, anchorDay);
    }
    if (origin.is_active && !(input.endDate && next > input.endDate)) {
      const existing = all.find((c) => c.due_date === next);
      if (existing && !paidIds.has(existing.id)) {
        await supabase
          .from("financial_charges")
          .update({ status: "ativo", original_amount: amount, description: input.description.trim(), category_id: input.categoryId || null })
          .eq("id", existing.id)
          .eq("space_id", space.id);
      } else if (!existing) {
        const template = all[all.length - 1];
        await supabase.from("financial_charges").insert({
          space_id: space.id,
          origin_id: originId,
          kind: origin.kind,
          description: input.description.trim(),
          client_id: origin.client_id,
          category_id: input.categoryId || null,
          reference_type_id: origin.reference_type_id ?? template?.reference_type_id ?? null,
          supplier_name: origin.supplier_name,
          original_amount: amount,
          due_date: next,
          competency_date: occurrenceCompetency(input.frequency, next),
          created_by: profile.id,
        });
      }
    }
  }

  revalidateFinancialViews(scope);
  return { success: "Recorrência atualizada. O novo valor vale para as próximas competências." };
}

// -----------------------------------------------------------------------------
// Edição — "somente este" ou "este e os próximos". Nunca toca em valor/data
// de cobrança que já tem pagamento registrado.
// -----------------------------------------------------------------------------

export async function updateChargeAction(
  scope: FinancialScope,
  chargeId: string,
  updates: {
    description?: string;
    categoryId?: string | null;
    referenceTypeId?: string | null;
    originalAmount?: number;
    discountAmount?: number;
    additionAmount?: number;
    dueDate?: string;
    competencyDate?: string | null;
    notes?: string;
  },
  applyToFuture: boolean
): Promise<ActionState> {
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "edit");
  const supabase = await createSupabaseServerClient();

  const { data: charge, error: chargeError } = await supabase
    .from("financial_charges")
    .select("*")
    .eq("id", chargeId)
    .eq("space_id", space.id)
    .maybeSingle();
  if (chargeError) return { error: chargeError.message };
  if (!charge) return { error: "Cobrança não encontrada." };

  for (const [table, id, label] of [
    ["financial_categories", updates.categoryId ?? undefined, "Categoria"],
    ["financial_reference_types", updates.referenceTypeId ?? undefined, "Referente a"],
  ] as const) {
    const err = await assertBelongsToSpace(supabase, table, id, space.id, label);
    if (err) return { error: err };
  }

  const { data: payments } = await supabase.from("financial_payments").select("id").eq("charge_id", chargeId).limit(1);
  const hasPayment = (payments?.length ?? 0) > 0;

  const touchesAmountOrDate =
    updates.originalAmount !== undefined ||
    updates.discountAmount !== undefined ||
    updates.additionAmount !== undefined ||
    updates.dueDate !== undefined;

  if (charge.card_invoice_id && (touchesAmountOrDate || applyToFuture)) {
    return { error: "Esta cobrança é a fatura de um cartão: o valor e o vencimento seguem as compras e o cartão (Financeiro → Cartões de crédito)." };
  }

  if (hasPayment && touchesAmountOrDate) {
    return { error: "Esta cobrança já tem pagamento registrado — não é possível alterar valor/data. Só observações podem ser editadas." };
  }

  const patch = {
    ...(updates.description !== undefined && { description: updates.description.trim() }),
    ...(updates.categoryId !== undefined && { category_id: updates.categoryId }),
    ...(updates.referenceTypeId !== undefined && { reference_type_id: updates.referenceTypeId }),
    ...(updates.originalAmount !== undefined && { original_amount: updates.originalAmount }),
    ...(updates.discountAmount !== undefined && { discount_amount: updates.discountAmount }),
    ...(updates.additionAmount !== undefined && { addition_amount: updates.additionAmount }),
    ...(updates.dueDate !== undefined && { due_date: updates.dueDate }),
    ...(updates.competencyDate !== undefined && { competency_date: updates.competencyDate }),
    ...(updates.notes !== undefined && { notes: updates.notes.trim() || null }),
    updated_by: profile.id,
  };

  const { error } = await supabase.from("financial_charges").update(patch).eq("id", chargeId).eq("space_id", space.id);
  if (error) {
    if (isUniqueViolation(error)) return { error: "Já existe uma cobrança desta série nesse vencimento." };
    return { error: error.message };
  }

  if (applyToFuture) {
    const siblings = await listFinancialChargesByOrigin(charge.origin_id);
    const candidateIds = siblings
      .filter((s) => s.id !== chargeId && s.due_date >= charge.due_date && s.status === "ativo")
      .map((s) => s.id);
    if (candidateIds.length > 0) {
      const { data: paidRows } = await supabase.from("financial_payments").select("charge_id").in("charge_id", candidateIds);
      const paidIds = new Set((paidRows ?? []).map((p) => p.charge_id));
      const futureSiblingIds = candidateIds.filter((id) => !paidIds.has(id));
      const siblingPatch = {
        ...(updates.description !== undefined && { description: updates.description.trim() }),
        ...(updates.categoryId !== undefined && { category_id: updates.categoryId }),
        ...(updates.referenceTypeId !== undefined && { reference_type_id: updates.referenceTypeId }),
        ...(updates.originalAmount !== undefined && { original_amount: updates.originalAmount }),
        ...(updates.discountAmount !== undefined && { discount_amount: updates.discountAmount }),
        ...(updates.additionAmount !== undefined && { addition_amount: updates.additionAmount }),
        updated_by: profile.id,
      };
      if (futureSiblingIds.length > 0 && Object.keys(siblingPatch).length > 1) {
        await supabase.from("financial_charges").update(siblingPatch).in("id", futureSiblingIds).eq("space_id", space.id);
      }
    }
  }

  revalidateFinancialViews(scope);
  return { success: "Cobrança atualizada." };
}

/** Lança uma despesa única dividida entre Júnior e Guilherme. */
export async function createPartnerExpenseAction(input: {
  description: string; amount: number; junior: number; guilherme: number; empresa: number;
  date: string; juniorAccountId?: string; companyAccountId?: string; recordOnly: boolean;
}): Promise<ActionState> {
  const { space } = await requireScopedModulePermission("visionario", "financeiro", "create");
  const round = (v: number) => Math.round(v * 100) / 100;
  if (!input.description.trim() || !DATE_RE.test(input.date)) return { error: "Informe descrição e data válidas." };
  if (![input.amount,input.junior,input.guilherme,input.empresa].every(v => Number.isFinite(v) && v >= 0) || input.amount <= 0 || round(input.junior + input.guilherme + input.empresa) !== round(input.amount)) return { error: "A soma de empresa, Júnior e Guilherme deve ser igual ao total." };
  if (input.junior > 0 && !input.recordOnly && !input.juniorAccountId) return { error: "Escolha a conta do Júnior ou marque somente registrar." };
  if (input.empresa > 0 && !input.recordOnly && !input.companyAccountId) return { error: "Escolha a conta da empresa ou marque somente registrar." };
  const created = await createMovementAction("visionario", { kind: "saida", description: input.description.trim(), originalAmount: input.amount, dueDate: input.date, tipo: "unico", settled: false });
  if (created.error || !created.id) return created;
  const supabase = await createSupabaseServerClient();
  const { data: charge, error } = await supabase.from("financial_charges").select("id").eq("origin_id", created.id).eq("space_id", space.id).single();
  if (error || !charge) return { error: "Despesa criada como pendente; não foi possível localizar a cobrança." };
  for (const [payer, amount] of [["junior",input.junior],["guilherme",input.guilherme],["empresa",input.empresa]] as const) {
    if (amount <= 0) continue;
    const paid = await registerPaymentAction("visionario", charge.id, { amount, paymentDate: input.date, paymentMethod: "pix", accountId: payer === "empresa" ? input.companyAccountId ?? "" : "", ...(payer === "junior" && input.juniorAccountId ? { personalAccountId: input.juniorAccountId } : {}), payerLabel: payer, recordOnly: payer === "guilherme" || input.recordOnly, settle: false });
    if (paid.error) return { error: "Despesa criada, mas um pagamento ficou pendente: " + paid.error };
  }
  revalidateFinancialViews("visionario");
  return { success: "Gasto dos sócios registrado." };
}

/** Registra a dívida histórica com pagamento inicial, sem movimentar novamente o caixa. */
export async function initializeFormerPartnerDebtAction(): Promise<ActionState> {
  const { space } = await requireScopedModulePermission("visionario", "financeiro", "create");
  const supabase = await createSupabaseServerClient();
  const description = FORMER_PARTNER_DEBT_DESCRIPTION;
  const { data: existing, error: lookupError } = await supabase.from("financial_charges")
    .select("id").eq("space_id", space.id).eq("description", description).limit(1);
  if (lookupError) return { error: lookupError.message };
  if (existing?.length) return { error: "Essa dívida já está cadastrada." };
  const created = await createMovementAction("visionario", {
    kind: "saida", description, supplierName: "G", originalAmount: 1000,
    dueDate: todayKeySaoPaulo(), tipo: "unico", settled: false,
    notes: "Dívida com ex-sócio. Pagamento anterior de R$ 172 registrado apenas para histórico, sem novo débito no caixa."
  });
  if (created.error || !created.id) return created;
  const { data: charge, error } = await supabase.from("financial_charges")
    .select("id").eq("space_id", space.id).eq("origin_id", created.id).single();
  if (error || !charge) return { error: "Dívida criada, mas não foi possível localizar a cobrança para registrar os R$ 172." };
  const payment = await registerPaymentAction("visionario", charge.id, {
    amount: 172, paymentDate: todayKeySaoPaulo(), paymentMethod: "pix",
    accountId: "", recordOnly: true, settle: false,
    notes: "Pagamento anterior informado pelo usuário; data exata não informada."
  });
  if (payment.error) return { error: "Dívida criada, mas o pagamento inicial precisa ser registrado: " + payment.error };
  return { success: "Dívida cadastrada: R$ 1.000, com R$ 172 já pagos." };
}
