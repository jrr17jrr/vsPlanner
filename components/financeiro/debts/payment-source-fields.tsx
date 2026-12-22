"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PersonalCategoryPicker } from "@/components/visionario/financeiro/personal-category-picker";
import { usePersonalAccounts } from "@/components/visionario/financeiro/use-personal-accounts";
import { cardLabel, invoiceMonthForPurchase, type CardInvoice, type CreditCard } from "@/lib/finance/credit-card";
import { COMPANY_NAME, PERSONAL_PAYER_NAME } from "@/lib/finance/personal-link";
import { PAYMENT_METHOD_LABEL } from "@/lib/finance-labels";
import { formatCurrency, formatDate, todayKeySaoPaulo } from "@/lib/format";
import type { PaymentDetails } from "@/lib/supabase/debt-management-actions";
import type { FinancialAccount, FinancialKind, FinancialPaymentMethod } from "@/types/database.types";
import type { FinancialScope } from "@/lib/space-slugs";

/** Cartões (com faturas conhecidas) deste financeiro. */
export type CardSource = { cards: CreditCard[]; invoices: CardInvoice[] };
export const NO_CARDS: CardSource = { cards: [], invoices: [] };

/**
 * Quem pagou, de onde saiu (conta, cartão ou sem movimentar conta), forma,
 * data e observação — o mesmo bloco para pagar parcela, quitar e amortizar.
 */
export function usePaymentSource({ scope, kind, accounts, cards, preferCard = false }: { scope: FinancialScope; kind: FinancialKind; accounts: FinancialAccount[]; cards: CardSource; preferCard?: boolean }) {
  const activeAccounts = accounts.filter((a) => a.is_active);
  const ownCards = kind === "saida" ? cards.cards.filter((c) => c.status === "ativo") : [];
  const company = scope !== "pessoal" && kind === "saida";
  const [payer, setPayer] = useState<"empresa" | "junior">(preferCard && company ? "junior" : "empresa");
  const [picked, setPicked] = useState<Record<string, string>>({
    empresa: preferCard && ownCards[0] ? `card:${ownCards[0].id}` : activeAccounts[0] ? `account:${activeAccounts[0].id}` : "none:",
  });
  const [method, setMethod] = useState<FinancialPaymentMethod>("pix");
  const [date, setDate] = useState(todayKeySaoPaulo());
  const [notes, setNotes] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [month, setMonth] = useState("");
  const [requestId] = useState(() => crypto.randomUUID());
  const junior = company && payer === "junior";
  const personal = usePersonalAccounts(scope, junior);

  const options = junior ? { accounts: personal.accounts.map((a) => ({ id: a.id, name: `${a.name} · saldo ${formatCurrency(a.balance)}` })), cards: personal.cards } : { accounts: activeAccounts.map((a) => ({ id: a.id, name: a.name })), cards: ownCards };
  const juniorDefault = preferCard && personal.cards[0] ? `card:${personal.cards[0].id}` : "";
  const value = picked[payer] ?? (junior ? juniorDefault : "");
  const [type, id] = value.split(":");
  const card = type === "card" ? options.cards.find((c) => c.id === id) : undefined;
  const invoices = (junior ? personal.invoices : cards.invoices).filter((i) => i.card_id === card?.id);
  const autoMonth = card && date ? invoiceMonthForPurchase(card, date, invoices).slice(0, 7) : "";
  const invoiceMonth = month || autoMonth;

  const error = !date ? "Informe a data do pagamento." : junior && personal.loading ? "Aguarde carregar as contas pessoais." : !type ? "Escolha de onde saiu o dinheiro." : null;
  const details: PaymentDetails = {
    date,
    method: card ? "credito" : method,
    notes: notes || undefined,
    requestId,
    source: {
      type: type === "none" ? "none" : ((junior ? `personal_${type}` : type) as PaymentDetails["source"]["type"]),
      id: id || undefined,
      ...(company ? { payer } : {}),
      ...(junior && type !== "none" && categoryId ? { categoryId } : {}),
      ...(card ? { firstMonth: `${invoiceMonth}-01` } : {}),
    },
  };

  return { details, error, isCard: !!card, state: { scope, kind, company, payer, setPayer, junior, personal, options, value, setValue: (v: string) => setPicked((p) => ({ ...p, [payer]: v })), method, setMethod, date, setDate, notes, setNotes, categoryId, setCategoryId, invoiceMonth, setMonth, card, accounts: activeAccounts } };
}

