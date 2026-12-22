import { describe, expect, it } from "vitest";
import { cancelModes, cancelPreview, debtInstallments, debtOverview, planAmortization, settlementDifference, suggestManualRows } from "@/lib/finance/debt-management";
import { debtSummary } from "@/lib/finance/debts";
import { financialMonthOverview } from "@/lib/financial-calc";
import { spendingEntries } from "@/lib/category-spending";
import type { FinancialCategory, FinancialCharge, FinancialDebtEvent, FinancialOrigin, FinancialPayment } from "@/types/database.types";

const TODAY = "2026-12-22";
const charge = (id: string, over: Partial<FinancialCharge> = {}): FinancialCharge => {
  const b = { id, space_id: "s", origin_id: "o", kind: "saida" as const, description: id, client_id: null, client_service_id: null, reference_type_id: null, category_id: null, supplier_name: null, installment_number: null, installment_total: null, original_amount: 125, discount_amount: 0, addition_amount: 0, due_date: "2027-01-10", competency_date: null, status: "ativo" as const, notes: null, created_by: "u", updated_by: null, created_at: "", updated_at: "", ...over };
  return { ...b, amount: Math.round((b.original_amount - b.discount_amount + b.addition_amount) * 100) / 100 };
};
const loan = (n: number, amount: number, over: (i: number) => Partial<FinancialCharge> = () => ({})) =>
  Array.from({ length: n }, (_, i) => charge(`c${i + 1}`, { installment_number: i + 1, installment_total: n, original_amount: amount, due_date: `2027-${String(i + 1).padStart(2, "0")}-10`, ...over(i) }));
const pay = (charge_id: string, amount: number, over: Partial<FinancialPayment> = {}): FinancialPayment => ({ id: `p-${charge_id}-${amount}`, space_id: "s", charge_id, amount, payment_date: "2026-12-20", payment_method: "pix", account_id: null, notes: null, created_by: "u", created_at: "", updated_at: "", ...over });
const event = (over: Partial<FinancialDebtEvent>): FinancialDebtEvent => ({ id: "e", space_id: "s", origin_id: "o", event_type: "quitacao", mode: null, contract_total: 0, balance_before: 0, balance_after: 0, paid_amount: 0, discount_amount: 0, addition_amount: 0, cancelled_amount: 0, affected_count: 0, payment_date: TODAY, payment_method: "pix", source_label: "Nubank", payment_id: "pe", payment_charge_id: "ext", card_purchase_id: null, notes: null, created_at: `${TODAY}T10:00:00Z`, reversed_at: null, reversal_note: null, ...over });

describe("painel da dívida", () => {
  it("em aberto: original, pago, saldo e percentual", () => {
    const o = debtOverview("o", loan(12, 125), [pay("c1", 125), pay("c2", 25)], [], TODAY);
    expect(o).toMatchObject({ original: 1500, paid: 150, balance: 1350, percent: 10, count: 12, paidCount: 1, pendingCount: 11, cancelledCount: 0, nextDue: "2027-02-10", status: "em_dia" });
  });
  it("quitada por 1.200 com 300 de desconto: valor original continua 1.500 e nada fica em aberto", () => {
    const closed = loan(12, 125, () => ({ status: "cancelado", closure_event_id: "e" }));
    const o = debtOverview("o", [...closed, charge("ext", { origin_id: "x" })], [pay("ext", 1200)], [event({ paid_amount: 1200, discount_amount: 300 })], TODAY);
    expect(o).toMatchObject({ original: 1500, paid: 1200, discounts: 300, balance: 0, percent: 100, settledCount: 12, cancelledCount: 0, status: "quitada" });
  });
  it("amortizada 1.000: saldo 500 sobre o mesmo valor original", () => {
    const rows = [...loan(4, 125), ...loan(12, 125, () => ({ status: "cancelado", closure_event_id: "e" })).slice(4)];
    const o = debtOverview("o", rows, [pay("ext", 1000)], [event({ event_type: "amortizacao", mode: "quantidade", paid_amount: 1000 })], TODAY);
    expect(o).toMatchObject({ original: 1500, paid: 1000, balance: 500, percent: 66.6, pendingCount: 4, settledCount: 8 });
  });
  it("cancelada sem pagamento ≠ quitada; estornada volta ao normal", () => {
    const rows = loan(2, 100, () => ({ status: "cancelado", closure_event_id: "e" }));
    expect(debtOverview("o", rows, [], [event({ event_type: "cancelamento", mode: "tudo", cancelled_amount: 200, payment_charge_id: null })], TODAY)).toMatchObject({ status: "cancelada", original: 200, cancelledCount: 2, percent: 0 });
    expect(debtOverview("o", loan(2, 100), [], [event({ paid_amount: 200, reversed_at: "x" })], TODAY)).toMatchObject({ paid: 0, balance: 200, status: "em_dia" });
  });
  it("dívida única quitada com desconto fica Quitada, sem pedir restauração; sem o evento, continua pedindo", () => {
    const c = charge("d", { description: "Dívida — Ana", original_amount: 1000, discount_amount: 300 });
    const p = [pay("d", 700, { settle_discount: 300 })];
    expect(debtSummary(c, p, [event({ payment_charge_id: "d", paid_amount: 700, discount_amount: 300 })])).toMatchObject({ total: 1000, paid: 700, remaining: 0, discount: 300, adjustment: 0, status: "quitada", percent: 100 });
    expect(debtSummary(c, p)).toMatchObject({ remaining: 300, adjustment: 300, status: "pendente" });
  });
  it("dívida única com parte paga e o resto no cartão", () => {
    const c = charge("d", { original_amount: 200, closure_event_id: "e" });
    expect(debtSummary(c, [pay("d", 200)], [event({ card_purchase_id: "k", payment_charge_id: null, payment_id: null, balance_before: 800, paid_amount: 800 })])).toMatchObject({ total: 1000, paid: 1000, remaining: 0, status: "quitada" });
  });
});

