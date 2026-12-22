import { addMonthsKey, parseDateKey } from "@/lib/recurrence";
import { cents, MAX_INSTALLMENTS } from "@/lib/finance/installments";
import type { FinancialCharge, FinancialDebtEvent, FinancialOrigin, FinancialPayment } from "@/types/database.types";

/**
 * Gestão de dívidas, empréstimos e parcelamentos — puro (sem I/O). As telas
 * usam para as prévias; quem grava (e confere saldo, soma e permissão de
 * novo) são as funções do banco da migration 20261222100000.
 * Nenhum juro é inventado: só valores informados pelo usuário entram.
 */

const sum = (values: number[]) => cents(values.reduce((s, v) => s + v, 0));

export type DebtInstallment = {
  id: string;
  number: number;
  dueDate: string;
  amount: number;
  paid: number;
  remaining: number;
  cancelled: boolean;
};

/** Cobranças de uma origem com quanto já foi pago, por vencimento. */
export function debtInstallments(originId: string, charges: FinancialCharge[], payments: FinancialPayment[]): DebtInstallment[] {
  const own = charges.filter((c) => c.origin_id === originId);
  const paid = new Map<string, number>(own.map((c) => [c.id, 0]));
  for (const p of payments) if (paid.has(p.charge_id)) paid.set(p.charge_id, cents(paid.get(p.charge_id)! + Number(p.amount)));
  return own
    .map((c, i) => {
      const cancelled = c.status === "cancelado";
      const amount = Number(c.amount);
      const p = paid.get(c.id)!;
      return { id: c.id, number: c.installment_number ?? i + 1, dueDate: c.due_date, amount, paid: p, remaining: cancelled ? 0 : Math.max(0, cents(amount - p)), cancelled };
    })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.number - b.number);
}

export const openInstallments = (items: DebtInstallment[]) => items.filter((i) => !i.cancelled && i.remaining > 0);

export type DebtStatus = "em_dia" | "atrasada" | "quitada" | "cancelada";
export const DEBT_STATUS_LABEL: Record<DebtStatus, string> = { em_dia: "Em dia", atrasada: "Atrasada", quitada: "Quitada", cancelada: "Cancelada" };

export type DebtOverview = {
  /** Valor contratado (inclui o que depois foi cancelado). */
  original: number;
  paid: number;
  balance: number;
  discounts: number;
  additions: number;
  cancelledAmount: number;
  /** 0..100: quanto da dívida (sem o cancelado) deixou de ser devido. */
  percent: number;
  count: number;
  paidCount: number;
  pendingCount: number;
  /** Encerradas por quitação/amortização (não são canceladas nem pagas uma a uma). */
  settledCount: number;
  cancelledCount: number;
  nextDue: string | null;
  overdueCount: number;
  status: DebtStatus;
  items: DebtInstallment[];
  open: DebtInstallment[];
};

/**
 * Painel de uma dívida. Pagamento de quitação/amortização fica em cobrança
 * própria (ou no cartão), então soma-se o valor do evento; o pago direto nas
 * parcelas vem dos pagamentos — nunca os dois para o mesmo dinheiro.
 */
export function debtOverview(originId: string, charges: FinancialCharge[], payments: FinancialPayment[], events: FinancialDebtEvent[], today: string): DebtOverview {
  const items = debtInstallments(originId, charges, payments);
  const byId = new Map(charges.filter((c) => c.origin_id === originId).map((c) => [c.id, c]));
  const own = events.filter((e) => e.origin_id === originId && !e.reversed_at);
  const eventById = new Map(own.map((e) => [e.id, e]));
  const external = own.filter((e) => e.event_type !== "cancelamento" && (e.card_purchase_id !== null || (e.payment_charge_id !== null && !byId.has(e.payment_charge_id))));
  const active = items.filter((i) => !i.cancelled);
  const open = openInstallments(items);

  const paid = sum([...items.map((i) => i.paid), ...external.map((e) => e.paid_amount)]);
  const balance = sum(open.map((i) => i.remaining));
  const discounts = sum([...active.map((i) => Number(byId.get(i.id)!.discount_amount)), ...external.map((e) => e.discount_amount)]);
  const additions = sum([...active.map((i) => Number(byId.get(i.id)!.addition_amount)), ...external.map((e) => e.addition_amount)]);
  const cancelledAmount = sum(own.filter((e) => e.event_type === "cancelamento").map((e) => e.cancelled_amount));
  const contracted = cents(paid + balance + discounts - additions);
  const original = cents(contracted + cancelledAmount);

  const closedBy = (i: DebtInstallment) => {
    const id = byId.get(i.id)!.closure_event_id;
    return i.cancelled && id ? eventById.get(id)?.event_type ?? null : null;
  };
  const cancelledItems = items.filter((i) => i.cancelled);
  const paidByCard = cancelledItems.filter((i) => closedBy(i) === "pagamento").length;
  const settledCount = cancelledItems.filter((i) => ["quitacao", "amortizacao"].includes(closedBy(i) ?? "")).length;
  const overdueCount = open.filter((i) => i.dueDate < today).length;
  const settled = own.some((e) => e.event_type === "quitacao");
  const status: DebtStatus =
    balance > 0 ? (overdueCount > 0 ? "atrasada" : "em_dia") : settled || (paid > 0 && cancelledAmount === 0) ? "quitada" : "cancelada";

  return {
    original, paid, balance, discounts, additions, cancelledAmount,
    percent: balance === 0 ? (status === "quitada" ? 100 : contracted > 0 ? 100 : 0) : contracted > 0 ? Math.max(0, Math.min(100, Math.floor(((contracted - balance) / contracted) * 1000) / 10)) : 0,
    count: items.length,
    paidCount: active.length - open.length + paidByCard,
    pendingCount: open.length,
    settledCount,
    cancelledCount: cancelledItems.length - settledCount - paidByCard,
    nextDue: open[0]?.dueDate ?? null,
    overdueCount, status, items, open,
  };
}

