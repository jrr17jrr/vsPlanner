"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ChevronDown, Pencil, PlayCircle, Repeat, StopCircle } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AsyncConfirmDialog } from "@/components/shared/async-confirm-dialog";
import { MarkPaymentDialog } from "@/components/visionario/financeiro/mark-payment-dialog";
import { StatusBadge } from "@/components/shared/status-badge";
import { remainingAmount } from "@/lib/financial-calc";
import { recurrenceMonthView, type RecurrenceMonthStatus, type RecurrenceMonthView } from "@/lib/finance/recurrence-month";
import { monthKeyName } from "@/lib/periods";
import { FREQUENCY_LABEL } from "@/lib/finance-labels";
import { CancelSeriesDialog } from "@/components/financeiro/debts/debt-action-dialogs";
import { prepareRecurrencePaymentAction, resumeRecurrenceAction, updateRecurrenceAction } from "@/lib/supabase/financial-actions";
import { formatCurrency, formatDate, formatMonthYear, parseMoneyInput, todayKeySaoPaulo } from "@/lib/format";
import { occurrenceCompetency, parseDateKey } from "@/lib/recurrence";
import { cn } from "@/lib/utils";
import type {
  FinancialAccount,
  FinancialCategory,
  FinancialCharge,
  FinancialKind,
  FinancialOrigin,
  FinancialPayment,
  FinancialRecurrenceFrequency,
} from "@/types/database.types";
import type { FinancialScope } from "@/lib/space-slugs";

type RecurrenceRow = {
  origin: FinancialOrigin;
  /** Valor ATUAL da recorrência (o do mês fica em `month.amount`). */
  amount: number;
  dueDay: number | null;
  scheduleLabel: string;
  charges: FinancialCharge[];
  month: RecurrenceMonthView;
};

type Paying = { charge: FinancialCharge; remaining: number; projectedDue?: string };

function monthBadge(status: RecurrenceMonthStatus, isEntrada: boolean): { status: string; label?: string } {
  if (status === "pago") return { status: isEntrada ? "recebido" : "pago" };
  if (status === "previsto") return { status: "inativo", label: "Previsto" };
  if (status === "sem_vencimento") return { status: "inativo", label: "Sem vencimento" };
  return { status };
}

/** Cobrança só em memória, para o diálogo de pagamento de uma competência prevista. */
function projectedCharge(row: RecurrenceRow, dueDate: string): FinancialCharge {
  const last = row.charges[row.charges.length - 1];
  return {
    ...last,
    id: "",
    description: row.origin.description,
    original_amount: row.amount,
    discount_amount: 0,
    addition_amount: 0,
    amount: row.amount,
    due_date: dueDate,
    competency_date: occurrenceCompetency(row.origin.recurrence_frequency, dueDate),
    status: "ativo",
  };
}

function scheduleLabel(origin: FinancialOrigin, dueDay: number | null): string {
  const freq = origin.recurrence_frequency ?? "mensal";
  if (freq === "semanal") return "Semanal";
  if (freq === "a_cada_x_meses" || freq === "customizado") {
    return `A cada ${origin.recurrence_interval ?? 1} meses${dueDay ? ` • dia ${dueDay}` : ""}`;
  }
  return `${FREQUENCY_LABEL[freq]}${dueDay ? ` • Todo dia ${dueDay}` : ""}`;
}

/**
 * Recorrências (assinaturas/despesas fixas e receitas fixas) de um tipo.
 * A RECORRÊNCIA é a `financial_origin`; cada vencimento é uma cobrança
 * própria (competência). O cartão mostra a competência do MÊS SELECIONADO
 * e o botão paga só ela; competência anterior em aberto vira aviso à parte.
 */
