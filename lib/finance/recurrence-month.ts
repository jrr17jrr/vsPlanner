import { chargeStatus, paidAmountFor, remainingAmount } from "@/lib/financial-calc";
import { isOnOrAfterRecurrenceStart, nextOccurrence, occurrenceCompetency, recurrenceAnchorDay, recurrenceStartDate } from "@/lib/recurrence";
import type { FinancialCharge, FinancialOrigin, FinancialPayment } from "@/types/database.types";

/**
 * Situação de UMA recorrência em UM mês (o selecionado na tela). Puro: não
 * grava nada, então navegar entre os meses nunca cria cobrança.
 */

export type RecurrenceMonthStatus = "pago" | "parcial" | "pendente" | "atrasado" | "previsto" | "cancelado" | "sem_vencimento";

export type RecurrenceMonthView = {
  status: RecurrenceMonthStatus;
  /** Cobrança que o botão "Registrar pagamento" usa (null = nada a pagar ou ainda não gerada). */
  target: FinancialCharge | null;
  /** Vencimento que ainda não virou cobrança (fora do horizonte de geração). */
  projectedDue: string | null;
  /** Vencimento correspondente ao mês. */
  dueDate: string | null;
  /** Valor da recorrência no mês (cobranças do mês ou o valor atual, se previsto). */
  amount: number;
  paid: number;
  remaining: number;
  /** Competências de meses anteriores ao selecionado que continuam em aberto. */
  previousOpen: FinancialCharge[];
  /** Vencidas de verdade (antes de hoje) em QUALQUER mês. */
  overdue: FinancialCharge[];
  /** Próxima em aberto de hoje em diante, em qualquer mês. */
  nextOpen: FinancialCharge | null;
  lastPayment: { date: string; amount: number; competency: string } | null;
};

const cents = (v: number) => Math.round(v * 100) / 100;
/** Mês da competência (em semanal, a própria data). */
export const occurrenceMonth = (c: Pick<FinancialCharge, "competency_date" | "due_date">) => (c.competency_date ?? c.due_date).slice(0, 7);

/**
 * Vencimentos do mês que a série teria e que ainda não existem como
 * cobrança — mesma linha do tempo de `ensureRecurringChargesForSpace`
 * (início, dia fixo, frequência e término). Competência já existente,
 * mesmo paga ou cancelada, nunca é prevista de novo.
 */
export function projectedDuesInMonth(origin: FinancialOrigin, charges: FinancialCharge[], monthKey: string, today: string): string[] {
  if (!origin.is_active || charges.length === 0) return [];
  const sorted = [...charges].sort((a, b) => a.due_date.localeCompare(b.due_date));
  const first = sorted[0].due_date;
  const start = recurrenceStartDate(origin, charges);
  const anchor = recurrenceAnchorDay(origin, first);
  const existing = new Set(charges.map((c) => c.competency_date ?? occurrenceCompetency(origin.recurrence_frequency, c.due_date)));
  const dues: string[] = [];
  let cursor = first;
  for (let count = 1; count < 2000; count++) {
    cursor = nextOccurrence(cursor, origin.recurrence_frequency ?? "mensal", origin.recurrence_interval, anchor);
    if (cursor.slice(0, 7) > monthKey) break;
    if (origin.recurrence_end_type === "em_data" && origin.recurrence_end_date && cursor > origin.recurrence_end_date) break;
    if (origin.recurrence_end_type === "apos_ocorrencias" && origin.recurrence_end_occurrences && count >= origin.recurrence_end_occurrences) break;
    if (cursor.slice(0, 7) !== monthKey || cursor < today || !isOnOrAfterRecurrenceStart(cursor, start)) continue;
    if (!existing.has(occurrenceCompetency(origin.recurrence_frequency, cursor))) dues.push(cursor);
  }
  return dues;
}

export function recurrenceMonthView(origin: FinancialOrigin, charges: FinancialCharge[], payments: FinancialPayment[], monthKey: string, today: string): RecurrenceMonthView {
  const sorted = charges.filter((c) => c.origin_id === origin.id).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const ids = new Set(sorted.map((c) => c.id));
  const own = payments.filter((p) => ids.has(p.charge_id));
  const active = sorted.filter((c) => c.status !== "cancelado");
  const open = active.filter((c) => chargeStatus(c, own) !== "pago");
  const inMonth = active.filter((c) => occurrenceMonth(c) === monthKey);
  const openInMonth = open.filter((c) => occurrenceMonth(c) === monthKey);
  const projected = projectedDuesInMonth(origin, sorted, monthKey, today);
  const current = Number(origin.recurrence_amount ?? sorted[sorted.length - 1]?.original_amount ?? 0);

  const target = openInMonth[0] ?? null;
  const projectedDue = target ? null : projected[0] ?? null;
  const paid = cents(inMonth.reduce((s, c) => s + paidAmountFor(c.id, own), 0));
  const remaining = cents(inMonth.reduce((s, c) => s + remainingAmount(c, own), 0));

  let status: RecurrenceMonthStatus;
  if (target) status = target.due_date < today ? "atrasado" : chargeStatus(target, own) === "parcial" ? "parcial" : "pendente";
  else if (projectedDue) status = "previsto";
  else if (inMonth.length > 0) status = "pago";
  else status = sorted.some((c) => c.status === "cancelado" && occurrenceMonth(c) === monthKey) ? "cancelado" : "sem_vencimento";

  const last = [...own].sort((a, b) => b.payment_date.localeCompare(a.payment_date) || b.created_at.localeCompare(a.created_at))[0];
  const lastCharge = last && sorted.find((c) => c.id === last.charge_id);

  return {
    status,
    target,
    projectedDue,
    dueDate: target?.due_date ?? projectedDue ?? inMonth[inMonth.length - 1]?.due_date ?? null,
    amount: inMonth.length + projected.length > 0 ? cents(inMonth.reduce((s, c) => s + Number(c.amount), 0) + projected.length * current) : current,
    paid,
    remaining,
    previousOpen: open.filter((c) => occurrenceMonth(c) < monthKey),
    overdue: open.filter((c) => c.due_date < today),
    nextOpen: open.find((c) => c.due_date >= today) ?? null,
    lastPayment: last && lastCharge ? { date: last.payment_date, amount: Number(last.amount), competency: lastCharge.competency_date ?? lastCharge.due_date } : null,
  };
}
