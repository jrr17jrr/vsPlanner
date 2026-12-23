import type { ReceivablePayable } from "@/lib/financial-calc";
import { shiftMonthKey } from "@/lib/periods";
import type { FinancialPayment } from "@/types/database.types";

/** Filtros e agrupamento mensal de A pagar / A receber. Puro: só organiza o que `listChargesForKind` calculou. */

export type ChargeFilter = "em_aberto" | "este_mes" | "proximo_mes" | "atrasadas" | "vence_hoje" | "proximas" | "recebida_paga" | "todas";
export const CHARGE_FILTERS: ChargeFilter[] = ["em_aberto", "este_mes", "proximo_mes", "atrasadas", "vence_hoje", "proximas", "recebida_paga", "todas"];

export type MonthGroup = {
  monthKey: string;
  rows: ReceivablePayable[];
  /** Cobranças válidas (canceladas aparecem na lista, mas não contam nem somam). */
  count: number;
  cancelledCount: number;
  total: number;
  paid: number;
  open: number;
  overdue: number;
};
export type GroupSection = { key: "lista" | "selecionado" | "futuros" | "anteriores"; groups: MonthGroup[] };

const cents = (v: number) => Math.round(v * 100) / 100;
const dueMonth = (r: ReceivablePayable) => r.charge.due_date.slice(0, 7);
const isOpen = (r: ReceivablePayable) => r.bucket === "atrasadas" || r.bucket === "vence_hoje" || r.bucket === "proximas";

export function filterCharges(rows: ReceivablePayable[], filter: ChargeFilter, monthKey: string): ReceivablePayable[] {
  switch (filter) {
    case "todas":
      return rows;
    case "em_aberto":
      return rows.filter(isOpen);
    case "este_mes":
      return rows.filter((r) => r.bucket !== "cancelada" && dueMonth(r) === monthKey);
    case "proximo_mes": {
      const next = shiftMonthKey(monthKey, 1);
      return rows.filter((r) => r.bucket !== "cancelada" && dueMonth(r) === next);
    }
    default:
      return rows.filter((r) => r.bucket === filter);
  }
}

/** Pagas/recebidas DENTRO do mês, mas com vencimento em outro (não entram no total do mês). */
export function settledInMonthFromOthers(rows: ReceivablePayable[], payments: FinancialPayment[], monthKey: string): ReceivablePayable[] {
  const paidIds = new Set(payments.filter((p) => p.payment_date.startsWith(monthKey)).map((p) => p.charge_id));
  return rows.filter((r) => r.bucket !== "cancelada" && dueMonth(r) !== monthKey && paidIds.has(r.charge.id));
}

export function summarizeGroup(monthKey: string, rows: ReceivablePayable[]): MonthGroup {
  const valid = rows.filter((r) => r.bucket !== "cancelada");
  const sum = (xs: ReceivablePayable[], f: (r: ReceivablePayable) => number) => cents(xs.reduce((s, r) => s + f(r), 0));
  return {
    monthKey,
    rows,
    count: valid.length,
    cancelledCount: rows.length - valid.length,
    total: sum(valid, (r) => Number(r.charge.amount)),
    paid: sum(valid, (r) => r.paid),
    open: sum(valid, (r) => r.remaining),
    overdue: sum(valid.filter((r) => r.bucket === "atrasadas"), (r) => r.remaining),
  };
}

/** Um grupo por mês de vencimento, em ordem; dentro do grupo, por data. */
export function groupByMonth(rows: ReceivablePayable[]): MonthGroup[] {
  const byMonth = new Map<string, ReceivablePayable[]>();
  for (const r of [...rows].sort((a, b) => a.charge.due_date.localeCompare(b.charge.due_date))) {
    const key = dueMonth(r);
    const list = byMonth.get(key);
    if (list) list.push(r);
    else byMonth.set(key, [r]);
  }
  return [...byMonth].map(([key, list]) => summarizeGroup(key, list));
}

/** Todas/Pagas: mês selecionado, depois os futuros e, separados, os anteriores (mais recente primeiro). Demais: ordem cronológica. */
export function arrangeGroups(groups: MonthGroup[], filter: ChargeFilter, monthKey: string): GroupSection[] {
  const sections: GroupSection[] =
    filter === "todas" || filter === "recebida_paga"
      ? [
          { key: "selecionado", groups: groups.filter((g) => g.monthKey === monthKey) },
          { key: "futuros", groups: groups.filter((g) => g.monthKey > monthKey) },
          { key: "anteriores", groups: groups.filter((g) => g.monthKey < monthKey).reverse() },
        ]
      : [{ key: "lista", groups }];
  return sections.filter((s) => s.groups.length > 0);
}

/** Grupos que já nascem abertos; o resto fica recolhido (e nem é renderizado). */
export function defaultOpenMonths(sections: GroupSection[], filter: ChargeFilter, monthKey: string): Set<string> {
  const all = sections.flatMap((s) => s.groups.map((g) => g.monthKey));
  if (filter === "este_mes" || filter === "proximo_mes" || filter === "vence_hoje" || filter === "atrasadas") return new Set(all);
  if (filter !== "proximas" && all.includes(monthKey)) return new Set([monthKey]);
  return new Set(all.slice(0, 1));
}
