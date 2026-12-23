"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  CircleCheck,
  DollarSign,
  Globe,
  HandCoins,
  Plus,
  Receipt,
  Repeat,
  TrendingDown,
  TrendingUp,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { PageHeader } from "@/components/shared/page-header";
import { MoneyCard } from "@/components/shared/money-card";
import { MetricCard } from "@/components/shared/metric-card";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ClientFormDialog } from "@/components/visionario/clientes/client-form-dialog";
import { WorkItemFormDialog } from "@/components/visionario/trabalhos/work-item-form-dialog";
import { MeetingFormDialog } from "@/components/visionario/reunioes/meeting-form-dialog";
import { NovaMovimentacaoDialog } from "@/components/visionario/financeiro/nova-movimentacao-dialog";
import { MarkPaymentDialog } from "@/components/visionario/financeiro/mark-payment-dialog";
import { formatCurrency, formatDate, formatDateShort } from "@/lib/format";
import { cn } from "@/lib/utils";
import { previousMonthsHint, type ClientBillingStatus, type PendingSummary } from "@/lib/financial-calc";
import type {
  Client,
  ClientService,
  FinancialAccount,
  FinancialCategory,
  FinancialCharge,
  FinancialReferenceType,
  MeetingStatus,
  Service,
  SpaceMemberProfile,
  WorkItemStatus,
} from "@/types/database.types";

// -----------------------------------------------------------------------------
// Tipos dos dados (calculados no servidor em app/(app)/visionario/page.tsx)
// -----------------------------------------------------------------------------

export type Tone = "danger" | "alert" | "warning" | "info";

export type AttentionItem = { id: string; tone: Tone; label: string; href: string };

export type ReceivableRow = {
  charge: FinancialCharge;
  remaining: number;
  title: string;
  subtitle: string | null;
  clientId: string | null;
  /** Dias até o vencimento (negativo = dias de atraso). */
  days: number;
};

export type WorkRow = {
  id: string;
  title: string;
  status: WorkItemStatus;
  dueDate: string | null;
  clientName: string | null;
  tone: "danger" | "warning" | "info" | "neutral";
};

export type ChargesBlock = {
  overdue: ReceivableRow[];
  /** Só vencimentos de hoje em diante (previsão), nunca misturados com atrasados. */
  current: ReceivableRow[];
  currentTotalCount: number;
  upcoming: ReceivableRow[];
  upcomingTotalCount: number;
  /** Caixa do mês pela data real (recebido ou pago). */
  settledThisMonth: { total: number; count: number };
};

export type DashboardData = {
  today: string;
  /** Vem de `financialMonthOverview` — o mesmo cálculo da Home e do Financeiro. */
  finance: {
    mrr: number;
    saldo: number;
    recebido: number;
    pago: number;
    resultado: number;
    aReceber: PendingSummary;
    aPagar: PendingSummary;
  } | null;
  partnerExpenses: { junior: number; guilherme: number; empresa: number } | null;
  formerPartnerDebt: { total: number; paid: number; remaining: number } | null;
  activeClientsCount: number | null;
  attention: AttentionItem[];
  attentionScopeVisible: boolean;
  receivables: ChargesBlock | null;
  payables: ChargesBlock | null;
  agenda: {
    today: { id: string; title: string; time: string; status: MeetingStatus }[];
    next: { id: string; title: string; date: string; time: string } | null;
    overdue: number;
  } | null;
  work: {
    overdue: number;
    inProgress: number;
    waiting: number;
    doneThisMonth: number;
    pending: number;
    rows: WorkRow[];
  } | null;
  clients: {
    active: number;
    hasFinance: boolean;
    emDia: number;
    pendente: number;
    atrasado: number;
    rows: { id: string; name: string; status: ClientBillingStatus | null; daysLate: number }[];
  } | null;
  recurring: { total: number; rows: { name: string; count: number; monthly: number }[] } | null;
  sites: {
    activeSites: number;
    domains: number;
    /** Soma de renewal_price dos domínios ativos marcados para renovar. */
    plannedRenewals: number;
    notRenewing: number;
    expiring30: number;
    hostings: number;
    nextDomain: { name: string; date: string } | null;
  } | null;
  vendors: {
    active: number;
    salesCount: number;
    salesTotal: number;
    commissionsGenerated: number;
    commissionsPending: number;
  } | null;
};

