"use client";

import { useCallback, useEffect, useState } from "react";
import { listMyPersonalAccountsAction, type PersonalCategoryOption } from "@/lib/supabase/financial-personal-link-actions";
import type { CardInvoice, CreditCard } from "@/lib/finance/credit-card";
import type { FinancialScope } from "@/lib/space-slugs";
import type { PersonalAccountOption } from "@/types/database.types";

type State = { loaded: boolean; allowed: boolean; accounts: PersonalAccountOption[]; categories: PersonalCategoryOption[]; error?: string; companyName?: string; defaultCategory?: string; cards: CreditCard[]; invoices: CardInvoice[] };
const EMPTY: State = { loaded: false, allowed: false, accounts: [], categories: [], cards: [], invoices: [] };

/**
 * Contas (com saldo) e categorias de despesa do Financeiro Pessoal de quem
 * está logado, carregadas só quando necessário (`enabled`) — ex.: "Quem
 * pagou: Ricardo Júnior".
 */
export function usePersonalAccounts(scope: FinancialScope, enabled: boolean) {
  const [state, setState] = useState<State>(EMPTY);

  useEffect(() => {
    if (!enabled || state.loaded || scope === "pessoal") return;
    let cancelled = false;
    listMyPersonalAccountsAction(scope)
      .then((r) => !cancelled && setState({ ...r, loaded: true, categories: r.categories ?? [], cards: r.cards ?? [], invoices: r.invoices ?? [] }))
      .catch(() => !cancelled && setState({ ...EMPTY, loaded: true, error: "Não foi possível carregar as contas pessoais." }));
    return () => {
      cancelled = true;
    };
  }, [enabled, scope, state.loaded]);

  /** Categoria recém-criada entra na lista sem recarregar. */
  const addCategory = useCallback((c: PersonalCategoryOption) => {
    setState((s) => (s.categories.some((x) => x.id === c.id) ? s : { ...s, categories: [...s.categories, c].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")) }));
  }, []);

  return { ...state, addCategory, loading: enabled && !state.loaded && scope !== "pessoal" };
}
