import { describe, expect, it } from "vitest";
import { arrangeGroups, defaultOpenMonths, filterCharges, groupByMonth, settledInMonthFromOthers, summarizeGroup } from "./charge-periods";
import { projectedDuesInMonth, recurrenceMonthView } from "./recurrence-month";
import { cashFlowForecast, financialMonthOverview, listChargesForKind, pendingUpToMonth } from "@/lib/financial-calc";
import { monthKeyName, parseMonthKey, shiftMonthKey } from "@/lib/periods";
import type { FinancialAccount, FinancialCharge, FinancialKind, FinancialOrigin, FinancialPayment } from "@/types/database.types";

const TODAY = "2026-12-23";
const charge = (id: string, due: string, amount: number, over: Partial<FinancialCharge> = {}) =>
  ({ id, origin_id: over.origin_id ?? `o-${id}`, kind: "saida", description: id, original_amount: amount, discount_amount: 0, addition_amount: 0, amount, due_date: due, competency_date: `${due.slice(0, 7)}-01`, status: "ativo", created_at: `2026-01-01T00:00:0${over.kind ? 1 : 0}Z`, ...over }) as FinancialCharge;
const pay = (charge_id: string, amount: number, date: string) =>
  ({ id: `p-${charge_id}-${date}`, charge_id, amount, payment_date: date, payment_method: "pix", account_id: "acc", created_at: `${date}T12:00:00Z` }) as FinancialPayment;
const account = { id: "acc", initial_balance: 1000, initial_balance_date: "2026-01-01", is_active: true } as FinancialAccount;

const charges = [
  charge("nov", "2026-11-10", 80), // vencida de verdade
  charge("hoje", TODAY, 30),
  charge("dez", "2026-12-28", 100),
  charge("dez-paga", "2026-12-05", 60),
  charge("jan", "2027-01-10", 200),
  charge("jan-parcial", "2027-01-15", 100),
  charge("jan-adiantada", "2027-01-20", 50), // paga em dezembro
  charge("jan-cancelada", "2027-01-25", 999, { status: "cancelado" }),
  charge("fatura-fev", "2027-02-05", 300, { card_invoice_id: "inv" } as Partial<FinancialCharge>),
  charge("mar", "2027-03-10", 400),
  charge("entra-jan", "2027-01-08", 700, { kind: "entrada" }),
];
const payments = [pay("dez-paga", 60, "2026-12-05"), pay("jan-adiantada", 50, "2026-12-20"), pay("jan-parcial", 40, "2026-12-21")];
const pending = (m: string, kind: FinancialKind = "saida") => pendingUpToMonth(charges, payments, kind, m, TODAY);
const rows = listChargesForKind(charges, payments, "saida", TODAY, { includeCancelled: true });
const ids = (xs: { charge: FinancialCharge }[]) => xs.map((r) => r.charge.id);

describe("total do mês não acumula", () => {
  it("cada mês só tem os próprios vencimentos; anteriores e acumulado à parte", () => {
    expect(pending("2026-12")).toMatchObject({ thisMonth: 130, fromPreviousMonths: 80, total: 210 });
    expect(pending("2027-01")).toMatchObject({ thisMonth: 260, thisMonthCount: 2, fromPreviousMonths: 210, fromPreviousMonthsCount: 3, fromPreviousMonthsOverdue: 80, total: 470 });
    expect(pending("2027-02")).toMatchObject({ thisMonth: 300, fromPreviousMonths: 470, total: 770 });
    expect(pending("2027-03")).toMatchObject({ thisMonth: 400, fromPreviousMonths: 770, total: 1170 });
  });
  it("A receber usa a mesma regra", () => {
    expect(pending("2027-01", "entrada")).toMatchObject({ thisMonth: 700, fromPreviousMonths: 0 });
    expect(pending("2027-02", "entrada")).toMatchObject({ thisMonth: 0, fromPreviousMonths: 700, overdue: 0 });
  });
  it("pago no mês (data do pagamento) é diferente do pago das cobranças do mês", () => {
    expect(financialMonthOverview([account], charges, payments, TODAY, "2026-12").pago).toBe(150);
    expect(financialMonthOverview([account], charges, payments, TODAY, "2027-01").pago).toBe(0);
    expect(summarizeGroup("2027-01", filterCharges(rows, "este_mes", "2027-01"))).toMatchObject({ count: 3, total: 350, paid: 90, open: 260 });
  });
  it("previsão de caixa continua acumulada", () => {
    expect(cashFlowForecast([account], charges, payments, 30, TODAY)).toMatchObject({ saldoAtual: 850, aReceber: 700, aPagar: 470 });
  });
});