type FormsData = {
  members: SpaceMemberProfile[];
  clients: Client[];
  services: Service[];
  clientServices: ClientService[];
  categories: FinancialCategory[];
  referenceTypes: FinancialReferenceType[];
  accounts: FinancialAccount[];
};

type Permissions = {
  canCreateCliente: boolean;
  canCreateTrabalho: boolean;
  canCreateReuniao: boolean;
  canCreateFinanceiro: boolean;
  canEditFinanceiro: boolean;
};

type QuickAction = "cliente" | "recebimento" | "trabalho" | "reuniao" | "despesa";

// Cyan (primary) = informação/andamento; verde = ok/pago; amarelo = atenção; vermelho = atraso.
const TONE_DOT: Record<Tone | "success" | "neutral", string> = {
  danger: "bg-destructive",
  alert: "bg-orange-400",
  warning: "bg-warning",
  info: "bg-primary",
  success: "bg-success",
  neutral: "bg-muted-foreground/50",
};

// -----------------------------------------------------------------------------

export function VisionarioDashboard({
  data,
  forms,
  permissions,
  currentUserId,
}: {
  data: DashboardData;
  forms: FormsData;
  permissions: Permissions;
  currentUserId: string;
}) {
  const [quick, setQuick] = useState<QuickAction | null>(null);
  const [paying, setPaying] = useState<ReceivableRow | null>(null);
  const close = (open: boolean) => !open && setQuick(null);

  const quickActions: { key: QuickAction; label: string; allowed: boolean }[] = [
    { key: "cliente", label: "Cliente", allowed: permissions.canCreateCliente },
    { key: "recebimento", label: "Recebimento", allowed: permissions.canCreateFinanceiro },
    { key: "trabalho", label: "Trabalho", allowed: permissions.canCreateTrabalho },
    { key: "reuniao", label: "Reunião", allowed: permissions.canCreateReuniao },
    { key: "despesa", label: "Despesa", allowed: permissions.canCreateFinanceiro },
  ];
  const visibleActions = quickActions.filter((a) => a.allowed);

  const { finance } = data;
  const hasMiddleRow = data.receivables || data.payables;
  const hasWorkRow = data.agenda || data.work || data.clients;
  const hasBottomRow = data.recurring || data.sites || data.vendors;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <PageHeader title="Visionário Dev" description="Central de comando — tudo que importa hoje, com dados reais." />
        {visibleActions.length > 0 && (
          <nav aria-label="Atalhos rápidos" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 sm:flex-wrap">
            {visibleActions.map((a) => (
              <Button key={a.key} size="sm" variant="outline" className="shrink-0" onClick={() => setQuick(a.key)}>
                <Plus className="h-3.5 w-3.5 text-primary" /> {a.label}
              </Button>
            ))}
          </nav>
        )}
      </div>

      {(finance || data.activeClientsCount !== null) && (
        <section aria-labelledby="dash-fin" className="flex flex-col gap-3">
          <SectionTitle id="dash-fin">Financeiro</SectionTitle>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {finance && (
              <>
                <MoneyCard label="Receita recorrente mensal" amount={finance.mrr} icon={Repeat} hint="Serviços recorrentes ativos" />
                <MoneyCard
                  label="A receber no mês"
                  amount={finance.aReceber.thisMonth}
                  icon={HandCoins}
                  tone="warning"
                  hint={pendingHint(finance.aReceber)}
                />
                <MoneyCard label="Recebido no mês" amount={finance.recebido} icon={TrendingUp} tone="success" hint="Pela data real do recebimento" />
                <MoneyCard label="A pagar no mês" amount={finance.aPagar.thisMonth} icon={Receipt} tone="warning" hint={pendingHint(finance.aPagar)} />
                <MoneyCard label="Pago no mês" amount={finance.pago} icon={TrendingDown} tone="destructive" hint="Pela data real do pagamento" />
                <MoneyCard
                  label="Resultado do mês"
                  amount={finance.resultado}
                  icon={DollarSign}
                  tone={finance.resultado > 0 ? "success" : finance.resultado < 0 ? "destructive" : "default"}
                  hint="Recebido − pago"
                />
                <MoneyCard label="Saldo em contas" amount={finance.saldo} icon={Wallet} />
              </>
            )}
            {data.finance && (
              <Link href="/visionario/financeiro" className="col-span-2 rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/50 lg:col-span-4">
                <div className="flex items-center justify-between"><span className="font-semibold">Dívida — Ex-sócio G</span><span className="text-xs text-primary">{data.formerPartnerDebt ? "Ver no financeiro →" : "Cadastrar no financeiro →"}</span></div>{!data.formerPartnerDebt && <p className="mt-2 text-xs text-amber-500">Valores informados por você · ainda não cadastrados no financeiro. Clique para registrar sem duplicar a saída de caixa.</p>}
                <div className="mt-3 grid grid-cols-3 gap-3 text-sm">
                  <div><p className="text-muted-foreground">Total</p><p className="font-semibold">{formatCurrency((data.formerPartnerDebt?.total ?? 1000))}</p></div>
                  <div><p className="text-muted-foreground">Pago</p><p className="font-semibold text-success">{formatCurrency((data.formerPartnerDebt?.paid ?? 172))}</p></div>
                  <div><p className="text-muted-foreground">Restante</p><p className="font-semibold">{formatCurrency((data.formerPartnerDebt?.remaining ?? 828))}</p></div>
                </div>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full bg-emerald-500" style={{width:`${Math.min(100, (data.formerPartnerDebt?.paid ?? 172) / Math.max(1,(data.formerPartnerDebt?.total ?? 1000)) * 100)}%`}} /></div>
              </Link>
            )}
            {data.partnerExpenses && (
              <Link href="/visionario/financeiro/socios" className="col-span-2 rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/50 lg:col-span-4">
                <div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 text-sm font-semibold"><Users className="h-4 w-4 text-primary" /> Gastos da empresa e Júnior</span><span className="flex items-center gap-1 text-xs text-primary">Ver detalhes <ArrowRight className="h-3 w-3" /></span></div>
                <p className="mt-2 text-2xl font-semibold">{formatCurrency(data.partnerExpenses.junior + data.partnerExpenses.empresa)}</p>
                <div className="mt-3 grid grid-cols-2 gap-3 text-sm"><div className="rounded-lg bg-muted/40 p-3"><p className="text-muted-foreground">Gastos da empresa</p><p className="font-semibold">{formatCurrency(data.partnerExpenses.empresa)}</p></div><div className="rounded-lg bg-muted/40 p-3"><p className="text-muted-foreground">Gastos do Júnior</p><p className="font-semibold">{formatCurrency(data.partnerExpenses.junior)}</p></div></div>
                <p className="mt-2 text-xs text-muted-foreground">Gastos registrados neste mês. Histórico antigo preservado.</p>
              </Link>
            )}
            {data.activeClientsCount !== null && <MetricCard label="Clientes ativos" value={data.activeClientsCount} icon={Users} />}
          </div>
        </section>
      )}

      {data.attentionScopeVisible && <AttentionSection items={data.attention} />}

      {hasMiddleRow && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {data.receivables && (
            <ChargesPanel kind="entrada" block={data.receivables} canPay={permissions.canEditFinanceiro} onPay={setPaying} />
          )}
          {data.payables && (
            <ChargesPanel kind="saida" block={data.payables} canPay={permissions.canEditFinanceiro} onPay={setPaying} />
          )}
        </div>
      )}

      {hasWorkRow && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.agenda && <AgendaPanel agenda={data.agenda} />}
          {data.work && <WorkPanel work={data.work} today={data.today} />}
          {data.clients && <ClientsPanel clients={data.clients} />}
        </div>
      )}

      {hasBottomRow && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.recurring && <RecurringPanel recurring={data.recurring} />}
          {data.sites && <SitesPanel sites={data.sites} />}
          {data.vendors && <VendorsPanel vendors={data.vendors} />}
        </div>
      )}

      {/* Atalhos: reaproveitam os MESMOS formulários das páginas de cada módulo. */}
      {permissions.canCreateCliente && (
        <ClientFormDialog open={quick === "cliente"} onOpenChange={close} members={forms.members} />
      )}
      {permissions.canCreateTrabalho && (
        <WorkItemFormDialog
          open={quick === "trabalho"}
          onOpenChange={close}
          members={forms.members}
          clients={forms.clients}
          services={forms.services}
        />
      )}
      {permissions.canCreateReuniao && (
        <MeetingFormDialog
          open={quick === "reuniao"}
          onOpenChange={close}
          members={forms.members}
          clients={forms.clients}
          currentUserId={currentUserId}
        />
      )}
      {permissions.canCreateFinanceiro && (quick === "recebimento" || quick === "despesa") && (
        <NovaMovimentacaoDialog
          key={quick}
          scope="visionario"
          open
          onOpenChange={close}
          clients={forms.clients}
          clientServices={forms.clientServices}
          services={forms.services}
          categories={forms.categories}
          referenceTypes={forms.referenceTypes}
          accounts={forms.accounts}
          initialKind={quick === "recebimento" ? "entrada" : "saida"}
          defaultSettled={quick === "recebimento"}
        />
      )}
      {paying && (
        <MarkPaymentDialog
          scope="visionario"
          charge={paying.charge}
          remaining={paying.remaining}
          accounts={forms.accounts}
          onOpenChange={(open) => !open && setPaying(null)}
        />
      )}
    </div>
  );
}