export function RecurrencesPanel({
  scope,
  kind,
  selectedMonth,
  origins,
  charges,
  payments,
  accounts,
  categories,
  permissions,
}: {
  scope: FinancialScope;
  kind: FinancialKind;
  selectedMonth: string;
  origins: FinancialOrigin[];
  charges: FinancialCharge[];
  payments: FinancialPayment[];
  accounts: FinancialAccount[];
  categories: FinancialCategory[];
  permissions: { canEdit: boolean; canCreate: boolean };
}) {
  const [showCancelled, setShowCancelled] = useState(false);
  const [showPaid, setShowPaid] = useState(false);
  const [showIdle, setShowIdle] = useState(false);
  const [paying, setPaying] = useState<Paying | null>(null);
  const [editing, setEditing] = useState<RecurrenceRow | null>(null);
  const [resuming, setResuming] = useState<RecurrenceRow | null>(null);
  const [cancelling, setCancelling] = useState<RecurrenceRow | null>(null);
  const today = todayKeySaoPaulo();

  const rows = useMemo(() => {
    const byOrigin = new Map<string, FinancialCharge[]>();
    for (const c of charges) {
      const list = byOrigin.get(c.origin_id) ?? [];
      list.push(c);
      byOrigin.set(c.origin_id, list);
    }
    return origins
      .filter((o) => o.kind === kind && o.origin_type === "recorrente")
      .map((origin): RecurrenceRow => {
        const all = (byOrigin.get(origin.id) ?? []).sort((a, b) => a.due_date.localeCompare(b.due_date));
        const dueDay = origin.recurrence_frequency === "semanal" ? null : origin.recurrence_day ?? (all[0] ? parseDateKey(all[0].due_date).d : null);
        return {
          origin,
          amount: Number(origin.recurrence_amount ?? all[all.length - 1]?.original_amount ?? 0),
          dueDay,
          scheduleLabel: scheduleLabel(origin, dueDay),
          charges: all,
          month: recurrenceMonthView(origin, all, payments, selectedMonth, today),
        };
      })
      .sort((a, b) => Number(b.origin.is_active) - Number(a.origin.is_active) || (a.month.dueDate ?? "9999").localeCompare(b.month.dueDate ?? "9999"));
  }, [origins, charges, payments, kind, today, selectedMonth]);

  const activeRows = rows.filter((r) => r.origin.is_active);
  const cancelledRows = rows.filter((r) => !r.origin.is_active);
  if (rows.length === 0) return null;

  const monthlyTotal = activeRows
    .filter((r) => (r.origin.recurrence_frequency ?? "mensal") === "mensal")
    .reduce((s, r) => s + r.amount, 0);
  const isEntrada = kind === "entrada";
  const monthName = monthKeyName(selectedMonth);
  // Atraso real mantém o cartão à vista mesmo com o mês pago ou sem vencimento.
  const isPaid = (r: RecurrenceRow) => r.month.status === "pago" && r.month.overdue.length === 0;
  const isIdle = (r: RecurrenceRow) => (r.month.status === "sem_vencimento" || r.month.status === "cancelado") && r.month.overdue.length === 0;
  const paidRows = activeRows.filter(isPaid);
  const idleRows = activeRows.filter(isIdle);
  const visible = (showCancelled ? rows : activeRows).filter((r) => !r.origin.is_active || ((showPaid || !isPaid(r)) && (showIdle || !isIdle(r))));
  const withDue = activeRows.filter((r) => r.month.status !== "sem_vencimento" && r.month.status !== "cancelado");
  const monthTotal = withDue.reduce((sum, r) => sum + r.month.amount, 0);
  const monthPaid = withDue.reduce((sum, r) => sum + r.month.paid, 0);

  return (
    <section aria-labelledby={`rec-${kind}`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`rec-${kind}`} className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <Repeat className="h-3.5 w-3.5" aria-hidden /> {isEntrada ? "Receitas recorrentes" : "Assinaturas e despesas recorrentes"} · {activeRows.length} ativa(s)
        </h2>
        {monthlyTotal > 0 && (
          <p className="text-xs text-muted-foreground">
            {isEntrada ? "Receita mensal recorrente" : "Custo mensal das recorrências"}: <span className="font-medium text-foreground">{formatCurrency(monthlyTotal)}/mês</span>
          </p>
        )}
      </div>

      <p className="text-xs text-muted-foreground" data-testid="rec-month-total">
        {monthName}: <span className="font-medium text-foreground">{formatCurrency(monthTotal)}</span> em {withDue.length} recorrência(s) · {formatCurrency(monthPaid)} já {isEntrada ? "recebidos" : "pagos"}
      </p>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
        {visible.map((row) => {
          const { origin } = row;
          const { month } = row;
          const badge = monthBadge(month.status, isEntrada);
          const target: Paying | null = month.target
            ? { charge: month.target, remaining: remainingAmount(month.target, payments) }
            : month.projectedDue && permissions.canCreate
              ? { charge: projectedCharge(row, month.projectedDue), remaining: row.amount, projectedDue: month.projectedDue }
              : null;
          const competencyName = (c: FinancialCharge) => (origin.recurrence_frequency === "semanal" ? formatDate(c.due_date) : formatMonthYear(c.competency_date ?? c.due_date));
          // Avisa o que ficou para trás: meses anteriores ao consultado e qualquer atraso real fora do botão principal.
          const behind = [...new Map([...month.overdue, ...month.previousOpen].map((c) => [c.id, c])).values()]
            .filter((c) => c.id !== month.target?.id)
            .sort((a, b) => a.due_date.localeCompare(b.due_date));
          const contract = !!origin.client_service_id;
          return (
            <Card key={origin.id} data-testid="recurrence-card" className={cn("flex flex-col gap-2 p-3", !origin.is_active && "border-dashed opacity-70")}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">{origin.description}</p>
                  <p className="text-xs text-muted-foreground">{row.scheduleLabel}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="text-sm font-semibold tabular-nums text-foreground">{formatCurrency(month.amount)}</span>
                  <StatusBadge status={badge.status} label={badge.label} />
                </div>
              </div>

              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                <dt className="text-muted-foreground">Vencimento em {monthName}</dt>
                <dd className={cn("text-right", month.status === "atrasado" ? "text-destructive" : "text-foreground")}>{month.dueDate ? formatDate(month.dueDate) : "—"}</dd>
                {month.status !== "pago" && month.paid > 0 && (
                  <>
                    <dt className="text-muted-foreground">{isEntrada ? "Recebido" : "Pago"} no mês</dt>
                    <dd className="text-right text-warning">{formatCurrency(month.paid)} · restam {formatCurrency(month.remaining)}</dd>
                  </>
                )}
                {month.lastPayment && (
                  <>
                    <dt className="text-muted-foreground">Último {isEntrada ? "recebimento" : "pagamento"}</dt>
                    <dd className="text-right text-success">
                      {formatDate(month.lastPayment.date)} · ref. {formatMonthYear(month.lastPayment.competency)}
                    </dd>
                  </>
                )}
                <dt className="text-muted-foreground">Recorrência</dt>
                <dd className={cn("text-right font-medium", origin.is_active ? "text-primary" : "text-muted-foreground")}>
                  {origin.is_active ? "Ativa" : "Cancelada"}
                  {origin.is_active && origin.recurrence_end_type === "em_data" && origin.recurrence_end_date &&
                    ` · até ${formatDate(origin.recurrence_end_date)}`}
                </dd>
              </dl>

              {behind.length > 0 && (
                <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-2 py-1.5 text-xs", month.overdue.length > 0 ? "border-destructive/40 text-destructive" : "border-warning/40 text-warning")} data-testid="rec-behind">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1">
                    {behind[0].due_date < today ? "Em atraso" : "Pendente antes"}: {competencyName(behind[0])}
                    {behind.length > 1 && ` (+${behind.length - 1})`}
                  </span>
                  {permissions.canEdit && (
                    <button type="button" className="font-medium underline underline-offset-2" onClick={() => setPaying({ charge: behind[0], remaining: remainingAmount(behind[0], payments) })}>
                      Registrar esta
                    </button>
                  )}
                </div>
              )}

              {permissions.canEdit && (
                <div className="mt-1 flex flex-wrap items-center gap-1.5 border-t border-border pt-2">
                  {target && (
                    <Button size="sm" variant="outline" className="h-auto min-h-8 whitespace-normal py-1 text-left" onClick={() => setPaying(target)}>
                      <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden />
                      Registrar {isEntrada ? "recebimento" : "pagamento"} de {competencyName(target.charge)}
                    </Button>
                  )}
                  {contract ? (
                    origin.client_id && (
                      <Link href={`/visionario/clientes/${origin.client_id}`} className="ml-auto text-xs text-primary hover:underline">
                        Gerenciar no cliente
                      </Link>
                    )
                  ) : (
                    <div className="ml-auto flex items-center gap-1">
                      {origin.is_active && (
                        <Button size="sm" variant="ghost" className="h-8" onClick={() => setEditing(row)}>
                          <Pencil className="h-3.5 w-3.5" aria-hidden /> Editar
                        </Button>
                      )}
                      {origin.is_active ? (
                        <Button size="sm" variant="ghost" className="h-8 text-destructive hover:text-destructive" onClick={() => setCancelling(row)}>
                          <StopCircle className="h-3.5 w-3.5" aria-hidden /> Cancelar
                        </Button>
                      ) : (
                        <Button size="sm" variant="ghost" className="h-8" onClick={() => setResuming(row)}>
                          <PlayCircle className="h-3.5 w-3.5" aria-hidden /> Reativar
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </Card>
          );
        })}
      </div>

      {paidRows.length > 0 && (
        <button type="button" onClick={() => setShowPaid(v => !v)} className="flex w-fit items-center gap-1 text-xs text-success hover:underline">
          <CheckCircle2 className="h-3.5 w-3.5" />
          {showPaid ? `Ocultar quitadas de ${monthName}` : `Mostrar quitadas de ${monthName} (${paidRows.length})`}
        </button>
      )}
      {idleRows.length > 0 && (
        <button type="button" onClick={() => setShowIdle((v) => !v)} aria-expanded={showIdle} className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showIdle && "rotate-180")} aria-hidden />
          {showIdle ? `Ocultar as sem cobrança em ${monthName}` : `Ativas sem cobrança em ${monthName} (${idleRows.length})`}
        </button>
      )}
      {cancelledRows.length > 0 && (
        <button
          type="button"
          onClick={() => setShowCancelled((v) => !v)}
          className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          aria-expanded={showCancelled}
        >
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showCancelled && "rotate-180")} aria-hidden />
          {showCancelled ? "Ocultar canceladas" : `Mostrar canceladas (${cancelledRows.length})`}
        </button>
      )}

      {paying && (
        <MarkPaymentDialog
          scope={scope}
          charge={paying.charge}
          remaining={paying.remaining}
          prepareCharge={paying.projectedDue ? () => prepareRecurrencePaymentAction(scope, paying.charge.origin_id, paying.projectedDue!) : undefined}
          accounts={accounts}
          onOpenChange={(open) => !open && setPaying(null)}
        />
      )}
      {editing && (
        <RecurrenceEditDialog scope={scope} row={editing} categories={categories.filter((c) => c.kind === kind)} onClose={() => setEditing(null)} />
      )}
      {cancelling && (
        <CancelSeriesDialog
          scope={scope}
          origin={cancelling.origin}
          charges={charges}
          payments={payments}
          chargeId={(cancelling.month.target ?? cancelling.month.nextOpen ?? cancelling.month.overdue[0])?.id ?? null}
          initialMode={cancelling.month.target || cancelling.month.nextOpen ? "proximas" : "tudo"}
          onOpenChange={(open) => !open && setCancelling(null)}
        />
      )}
      {resuming && (
        <AsyncConfirmDialog
          open
          onOpenChange={(open) => !open && setResuming(null)}
          title={`Reativar "${resuming.origin.description}"?`}
          description="Volta a gerar vencimentos a partir da próxima competência. Os meses em que ficou cancelada não são cobrados."
          confirmLabel="Reativar"
          destructive={false}
          onConfirm={() => resumeRecurrenceAction(scope, resuming.origin.id)}
        />
      )}
    </section>
  );
}

const NONE = "__nenhuma__";

function RecurrenceEditDialog({
  scope,
  row,
  categories,
  onClose,
}: {
  scope: FinancialScope;
  row: RecurrenceRow;
  categories: FinancialCategory[];
  onClose: () => void;
}) {
  const { origin } = row;
  const [description, setDescription] = useState(origin.description);
  const [amount, setAmount] = useState(row.amount.toFixed(2).replace(".", ","));
  const [frequency, setFrequency] = useState<FinancialRecurrenceFrequency>(origin.recurrence_frequency ?? "mensal");
  const [interval, setIntervalValue] = useState(String(origin.recurrence_interval ?? 2));
  const [dueDay, setDueDay] = useState(String(row.dueDay ?? 10));
  const [categoryId, setCategoryId] = useState(origin.category_id ?? "");
  const [notes, setNotes] = useState(origin.notes ?? "");
  const [hasEnd, setHasEnd] = useState(origin.recurrence_end_type === "em_data" && !!origin.recurrence_end_date);
  const [endDate, setEndDate] = useState(origin.recurrence_end_date ?? "");
  const [pending, setPending] = useState(false);

  const selectableCategories = categories.filter((c) => c.is_active || c.id === origin.category_id);
  const needsInterval = frequency === "a_cada_x_meses" || frequency === "customizado";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const value = parseMoneyInput(amount);
    if (!description.trim()) return toast.error("Informe a descrição.");
    if (!Number.isFinite(value) || value <= 0) return toast.error("Informe um valor válido.");
    if (frequency !== "semanal" && !(Number(dueDay) >= 1 && Number(dueDay) <= 31)) return toast.error("Dia precisa ser entre 1 e 31.");
    if (hasEnd && !endDate) return toast.error("Informe a data de término ou desmarque a opção.");

    setPending(true);
    const result = await updateRecurrenceAction(scope, origin.id, {
      description,
      amount: value,
      frequency,
      interval: needsInterval ? Math.max(1, parseInt(interval, 10) || 1) : null,
      dueDay: frequency === "semanal" ? null : Number(dueDay),
      categoryId: categoryId || null,
      notes: notes || null,
      endDate: hasEnd ? endDate : null,
    });
    setPending(false);
    if (result.error) return toast.error(result.error);
    toast.success(result.success ?? "Recorrência atualizada.");
    onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Editar recorrência</DialogTitle>
          <DialogDescription>
            Vale para as próximas competências. Pagamentos já registrados e vencimentos passados não mudam.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex max-h-[75vh] flex-col gap-3 overflow-y-auto pr-1">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="rec-desc">Descrição</Label>
            <Input id="rec-desc" value={description} onChange={(e) => setDescription(e.target.value)} disabled={pending} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rec-amount">Valor</Label>
              <Input id="rec-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={pending} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>Repete</Label>
              <Select value={frequency} onValueChange={(v) => setFrequency(v as FinancialRecurrenceFrequency)} disabled={pending}>
                <SelectTrigger aria-label="Repete"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(FREQUENCY_LABEL) as FinancialRecurrenceFrequency[]).map((f) => (
                    <SelectItem key={f} value={f}>{f === "mensal" ? "Mensalmente" : FREQUENCY_LABEL[f]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {frequency !== "semanal" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="rec-day">Vence todo dia</Label>
                <Input id="rec-day" type="number" min={1} max={31} value={dueDay} onChange={(e) => setDueDay(e.target.value)} disabled={pending} />
              </div>
            )}
            {needsInterval && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="rec-interval">A cada (meses)</Label>
                <Input id="rec-interval" type="number" min={1} value={interval} onChange={(e) => setIntervalValue(e.target.value)} disabled={pending} />
              </div>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Categoria</Label>
            <Select value={categoryId || NONE} onValueChange={(v) => setCategoryId(v === NONE ? "" : v)} disabled={pending}>
              <SelectTrigger aria-label="Categoria"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Sem categoria</SelectItem>
                {selectableCategories.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-sm text-foreground">
              <Switch checked={hasEnd} onCheckedChange={setHasEnd} disabled={pending} aria-label="Definir data de término" />
              {hasEnd ? "Termina em" : "Sem data de término"}
            </label>
            {hasEnd && <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} disabled={pending} aria-label="Data de término" />}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="rec-notes">Observações</Label>
            <Textarea id="rec-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={pending} />
          </div>
          {frequency !== origin.recurrence_frequency && (
            <p className="text-xs text-warning">
              Mudar a frequência substitui os vencimentos futuros em aberto pela nova série.
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>Cancelar</Button>
            <Button type="submit" disabled={pending}>{pending ? "Salvando…" : "Salvar"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
