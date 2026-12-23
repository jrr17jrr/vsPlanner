"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { arrangeGroups, defaultOpenMonths, groupByMonth, type ChargeFilter, type MonthGroup } from "@/lib/finance/charge-periods";
import type { ReceivablePayable } from "@/lib/financial-calc";
import { formatCurrency } from "@/lib/format";
import { monthKeyName } from "@/lib/periods";
import { cn } from "@/lib/utils";
import type { FinancialKind } from "@/types/database.types";

const PAGE = 25;
const SECTION_TITLE = { futuros: "Meses seguintes", anteriores: "Meses anteriores" } as const;

/**
 * Cobranças agrupadas por mês e ano de vencimento. Grupo recolhido não
 * renderiza linhas e grupo grande mostra 25 por vez — lista longa não pesa.
 * O que foi aberto/fechado vale por filtro + mês consultado.
 */
export function ChargeMonthGroups({
  kind,
  filter,
  selectedMonth,
  currentMonth,
  rows,
  renderRow,
}: {
  kind: FinancialKind;
  filter: ChargeFilter;
  selectedMonth: string;
  currentMonth: string;
  rows: ReceivablePayable[];
  renderRow: (row: ReceivablePayable) => React.ReactNode;
}) {
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [limits, setLimits] = useState<Record<string, number>>({});
  const sections = arrangeGroups(groupByMonth(rows), filter, selectedMonth);
  const openByDefault = defaultOpenMonths(sections, filter, selectedMonth);
  const months = sections.flatMap((s) => s.groups.map((g) => g.monthKey));
  const key = (month: string) => `${filter}|${selectedMonth}|${month}`;
  const isOpen = (month: string) => toggled[key(month)] ?? openByDefault.has(month);
  const allOpen = months.every(isOpen);

  return (
    <div className="flex flex-col gap-3">
      {months.length > 1 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 w-fit self-end px-2 text-xs"
          onClick={() => setToggled((t) => ({ ...t, ...Object.fromEntries(months.map((m) => [key(m), !allOpen])) }))}
        >
          {allOpen ? "Recolher todos" : "Expandir todos"}
        </Button>
      )}
      {sections.map((section) => (
        <div key={section.key} className="flex flex-col gap-2">
          {(section.key === "futuros" || section.key === "anteriores") && (
            <p className="pt-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{SECTION_TITLE[section.key]}</p>
          )}
          {section.groups.map((group) => {
            const open = isOpen(group.monthKey);
            const limit = limits[key(group.monthKey)] ?? PAGE;
            return (
              <section key={group.monthKey} aria-label={monthKeyName(group.monthKey)} data-testid="month-group" data-month={group.monthKey}>
                <GroupHeader
                  kind={kind}
                  group={group}
                  open={open}
                  selected={group.monthKey === selectedMonth}
                  current={group.monthKey === currentMonth}
                  onToggle={() => setToggled((t) => ({ ...t, [key(group.monthKey)]: !open }))}
                />
                {open && (
                  <div id={`grupo-${kind}-${group.monthKey}`} className="mt-2 flex flex-col gap-2 sm:pl-3">
                    <ul className="flex flex-col gap-2">{group.rows.slice(0, limit).map(renderRow)}</ul>
                    {group.rows.length > limit && (
                      <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setLimits((l) => ({ ...l, [key(group.monthKey)]: limit + PAGE }))}>
                        Mostrar mais ({group.rows.length - limit})
                      </Button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function GroupHeader({ kind, group, open, selected, current, onToggle }: { kind: FinancialKind; group: MonthGroup; open: boolean; selected: boolean; current: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={open ? `grupo-${kind}-${group.monthKey}` : undefined}
      className={cn(
        "flex w-full flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:flex-row lg:items-center lg:justify-between lg:gap-4",
        selected ? "border-primary/60 bg-primary/5" : "border-border bg-secondary/30"
      )}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")} aria-hidden />
        <span className="text-sm font-semibold uppercase tracking-wide text-foreground">{monthKeyName(group.monthKey)}</span>
        {selected ? (
          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">Mês selecionado</span>
        ) : (
          current && <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Mês atual</span>
        )}
        <span className="text-xs text-muted-foreground">
          {group.count} cobrança(s)
          {group.cancelledCount > 0 && ` · ${group.cancelledCount} cancelada(s)`}
        </span>
      </span>
      <span className="flex flex-wrap gap-x-4 gap-y-0.5 pl-6 text-xs tabular-nums text-muted-foreground lg:pl-0">
        <span>Total <b className="font-semibold text-foreground">{formatCurrency(group.total)}</b></span>
        <span>{kind === "entrada" ? "Recebido" : "Pago"} <b className="font-semibold text-success">{formatCurrency(group.paid)}</b></span>
        <span>Em aberto <b className="font-semibold text-foreground">{formatCurrency(group.open)}</b></span>
        {group.overdue > 0 && <span className="text-destructive">Atrasado <b className="font-semibold">{formatCurrency(group.overdue)}</b></span>}
      </span>
    </button>
  );
}