// -----------------------------------------------------------------------------
// Blocos
// -----------------------------------------------------------------------------

function SectionTitle({ id, children }: { id?: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
      {children}
    </h2>
  );
}

function Panel({
  title,
  icon: Icon,
  href,
  linkLabel = "Ver todos",
  className,
  children,
  footer,
}: {
  title: string;
  icon?: LucideIcon;
  href?: string;
  linkLabel?: string;
  className?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <Card className={cn("flex flex-col gap-3 p-4", className)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          {Icon && <Icon className="h-4 w-4 text-primary" aria-hidden />}
          {title}
        </h2>
        {href && (
          <Link href={href} className="flex shrink-0 items-center gap-1 text-xs text-primary hover:underline">
            {linkLabel} <ArrowRight className="h-3 w-3" aria-hidden />
          </Link>
        )}
      </div>
      {children}
      {footer}
    </Card>
  );
}

function Dot({ tone }: { tone: keyof typeof TONE_DOT }) {
  return <span className={cn("inline-block h-2 w-2 shrink-0 rounded-full", TONE_DOT[tone])} aria-hidden />;
}

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: keyof typeof TONE_DOT }) {
  return (
    <div className="flex items-center justify-between gap-2 text-sm">
      <span className="flex items-center gap-2 text-muted-foreground">
        {tone && <Dot tone={tone} />}
        {label}
      </span>
      <span className="font-medium tabular-nums text-foreground">{value}</span>
    </div>
  );
}

