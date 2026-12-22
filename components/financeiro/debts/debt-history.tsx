"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AsyncConfirmDialog } from "@/components/shared/async-confirm-dialog";
import { reverseDebtEventAction } from "@/lib/supabase/debt-management-actions";
import { canReverseEvent } from "@/lib/finance/debt-management";
import { PAYMENT_METHOD_LABEL } from "@/lib/finance-labels";
import { formatCurrency, formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { FinancialDebtEvent } from "@/types/database.types";
import type { FinancialScope } from "@/lib/space-slugs";

const TITLE: Record<FinancialDebtEvent["event_type"], string> = { quitacao: "Quitação", amortizacao: "Amortização", pagamento: "Pagamento", cancelamento: "Cancelamento" };
const MODE: Record<string, string> = {
  valor: "reduziu o valor das parcelas", quantidade: "reduziu a quantidade", manual: "ajuste manual",
  esta: "uma parcela", proximas: "esta e as próximas", pendentes: "todas as pendentes", tudo: "série inteira",
};

/** Quitações, amortizações e cancelamentos de uma dívida, com estorno da operação inteira. */
export function DebtEventsList({ scope, events, canEdit }: { scope: FinancialScope; events: FinancialDebtEvent[]; canEdit: boolean }) {
  const router = useRouter();
  const [reversing, setReversing] = useState<FinancialDebtEvent | null>(null);
  return (
    <>
      <ul className="divide-y divide-border rounded-lg border border-border text-sm">
        {events.map((e) => {
          const money = e.event_type === "cancelamento" ? e.cancelled_amount : e.paid_amount;
          return (
            <li key={e.id} className={cn("flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3", e.reversed_at && "opacity-60")}>
              <div className="min-w-0">
                <p className="font-medium text-foreground">
                  {TITLE[e.event_type]} · <span className="tabular-nums">{formatCurrency(money)}</span>
                  {e.reversed_at && <span className="ml-2 rounded bg-warning/15 px-1.5 py-0.5 text-[11px] text-warning">{e.event_type === "cancelamento" ? "Desfeito" : "Estornada"}</span>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatDate(e.payment_date ?? e.created_at.slice(0, 10))}
                  {e.mode && ` · ${MODE[e.mode] ?? e.mode}`}
                  {e.source_label && ` · ${e.source_label}`}
                  {e.payment_method && !e.card_purchase_id && ` · ${PAYMENT_METHOD_LABEL[e.payment_method] ?? e.payment_method}`}
                  {e.discount_amount > 0 && ` · desconto ${formatCurrency(e.discount_amount)}`}
                  {e.addition_amount > 0 && ` · acréscimo ${formatCurrency(e.addition_amount)}`}
                  {` · saldo ${formatCurrency(e.balance_before)} → ${formatCurrency(e.balance_after)}`}
                </p>
                {e.notes && <p className="break-words text-xs text-muted-foreground">{e.notes}</p>}
              </div>
              {canEdit && canReverseEvent(e) && (
                <Button size="sm" variant="outline" className="self-end sm:self-auto" onClick={() => setReversing(e)}><Undo2 className="h-3.5 w-3.5" /> {e.event_type === "cancelamento" ? "Desfazer" : "Estornar"}</Button>
              )}
            </li>
          );
        })}
      </ul>
      {reversing && (
        <AsyncConfirmDialog
          open
          onOpenChange={(o) => !o && setReversing(null)}
          title={reversing.event_type === "cancelamento" ? "Desfazer este cancelamento?" : `Estornar esta ${TITLE[reversing.event_type].toLowerCase()}?`}
          description={
            reversing.event_type === "cancelamento"
              ? `${reversing.affected_count} lançamento(s), ${formatCurrency(reversing.cancelled_amount)}, voltam a ficar em aberto.`
              : `${formatCurrency(reversing.paid_amount)} ${reversing.card_purchase_id ? "saem da fatura do cartão" : `voltam para ${reversing.source_label ?? "a origem"}`} e as parcelas ficam como estavam antes. Use só se o pagamento foi registrado errado.`
          }
          confirmLabel={reversing.event_type === "cancelamento" ? "Desfazer cancelamento" : "Estornar"}
          onConfirm={async () => {
            const r = await reverseDebtEventAction(scope, reversing.origin_id, reversing.id);
            if (!r.error) router.refresh();
            return r;
          }}
        />
      )}
    </>
  );
}
