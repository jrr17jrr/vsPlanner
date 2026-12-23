"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Ban, CalendarClock, CreditCard, HandCoins, History, ListOrdered, Layers, Lock, Pencil, MoreVertical, Plus, Receipt, Repeat, StopCircle, TrendingDown, TrendingUp, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { Tabs, ScrollableTabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/shared/empty-state";
import { MoneyCard } from "@/components/shared/money-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { ChargeMonthGroups } from "@/components/visionario/financeiro/charge-month-groups";
import { MarkPaymentDialog } from "@/components/visionario/financeiro/mark-payment-dialog";
import { EditChargeDialog } from "@/components/visionario/financeiro/edit-charge-dialog";
import { RecurrencesPanel } from "@/components/visionario/financeiro/recurrences-panel";
import { UndoPaymentDialog } from "@/components/visionario/financeiro/undo-payment-dialog";
import { PaymentHistoryDialog } from "@/components/visionario/financeiro/payment-history-dialog";
import { InstallmentPlanDialog, RescheduleInstallmentDialog, installmentsOf } from "@/components/financeiro/installments/installment-dialogs";
import type { CreditCard as Card } from "@/lib/finance/credit-card";
import { activeLinksIndex } from "@/lib/finance/personal-link";
import { listChargesForKind, monthCashSummary, pendingUpToMonth, type ReceivablePayable } from "@/lib/financial-calc";
import { CHARGE_FILTERS, filterCharges, settledInMonthFromOthers, summarizeGroup, type ChargeFilter } from "@/lib/finance/charge-periods";
import { projectedDuesInMonth } from "@/lib/finance/recurrence-month";
import { monthKeyName, shiftMonthKey } from "@/lib/periods";
import { CancelSeriesDialog, PayInstallmentsDialog } from "@/components/financeiro/debts/debt-action-dialogs";
import { NO_CARDS, type CardSource } from "@/components/financeiro/debts/payment-source-fields";
import { isDebtCharge } from "@/lib/finance/debts";
import type { CancelMode } from "@/lib/finance/debt-management";
import { FREQUENCY_LABEL, chargeBadgeStatus } from "@/lib/finance-labels";
import { formatCurrency, formatDate, todayKeySaoPaulo } from "@/lib/format";
import type {
  Client,
  FinancialAccount,
  FinancialCategory,
  FinancialCharge,
  FinancialDebtEvent,
  FinancialKind,
  FinancialOrigin,
  FinancialPayment,
  FinancialPaymentReversal,
  FinancialPersonalLink,
  FinancialReferenceType,
} from "@/types/database.types";
import type { FinancialScope } from "@/lib/space-slugs";
import { cn } from "@/lib/utils";

type Cancelling = { origin: FinancialOrigin; chargeId: string | null; mode?: CancelMode };

/**
 * A receber (kind = entrada) e A pagar (kind = saida) — mesma lista,
 * mesmo cálculo (`listChargesForKind`), só muda o tipo. Cada linha é UMA
 * cobrança (uma parcela, uma competência) com status próprio.
 */