function AttentionSection({ items }: { items: AttentionItem[] }) {
  return (
    <section aria-labelledby="dash-attention" className="flex flex-col gap-3">
      <SectionTitle id="dash-attention">Atenção necessária</SectionTitle>
      {items.length === 0 ? (
        <p className="flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
          <CircleCheck className="h-4 w-4 text-success" aria-hidden /> Está tudo em dia.
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => (
            <li key={item.id}>
              <Link
                href={item.href}
                className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex items-center gap-2 text-foreground">
                  <Dot tone={item.tone} />
                  {item.label}
                </span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function pendingHint(p: PendingSummary): string {
  return p.overdue > 0 ? `${previousMonthsHint(p, formatCurrency)} · ${formatCurrency(p.overdue)} atrasado hoje` : previousMonthsHint(p, formatCurrency);
}

/** Cobranças (entrada) ou Pagamentos (saída): atrasados x próximos vencimentos, nunca misturados. */
function ChargesPanel({
  kind,
  block,
  canPay,
  onPay,
  className,
}: {
  kind: "entrada" | "saida";
  block: ChargesBlock;
  canPay: boolean;
  onPay: (row: ReceivableRow) => void;
  className?: string;
}) {
  const isIn = kind === "entrada";
  const { overdue, current, currentTotalCount, upcoming, upcomingTotalCount, settledThisMonth } = block;
  const overdueShown = overdue.slice(0, 4);
  return (
    <Panel
      title={isIn ? "Cobranças" : "Pagamentos"}
      icon={isIn ? HandCoins : Receipt}
      href={isIn ? "/visionario/financeiro?aba=a_receber" : "/visionario/financeiro?aba=a_pagar"}
      linkLabel="Ver todas"
      className={className}
      footer={
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-border pt-3 text-xs text-muted-foreground">
          <Dot tone={isIn ? "success" : "neutral"} /> {isIn ? "Recebido no mês:" : "Pago no mês:"}
          <span className={cn("font-medium", isIn ? "text-success" : "text-foreground")}>{formatCurrency(settledThisMonth.total)}</span>
          <span>
            ({settledThisMonth.count} {settledThisMonth.count === 1 ? "lançamento" : "lançamentos"})
          </span>
        </p>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium uppercase tracking-wide text-destructive">
            Atrasados {overdue.length > 0 && `· ${overdue.length}`}
          </p>
          {overdueShown.length === 0 ? (
            <p className="text-xs text-muted-foreground">{isIn ? "Nenhuma cobrança atrasada." : "Nenhum pagamento atrasado."}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {overdueShown.map((row) => (
                <ReceivableItem key={row.charge.id} row={row} canPay={canPay} onPay={onPay} />
              ))}
            </ul>
          )}
          {overdue.length > overdueShown.length && (
            <p className="text-xs text-muted-foreground">+{overdue.length - overdueShown.length} atrasado(s) no Financeiro.</p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium uppercase tracking-wide text-warning">
            {isIn ? "A receber neste mês" : "A pagar neste mês"} {currentTotalCount > 0 && `· ${currentTotalCount}`}
          </p>
          {current.length === 0 ? (
            <p className="text-xs text-muted-foreground">{isIn ? "Nenhum recebimento pendente neste mês." : "Nenhum pagamento pendente neste mês."}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {current.map((row) => (
                <ReceivableItem key={row.charge.id} row={row} canPay={canPay} onPay={onPay} />
              ))}
            </ul>
          )}
          {currentTotalCount > current.length && (
            <p className="text-xs text-muted-foreground">+{currentTotalCount - current.length} no Financeiro.</p>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium uppercase tracking-wide text-warning">
            {isIn ? "Próximo mês — a receber" : "Próximo mês — a pagar"} {upcomingTotalCount > 0 && `· ${upcomingTotalCount}`}
          </p>
          {upcoming.length === 0 ? (
            <p className="text-xs text-muted-foreground">{isIn ? "Nenhum recebimento previsto." : "Nenhum pagamento previsto."}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {upcoming.map((row) => (
                <ReceivableItem key={row.charge.id} row={row} canPay={canPay} onPay={onPay} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </Panel>
  );
}

function ReceivableItem({ row, canPay, onPay }: { row: ReceivableRow; canPay: boolean; onPay: (row: ReceivableRow) => void }) {
  const late = row.days < 0;
  const dueLabel = late
    ? `Venceu ${formatDate(row.charge.due_date)} · ${-row.days} ${-row.days === 1 ? "dia" : "dias"} de atraso`
    : row.days === 0
      ? "Vence hoje"
      : `Vence ${formatDate(row.charge.due_date)}${row.days <= 7 ? ` · em ${row.days} ${row.days === 1 ? "dia" : "dias"}` : ""}`;
  return (
    <li className="flex items-start justify-between gap-2 rounded-md border border-border/70 bg-background/40 p-2.5">
      <div className="flex min-w-0 gap-2">
        <span className="mt-1.5">
          <Dot tone={late ? "danger" : "warning"} />
        </span>
        <div className="min-w-0">
          {row.clientId ? (
            <Link href={`/visionario/clientes/${row.clientId}`} className="block truncate text-sm font-medium text-foreground hover:text-primary">
              {row.title}
            </Link>
          ) : (
            <p className="truncate text-sm font-medium text-foreground">{row.title}</p>
          )}
          {row.subtitle && <p className="truncate text-xs text-muted-foreground">{row.subtitle}</p>}
          <p className={cn("text-xs", late ? "text-destructive" : "text-muted-foreground")}>{dueLabel}</p>
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        <span className="text-sm font-semibold tabular-nums text-foreground">{formatCurrency(row.remaining)}</span>
        {canPay && (
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => onPay(row)}>
            <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden /> Marcar pago
          </Button>
        )}
      </div>
    </li>
  );
}

function AgendaPanel({ agenda, className }: { agenda: NonNullable<DashboardData["agenda"]>; className?: string }) {
  return (
    <Panel title="Agenda" icon={CalendarClock} href="/visionario/reunioes" linkLabel="Ver agenda" className={className}>
      <div className="flex flex-col gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Hoje</p>
        {agenda.today.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nenhuma reunião hoje.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {agenda.today.slice(0, 4).map((m) => (
              <li key={m.id}>
                <Link href={`/visionario/reunioes/${m.id}`} className="flex items-center gap-3 rounded-md px-1 py-1 text-sm hover:bg-secondary">
                  <span className="w-11 shrink-0 font-semibold tabular-nums text-primary">{m.time}</span>
                  <span className="truncate text-foreground">{m.title}</span>
                </Link>
              </li>
            ))}
            {agenda.today.length > 4 && <li className="text-xs text-muted-foreground">+{agenda.today.length - 4} reunião(ões) hoje</li>}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Próxima</p>
        {agenda.next ? (
          <Link href={`/visionario/reunioes/${agenda.next.id}`} className="flex items-center gap-3 rounded-md px-1 py-1 text-sm hover:bg-secondary">
            <span className="w-11 shrink-0 text-xs font-semibold tabular-nums text-primary">{formatDateShort(agenda.next.date)}</span>
            <span className="min-w-0">
              <span className="block truncate text-foreground">{agenda.next.title}</span>
              <span className="text-xs text-muted-foreground">{agenda.next.time}</span>
            </span>
          </Link>
        ) : (
          <p className="text-xs text-muted-foreground">Nenhuma reunião agendada nos próximos dias.</p>
        )}
      </div>
      {agenda.overdue > 0 && (
        <p className="flex items-center gap-2 text-xs text-warning">
          <Dot tone="warning" /> {agenda.overdue} reunião(ões) passada(s) sem conclusão
        </p>
      )}
    </Panel>
  );
}

const WORK_STATUS_LABEL: Record<WorkItemStatus, string> = {
  pendente: "Pendente",
  em_andamento: "Em andamento",
  aguardando_cliente: "Aguardando cliente",
  concluido: "Concluído",
};

function WorkPanel({ work, today }: { work: NonNullable<DashboardData["work"]>; today: string }) {
  return (
    <Panel title="Trabalhos" icon={CheckCircle2} href="/visionario/trabalhos" linkLabel="Ver trabalhos">
      <div className="grid grid-cols-3 gap-2 text-center">
        <MiniStat value={work.overdue} label={work.overdue === 1 ? "atrasado" : "atrasados"} tone={work.overdue > 0 ? "danger" : "neutral"} />
        <MiniStat value={work.inProgress} label="em andamento" tone="info" />
        <MiniStat value={work.doneThisMonth} label="concluídos no mês" tone="success" />
      </div>
      {work.rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhum trabalho pendente.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {work.rows.map((w) => (
            <li key={w.id} className="flex items-center justify-between gap-2 rounded-md px-1 py-1 text-sm">
              <span className="flex min-w-0 items-center gap-2">
                <Dot tone={w.tone === "neutral" ? "neutral" : w.tone} />
                <span className="min-w-0">
                  <span className="block truncate text-foreground">{w.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {WORK_STATUS_LABEL[w.status]}
                    {w.clientName && ` · ${w.clientName}`}
                  </span>
                </span>
              </span>
              <span
                className={cn(
                  "shrink-0 text-xs tabular-nums",
                  w.tone === "danger" ? "text-destructive" : w.tone === "warning" ? "text-warning" : "text-muted-foreground"
                )}
              >
                {w.dueDate ? (w.dueDate === today ? "hoje" : formatDateShort(w.dueDate)) : "sem prazo"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {work.waiting > 0 && <p className="text-xs text-muted-foreground">{work.waiting} aguardando cliente</p>}
    </Panel>
  );
}

function MiniStat({ value, label, tone }: { value: number; label: string; tone: keyof typeof TONE_DOT }) {
  const color =
    tone === "danger" ? "text-destructive" : tone === "success" ? "text-success" : tone === "info" ? "text-primary" : "text-foreground";
  return (
    <div className="rounded-md border border-border/70 bg-background/40 px-2 py-2">
      <p className={cn("text-lg font-semibold tabular-nums", color)}>{value}</p>
      <p className="text-[11px] leading-tight text-muted-foreground">{label}</p>
    </div>
  );
}

const CLIENT_STATUS: Record<ClientBillingStatus, { label: string; tone: keyof typeof TONE_DOT }> = {
  atrasado: { label: "Atrasado", tone: "danger" },
  pendente: { label: "Pendente", tone: "warning" },
  pago: { label: "Em dia", tone: "success" },
  sem_cobranca: { label: "Sem cobrança", tone: "neutral" },
};

function ClientsPanel({ clients }: { clients: NonNullable<DashboardData["clients"]> }) {
  return (
    <Panel title="Clientes" icon={Users} href="/visionario/clientes" linkLabel="Ver clientes">
      <div className="flex flex-col gap-1.5">
        <Stat label="Ativos" value={clients.active} tone="info" />
        {clients.hasFinance && (
          <>
            <Stat label="Em dia" value={clients.emDia} tone="success" />
            <Stat label="Pendentes" value={clients.pendente} tone="warning" />
            <Stat label="Atrasados" value={clients.atrasado} tone="danger" />
          </>
        )}
      </div>
      {clients.rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhum cliente ativo cadastrado.</p>
      ) : (
        <ul className="flex flex-col gap-1 border-t border-border pt-3">
          {clients.rows.map((c) => {
            const meta = c.status ? CLIENT_STATUS[c.status] : null;
            return (
              <li key={c.id}>
                <Link href={`/visionario/clientes/${c.id}`} className="flex items-center justify-between gap-2 rounded-md px-1 py-1 text-sm hover:bg-secondary">
                  <span className="truncate text-foreground">{c.name}</span>
                  {meta && (
                    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                      <Dot tone={meta.tone} />
                      {meta.label}
                      {c.status === "atrasado" && c.daysLate > 0 && ` · ${c.daysLate}d`}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function RecurringPanel({ recurring }: { recurring: NonNullable<DashboardData["recurring"]> }) {
  return (
    <Panel title="Serviços recorrentes" icon={Repeat} href="/visionario/servicos" linkLabel="Ver serviços">
      {recurring.rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">Nenhum serviço recorrente ativo nos clientes.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {recurring.rows.map((r) => (
            <li key={r.name} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 text-sm">
              <span className="truncate text-foreground">{r.name}</span>
              <span className="text-xs tabular-nums text-muted-foreground">{r.count}</span>
              <span className="text-right font-medium tabular-nums text-foreground">{formatCurrency(r.monthly)}/mês</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center justify-between border-t border-border pt-3 text-sm">
        <span className="text-muted-foreground">Total recorrente</span>
        <span className="font-semibold tabular-nums text-primary">{formatCurrency(recurring.total)}/mês</span>
      </div>
    </Panel>
  );
}

function SitesPanel({ sites }: { sites: NonNullable<DashboardData["sites"]> }) {
  return (
    <Panel title="Sites e domínios" icon={Globe}>
      <div className="flex flex-col gap-1.5">
        <Stat label="Sites ativos" value={sites.activeSites} />
        <Stat label="Domínios" value={sites.domains} />
        <Stat label="Renovações previstas" value={formatCurrency(sites.plannedRenewals)} />
        <Stat label="Vencendo em 30 dias" value={sites.expiring30} tone={sites.expiring30 > 0 ? "alert" : undefined} />
        {sites.notRenewing > 0 && <Stat label="Não renovar" value={sites.notRenewing} tone="neutral" />}
        <Stat label="Hospedagens" value={sites.hostings} />
      </div>
      <div className="border-t border-border pt-3 text-sm">
        <p className="text-xs text-muted-foreground">Próximo vencimento</p>
        {sites.nextDomain ? (
          <p className="flex items-center justify-between gap-2">
            <span className="truncate text-foreground">{sites.nextDomain.name}</span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatDate(sites.nextDomain.date)}</span>
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">Nenhum domínio com renovação cadastrada.</p>
        )}
      </div>
      <div className="flex gap-2">
        <Button asChild size="sm" variant="outline" className="flex-1">
          <Link href="/visionario/sites">Ver sites</Link>
        </Button>
        <Button asChild size="sm" variant="outline" className="flex-1">
          <Link href="/visionario/dominios">Ver domínios</Link>
        </Button>
      </div>
    </Panel>
  );
}

function VendorsPanel({ vendors }: { vendors: NonNullable<DashboardData["vendors"]> }) {
  return (
    <Panel title="Vendedores" icon={Users} href="/visionario/vendedores" linkLabel="Ver vendedores">
      <div className="flex flex-col gap-1.5">
        <Stat label="Vendedores ativos" value={vendors.active} />
        <Stat
          label="Vendas no mês"
          value={
            <>
              {vendors.salesCount} <span className="text-xs font-normal text-muted-foreground">· {formatCurrency(vendors.salesTotal)}</span>
            </>
          }
        />
        <Stat label="Comissões geradas no mês" value={formatCurrency(vendors.commissionsGenerated)} />
        <Stat
          label="Comissões pendentes"
          value={<span className={vendors.commissionsPending > 0 ? "text-warning" : undefined}>{formatCurrency(vendors.commissionsPending)}</span>}
        />
      </div>
    </Panel>
  );
}
