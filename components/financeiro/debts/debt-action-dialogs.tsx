"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PaymentSourceFields, usePaymentSource, type CardSource } from "@/components/financeiro/debts/payment-source-fields";
import { amortizeDebtAction, cancelSeriesAction, payInstallmentsAction, settleDebtAction } from "@/lib/supabase/debt-management-actions";
import {
  cancelModes,
  cancelPreview,
  debtInstallments,
  openInstallments,
  planAmortization,
  settlementDifference,
  suggestManualRows,
  type AmortizeMode,
  type CancelMode,
} from "@/lib/finance/debt-management";
import { cents } from "@/lib/finance/installments";
import { formatCurrency, formatDate, parseMoneyInput } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { FinancialAccount, FinancialCharge, FinancialOrigin, FinancialPayment } from "@/types/database.types";
import type { FinancialScope } from "@/lib/space-slugs";

export type DebtDialogContext = {
  scope: FinancialScope;
  origin: FinancialOrigin;
  charges: FinancialCharge[];
  payments: FinancialPayment[];
  accounts: FinancialAccount[];
  cards: CardSource;
  onOpenChange: (open: boolean) => void;
};

const moneyInput = (v: number) => v.toFixed(2).replace(".", ",");
const baseName = (o: FinancialOrigin) => o.description.replace(/\s*\(\d+\/\d+\)\s*$/, "").replace(/^Dívida — /, "");

