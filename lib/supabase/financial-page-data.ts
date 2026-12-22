import "server-only";

import { requireScopedModulePermission } from "@/lib/supabase/dal";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { hasModulePermission } from "@/lib/supabase/repositories/permissions.repository";
import {
  listFinancialAccounts,
  listFinancialCategories,
  listFinancialReferenceTypes,
  listFinancialOrigins,
  listFinancialCharges,
  listFinancialPayments,
  listFinancialPersonalLinks,
  listFinancialPaymentReversals,
  listFinancialDebtEvents,
} from "@/lib/supabase/repositories/financial.repository";
import { listClients, listAllClientServices, listServices } from "@/lib/supabase/repositories/clients.repository";
import { ensureFinancialDefaults, ensureRecurringChargesForSpace } from "@/lib/supabase/finance-core";
import { listCardsData, materializeSubscriptions } from "@/lib/supabase/repositories/credit-cards.repository";
import { listMySpaces } from "@/lib/supabase/repositories/spaces.repository";
import { EMPTY_CARDS_DATA } from "@/lib/finance/credit-card";
import type { FinancialScope } from "@/lib/space-slugs";
import type { Space } from "@/types/database.types";

/**
 * Antes de LER o financeiro de um space: materializa as competências
 * recorrentes que já entraram no horizonte. Só grava quem pode criar no
 * financeiro (a RLS também barraria) — quem só visualiza vê o que já
 * existe. Usado pelo Financeiro, pela Visão Geral e pela ficha do cliente,
 * pra todos enxergarem as mesmas cobranças.
 */
export async function prepareFinancialSpace(space: Space, profileId: string): Promise<void> {
  const canCreate = await hasModulePermission(space.id, "financeiro", "create");
  if (!canCreate) return;
  const supabase = await createSupabaseServerClient();
  await ensureRecurringChargesForSpace(supabase, space.id, profileId);
}

/**
 * Carregamento único do Financeiro, reaproveitado pelas 3 páginas
 * (Visionário Dev, Pessoal, TikTok) — mesma arquitetura, só muda o
 * `space` resolvido por `scope`. `clients`/`clientServices`/`services` só
 * existem de verdade no Visionário Dev; nos outros dois espaços voltam
 * vazios naturalmente (filtro por `space_id` + RLS).
 */
export async function loadFinanceiroPageData(scope: FinancialScope) {
  const { profile, space } = await requireScopedModulePermission(scope, "financeiro", "view");

  const [canCreate, canEdit, canDelete] = await Promise.all([
    hasModulePermission(space.id, "financeiro", "create"),
    hasModulePermission(space.id, "financeiro", "edit"),
    hasModulePermission(space.id, "financeiro", "delete"),
  ]);

  if (canCreate) {
    const supabase = await createSupabaseServerClient();
    await ensureFinancialDefaults(supabase, space.id, profile.id);
    await ensureRecurringChargesForSpace(supabase, space.id, profile.id);
    // Cartões (só no Pessoal): cobranças de assinatura que já venceram, uma vez cada.
    if (scope === "pessoal") await materializeSubscriptions(space.id).catch(() => undefined);
  }

  const [cards, charges, payments, accounts, categories, referenceTypes, origins, clients, clientServices, services, personalLinks, reversals, debtEvents, companies] =
    await Promise.all([
      scope === "pessoal" ? listCardsData(space.id) : Promise.resolve(EMPTY_CARDS_DATA),
      listFinancialCharges(space.id),
      listFinancialPayments(space.id),
      listFinancialAccounts(space.id),
      listFinancialCategories(space.id),
      listFinancialReferenceTypes(space.id),
      listFinancialOrigins(space.id),
      listClients(space.id),
      listAllClientServices(space.id),
      listServices(space.id),
      listFinancialPersonalLinks(space.id),
      listFinancialPaymentReversals(space.id),
      listFinancialDebtEvents(space.id),
      // Empresas que podem ser vinculadas a uma categoria do Pessoal.
      scope === "pessoal" ? listMySpaces().then((all) => all.filter((s) => s.type !== "personal").map((s) => ({ id: s.id, name: s.name }))) : Promise.resolve([]),
    ]);

  return {
    charges,
    payments,
    accounts,
    categories,
    referenceTypes,
    origins,
    clients,
    clientServices,
    services,
    personalLinks,
    reversals,
    debtEvents,
    companies,
    cards,
    permissions: { canCreate, canEdit, canDelete },
  };
}
