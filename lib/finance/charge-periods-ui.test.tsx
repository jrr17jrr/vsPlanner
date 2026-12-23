import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FinancialCharge, FinancialKind, FinancialOrigin, FinancialPayment } from "@/types/database.types";
import type { FinancialScope } from "@/lib/space-slugs";

/** Abas A pagar / A receber renderizadas em meses diferentes, com "hoje" fixo em 23/12/2026. */
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
const { actions } = vi.hoisted(() => ({ actions: () => new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : async () => ({})) }) }));
vi.mock("@/lib/supabase/debt-management-actions", actions);
vi.mock("@/lib/supabase/installment-actions", actions);
vi.mock("@/lib/supabase/financial-actions", actions);
vi.mock("@/lib/supabase/financial-personal-link-actions", actions);
const { ChargesList } = await import("@/components/visionario/financeiro/charges-list");

beforeAll(() => vi.useFakeTimers({ now: new Date("2026-12-24T01:30:00Z"), toFake: ["Date"] })); // 22:30 do dia 23 em São Paulo
afterAll(() => vi.useRealTimers());

const render = (kind: FinancialKind, month: string, scope: FinancialScope = "pessoal") => {
  const origin = { id: "o", kind, origin_type: "recorrente", description: "Internet", is_active: true, recurrence_frequency: "mensal", recurrence_day: 28, recurrence_amount: 100, recurrence_end_type: "nunca" } as unknown as FinancialOrigin;
  const charges = ["2026-11-28", "2026-12-28", "2027-01-28", "2027-02-28"].map((due) => ({ id: due, origin_id: "o", kind, description: `Internet ${due}`, original_amount: 100, discount_amount: 0, addition_amount: 0, amount: 100, due_date: due, competency_date: `${due.slice(0, 7)}-01`, status: "ativo", created_at: due }) as unknown as FinancialCharge);
  return renderToStaticMarkup(
    <ChargesList scope={scope} kind={kind} charges={charges} payments={[] as FinancialPayment[]} accounts={[]} clients={[]} categories={[]} referenceTypes={[]} origins={[origin]} permissions={{ canCreate: true, canEdit: true, canDelete: true }} selectedMonth={month} />
  ).replace(/\u00a0/g, " ");
};

describe("A pagar / A receber por mês", () => {
  it("botão da recorrência acompanha o mês; atraso anterior vira aviso", () => {
    for (const [m, name] of [["2027-01", "Janeiro"], ["2027-02", "Fevereiro"], ["2027-04", "Abril"]]) {
      const h = render("saida", m);
      expect(h).toContain(`Registrar pagamento de ${name} de 2027`);
      expect(h).toContain("Em atraso: Novembro de 2026");
      expect(h.match(/Registrar pagamento de/g)).toHaveLength(1);
    }
  });
  it("indicadores, período e grupos", () => {
    const h = render("saida", "2027-02", "visionario");
    for (const t of ["A pagar neste mês", "Pago neste mês", "Pendências de meses anteriores", "Acumulado em aberto até Fevereiro de 2027", "R$ 400,00", "R$ 300,00", "atrasado hoje: R$ 100,00", "Próximo mês", "Mês selecionado"]) expect(h).toContain(t);
    expect(h.match(/data-testid="month-group"/g)).toHaveLength(4);
    expect(h).toContain("Internet 2027-02-28"); // só o mês selecionado nasce aberto
    expect(h).not.toContain("Internet 2027-01-28");
  });
  it("A receber usa os nomes de recebimento", () => {
    const h = render("entrada", "2027-01", "tiktok");
    for (const t of ["A receber neste mês", "Recebido neste mês", "Recebidas", "Próximos", "Registrar recebimento de Janeiro de 2027"]) expect(h).toContain(t);
  });
});