// -----------------------------------------------------------------------------
// Cancelamento
// -----------------------------------------------------------------------------

export type CancelMode = "esta" | "proximas" | "pendentes" | "tudo";

/** Opções que fazem sentido para a origem (cobrança única só tem "esta"). */
export function cancelModes(origin: Pick<FinancialOrigin, "origin_type"> | undefined, hasCharge: boolean): CancelMode[] {
  if (!origin || origin.origin_type === "unico") return ["esta"];
  return hasCharge ? ["esta", "proximas", "pendentes", "tudo"] : ["pendentes", "tudo"];
}

export type CancelPreview = {
  affected: DebtInstallment[];
  total: number;
  paidCount: number;
  paidTotal: number;
  paymentsCount: number;
  pendingCount: number;
  stopsRecurrence: boolean;
};

export function cancelPreview(
  origin: Pick<FinancialOrigin, "id" | "origin_type" | "is_active">,
  charges: FinancialCharge[],
  payments: FinancialPayment[],
  mode: CancelMode,
  chargeId: string | null,
  refund = false
): CancelPreview {
  const items = debtInstallments(origin.id, charges, payments);
  const active = items.filter((i) => !i.cancelled);
  const open = openInstallments(items);
  const target = items.find((i) => i.id === chargeId);
  const own = payments.filter((p) => items.some((i) => i.id === p.charge_id));
  let affected = open;
  if (mode === "esta") affected = open.filter((i) => i.id === chargeId);
  else if (mode === "proximas") affected = target ? open.filter((i) => i.dueDate >= target.dueDate) : [];
  if (refund && mode === "tudo") {
    // Estornar reabre o que foi pago (e desfaz desconto/acréscimo daquele pagamento) antes de cancelar.
    affected = active
      .map((i) => {
        const adjust = sum(own.filter((p) => p.charge_id === i.id).map((p) => Number(p.settle_discount ?? 0) - Number(p.settle_addition ?? 0)));
        return { ...i, remaining: cents(i.amount + adjust) };
      })
      .filter((i) => i.remaining > 0);
  }
  return {
    affected,
    total: sum(affected.map((i) => i.remaining)),
    paidCount: active.length - open.length,
    paidTotal: sum(own.map((p) => Number(p.amount))),
    paymentsCount: own.length,
    pendingCount: open.length,
    stopsRecurrence: origin.origin_type === "recorrente" && origin.is_active && (mode === "tudo" || mode === "proximas"),
  };
}

// -----------------------------------------------------------------------------
// Amortização
// -----------------------------------------------------------------------------

export type AmortizeMode = "valor" | "quantidade" | "manual";
export type AmortizeRow = { id: string | null; amount: number; dueDate: string };
export type AmortizePlan = { rows: AmortizeRow[]; newBalance: number; total: number; difference: number; error?: string };

export type ManualRow = { amount: number; dueDate: string };

/** Sugestão inicial do ajuste manual: o novo saldo em `count` parcelas mensais a partir de `firstDue`. */
export function suggestManualRows(newBalance: number, count: number, firstDue: string): ManualRow[] {
  const n = Math.max(1, Math.min(MAX_INSTALLMENTS, Math.trunc(count) || 1));
  const amounts = spread(newBalance, Array.from({ length: n }, () => 1));
  return amounts.map((amount, i) => ({ amount, dueDate: addMonthsKey(firstDue, i, parseDateKey(firstDue).d) }));
}