describe("atraso só pela data real", () => {
  it("consultar mês futuro ou passado não muda o que está atrasado", () => {
    for (const m of ["2026-10", "2026-12", "2027-01", "2027-02", "2028-01"]) expect(pending(m)).toMatchObject({ overdue: 80, overdueCount: 1 });
    expect(financialMonthOverview([account], charges, payments, TODAY, "2027-02").aPagar.overdue).toBe(80);
  });
  it("paga, cancelada e a que vence hoje não são atrasadas", () => {
    expect(ids(filterCharges(rows, "atrasadas", "2027-02"))).toEqual(["nov"]);
    expect(ids(filterCharges(rows, "vence_hoje", "2027-02"))).toEqual(["hoje"]);
  });
});

describe("filtros e grupos", () => {
  it("Este mês e Próximo mês são exclusivos, virando o ano", () => {
    expect(ids(filterCharges(rows, "este_mes", "2026-12"))).toEqual(["dez-paga", "hoje", "dez"]);
    expect(ids(filterCharges(rows, "proximo_mes", "2026-12"))).toEqual(["jan", "jan-parcial", "jan-adiantada"]);
    expect(ids(filterCharges(rows, "proximo_mes", "2027-02"))).toEqual(["mar"]);
  });
  it("pagas no mês com vencimento em outro ficam à parte", () => {
    expect(ids(settledInMonthFromOthers(rows, payments, "2026-12"))).toEqual(["jan-parcial", "jan-adiantada"]);
  });
  it("Próximas: só futuras em aberto, um grupo por mês", () => {
    const groups = groupByMonth(filterCharges(rows, "proximas", "2027-01"));
    expect(groups.map((g) => [g.monthKey, g.count, g.open])).toEqual([["2026-12", 1, 100], ["2027-01", 2, 260], ["2027-02", 1, 300], ["2027-03", 1, 400]]);
  });
  it("Todas: selecionado, futuros e anteriores; cancelada aparece sem somar; nada se repete", () => {
    const all = filterCharges(rows, "todas", "2027-01");
    const sections = arrangeGroups(groupByMonth(all), "todas", "2027-01");
    expect(sections.map((s) => [s.key, s.groups.map((g) => g.monthKey)])).toEqual([
      ["selecionado", ["2027-01"]], ["futuros", ["2027-02", "2027-03"]], ["anteriores", ["2026-12", "2026-11"]],
    ]);
    expect(sections[0].groups[0]).toMatchObject({ count: 3, cancelledCount: 1, total: 350, overdue: 0 });
    expect(sections[2].groups[1]).toMatchObject({ overdue: 80 });
    const listed = sections.flatMap((s) => s.groups.flatMap((g) => ids(g.rows)));
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.length).toBe(10);
    expect([...defaultOpenMonths(sections, "todas", "2027-01")]).toEqual(["2027-01"]);
  });
  it("chaves de mês", () => {
    expect([shiftMonthKey("2026-12", 1), shiftMonthKey("2027-01", -1), shiftMonthKey("2027-01", 14)]).toEqual(["2027-01", "2026-12", "2028-03"]);
    expect(monthKeyName("2027-02")).toBe("Fevereiro de 2027");
    expect([parseMonthKey("2027-02"), parseMonthKey("2027-13"), parseMonthKey(undefined)]).toEqual(["2027-02", null, null]);
  });
});