describe("prévia do cancelamento", () => {
  const origin = { id: "o", origin_type: "parcelado", is_active: true } as FinancialOrigin;
  const rows = loan(12, 125);
  const paid = [pay("c1", 125), pay("c2", 25)];
  it("conta e soma por opção, preservando o que foi pago", () => {
    const p = (m: "esta" | "proximas" | "pendentes" | "tudo", refund = false) => cancelPreview(origin, rows, paid, m, "c6", refund);
    expect(p("esta")).toMatchObject({ total: 125, paidCount: 1, pendingCount: 11 });
    expect(p("proximas").affected).toHaveLength(7);
    expect(p("pendentes").total).toBe(1350);
    expect(p("tudo").total).toBe(1350);
    expect(p("tudo", true).total).toBe(1500);
  });
  it("recorrência: 'próximas' e 'toda' param de gerar; cobrança única só tem uma opção", () => {
    const rec = { ...origin, origin_type: "recorrente" as const };
    expect(cancelPreview(rec, rows, [], "pendentes", null).stopsRecurrence).toBe(false);
    expect(cancelPreview(rec, rows, [], "tudo", null).stopsRecurrence).toBe(true);
    expect(cancelModes({ origin_type: "unico" }, true)).toEqual(["esta"]);
    expect(cancelModes(rec, false)).toEqual(["pendentes", "tudo"]);
  });
});

describe("plano da amortização", () => {
  const items = debtInstallments("o", loan(12, 125), [pay("c1", 125)]);
  it("reduz o valor com centavos exatos", () => {
    const p = planAmortization(items, 1000, "valor");
    expect(p.rows).toHaveLength(11);
    expect(p).toMatchObject({ newBalance: 375, total: 375, difference: 0 });
    const odd = planAmortization(items, 1000.01, "valor");
    expect(odd.total).toBe(374.99);
  });
  it("reduz a quantidade mantendo o valor (última absorve o resto)", () => {
    expect(planAmortization(items, 1000, "quantidade").rows.map((r) => [r.id, r.amount])).toEqual([["c2", 125], ["c3", 125], ["c4", 125]]);
    expect(planAmortization(items, 1100, "quantidade").rows.map((r) => r.amount)).toEqual([125, 125, 25]);
  });
  it("manual: reaproveita parcelas, aponta diferença e recusa datas repetidas ou de parcela paga", () => {
    const rows = suggestManualRows(375, 2, "2027-01-31");
    expect(rows).toEqual([{ amount: 187.5, dueDate: "2027-01-31" }, { amount: 187.5, dueDate: "2027-02-28" }]);
    expect(planAmortization(items, 1000, "manual", rows)).toMatchObject({ difference: 0, rows: [{ id: "c2" }, { id: "c3" }] });
    expect(planAmortization(items, 1000, "manual", [{ amount: 400, dueDate: "2027-06-10" }])).toMatchObject({ difference: 25, rows: [{ id: "c6" }] });
    expect(planAmortization(items, 1000, "manual", [rows[0], rows[0]]).error).toMatch(/mesmo vencimento/);
    expect(planAmortization(items, 1000, "manual", [{ amount: 375, dueDate: "2027-01-10" }]).error).toMatch(/parcela paga/);
  });
  it("valor que cobre o saldo → quitar; diferença da quitação", () => {
    expect(planAmortization(items, 1375, "valor").error).toMatch(/Quitar dívida/);
    expect(settlementDifference(1500, 1200)).toEqual({ discount: 300, addition: 0 });
    expect(settlementDifference(1500, 1520.5)).toEqual({ discount: 0, addition: 20.5 });
  });
});

describe("indicadores depois das operações", () => {
  const settled = [...loan(12, 125, () => ({ status: "cancelado", closure_event_id: "e", category_id: "k" })), charge("ext", { origin_id: "x", original_amount: 1500, discount_amount: 300, due_date: TODAY, competency_date: "2026-12-01", category_id: "k" })];
  const account = { id: "a", space_id: "s", name: "Nubank", initial_balance: 5000, initial_balance_date: "2026-01-01", is_active: true, created_by: "u", created_at: "", updated_at: "" };
  const payments = [pay("ext", 1200, { account_id: "a", payment_date: TODAY })];
  it("quitação: saldo cai 1.200, nada em A pagar nos meses futuros", () => {
    expect(financialMonthOverview([account], settled, payments, TODAY)).toMatchObject({ saldo: 3800, pago: 1200, aPagar: { total: 0 } });
    expect(financialMonthOverview([account], settled, payments, "2027-06-30").aPagar.total).toBe(0);
  });
  it("gasto por categoria conta uma vez, no mês do pagamento", () => {
    const categories = [{ id: "k", name: "Empréstimos", kind: "saida" }] as FinancialCategory[];
    const total = (from: string, to: string) => spendingEntries({ charges: settled, payments, categories }, { from, to, basis: "competencia" }).entries.reduce((s, e) => s + e.amount, 0);
    expect(total("2026-12-01", "2026-12-31")).toBe(1200);
    expect(total("2027-01-01", "2027-12-31")).toBe(0);
  });
});
