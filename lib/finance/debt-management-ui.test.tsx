import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FinancialCategory, FinancialCharge, FinancialDebtEvent, FinancialOrigin, FinancialPayment } from "@/types/database.types";

/** Janelas de dívida (SSR; o Dialog vira um bloco simples porque portal não renderiza no servidor). */
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
const { actions } = vi.hoisted(() => ({ actions: () => new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : async () => ({})) }) }));
vi.mock("@/lib/supabase/debt-management-actions", actions);
vi.mock("@/lib/supabase/installment-actions", actions);
vi.mock("@/lib/supabase/debt-actions", actions);
vi.mock("@/lib/supabase/financial-actions", actions);
vi.mock("@/lib/supabase/financial-personal-link-actions", actions);
vi.mock("@/components/ui/dialog", () => {
  const Block = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Dialog: Block, DialogContent: Block, DialogHeader: Block, DialogTitle: Block, DialogDescription: Block, DialogFooter: Block };
});

const { InstallmentPlanDialog } = await import("@/components/financeiro/installments/installment-dialogs");
const { CancelSeriesDialog, SettleDebtDialog, AmortizeDebtDialog, PayInstallmentsDialog } = await import("@/components/financeiro/debts/debt-action-dialogs");
const { DebtsPanel } = await import("@/components/financeiro/debts/debts-panel");
const { FinancialConfigManager } = await import("@/components/visionario/financeiro/financial-config-manager");

const origin = { id: "o", space_id: "s", kind: "saida", origin_type: "parcelado", description: "Empréstimo", is_active: true, category_id: null } as unknown as FinancialOrigin;
const charges = Array.from({ length: 12 }, (_, i) => ({ id: `c${i + 1}`, space_id: "s", origin_id: "o", kind: "saida", description: `Empréstimo (${i + 1}/12)`, installment_number: i + 1, installment_total: 12, original_amount: 125, discount_amount: 0, addition_amount: 0, amount: 125, due_date: `2099-${String(i + 1).padStart(2, "0")}-10`, competency_date: null, status: "ativo" }) as unknown as FinancialCharge);
const payments = [{ id: "p", space_id: "s", charge_id: "c1", amount: 125, payment_date: "2026-12-20", payment_method: "pix", account_id: null, notes: null, created_at: "" }] as unknown as FinancialPayment[];
const ctx = { scope: "pessoal" as const, origin, charges, payments, accounts: [], cards: { cards: [], invoices: [] }, onOpenChange: () => undefined };
const html = (node: ReactNode) => renderToStaticMarkup(node).replace(/\u00a0/g, " ");

describe("gestão de dívidas na tela", () => {
  it("painel mostra todos os indicadores e ações", () => {
    const event = { id: "e", origin_id: "o", event_type: "amortizacao", mode: "valor", paid_amount: 100, discount_amount: 0, addition_amount: 0, cancelled_amount: 0, balance_before: 1475, balance_after: 1375, payment_charge_id: "x", card_purchase_id: null, payment_date: "2026-12-21", payment_method: "pix", source_label: "Nubank", created_at: "2026-12-21T00:00:00Z", reversed_at: null, notes: null } as unknown as FinancialDebtEvent;
    const h = html(<InstallmentPlanDialog scope="pessoal" originId="o" origin={origin} charges={charges} payments={payments} events={[event]} canEdit canDelete onReschedule={() => undefined} onOpenChange={() => undefined} />);
    for (const t of ["Valor original", "Total pago", "Saldo devedor", "Quitado", "Total de parcelas", "Pagas", "Pendentes", "Canceladas", "Próximo vencimento", "Descontos recebidos", "Em dia", "Pagar parcela", "Pagar todas as pendentes", "Amortizar dívida", "Quitar dívida", "Editar parcelamento", "Cancelar parcelas", "Cancelar parcela 2", "Histórico de pagamentos", "Amortizações, quitações e cancelamentos", "Estornar"]) expect(h).toContain(t);
    expect(h).toContain("R$ 1.600,00"); // 1.500 em parcelas + 100 já amortizados
  });
  it("cancelar: quatro opções, contagem e valor", () => {
    const h = html(<CancelSeriesDialog {...ctx} chargeId="c3" initialMode="tudo" />);
    for (const t of ["Cancelar somente esta parcela", "Cancelar esta e todas as próximas", "Cancelar todas as parcelas pendentes", "Cancelar todo o parcelamento", "R$ 1.375,00", "Confirmar cancelamento (11)", "registrados por engano"]) expect(h).toContain(t);
  });
  it("quitar, amortizar e pagar partem do saldo real", () => {
    expect(html(<SettleDebtDialog {...ctx} />)).toContain('value="1375,00"');
    expect(html(<AmortizeDebtDialog {...ctx} />)).toContain("Reduzir a quantidade");
    expect(html(<PayInstallmentsDialog {...ctx} chargeIds={charges.map((c) => c.id)} />)).toContain("11 parcelas");
  });
  it("lista de empréstimos no painel de Dívidas", () => {
    const h = html(<DebtsPanel scope="pessoal" charges={charges} payments={payments} accounts={[]} origins={[origin]} permissions={{ canCreate: true, canEdit: true, canDelete: true }} />);
    expect(h).toContain("Empréstimos e parcelamentos");
    expect(h).toContain("Pendentes (1)");
    expect(h).toContain("Gerenciar");
  });
  it("configurações abrem sem erro com empresas vinculáveis", () => {
    expect(html(<FinancialConfigManager scope="pessoal" accounts={[]} categories={[] as FinancialCategory[]} referenceTypes={[]} accountBalances={new Map()} companies={[{ id: "b", name: "Visionário Dev" }]} permissions={{ canCreate: true, canEdit: true, canDelete: true }} />)).toContain("Categorias");
  });
});