describe("recorrência no mês selecionado", () => {
  const origin = { id: "net", kind: "saida", origin_type: "recorrente", is_active: true, recurrence_frequency: "mensal", recurrence_interval: null, recurrence_day: 31, recurrence_amount: 120, recurrence_end_type: "nunca", recurrence_end_date: null, recurrence_end_occurrences: null } as unknown as FinancialOrigin;
  const c = (due: string, amount: number, over: Partial<FinancialCharge> = {}) => charge(due, due, amount, { origin_id: "net", ...over });
  const own = [c("2026-11-30", 100), c("2026-12-31", 100), c("2027-01-31", 100), c("2027-02-28", 120)];
  const view = (m: string, ps: FinancialPayment[] = [], o = origin, cs = own) => recurrenceMonthView(o, cs, ps, m, TODAY);

  it("cada mês aponta para a própria competência, com o valor daquele mês", () => {
    expect(view("2027-01")).toMatchObject({ status: "pendente", amount: 100, dueDate: "2027-01-31", target: { id: "2027-01-31" } });
    expect(view("2027-02")).toMatchObject({ status: "pendente", amount: 120, dueDate: "2027-02-28", target: { id: "2027-02-28" } });
    expect(view("2026-11").status).toBe("atrasado");
  });
  it("atrasada anterior é aviso, não troca o alvo", () => {
    const v = view("2027-02");
    expect(v.overdue.map((x) => x.id)).toEqual(["2026-11-30"]);
    expect(v.previousOpen.map((x) => x.id)).toEqual(["2026-11-30", "2026-12-31", "2027-01-31"]);
  });
  it("pagamento antecipado e parcial", () => {
    const ps = [pay("2027-01-31", 100, "2026-12-22"), pay("2027-02-28", 20, "2026-12-23")];
    expect(view("2027-01", ps)).toMatchObject({ status: "pago", target: null, paid: 100, remaining: 0 });
    expect(view("2027-02", ps)).toMatchObject({ status: "parcial", paid: 20, remaining: 100, lastPayment: { date: "2026-12-23", amount: 20, competency: "2027-02-01" } });
  });
  it("mês além do gerado é previsto (dia 31 respeita o mês curto), com o valor atual", () => {
    expect(view("2027-04")).toMatchObject({ status: "previsto", projectedDue: "2027-04-30", target: null, amount: 120, remaining: 0 });
    expect(view("2027-05").projectedDue).toBe("2027-05-31");
  });
  it("início, fim, pausa e competência cancelada não geram previsão", () => {
    expect(view("2026-10").status).toBe("sem_vencimento");
    expect(view("2027-04", [], { ...origin, recurrence_end_type: "em_data", recurrence_end_date: "2027-03-31" }).status).toBe("sem_vencimento");
    expect(view("2027-04", [], { ...origin, recurrence_end_type: "apos_ocorrencias", recurrence_end_occurrences: 4 }).status).toBe("sem_vencimento");
    expect(view("2027-04", [], { ...origin, is_active: false }).status).toBe("sem_vencimento");
    expect(view("2027-03", [], origin, [...own, c("2027-03-31", 120, { status: "cancelado" })])).toMatchObject({ status: "cancelado", target: null, projectedDue: null });
  });
  it("anual e semanal", () => {
    const yearly = { ...origin, recurrence_frequency: "anual", recurrence_day: 10 } as FinancialOrigin;
    expect(projectedDuesInMonth(yearly, [c("2026-05-10", 90)], "2027-05", TODAY)).toEqual(["2027-05-10"]);
    expect(projectedDuesInMonth(yearly, [c("2026-05-10", 90)], "2027-04", TODAY)).toEqual([]);
    const weekly = { ...origin, recurrence_frequency: "semanal", recurrence_day: null } as FinancialOrigin;
    expect(projectedDuesInMonth(weekly, [c("2026-12-28", 10, { competency_date: "2026-12-28" })], "2027-01", TODAY)).toEqual(["2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"]);
  });
});