function Facts({ rows }: { rows: [string, string, string?][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-lg border border-border bg-muted/30 p-3 text-sm sm:grid-cols-3">
      {rows.map(([label, value, tone]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className={cn("font-semibold tabular-nums text-foreground", tone)}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Choice({ checked, onSelect, label, hint, disabled }: { checked: boolean; onSelect: () => void; label: string; hint: string; disabled?: boolean }) {
  return (
    <button type="button" role="radio" aria-checked={checked} onClick={onSelect} disabled={disabled}
      className={cn("rounded-lg border p-3 text-left text-sm transition-colors disabled:opacity-60", checked ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50")}>
      <span className="font-medium text-foreground">{label}</span>
      <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>
    </button>
  );
}

/** Envio único: trava o botão, mostra o erro sem fechar e atualiza a tela no sucesso. */
function useSubmit(onOpenChange: (open: boolean) => void) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  async function submit(action: () => Promise<{ error?: string; success?: string }>) {
    if (pending) return;
    setPending(true);
    const r = await action().catch(() => ({ error: "Sem resposta do servidor. Tente de novo: a mesma operação não é registrada duas vezes.", success: undefined }));
    setPending(false);
    if (r.error) return void toast.error(r.error);
    toast.success(r.success ?? "Pronto.");
    onOpenChange(false);
    router.refresh();
  }
  return { pending, submit };
}

const CONTENT = "max-h-[92dvh] overflow-y-auto sm:max-w-lg";

/** Cancelar: só esta, esta e as próximas, todas as pendentes ou tudo — sempre com prévia. */
export function CancelSeriesDialog({ scope, origin, charges, payments, chargeId, initialMode, onOpenChange }: Omit<DebtDialogContext, "accounts" | "cards"> & { chargeId: string | null; initialMode?: CancelMode }) {
  const recurring = origin.origin_type === "recorrente";
  const income = origin.kind === "entrada";
  const modes = cancelModes(origin, !!chargeId);
  const [mode, setMode] = useState<CancelMode>(initialMode && modes.includes(initialMode) ? initialMode : modes[0]);
  const [refund, setRefund] = useState(false);
  const [refundOk, setRefundOk] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const { pending, submit } = useSubmit(onOpenChange);
  const withRefund = refund && mode === "tudo";
  const preview = cancelPreview(origin, charges, payments, mode, chargeId, withRefund);
  const target = charges.find((c) => c.id === chargeId);
  const unit = recurring ? "lançamento" : "parcela";
  const nothing = preview.affected.length === 0 && !preview.stopsRecurrence;

  const LABEL: Record<CancelMode, [string, string]> = {
    esta: [modes.length === 1 ? "Cancelar esta cobrança" : `Cancelar somente ${recurring ? "este lançamento" : "esta parcela"}`, target ? `Vencimento ${formatDate(target.due_date)}. Os demais continuam.` : ""],
    proximas: [`Cancelar ${recurring ? "este" : "esta"} e ${recurring ? "todos os próximos" : "todas as próximas"}`, recurring ? "Encerra a recorrência; atrasados anteriores continuam em aberto." : "As anteriores continuam como estão."],
    pendentes: [`Cancelar ${recurring ? "todos os lançamentos" : "todas as parcelas"} pendentes`, recurring ? "Só o que já foi gerado; a recorrência continua ativa." : "Mantém as pagas."],
    tudo: [recurring ? "Cancelar toda a recorrência" : "Cancelar todo o parcelamento", recurring ? "Cancela tudo em aberto e nunca mais gera novos." : "Ex.: empréstimo cadastrado em duplicidade."],
  };

  return (
    <Dialog open onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className={CONTENT}>
        <DialogHeader>
          <DialogTitle>Cancelar {baseName(origin)}</DialogTitle>
          <DialogDescription>Pagamentos já feitos são preservados. O cancelamento fica no histórico e pode ser desfeito.</DialogDescription>
        </DialogHeader>
        {modes.length > 1 && (
          <div className="grid grid-cols-1 gap-2" role="radiogroup" aria-label="O que cancelar">
            {modes.map((m) => <Choice key={m} checked={mode === m} onSelect={() => setMode(m)} label={LABEL[m][0]} hint={LABEL[m][1]} disabled={pending} />)}
          </div>
        )}
        <Facts rows={[
          ["Lançamentos afetados", String(preview.affected.length)],
          ["Valor a cancelar", formatCurrency(preview.total), "text-destructive"],
          [income ? "Recebidas" : "Pagas", `${preview.paidCount} · ${formatCurrency(preview.paidTotal)}`],
          ["Pendentes hoje", String(preview.pendingCount)],
          ...(recurring ? ([["Novos lançamentos", preview.stopsRecurrence || !origin.is_active ? "Não serão gerados" : "Continuam"]] as [string, string][]) : []),
        ]} />
        {preview.affected.length > 0 && (
          <ul className="max-h-40 divide-y divide-border overflow-y-auto rounded-lg border border-border text-xs">
            {preview.affected.map((i) => (
              <li key={i.id} className="flex justify-between gap-2 px-3 py-1.5 tabular-nums">
                <span>{recurring ? "Vence" : `${unit === "parcela" ? "Parcela" : ""} ${i.number} ·`} {formatDate(i.dueDate)}{!withRefund && i.paid > 0 ? ` · já pago ${formatCurrency(i.paid)} (mantido)` : ""}</span>
                <span className="font-medium">{formatCurrency(i.remaining)}</span>
              </li>
            ))}
          </ul>
        )}
        {mode === "tudo" && preview.paymentsCount > 0 && (
          <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
            <label className="flex items-start gap-2">
              <Checkbox checked={refund} onCheckedChange={(v) => { setRefund(v === true); setRefundOk(false); }} disabled={pending} className="mt-0.5" />
              <span><strong>Os pagamentos foram registrados por engano:</strong> estornar também {preview.paymentsCount} pagamento(s), {formatCurrency(preview.paidTotal)}, de volta às contas de origem.</span>
            </label>
            {refund && (
              <label className="flex items-start gap-2 font-medium">
                <Checkbox checked={refundOk} onCheckedChange={(v) => setRefundOk(v === true)} disabled={pending} className="mt-0.5" />
                <span>Confirmo que esse dinheiro não saiu das contas e quero estornar.</span>
              </label>
            )}
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Voltar</Button>
          <Button variant="destructive" disabled={pending || nothing || (withRefund && !refundOk)}
            onClick={() => submit(() => cancelSeriesAction(scope, { originId: origin.id, chargeId, mode, refundPayments: withRefund, expectedTotal: preview.total, requestId }))}>
            {pending ? "Cancelando…" : preview.affected.length > 0 ? `Confirmar cancelamento (${preview.affected.length})` : "Encerrar recorrência"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Quitar dívida pelo saldo, com desconto negociado ou com acréscimo cobrado. */
export function SettleDebtDialog({ scope, origin, charges, payments, accounts, cards, onOpenChange }: DebtDialogContext) {
  const open = openInstallments(debtInstallments(origin.id, charges, payments));
  const balance = cents(open.reduce((s, i) => s + i.remaining, 0));
  const [amount, setAmount] = useState(moneyInput(balance));
  const source = usePaymentSource({ scope, kind: "saida", accounts, cards });
  const { pending, submit } = useSubmit(onOpenChange);
  const value = parseMoneyInput(amount);
  const valid = Number.isFinite(value) && value > 0;
  const { discount, addition } = settlementDifference(balance, valid ? value : balance);
  return (
    <Dialog open onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className={CONTENT}>
        <DialogHeader>
          <DialogTitle>Quitar dívida — {baseName(origin)}</DialogTitle>
          <DialogDescription>Registra um único pagamento e encerra {open.length} parcela(s) em aberto. O que já foi pago não muda.</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return void toast.error("Informe o valor pago na quitação.");
          if (source.error) return void toast.error(source.error);
          void submit(() => settleDebtAction(scope, { ...source.details, originId: origin.id, amount: value, expectedBalance: balance }));
        }}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="settle-amount">Valor efetivamente pago</Label>
            <Input id="settle-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={pending} />
          </div>
          <Facts rows={[
            ["Saldo devedor", formatCurrency(balance)],
            ["Pagamento", valid ? formatCurrency(value) : "—"],
            ...(discount > 0 ? ([["Desconto na quitação", formatCurrency(discount), "text-success"]] as [string, string, string][]) : []),
            ...(addition > 0 ? ([["Acréscimo (juros/multa)", formatCurrency(addition), "text-destructive"]] as [string, string, string][]) : []),
            ["Novo saldo", formatCurrency(0)],
          ]} />
          <PaymentSourceFields state={source.state} disabled={pending} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancelar</Button>
            <Button type="submit" disabled={pending || !valid || balance <= 0}>{pending ? "Quitando…" : "Confirmar quitação"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Amortizar: valor livre + como fica o restante, com prévia antes de confirmar. */
export function AmortizeDebtDialog({ scope, origin, charges, payments, accounts, cards, onOpenChange }: DebtDialogContext) {
  const items = debtInstallments(origin.id, charges, payments);
  const open = openInstallments(items);
  const balance = cents(open.reduce((s, i) => s + i.remaining, 0));
  const single = origin.origin_type !== "parcelado";
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState<AmortizeMode>("valor");
  const [manual, setManual] = useState<{ amount: string; dueDate: string }[]>([]);
  const [allowDifference, setAllowDifference] = useState(false);
  const source = usePaymentSource({ scope, kind: "saida", accounts, cards });
  const { pending, submit } = useSubmit(onOpenChange);
  const value = parseMoneyInput(amount);
  const valid = Number.isFinite(value) && value > 0;
  const settles = valid && cents(value) >= balance;
  const firstFree = open.find((i) => i.paid === 0)?.dueDate ?? open[0]?.dueDate;
  const plan = valid && !settles && !single ? planAmortization(items, cents(value), mode, manual.map((r) => ({ amount: cents(parseMoneyInput(r.amount) || 0), dueDate: r.dueDate }))) : null;
  const over = valid && cents(value) > balance;
  const needsOk = !!plan && !plan.error && plan.difference !== 0;
  const partialOpen = open.filter((i) => i.paid > 0);

  function resuggest(count: number, newBalance = valid ? cents(balance - value) : 0) {
    if (newBalance <= 0 || !firstFree) return setManual([]);
    setManual(suggestManualRows(newBalance, count, firstFree).map((r) => ({ amount: moneyInput(r.amount), dueDate: r.dueDate })));
  }
  const freeCount = Math.max(1, open.length - partialOpen.length);

  const canSubmit = valid && !over && (settles || single || (!!plan && !plan.error && (!needsOk || allowDifference)));
  function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    if (source.error) return void toast.error(source.error);
    void submit(() =>
      settles
        ? settleDebtAction(scope, { ...source.details, originId: origin.id, amount: balance, expectedBalance: balance })
        : single
          ? payInstallmentsAction(scope, { ...source.details, originId: origin.id, chargeIds: open.map((i) => i.id), amount: value, settle: false, expectedTotal: balance })
          : amortizeDebtAction(scope, { ...source.details, originId: origin.id, amount: value, expectedBalance: balance, mode, rows: plan!.rows, allowDifference })
    );
  }

  return (
    <Dialog open onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className={CONTENT}>
        <DialogHeader>
          <DialogTitle>Amortizar dívida — {baseName(origin)}</DialogTitle>
          <DialogDescription>Pagamento antecipado de parte do saldo de {formatCurrency(balance)}. Parcelas já pagas não mudam.</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={confirm}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="amort-amount">Quanto você pagou?</Label>
            <Input id="amort-amount" inputMode="decimal" value={amount} placeholder="0,00" autoFocus disabled={pending}
              onChange={(e) => {
                setAmount(e.target.value);
                const v = parseMoneyInput(e.target.value);
                if (mode === "manual" && Number.isFinite(v) && v > 0) resuggest(manual.length || freeCount, cents(balance - v));
              }} />
            {over && <p className="text-xs text-destructive">O valor passa do saldo devedor. Se houve juros ou multa, use “Quitar dívida”.</p>}
            {settles && !over && <p className="text-xs text-success">O valor cobre todo o saldo: ao confirmar, a dívida será quitada.</p>}
          </div>
          {!settles && !single && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Como fica o restante">
              <Choice checked={mode === "valor"} onSelect={() => setMode("valor")} label="Reduzir o valor" hint="Mesmas datas, parcelas menores." disabled={pending} />
              <Choice checked={mode === "quantidade"} onSelect={() => setMode("quantidade")} label="Reduzir a quantidade" hint="Mesmo valor, termina antes." disabled={pending} />
              <Choice checked={mode === "manual"} onSelect={() => { setMode("manual"); resuggest(freeCount); }} label="Ajustar manualmente" hint="Você define valores e datas." disabled={pending} />
            </div>
          )}
          {!settles && !single && mode === "manual" && valid && (
            <div className="flex flex-col gap-2 rounded-lg border border-primary/40 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">Parcelas restantes</p>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">Quantidade
                  <Input type="number" min={1} max={120} inputMode="numeric" className="h-8 w-20" aria-label="Quantidade de parcelas" value={manual.length || ""} onChange={(e) => resuggest(parseInt(e.target.value, 10) || 1)} disabled={pending} />
                </label>
              </div>
              <ul className="flex max-h-56 flex-col gap-2 overflow-y-auto pr-1">
                {manual.map((r, i) => (
                  <li key={i} className="grid grid-cols-[1fr_1.3fr_auto] items-center gap-2">
                    <Input inputMode="decimal" aria-label={`Valor da parcela ${i + 1}`} value={r.amount} onChange={(e) => setManual((m) => m.map((x, k) => (k === i ? { ...x, amount: e.target.value } : x)))} disabled={pending} />
                    <Input type="date" aria-label={`Vencimento da parcela ${i + 1}`} value={r.dueDate} onChange={(e) => setManual((m) => m.map((x, k) => (k === i ? { ...x, dueDate: e.target.value } : x)))} disabled={pending} />
                    <Button type="button" size="icon" variant="ghost" aria-label={`Remover parcela ${i + 1}`} onClick={() => setManual((m) => m.filter((_, k) => k !== i))} disabled={pending || manual.length === 1}><Trash2 className="h-4 w-4" /></Button>
                  </li>
                ))}
              </ul>
              <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => setManual((m) => [...m, { amount: "", dueDate: "" }])} disabled={pending}><Plus className="h-4 w-4" /> Parcela</Button>
            </div>
          )}
          {valid && !over && (
            <>
              <Facts rows={[
                ["Saldo anterior", formatCurrency(balance)],
                ["Pagamento", formatCurrency(value)],
                ["Novo saldo", formatCurrency(settles ? 0 : plan && !plan.error ? plan.total : cents(balance - value))],
                ...(plan && !plan.error ? ([
                  ["Parcelas restantes", String(plan.rows.length)],
                  ["Próximo vencimento", formatDate(plan.rows[0].dueDate)],
                  ["Último vencimento", formatDate(plan.rows[plan.rows.length - 1].dueDate)],
                ] as [string, string][]) : []),
              ]} />
              {plan?.error && <p className="rounded-md bg-destructive/10 p-2 text-xs text-destructive">{plan.error}</p>}
              {plan && !plan.error && (
                <ol className="max-h-40 divide-y divide-border overflow-y-auto rounded-lg border border-border text-xs" aria-label="Novas parcelas">
                  {plan.rows.map((r, i) => {
                    const old = items.find((x) => x.id === r.id);
                    return (
                      <li key={r.dueDate} className="flex justify-between gap-2 px-3 py-1.5 tabular-nums">
                        <span>{i + 1}ª · {formatDate(r.dueDate)}</span>
                        <span>{old && old.amount !== r.amount && <span className="mr-1 text-muted-foreground line-through">{formatCurrency(old.amount)}</span>}<span className="font-medium">{formatCurrency(r.amount)}</span></span>
                      </li>
                    );
                  })}
                </ol>
              )}
              {partialOpen.length > 0 && !settles && !single && <p className="text-xs text-muted-foreground">{partialOpen.length} parcela(s) com pagamento parcial ficam com o valor já pago; o restante delas entra no novo saldo.</p>}
              {needsOk && (
                <label className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
                  <Checkbox checked={allowDifference} onCheckedChange={(v) => setAllowDifference(v === true)} disabled={pending} className="mt-0.5" />
                  <span>A soma das parcelas difere do novo saldo em {formatCurrency(Math.abs(plan!.difference))}. Confirmo que é {plan!.difference > 0 ? "juros/acréscimo cobrado" : "desconto concedido"} pelo credor.</span>
                </label>
              )}
              {!settles && !single && mode !== "manual" && <p className="text-xs text-muted-foreground">Nenhum juro é recalculado. Se o credor informou outros valores, use “Ajustar manualmente”.</p>}
            </>
          )}
          <PaymentSourceFields state={source.state} disabled={pending} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancelar</Button>
            <Button type="submit" disabled={pending || !canSubmit}>{pending ? "Registrando…" : settles ? "Quitar dívida" : "Confirmar amortização"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Pagar uma parcela (valor livre) ou todas as pendentes, cada uma com o próprio pagamento. */
export function PayInstallmentsDialog({ scope, origin, charges, payments, accounts, cards, chargeIds, preferCard, onOpenChange }: DebtDialogContext & { chargeIds: string[]; preferCard?: boolean }) {
  const targets = openInstallments(debtInstallments(origin.id, charges, payments)).filter((i) => chargeIds.includes(i.id));
  const total = cents(targets.reduce((s, i) => s + i.remaining, 0));
  const one = targets.length === 1;
  const [amount, setAmount] = useState(moneyInput(total));
  const [settle, setSettle] = useState(false);
  const source = usePaymentSource({ scope, kind: origin.kind, accounts, cards, preferCard });
  const { pending, submit } = useSubmit(onOpenChange);
  const value = one ? parseMoneyInput(amount) : total;
  const valid = Number.isFinite(value) && value > 0;
  const diff = valid ? cents(value - total) : 0;
  const ownCard = source.details.source.type === "card";
  const blocked = !settle && (diff > 0 || (diff < 0 && ownCard));
  return (
    <Dialog open onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className={CONTENT}>
        <DialogHeader>
          <DialogTitle>{one ? "Pagar parcela" : "Pagar todas as pendentes"} — {baseName(origin)}</DialogTitle>
          <DialogDescription>
            {one ? `Vencimento ${formatDate(targets[0].dueDate)} · em aberto ${formatCurrency(total)}` : `${targets.length} parcelas, cada uma pelo seu valor · total ${formatCurrency(total)}. Para pagar tudo com desconto, use “Quitar dívida”.`}
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return void toast.error("Informe um valor válido.");
          if (source.error) return void toast.error(source.error);
          void submit(() => payInstallmentsAction(scope, { ...source.details, originId: origin.id, chargeIds: targets.map((i) => i.id), amount: one ? value : null, settle: one && settle && diff !== 0, expectedTotal: total }));
        }}>
          {one ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pay-inst-amount">Valor pago</Label>
              <Input id="pay-inst-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={pending} />
              {diff !== 0 && (
                <label className="flex items-start gap-2 text-xs">
                  <Checkbox checked={settle} onCheckedChange={(v) => setSettle(v === true)} disabled={pending} className="mt-0.5" />
                  <span>Quitar a parcela mesmo assim: {formatCurrency(Math.abs(diff))} vira {diff < 0 ? "desconto" : "acréscimo"}.{!settle && diff < 0 && !ownCard ? ` Desmarcado, é pagamento parcial e restam ${formatCurrency(-diff)}.` : ""}</span>
                </label>
              )}
              {blocked && <p className="text-xs text-warning">{diff > 0 ? "O valor passa do que está em aberto." : "No cartão a parcela é paga por inteiro."} Marque a opção acima ou ajuste o valor.</p>}
            </div>
          ) : (
            <ul className="max-h-40 divide-y divide-border overflow-y-auto rounded-lg border border-border text-xs">
              {targets.map((i) => <li key={i.id} className="flex justify-between px-3 py-1.5 tabular-nums"><span>Parcela {i.number} · {formatDate(i.dueDate)}</span><span className="font-medium">{formatCurrency(i.remaining)}</span></li>)}
            </ul>
          )}
          <PaymentSourceFields state={source.state} disabled={pending} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancelar</Button>
            <Button type="submit" disabled={pending || !valid || blocked || targets.length === 0}>{pending ? "Registrando…" : `Confirmar ${formatCurrency(valid ? value : 0)}`}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