export function PaymentSourceFields({ state: s, disabled }: { state: ReturnType<typeof usePaymentSource>["state"]; disabled?: boolean }) {
  const account = s.junior ? s.personal.accounts.find((a) => `account:${a.id}` === s.value) : s.accounts.find((a) => `account:${a.id}` === s.value);
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {s.company && (
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label>Responsável pelo pagamento</Label>
          <Select value={s.payer} onValueChange={(v) => s.setPayer(v as "empresa" | "junior")} disabled={disabled}>
            <SelectTrigger aria-label="Responsável pelo pagamento"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="empresa">{COMPANY_NAME[s.scope]} (caixa da empresa)</SelectItem>
              <SelectItem value="junior">{PERSONAL_PAYER_NAME}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2">
        <Label>{s.kind === "entrada" ? "Conta que recebeu" : "Conta ou cartão que pagou"}</Label>
        {s.junior && s.personal.loading ? (
          <p className="text-xs text-muted-foreground">Carregando contas do Financeiro Pessoal…</p>
        ) : (
          <Select value={s.value} onValueChange={s.setValue} disabled={disabled}>
            <SelectTrigger aria-label="Conta ou cartão"><SelectValue placeholder="Escolha de onde saiu o dinheiro" /></SelectTrigger>
            <SelectContent>
              {s.options.accounts.length > 0 && (
                <SelectGroup>
                  <SelectLabel>{s.junior ? "Contas pessoais" : "Contas"}</SelectLabel>
                  {s.options.accounts.map((a) => <SelectItem key={a.id} value={`account:${a.id}`}>{a.name}</SelectItem>)}
                </SelectGroup>
              )}
              {s.options.cards.length > 0 && (
                <SelectGroup>
                  <SelectLabel>{s.junior ? "Cartões pessoais" : "Cartões de crédito"}</SelectLabel>
                  {s.options.cards.map((c) => <SelectItem key={c.id} value={`card:${c.id}`}>{cardLabel(c)}</SelectItem>)}
                </SelectGroup>
              )}
              <SelectItem value="none:">Sem movimentar conta (só registrar)</SelectItem>
            </SelectContent>
          </Select>
        )}
        {s.junior && s.personal.loaded && !s.personal.allowed && (
          <p className="text-xs text-warning">Só o próprio {PERSONAL_PAYER_NAME} pode usar as contas pessoais — escolha “Sem movimentar conta”.</p>
        )}
        {s.junior && s.personal.error && <p className="text-xs text-warning">{s.personal.error}</p>}
        {account && s.date && s.date < account.initial_balance_date && (
          <p className="text-xs text-warning">A data é anterior ao saldo inicial desta conta ({formatDate(account.initial_balance_date)}): o saldo dela não muda.</p>
        )}
        {s.card && <p className="text-xs text-muted-foreground">Entra uma única vez na fatura escolhida. Nenhuma conta é descontada agora — só quando a fatura for paga.</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor="src-date">Data do pagamento</Label>
        <Input id="src-date" type="date" value={s.date} onChange={(e) => s.setDate(e.target.value)} disabled={disabled} />
      </div>
      {s.card ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="src-month">Fatura</Label>
          <Input id="src-month" type="month" value={s.invoiceMonth} onChange={(e) => s.setMonth(e.target.value)} disabled={disabled} />
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label>Forma de pagamento</Label>
          <Select value={s.method} onValueChange={(v) => s.setMethod(v as FinancialPaymentMethod)} disabled={disabled}>
            <SelectTrigger aria-label="Forma de pagamento"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(PAYMENT_METHOD_LABEL) as FinancialPaymentMethod[]).map((m) => <SelectItem key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      )}
      {s.junior && s.personal.allowed && s.value && s.value !== "none:" && (
        <div className="sm:col-span-2">
          <PersonalCategoryPicker categories={s.personal.categories} value={s.categoryId} onChange={s.setCategoryId} onCreated={s.personal.addCategory} defaultName={s.personal.defaultCategory} disabled={disabled} />
        </div>
      )}
      <div className="flex flex-col gap-1.5 sm:col-span-2">
        <Label htmlFor="src-notes">Observações</Label>
        <Input id="src-notes" value={s.notes} onChange={(e) => s.setNotes(e.target.value)} disabled={disabled} placeholder="Opcional" maxLength={300} />
      </div>
    </div>
  );
}