export function ChargesList({
  scope,
  kind,
  charges,
  payments,
  accounts,
  clients,
  categories,
  referenceTypes,
  origins,
  permissions,
  onCreate,
  selectedMonth,
  personalLinks = [],
  reversals = [],
  cards = [],
  cardSource = NO_CARDS,
  debtEvents = [],
  onOpenCards,
}: {
  /** Cartões e faturas deste financeiro, para pagar cobranças no cartão. */
  cardSource?: CardSource;
  debtEvents?: FinancialDebtEvent[];
  /** Cartões do Pessoal (converter parcelamento em compra no cartão). */
  cards?: Card[];
  /** Abre a aba Cartões (cobranças que são faturas de cartão). */
  onOpenCards?: () => void;
  personalLinks?: FinancialPersonalLink[];
  reversals?: FinancialPaymentReversal[];
  scope: FinancialScope;
  kind: FinancialKind;
  charges: FinancialCharge[];
  payments: FinancialPayment[];
  accounts: FinancialAccount[];
  clients: Client[];
  categories: FinancialCategory[];
  referenceTypes: FinancialReferenceType[];
  origins: FinancialOrigin[];
  permissions: { canCreate: boolean; canEdit: boolean; canDelete: boolean };
  onCreate?: () => void;
  selectedMonth: string;
}) {
  const [bucket, setBucket] = useState<ChargeFilter>("em_aberto");
  const [hideCancelled, setHideCancelled] = useState(false);
  const [markingCharge, setMarkingCharge] = useState<ReceivablePayable | null>(null);
  const [editingCharge, setEditingCharge] = useState<ReceivablePayable | null>(null);
  const [cancelling, setCancelling] = useState<Cancelling | null>(null);
  const [payingCard, setPayingCard] = useState<FinancialCharge | null>(null);
  /** Cobrança gerada por uma quitação/amortização → a dívida dela. */
  const debtByPaymentCharge = useMemo(() => new Map(debtEvents.filter((e) => e.payment_charge_id && !e.reversed_at).map((e) => [e.payment_charge_id!, e.origin_id])), [debtEvents]);
  /** Quitações/amortizações: parcelas encerradas por elas não são "canceladas". */
  const settledEvents = useMemo(() => new Set(debtEvents.filter((e) => e.event_type !== "cancelamento" && !e.reversed_at).map((e) => e.id)), [debtEvents]);
  const canPayByCard = kind === "saida" && permissions.canEdit && (scope !== "pessoal" || cards.some((c) => c.status === "ativo"));
  const [historyCharge, setHistoryCharge] = useState<FinancialCharge | null>(null);
  const [undoing, setUndoing] = useState<FinancialPayment | null>(null);
  const [planOrigin, setPlanOrigin] = useState<string | null>(null);
  const [rescheduling, setRescheduling] = useState<FinancialCharge | null>(null);
  const router = useRouter();
  const links = useMemo(() => activeLinksIndex(personalLinks), [personalLinks]);
  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const chargeById = useMemo(() => new Map(charges.map((c) => [c.id, c])), [charges]);
  const paymentsByCharge = useMemo(() => {
    const m = new Map<string, FinancialPayment[]>();
    for (const p of payments) m.set(p.charge_id, [...(m.get(p.charge_id) ?? []), p]);
    return m;
  }, [payments]);
  const reversalsByCharge = useMemo(() => {
    const m = new Map<string, FinancialPaymentReversal[]>();
    for (const r of reversals) if (r.charge_id) m.set(r.charge_id, [...(m.get(r.charge_id) ?? []), r]);
    return m;
  }, [reversals]);
  /** Saídas "Sem devolução · …" (lançamento travado de um pagamento desfeito sem devolução). */
  const lockedChargeIds = useMemo(() => new Set(reversals.filter((r) => r.mode === "sem_devolucao" && r.adjustment_charge_id).map((r) => r.adjustment_charge_id!)), [reversals]);

  function startUndo(charge: FinancialCharge) {
    const list = paymentsByCharge.get(charge.id) ?? [];
    if (list.length === 1) setUndoing(list[0]);
    else setHistoryCharge(charge);
  }

  const today = todayKeySaoPaulo();
  const isEntrada = kind === "entrada";
  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);
  const originById = useMemo(() => new Map(origins.map((o) => [o.id, o])), [origins]);
  const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const monthKey = selectedMonth;
  const monthName = monthKeyName(monthKey);
  const nextMonth = shiftMonthKey(monthKey, 1);
  const rows = useMemo(() => listChargesForKind(charges, payments, kind, today, { includeCancelled: true }), [charges, payments, kind, today]);
  const matching = useMemo(() => filterCharges(rows, bucket, monthKey), [rows, bucket, monthKey]);
  const cancelledCount = bucket === "todas" ? matching.filter((r) => r.bucket === "cancelada").length : 0;
  const filtered = hideCancelled ? matching.filter((r) => r.bucket !== "cancelada") : matching;
  // "Este mês" também mostra, à parte e fora do total, o que foi pago no mês com vencimento em outro.
  const settledFromOthers = useMemo(() => (bucket === "este_mes" ? settledInMonthFromOthers(rows, payments, monthKey) : []), [rows, payments, bucket, monthKey]);

  // Mesmo cálculo da Home/dashboards (`pendingUpToMonth`).
  const pending = useMemo(() => pendingUpToMonth(charges, payments, kind, monthKey, today), [charges, payments, kind, monthKey, today]);
  const month = useMemo(() => summarizeGroup(monthKey, filterCharges(rows, "este_mes", monthKey)), [rows, monthKey]);
  const cash = useMemo(() => monthCashSummary(charges, payments, monthKey), [charges, payments, monthKey]);
  /** Recorrências que vencem no mês e ainda não viraram cobrança (além do horizonte de geração). */
  const forecast = useMemo(() => {
    let total = 0;
    for (const o of origins) {
      if (o.kind !== kind || o.origin_type !== "recorrente" || !o.is_active) continue;
      const own = charges.filter((c) => c.origin_id === o.id);
      const last = own.reduce<FinancialCharge | null>((a, c) => (!a || c.due_date > a.due_date ? c : a), null);
      total += projectedDuesInMonth(o, own, monthKey, today).length * Number(o.recurrence_amount ?? last?.original_amount ?? 0);
    }
    return Math.round(total * 100) / 100;
  }, [origins, charges, kind, monthKey, today]);

  const bucketLabels: Record<ChargeFilter, string> = {
    em_aberto: "Em aberto",
    este_mes: "Este mês",
    proximo_mes: "Próximo mês",
    atrasadas: isEntrada ? "Atrasados" : "Atrasadas",
    vence_hoje: "Vence hoje",
    proximas: isEntrada ? "Próximos" : "Próximas",
    recebida_paga: isEntrada ? "Recebidas" : "Pagas",
    todas: "Todas",
  };
  const periodLabel: Record<ChargeFilter, string> = {
    em_aberto: `Tudo que está em aberto, por mês de vencimento. Mês selecionado: ${monthName}.`,
    este_mes: `Vencimentos em ${monthName}.`,
    proximo_mes: `Vencimentos em ${monthKeyName(nextMonth)} (mês seguinte a ${monthName}).`,
    atrasadas: `Vencidas antes de hoje (${formatDate(today)}) e ainda em aberto, de qualquer mês.`,
    vence_hoje: `Em aberto com vencimento hoje, ${formatDate(today)}.`,
    proximas: `Em aberto com vencimento depois de hoje (${formatDate(today)}), por mês.`,
    recebida_paga: `Quitadas, pelo mês de vencimento. A data real do ${isEntrada ? "recebimento" : "pagamento"} aparece em cada uma.`,
    todas: `Todas as situações: ${monthName}, depois os meses seguintes e os anteriores.`,
  };
  const actionLabel = isEntrada ? "Marcar como recebido" : "Marcar como pago";

  function originInfo(charge: FinancialCharge): string | null {
    if (charge.installment_number && charge.installment_total) return `Parcela ${charge.installment_number}/${charge.installment_total}`;
    const origin = originById.get(charge.origin_id);
    if (origin?.origin_type === "recorrente") {
      const freq = origin.recurrence_frequency ? FREQUENCY_LABEL[origin.recurrence_frequency] : "Recorrente";
      return `${freq}${origin.is_active ? "" : " (encerrada)"}`;
    }
    return null;
  }

  function renderRow(row: ReceivablePayable) {
    const charge = row.charge;
    const client = charge.client_id ? clientById.get(charge.client_id) : undefined;
    const category = charge.category_id ? categoryById.get(charge.category_id) : undefined;
    const origin = originById.get(charge.origin_id);
    const info = originInfo(charge);
    const cancelled = row.status === "cancelado";
    const open = row.status !== "pago" && !cancelled;
    const canStop = permissions.canEdit && !cancelled && origin?.origin_type === "recorrente" && origin.is_active && !origin.client_service_id;
    const chargePayments = paymentsByCharge.get(charge.id) ?? [];
    const hasHistory = chargePayments.length > 0 || (reversalsByCharge.get(charge.id)?.length ?? 0) > 0;
    const locked = lockedChargeIds.has(charge.id);
    const canUndo = permissions.canEdit && chargePayments.length > 0 && !locked;
    const isCardInvoice = !!charge.card_invoice_id;
    const isInstallment = !!charge.installment_number && origin?.origin_type === "parcelado";
    const canReschedule = permissions.canEdit && open && !isCardInvoice && !locked;
    const debtOrigin = debtByPaymentCharge.get(charge.id);
    const settledOrigin = debtOrigin && debtOrigin !== charge.origin_id ? debtOrigin : null;
    const canCancel = open && !!origin && !isCardInvoice && !locked && (permissions.canDelete || canStop);
    const lastPaid = chargePayments.reduce((d, p) => (p.payment_date > d ? p.payment_date : d), "");
    const hasMenu = (permissions.canEdit && !cancelled) || canCancel || canStop || hasHistory || isInstallment || !!settledOrigin;
    return (
      <li
        key={charge.id}
        className={cn("flex flex-col gap-2 rounded-lg border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between", cancelled && "border-dashed opacity-70")}
      >
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">{charge.description}</p>
          <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
            <span className={row.bucket === "atrasadas" ? "text-destructive" : undefined}>{open ? "Vence" : "Vencimento"} {formatDate(charge.due_date)}</span>
            {row.status === "pago" && lastPaid && <span className="text-success">· {isEntrada ? "Recebido" : "Pago"} em {formatDate(lastPaid)}</span>}
            {client && <span>· {client.name}</span>}
            {!client && charge.supplier_name && <span>· {charge.supplier_name}</span>}
            {category && <span>· {category.name}</span>}
            {locked && <span className="inline-flex items-center gap-0.5 text-warning">· <Lock className="h-3 w-3" aria-hidden /> pagamento desfeito sem devolução</span>}
            {isCardInvoice && <span className="inline-flex items-center gap-0.5">· <CreditCard className="h-3 w-3" aria-hidden /> fatura de cartão</span>}
            {info && (
              <span className="inline-flex items-center gap-0.5">
                · {origin?.origin_type === "recorrente" && <Repeat className="h-3 w-3" aria-hidden />}
                {info}
              </span>
            )}
          </p>
          {row.status === "parcial" && (
            <p className="text-xs text-warning">
              {isEntrada ? "Recebido" : "Pago"} {formatCurrency(row.paid)} de {formatCurrency(Number(charge.amount))} · restam {formatCurrency(row.remaining)}
            </p>
          )}
          {row.status === "pago" && (Number(charge.discount_amount) > 0 || Number(charge.addition_amount) > 0) && (
            <p className="text-xs text-muted-foreground">
              Original {formatCurrency(Number(charge.original_amount))}
              {Number(charge.discount_amount) > 0 && ` · desconto ${formatCurrency(Number(charge.discount_amount))}`}
              {Number(charge.addition_amount) > 0 && ` · acréscimo ${formatCurrency(Number(charge.addition_amount))}`}
              {` · ${isEntrada ? "recebido" : "pago"} ${formatCurrency(row.paid)}`}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center justify-between gap-2 sm:justify-end">
          <StatusBadge status={charge.closure_event_id && cancelled && settledEvents.has(charge.closure_event_id) ? "encerrado" : chargeBadgeStatus(kind, row.status, row.bucket === "atrasadas")} />
          <span className="text-sm font-semibold tabular-nums">
            {formatCurrency(open ? row.remaining : Number(charge.amount))}
          </span>
          {open && permissions.canEdit && (
            <Button size="sm" variant="outline" onClick={() => setMarkingCharge(row)}>
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{actionLabel}</span>
              <span className="sm:hidden">{isEntrada ? "Recebido" : "Pago"}</span>
            </Button>
          )}
          {hasMenu && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Mais ações">
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {permissions.canEdit && !cancelled && !isCardInvoice && (
                  <DropdownMenuItem onClick={() => setEditingCharge(row)}>
                    <Pencil className="h-4 w-4" /> Editar cobrança
                  </DropdownMenuItem>
                )}
                {isCardInvoice && onOpenCards && (
                  <DropdownMenuItem onClick={onOpenCards}>
                    <CreditCard className="h-4 w-4" /> Ver no cartão
                  </DropdownMenuItem>
                )}
                {canReschedule && (
                  <DropdownMenuItem onClick={() => setRescheduling(charge)}>
                    <CalendarClock className="h-4 w-4" /> Alterar vencimento
                  </DropdownMenuItem>
                )}
                {isInstallment && (
                  <DropdownMenuItem onClick={() => setPlanOrigin(charge.origin_id)}>
                    <ListOrdered className="h-4 w-4" /> {isEntrada ? "Ver parcelamento" : "Gerenciar dívida (quitar, amortizar…)"}
                  </DropdownMenuItem>
                )}
                {settledOrigin && originById.has(settledOrigin) && (
                  <DropdownMenuItem onClick={() => setPlanOrigin(settledOrigin)}>
                    <ListOrdered className="h-4 w-4" /> Ver dívida quitada/amortizada
                  </DropdownMenuItem>
                )}
                {canPayByCard && open && origin && !isCardInvoice && !locked && !isDebtCharge(charge) && (
                  <DropdownMenuItem onClick={() => setPayingCard(charge)}>
                    <CreditCard className="h-4 w-4" /> Pagar com cartão de crédito
                  </DropdownMenuItem>
                )}
                {canUndo && (
                  <DropdownMenuItem onClick={() => startUndo(charge)}>
                    <Undo2 className="h-4 w-4" /> Desfazer {isEntrada ? "recebimento" : "pagamento"}
                  </DropdownMenuItem>
                )}
                {hasHistory && (
                  <DropdownMenuItem onClick={() => setHistoryCharge(charge)}>
                    <History className="h-4 w-4" /> Histórico de pagamentos
                  </DropdownMenuItem>
                )}
                {canStop && origin && (
                  <DropdownMenuItem onClick={() => setCancelling({ origin, chargeId: open ? charge.id : null, mode: open ? "proximas" : "tudo" })}>
                    <StopCircle className="h-4 w-4" /> Encerrar recorrência
                  </DropdownMenuItem>
                )}
                {canCancel && origin && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => setCancelling({ origin, chargeId: charge.id, mode: "esta" })}
                      className="text-destructive focus:text-destructive"
                    >
                      <Ban className="h-4 w-4" /> Cancelar{origin.origin_type === "unico" ? " cobrança" : "…"}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </li>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-semibold">{isEntrada ? "Recebimentos" : "Contas"} de {monthName}</p>
        {permissions.canCreate && onCreate && (
          <Button size="sm" onClick={onCreate}>
            <Plus className="h-4 w-4" /> {isEntrada ? "Nova conta a receber" : "Nova conta a pagar"}
          </Button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="month-indicators">
        <MoneyCard
          label={isEntrada ? "A receber neste mês" : "A pagar neste mês"}
          amount={pending.thisMonth}
          icon={isEntrada ? HandCoins : Receipt}
          tone="warning"
          hint={`${pending.thisMonthCount} em aberto · do total de ${formatCurrency(month.total)}, ${formatCurrency(month.paid)} já ${isEntrada ? "recebidos" : "pagos"}${month.overdue > 0 ? ` · ${formatCurrency(month.overdue)} atrasado hoje` : ""}`}
        />
        <MoneyCard
          label={isEntrada ? "Recebido neste mês" : "Pago neste mês"}
          amount={isEntrada ? cash.recebido : cash.pago}
          icon={isEntrada ? TrendingUp : TrendingDown}
          tone={isEntrada ? "success" : "default"}
          hint={`Pela data do ${isEntrada ? "recebimento" : "pagamento"}, de qualquer vencimento`}
        />
        <MoneyCard
          label="Pendências de meses anteriores"
          amount={pending.fromPreviousMonths}
          icon={AlertTriangle}
          tone={pending.fromPreviousMonthsOverdue > 0 ? "destructive" : "default"}
          hint={
            pending.fromPreviousMonthsOverdue > 0
              ? `${pending.fromPreviousMonthsCount} cobrança(s) · atrasado hoje: ${formatCurrency(pending.fromPreviousMonthsOverdue)}`
              : `${pending.fromPreviousMonthsCount} cobrança(s) · nada atrasado hoje`
          }
        />
        <MoneyCard label={`Acumulado em aberto até ${monthName}`} amount={pending.total} icon={Layers} hint="Mês + meses anteriores (só informativo)" />
      </div>
      {forecast > 0 && (
        <p className="text-xs text-muted-foreground">
          Previsto à parte: {formatCurrency(forecast)} em recorrências de {monthName} que ainda não viraram cobrança.
        </p>
      )}

      <RecurrencesPanel
        scope={scope}
        kind={kind}
        selectedMonth={selectedMonth}
        origins={origins}
        charges={charges}
        payments={payments}
        accounts={accounts}
        categories={categories}
        permissions={permissions}
      />
      <div className="border-t border-border pt-3">
        <p className="text-sm font-semibold">{isEntrada ? "Recebimentos e cobranças" : "Contas e cobranças"}</p>
        <p className="text-xs text-muted-foreground" data-testid="period-label">{periodLabel[bucket]}</p>
      </div>

      <Tabs value={bucket} onValueChange={(v) => setBucket(v as ChargeFilter)}>
        <ScrollableTabsList aria-label="Filtro de cobranças">
          {CHARGE_FILTERS.map((b) => (
            <TabsTrigger key={b} value={b}>
              {bucketLabels[b]}
            </TabsTrigger>
          ))}
        </ScrollableTabsList>
      </Tabs>
      {cancelledCount > 0 && (
        <button type="button" aria-pressed={hideCancelled} onClick={() => setHideCancelled((v) => !v)} className="w-fit text-xs text-muted-foreground hover:text-foreground hover:underline">
          {hideCancelled ? `Mostrar canceladas (${cancelledCount})` : `Ocultar canceladas (${cancelledCount})`}
        </button>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          icon={HandCoins}
          title={bucket === "em_aberto" ? (isEntrada ? "Nada a receber" : "Nada a pagar") : "Nenhum registro encontrado"}
          description={
            bucket === "em_aberto" && permissions.canCreate
              ? isEntrada
                ? "Cobranças de serviços de clientes e contas a receber lançadas aparecem aqui."
                : "Cadastre despesas únicas, parceladas ou recorrentes que você precisa pagar."
              : undefined
          }
        />
      ) : (
        <ChargeMonthGroups kind={kind} filter={bucket} selectedMonth={monthKey} currentMonth={today.slice(0, 7)} rows={filtered} renderRow={renderRow} />
      )}

      {settledFromOthers.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="settled-from-others">
          <div>
            <p className="text-sm font-semibold">{isEntrada ? "Recebidas" : "Pagas"} em {monthName} com vencimento em outro mês</p>
            <p className="text-xs text-muted-foreground">Não entram no total de {monthName}; aparecem aqui pela data do {isEntrada ? "recebimento" : "pagamento"}.</p>
          </div>
          <ul className="flex flex-col gap-2">{settledFromOthers.map(renderRow)}</ul>
        </section>
      )}

      {editingCharge && (
        <EditChargeDialog
          scope={scope}
          charge={editingCharge.charge}
          categories={categories}
          referenceTypes={referenceTypes}
          hasPayment={editingCharge.paid > 0}
          onOpenChange={(open) => !open && setEditingCharge(null)}
        />
      )}

      {planOrigin && (
        <InstallmentPlanDialog
          scope={scope}
          originId={planOrigin}
          charges={charges}
          payments={payments}
          origin={originById.get(planOrigin)}
          accounts={accounts}
          events={debtEvents}
          cardSource={cardSource}
          cards={scope === "pessoal" ? cards : []}
          canEdit={permissions.canEdit}
          canDelete={permissions.canDelete}
          onReschedule={(c) => setRescheduling(c)}
          onOpenChange={(o) => !o && setPlanOrigin(null)}
        />
      )}

      {rescheduling && (
        <RescheduleInstallmentDialog
          scope={scope}
          charge={chargeById.get(rescheduling.id) ?? rescheduling}
          installments={installmentsOf(rescheduling.origin_id, charges, payments)}
          onOpenChange={(o) => !o && setRescheduling(null)}
        />
      )}

      {markingCharge && (
        <MarkPaymentDialog
          scope={scope}
          charge={markingCharge.charge}
          remaining={markingCharge.remaining}
          accounts={accounts}
          onOpenChange={(open) => !open && setMarkingCharge(null)}
        />
      )}

      {historyCharge && (
        <PaymentHistoryDialog
          charge={chargeById.get(historyCharge.id) ?? historyCharge}
          payments={paymentsByCharge.get(historyCharge.id) ?? []}
          reversals={reversalsByCharge.get(historyCharge.id) ?? []}
          accountName={(id) => (id ? accountById.get(id)?.name ?? null : null)}
          linkByPayment={links.byBusinessPayment}
          personalLinkByPayment={links.byPersonalPayment}
          canEdit={permissions.canEdit && !lockedChargeIds.has(historyCharge.id)}
          onUndo={(p) => {
            setHistoryCharge(null);
            setUndoing(p);
          }}
          onOpenChange={(o) => !o && setHistoryCharge(null)}
        />
      )}

      {undoing && (
        <UndoPaymentDialog
          scope={scope}
          payment={undoing}
          charge={chargeById.get(undoing.charge_id)}
          accountName={undoing.account_id ? accountById.get(undoing.account_id)?.name ?? null : null}
          businessLink={links.byBusinessPayment.get(undoing.id)}
          personalLink={links.byPersonalPayment.get(undoing.id)}
          locked={lockedChargeIds.has(undoing.charge_id)}
          onOpenChange={(o) => !o && setUndoing(null)}
          onSaved={() => router.refresh()}
        />
      )}

      {cancelling && (
        <CancelSeriesDialog scope={scope} origin={cancelling.origin} charges={charges} payments={payments} chargeId={cancelling.chargeId} initialMode={cancelling.mode} onOpenChange={(o) => !o && setCancelling(null)} />
      )}
      {payingCard && originById.has(payingCard.origin_id) && (
        <PayInstallmentsDialog
          scope={scope}
          origin={originById.get(payingCard.origin_id)!}
          charges={charges}
          payments={payments}
          accounts={accounts}
          cards={cardSource}
          chargeIds={[payingCard.id]}
          preferCard
          onOpenChange={(o) => !o && setPayingCard(null)}
        />
      )}
    </div>
  );
}