/** Distribui `total` na proporção dos pesos, em centavos exatos (a última absorve a diferença). */
function spread(total: number, weights: number[]): number[] {
  const totalCents = Math.round(total * 100);
  const base = weights.reduce((s, w) => s + w, 0);
  const parts = weights.map((w) => Math.floor((totalCents * w) / base));
  parts[parts.length - 1] += totalCents - parts.reduce((s, v) => s + v, 0);
  return parts.map((v) => v / 100);
}

/**
 * Novo parcelamento após pagar `amount`. Parcelas pagas (ou com pagamento
 * parcial) não entram: a parcial fica com o valor já pago e o restante dela
 * faz parte do saldo redistribuído.
 */
export function planAmortization(items: DebtInstallment[], amount: number, mode: AmortizeMode, manual: ManualRow[] = []): AmortizePlan {
  const open = openInstallments(items);
  const balance = sum(open.map((i) => i.remaining));
  const newBalance = cents(balance - amount);
  const fail = (error: string): AmortizePlan => ({ rows: [], newBalance, total: 0, difference: 0, error });
  if (!Number.isFinite(amount) || amount <= 0) return fail("Informe quanto foi pago.");
  if (newBalance <= 0) return fail("O valor cobre todo o saldo devedor: use “Quitar dívida”.");
  const free = open.filter((i) => i.paid === 0);

  let rows: AmortizeRow[];
  if (mode === "manual") {
    if (manual.length === 0) return fail("Informe ao menos uma parcela.");
    if (manual.length > MAX_INSTALLMENTS) return fail(`No máximo ${MAX_INSTALLMENTS} parcelas.`);
    if (manual.some((r) => !(r.amount > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(r.dueDate))) return fail("Cada parcela precisa de valor maior que zero e vencimento.");
    // Reaproveita as parcelas existentes: primeiro a do mesmo vencimento, depois as demais em ordem.
    const left = [...free];
    const wasClosedOn = new Set(items.filter((i) => i.cancelled && i.paid === 0).map((i) => i.dueDate));
    const sorted = [...manual].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const ids: (string | null)[] = sorted.map((r) => {
      const k = left.findIndex((i) => i.dueDate === r.dueDate);
      return k >= 0 ? left.splice(k, 1)[0].id : null;
    });
    rows = sorted.map((r, i) => ({ id: ids[i] ?? (wasClosedOn.has(r.dueDate) ? null : left.shift()?.id ?? null), amount: cents(r.amount), dueDate: r.dueDate }));
  } else {
    if (free.length === 0) return fail("As parcelas em aberto já têm pagamento parcial — use “Ajustar manualmente”.");
    if (mode === "valor") {
      const amounts = spread(newBalance, free.map((i) => Math.round(i.amount * 100)));
      rows = free.map((i, k) => ({ id: i.id, amount: amounts[k], dueDate: i.dueDate }));
    } else {
      rows = [];
      let left = newBalance;
      for (const i of free) {
        if (left <= 0) break;
        const value = Math.min(i.amount, left);
        rows.push({ id: i.id, amount: cents(value), dueDate: i.dueDate });
        left = cents(left - value);
      }
      if (left > 0) rows[rows.length - 1].amount = cents(rows[rows.length - 1].amount + left);
    }
    if (rows.some((r) => r.amount <= 0)) return fail("O saldo é pequeno demais para tantas parcelas — reduza a quantidade.");
  }
  const locked = new Set(items.filter((i) => !i.cancelled && i.paid > 0).map((i) => i.dueDate));
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.dueDate)) return { ...fail("Duas parcelas com o mesmo vencimento. Ajuste as datas."), rows };
    if (locked.has(r.dueDate)) return { ...fail("Já existe uma parcela paga nesse vencimento. Escolha outra data."), rows };
    seen.add(r.dueDate);
  }
  const total = sum(rows.map((r) => r.amount));
  return { rows, newBalance, total, difference: cents(total - newBalance) };
}

/** Quitação: desconto negociado ou acréscimo (juros/multa informados) em relação ao saldo. */
export function settlementDifference(balance: number, amount: number): { discount: number; addition: number } {
  const diff = cents(amount - balance);
  return { discount: Math.max(0, -diff), addition: Math.max(0, diff) };
}

/** Evento que pode ser estornado por inteiro (pagamento em conta se desfaz parcela a parcela). */
export function canReverseEvent(e: FinancialDebtEvent): boolean {
  return !e.reversed_at && (e.event_type !== "pagamento" || e.card_purchase_id !== null);
}
