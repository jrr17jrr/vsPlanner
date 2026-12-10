"use client";

import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, GitBranch, History, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fmtRate } from "@/lib/clt/video-rates";
import { campaignVersions, compareAdRates, compareTotals, compareVerdict, monthlyBreakdown, metricValue, rowsOfMonth, rowsOfRange, versionBuckets, type CampaignVersion, type StoredVersion, type TimelineRow } from "@/lib/clt/campaign-timeline";
import { CATEGORY_LABEL, CHANGE_CATEGORIES, changesByVersion, LEVEL_LABEL, ORIGIN_LABEL, type CampaignChange, type ChangeCategory, type ChangeLevel } from "@/lib/clt/campaign-changes";
import { levelTotals, type LevelTotals } from "@/lib/clt/result-metrics";
import { createCampaignVersionAction, deleteCampaignChangeAction, registerCampaignChangeAction } from "@/lib/supabase/clt-campaign-history-actions";
import { monthLabel } from "@/lib/clt/history";
import { formatMoneyPrecise } from "@/lib/format";

const br = (d: string) => d.split("-").reverse().join("/");
const fmt = (v: number | null, f: "money" | "int" | "ratio") => (v === null ? "—" : f === "money" ? formatMoneyPrecise(v) : f === "ratio" ? v.toFixed(2).replace(".", ",") + "x" : v.toLocaleString("pt-BR"));
const tone = (d: number | null) => (d === null || d === 0 ? "text-muted-foreground" : d > 0 ? "text-emerald-400" : "text-rose-400");
const todaySP = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

type Row = TimelineRow & Record<string, unknown>;
type Named = { id: string; name: string };

export type CampaignEvolutionProps = {
  campaign: { id: string; name: string; starts_on: string };
  rows: Row[];
  eligible: (r: object) => boolean;
  sets: Array<Named>;
  ads: Array<Named & { ad_set_id: string }>;
  changes: CampaignChange[];
  versions: StoredVersion[];
  /** false = migration 20261203100000 ainda não aplicada (histórico/versões indisponíveis). */
  historyAvailable: boolean;
};

/** Abas dentro da campanha: resultados (conteúdo atual), mês a mês, comparação e histórico de alterações. */
export function CampaignTabs({ overview, ...p }: CampaignEvolutionProps & { overview: ReactNode }) {
  const [tab, setTab] = useState<"resultados" | "meses" | "comparar" | "historico">("resultados");
  const tabs = [["resultados", "Resultados"], ["meses", "Mês a mês"], ["comparar", "Comparar"], ["historico", "Histórico de alterações"]] as const;
  return (
    <div className="space-y-4">
      <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1" role="tablist" aria-label="Campanha">
        {tabs.map(([v, l]) => <Button key={v} type="button" role="tab" aria-selected={tab === v} size="sm" variant={tab === v ? "default" : "outline"} className="h-10 shrink-0" onClick={() => setTab(v)}>{l}</Button>)}
      </div>
      {tab === "resultados" && overview}
      {tab === "meses" && <MonthlyPanel {...p} />}
      {tab === "comparar" && <ComparePanel {...p} />}
      {tab === "historico" && <ChangeHistoryPanel {...p} />}
    </div>
  );
}

// ------------------------------------------------------------------ mês a mês

const COLS: Array<{ key: string; label: string; f: "money" | "int" | "ratio" }> = [
  { key: "spent", label: "Investimento", f: "money" },
  { key: "messages", label: "Conversas", f: "int" },
  { key: "cpmsg", label: "Custo/conversa", f: "money" },
  { key: "impressions", label: "Impressões", f: "int" },
  { key: "reach", label: "Alcance (soma)", f: "int" },
  { key: "engagements", label: "Interações", f: "int" },
  { key: "thruplays", label: "ThruPlays", f: "int" },
  { key: "sales", label: "Vendas", f: "int" },
  { key: "revenue", label: "Faturamento", f: "money" },
];

function MonthlyPanel({ rows, eligible }: CampaignEvolutionProps) {
  const b = useMemo(() => monthlyBreakdown(rows, eligible), [rows, eligible]);
  if (!rows.length) return <p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">Sem resultados registrados nesta campanha.</p>;
  const lines: Array<{ key: string; label: string; t: LevelTotals; n: number; tone?: string }> = [
    ...[...b.months].reverse().map((m) => ({ key: m.month, label: monthLabel(m.month), t: m.totals, n: m.rows })),
    ...(b.unattributed.rows.length ? [{ key: "sem-mes", label: "Sem mês definido", t: b.unattributed.totals, n: b.unattributed.rows.length, tone: "text-amber-400" }] : []),
    { key: "acumulado", label: "Acumulado da campanha", t: b.accumulated, n: rows.length, tone: "font-semibold" },
  ];
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">A campanha é a mesma em todos os meses. Cada resultado entra no mês do seu período; um registro que atravessa meses não entra em nenhum mês (só no acumulado), e o acumulado nunca conta o mesmo resultado duas vezes.</p>
      {b.unattributed.rows.length > 0 && <p className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-muted-foreground"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />{b.unattributed.rows.length} registro(s) de resultados atravessam meses e não foram atribuídos a nenhum mês (sem dado diário não há como separar). Eles contam no acumulado. Para separar, importe os resultados de cada mês ou use “Editar período” no histórico de atualizações do anúncio.</p>}
      {/* Celular: um card por mês. */}
      <div className="space-y-2 md:hidden">
        {lines.map((l) => (
          <div key={l.key} className="rounded-lg border p-3">
            <p className={"text-sm " + (l.tone ?? "font-medium")}>{l.label} <span className="text-xs font-normal text-muted-foreground">· {l.n} registro(s)</span></p>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">{COLS.map((c) => <div key={c.key} className="flex justify-between gap-2"><dt className="text-muted-foreground">{c.label}</dt><dd className="tabular-nums">{fmt(metricValue(l.t, c.key, l.n), c.f)}</dd></div>)}</dl>
          </div>
        ))}
      </div>
      {/* Computador: tabela. */}
      <div className="hidden overflow-x-auto rounded-lg border md:block">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/40 text-left text-xs text-muted-foreground"><th className="p-2 font-medium">Mês</th>{COLS.map((c) => <th key={c.key} className="p-2 text-right font-medium">{c.label}</th>)}</tr></thead>
          <tbody>{lines.map((l) => <tr key={l.key} className="border-t"><td className={"p-2 " + (l.tone ?? "")}>{l.label}<span className="block text-[11px] font-normal text-muted-foreground">{l.n} registro(s)</span></td>{COLS.map((c) => <td key={c.key} className={"p-2 text-right tabular-nums " + (l.key === "acumulado" ? "font-semibold" : "")}>{fmt(metricValue(l.t, c.key, l.n), c.f)}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ comparar

type Choice = { kind: "month"; month: string } | { kind: "version"; number: number } | { kind: "range"; from: string; to: string };

function selection(rows: Row[], versions: CampaignVersion[], p: Choice): { label: string; rows: Row[]; excluded: number } {
  if (p.kind === "month") { const r = rowsOfMonth(rows, p.month); return { label: monthLabel(p.month), rows: r.rows, excluded: r.unattributed.length }; }
  if (p.kind === "version") {
    const v = versions.find((x) => x.number === p.number);
    if (!v) return { label: "—", rows: [], excluded: 0 };
    const r = rowsOfRange(rows, v.start, v.end ?? "9999-12-31");
    return { label: `${v.label} (${br(v.start)} a ${v.end ? br(v.end) : "hoje"})`, rows: r.rows, excluded: r.partial.length };
  }
  if (!p.from || !p.to || p.to < p.from) return { label: "Período incompleto", rows: [], excluded: 0 };
  const r = rowsOfRange(rows, p.from, p.to);
  return { label: `${br(p.from)} a ${br(p.to)}`, rows: r.rows, excluded: r.partial.length };
}

function PickEditor({ id, value, onChange, months, versions }: { id: string; value: Choice; onChange: (p: Choice) => void; months: string[]; versions: CampaignVersion[] }) {
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label={`Seleção ${id}`}>
        {([["month", "Mês"], ["version", "Versão"], ["range", "Período"]] as const).map(([k, l]) => (
          <Button key={k} type="button" size="sm" role="radio" aria-checked={value.kind === k} variant={value.kind === k ? "default" : "outline"} className="h-10"
            onClick={() => onChange(k === "month" ? { kind: "month", month: months.at(-1) ?? todaySP().slice(0, 7) } : k === "version" ? { kind: "version", number: versions.at(-1)?.number ?? 1 } : { kind: "range", from: "", to: "" })}>{l}</Button>
        ))}
      </div>
      {value.kind === "month" && <select aria-label={`Mês ${id}`} className="h-11 w-full rounded-md border bg-background px-2 text-sm" value={value.month} onChange={(e) => onChange({ kind: "month", month: e.target.value })}>{[...new Set([...months, value.month])].sort().reverse().map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}</select>}
      {value.kind === "version" && <select aria-label={`Versão ${id}`} className="h-11 w-full rounded-md border bg-background px-2 text-sm" value={value.number} onChange={(e) => onChange({ kind: "version", number: Number(e.target.value) })}>{versions.map((v) => <option key={v.number} value={v.number}>{v.label} · {br(v.start)} a {v.end ? br(v.end) : "hoje"}</option>)}</select>}
      {value.kind === "range" && <div className="grid grid-cols-2 gap-2"><Input aria-label={`De ${id}`} type="date" className="h-11" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} /><Input aria-label={`Até ${id}`} type="date" className="h-11" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} /></div>}
    </div>
  );
}

function ComparePanel({ rows: allRows, eligible, campaign, versions: stored, sets, ads }: CampaignEvolutionProps) {
  const versions = useMemo(() => campaignVersions(campaign.starts_on, stored), [campaign.starts_on, stored]);
  const months = useMemo(() => monthlyBreakdown(allRows).months.map((m) => m.month), [allRows]);
  const [a, setA] = useState<Choice>(() => (versions.length > 1 ? { kind: "version", number: versions.at(-2)!.number } : { kind: "month", month: months.at(-2) ?? months.at(-1) ?? todaySP().slice(0, 7) }));
  const [b, setB] = useState<Choice>(() => (versions.length > 1 ? { kind: "version", number: versions.at(-1)!.number } : { kind: "month", month: months.at(-1) ?? todaySP().slice(0, 7) }));
  // Escopo: campanha inteira, um conjunto ou um anúncio (ex.: avaliar a troca de um criativo).
  const [scope, setScope] = useState("");
  const rows = useMemo(() => !scope ? allRows : allRows.filter((r) => scope.startsWith("set:") ? r.ad_set_id === scope.slice(4) : r.creative_id === scope.slice(3)), [allRows, scope]);
  const adNames = useMemo(() => Object.fromEntries(ads.map((x) => [x.id, x.name])), [ads]);
  const sa = selection(rows, versions, a), sb = selection(rows, versions, b);
  const table = compareTotals({ totals: levelTotals(sa.rows, eligible), rows: sa.rows.length }, { totals: levelTotals(sb.rows, eligible), rows: sb.rows.length });
  const rates = compareAdRates(sa.rows, sb.rows, adNames);
  const verdict = compareVerdict(table);
  const pp = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} p.p.`);
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">Compare meses, períodos ou versões da estratégia desta campanha. Só entram resultados inteiramente dentro de cada seleção — nada é estimado. “—” = sem dados suficientes.</p>
      <div className="space-y-1">
        <Label htmlFor="cmp-scope">Comparar</Label>
        <select id="cmp-scope" className="h-11 w-full rounded-md border bg-background px-2 text-sm md:max-w-md" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="">Campanha inteira</option>
          {sets.map((s) => <optgroup key={s.id} label={`Conjunto: ${s.name}`}><option value={`set:${s.id}`}>Conjunto inteiro: {s.name}</option>{ads.filter((x) => x.ad_set_id === s.id).map((x) => <option key={x.id} value={`ad:${x.id}`}>Anúncio: {x.name}</option>)}</optgroup>)}
        </select>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div><p className="mb-1 text-sm font-medium">A (referência)</p><PickEditor id="A" value={a} onChange={setA} months={months} versions={versions} /></div>
        <div><p className="mb-1 text-sm font-medium">B (comparado)</p><PickEditor id="B" value={b} onChange={setB} months={months} versions={versions} /></div>
      </div>
      {(sa.excluded > 0 || sb.excluded > 0) && <p className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-muted-foreground"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />Registros que atravessam o limite da seleção não entram (A: {sa.excluded}, B: {sb.excluded}) — sem dado diário, não há como dividi-los.</p>}
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[28rem] text-sm">
          <thead><tr className="bg-muted/40 text-left text-xs text-muted-foreground"><th className="p-2 font-medium">Indicador</th><th className="p-2 text-right font-medium">A · {sa.label}<span className="block font-normal">{sa.rows.length} registro(s)</span></th><th className="p-2 text-right font-medium">B · {sb.label}<span className="block font-normal">{sb.rows.length} registro(s)</span></th><th className="p-2 text-right font-medium">Variação</th></tr></thead>
          <tbody>
            {table.map((r) => (
              <tr key={r.key} className="border-t">
                <td className="p-2">{r.label}</td>
                <td className="p-2 text-right tabular-nums">{fmt(r.a, r.format)}</td>
                <td className="p-2 text-right tabular-nums">{fmt(r.b, r.format)}</td>
                <td className={"p-2 text-right tabular-nums " + (r.better === "b" ? "text-emerald-400" : r.better === "a" ? "text-rose-400" : "text-muted-foreground")}>{r.pct === null ? (r.diff === null ? "—" : r.diff === 0 ? "0%" : "sem base") : `${r.pct > 0 ? "+" : ""}${r.pct.toLocaleString("pt-BR")}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground">Verde = melhor em B; vermelho = pior em B (para custos, menor é melhor). Alcance é a soma dos registros, não pessoas únicas.</p>
      {verdict && <p className={"rounded-lg border p-3 text-sm " + (verdict.tone === "melhor" ? "border-emerald-500/40 bg-emerald-500/5" : verdict.tone === "pior" ? "border-rose-500/40 bg-rose-500/5" : "")}>{verdict.text}</p>}
      <section aria-label="Taxas por anúncio" className="space-y-2">
        <h4 className="text-sm font-semibold">Taxa de Gancho (Hook Rate) e Taxa de Retenção (Hold Rate) por anúncio</h4>
        {!rates.length ? <p className="text-xs text-muted-foreground">Nenhuma taxa informada nos registros de A ou B.</p> : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[32rem] text-sm">
              <thead><tr className="bg-muted/40 text-left text-xs text-muted-foreground"><th className="p-2 font-medium">Anúncio</th><th className="p-2 text-right font-medium">Gancho A</th><th className="p-2 text-right font-medium">Gancho B</th><th className="p-2 text-right font-medium">Variação</th><th className="p-2 text-right font-medium">Retenção A</th><th className="p-2 text-right font-medium">Retenção B</th><th className="p-2 text-right font-medium">Variação</th></tr></thead>
              <tbody>{rates.map((r) => <tr key={r.creativeId} className="border-t"><td className="p-2 break-words">{r.name}</td><td className="p-2 text-right tabular-nums">{fmtRate(r.hook.a)}</td><td className="p-2 text-right tabular-nums">{fmtRate(r.hook.b)}</td><td className={"p-2 text-right tabular-nums " + tone(r.hook.diff)}>{pp(r.hook.diff)}</td><td className="p-2 text-right tabular-nums">{fmtRate(r.hold.a)}</td><td className="p-2 text-right tabular-nums">{fmtRate(r.hold.b)}</td><td className={"p-2 text-right tabular-nums " + tone(r.hold.diff)}>{pp(r.hold.diff)}</td></tr>)}</tbody>
            </table>
          </div>
        )}
        <p className="text-[11px] text-muted-foreground">Taxas informadas: vale o registro mais recente de cada anúncio dentro da seleção. Nunca são somadas nem viram média entre anúncios.</p>
      </section>
    </div>
  );
}

// ------------------------------------------------------ histórico de alterações

function ChangeHistoryPanel({ campaign, rows, eligible, sets, ads, changes, versions: stored, historyAvailable }: CampaignEvolutionProps) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [registering, setRegistering] = useState(false);
  const [versioning, setVersioning] = useState(false);
  const versions = useMemo(() => campaignVersions(campaign.starts_on, stored), [campaign.starts_on, stored]);
  const grouped = useMemo(() => changesByVersion(changes, versions), [changes, versions]);
  const buckets = useMemo(() => versionBuckets(rows, versions, eligible), [rows, versions, eligible]);
  if (!historyAvailable) return <p className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-muted-foreground">O histórico de alterações e as versões ficam disponíveis depois de aplicar no Supabase a migration supabase/migrations/20261203100000_clt_campaign_history_versions_clear.sql.</p>;

  const remove = (id: string) => {
    if (!window.confirm("Remover este registro do histórico? Resultados e versões não são alterados.")) return;
    start(async () => { const r = await deleteCampaignChangeAction(id); if (r.error) toast.error(r.error); else { toast.success(r.success ?? "Removido."); router.refresh(); } });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-xl text-xs text-muted-foreground">Alterações feitas no Planner entram sozinhas. Mudanças feitas direto no Meta Ads (vídeo, público, orçamento…) entram pelo botão Registrar alteração. Uma nova versão mantém a mesma campanha e separa os resultados por período.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" className="h-10" onClick={() => setVersioning(true)}><GitBranch className="h-4 w-4" />Nova versão</Button>
          <Button type="button" size="sm" className="h-10" onClick={() => setRegistering(true)}><Plus className="h-4 w-4" />Registrar alteração</Button>
        </div>
      </div>

      <section aria-label="Versões" className="space-y-2">
        <h4 className="text-sm font-semibold">Versões da estratégia</h4>
        <div className="grid gap-2 md:grid-cols-2">
          {[...buckets.buckets].reverse().map(({ version: v, totals: t, rows: n }) => (
            <div key={v.number} className="rounded-lg border p-3 text-sm">
              <p className="font-medium">{v.label}</p>
              <p className="text-xs text-muted-foreground">{br(v.start)} a {v.end ? br(v.end) : "hoje"} · {n} registro(s) de resultado</p>
              {v.notes && <p className="mt-1 whitespace-pre-wrap text-xs">{v.notes}</p>}
              <p className="mt-1 text-xs">{fmt(metricValue(t, "spent", n), "money")} · {fmt(metricValue(t, "messages", n), "int")} conversas · custo/conversa {fmt(metricValue(t, "cpmsg", n), "money")}</p>
            </div>
          ))}
        </div>
        {buckets.crossing.length > 0 && <p className="text-[11px] text-muted-foreground">{buckets.crossing.length} registro(s) de resultado atravessam a troca de versão (ou são anteriores ao início) e não entram em nenhuma versão — sem dado diário, não há como dividi-los.</p>}
      </section>

      <section aria-label="Alterações" className="space-y-3">
        <h4 className="flex items-center gap-2 text-sm font-semibold"><History className="h-4 w-4" />Alterações ({changes.length})</h4>
        {!changes.length && <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Nenhuma alteração registrada ainda.</p>}
        {grouped.filter((g) => g.changes.length).map((g) => (
          <div key={g.version.number} className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">{g.version.label} · {br(g.version.start)} a {g.version.end ? br(g.version.end) : "hoje"}</p>
            <ol className="space-y-2 border-l-2 border-primary/30 pl-3">
              {g.changes.map((c) => (
                <li key={c.id} className="rounded-lg border p-3 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium">{CATEGORY_LABEL[c.category] ?? c.category}{c.field_label ? ` · ${c.field_label}` : ""}{c.version_id && <span className="ml-1.5 rounded bg-primary/15 px-1.5 py-0.5 text-[11px] text-primary">iniciou nova versão</span>}</p>
                      <p className="text-xs text-muted-foreground">{br(c.changed_on)} · {LEVEL_LABEL[c.target_level]}{c.target_name ? `: ${c.target_name}` : ""} · {ORIGIN_LABEL[c.origin] ?? c.origin}{c.created_by_name ? ` · ${c.created_by_name}` : ""}</p>
                    </div>
                    {(c.origin === "meta_ads" || c.origin === "manual") && <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label="Remover registro" disabled={busy} onClick={() => remove(c.id)}><Trash2 className="h-4 w-4" /></Button>}
                  </div>
                  <dl className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
                    <div><dt className="text-muted-foreground">Antes</dt><dd className="whitespace-pre-wrap break-words">{c.old_value ?? "não informado"}</dd></div>
                    <div><dt className="text-muted-foreground">Depois</dt><dd className="whitespace-pre-wrap break-words font-medium">{c.new_value ?? "não informado"}</dd></div>
                  </dl>
                  {c.notes && <p className="mt-2 whitespace-pre-wrap break-words text-xs"><span className="text-muted-foreground">Observações: </span>{c.notes}</p>}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </section>

      <RegisterChangeDialog open={registering} onOpenChange={setRegistering} campaign={campaign} sets={sets} ads={ads} />
      <NewVersionDialog open={versioning} onOpenChange={setVersioning} campaign={campaign} />
    </div>
  );
}

const field = "h-11 w-full rounded-md border bg-background px-2 text-sm";

function RegisterChangeDialog({ open, onOpenChange, campaign, sets, ads }: { open: boolean; onOpenChange: (v: boolean) => void; campaign: CampaignEvolutionProps["campaign"]; sets: Named[]; ads: CampaignEvolutionProps["ads"] }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [level, setLevel] = useState<ChangeLevel>("campanha");
  const [setId, setSetId] = useState("");
  const [adId, setAdId] = useState("");
  const [category, setCategory] = useState<ChangeCategory>("video");
  const [newVersion, setNewVersion] = useState(false);
  const [error, setError] = useState("");
  const submit = (f: FormData) => {
    setError("");
    start(async () => {
      const r = await registerCampaignChangeAction({
        campaignId: campaign.id, level, adSetId: level === "campanha" ? null : setId || null, creativeId: level === "anuncio" ? adId || null : null,
        category, fieldLabel: String(f.get("fieldLabel") || ""), oldValue: String(f.get("oldValue") || ""), newValue: String(f.get("newValue") || ""),
        notes: String(f.get("notes") || ""), changedOn: String(f.get("changedOn") || ""),
        newVersion: newVersion ? { label: String(f.get("versionLabel") || ""), notes: String(f.get("versionNotes") || "") } : null,
      });
      if (r.error) { setError(r.error); return; }
      toast.success(r.success ?? "Alteração registrada.");
      onOpenChange(false); setNewVersion(false); router.refresh();
    });
  };
  const setAds = ads.filter((a) => a.ad_set_id === setId);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader><DialogTitle>Registrar alteração</DialogTitle><DialogDescription>Para mudanças feitas direto no Meta Ads em {campaign.name}. A campanha continua a mesma; nenhum resultado é alterado.</DialogDescription></DialogHeader>
        <form action={submit} className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="chg-level">O que foi alterado</Label><select id="chg-level" className={field} value={level} onChange={(e) => setLevel(e.target.value as ChangeLevel)}><option value="campanha">Campanha</option><option value="conjunto">Conjunto</option><option value="anuncio">Anúncio</option></select></div>
          <div className="space-y-1"><Label htmlFor="chg-cat">Tipo da alteração</Label><select id="chg-cat" className={field} value={category} onChange={(e) => setCategory(e.target.value as ChangeCategory)}>{CHANGE_CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          {level !== "campanha" && <div className="space-y-1"><Label htmlFor="chg-set">Conjunto</Label><select id="chg-set" className={field} value={setId} onChange={(e) => { setSetId(e.target.value); setAdId(""); }} required><option value="">Selecione</option>{sets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>}
          {level === "anuncio" && <div className="space-y-1"><Label htmlFor="chg-ad">Anúncio</Label><select id="chg-ad" className={field} value={adId} onChange={(e) => setAdId(e.target.value)} required disabled={!setId}><option value="">{setId ? "Selecione" : "Escolha o conjunto"}</option>{setAds.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>}
          <div className="space-y-1"><Label htmlFor="chg-date">Data da alteração</Label><Input id="chg-date" name="changedOn" type="date" className="h-11" required defaultValue={todaySP()} max={todaySP()} /></div>
          <div className="space-y-1"><Label htmlFor="chg-field">Campo (opcional)</Label><Input id="chg-field" name="fieldLabel" className="h-11" maxLength={200} placeholder="Ex.: Vídeo do anúncio" /></div>
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="chg-old">Informação anterior</Label><Textarea id="chg-old" name="oldValue" rows={2} maxLength={4000} placeholder="Ex.: Vídeo depoimento cliente (novembro)" /></div>
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="chg-new">Nova informação</Label><Textarea id="chg-new" name="newValue" rows={2} maxLength={4000} placeholder="Ex.: Vídeo de Natal 30s" /></div>
          <div className="space-y-1 sm:col-span-2"><Label htmlFor="chg-notes">Observações</Label><Textarea id="chg-notes" name="notes" rows={2} maxLength={4000} /></div>
          <label className="flex min-h-11 items-start gap-2 rounded-md border p-3 text-sm sm:col-span-2"><input type="checkbox" className="mt-1 h-4 w-4 accent-primary" checked={newVersion} onChange={(e) => setNewVersion(e.target.checked)} /><span>Esta alteração inicia uma <b>nova versão</b> da estratégia a partir desta data (a campanha continua a mesma; os resultados passam a ser comparados por versão).</span></label>
          {newVersion && <><div className="space-y-1"><Label htmlFor="chg-vlabel">Nome da versão (opcional)</Label><Input id="chg-vlabel" name="versionLabel" className="h-11" maxLength={120} placeholder="Ex.: Dezembro — vídeo novo + público 25-45" /></div><div className="space-y-1"><Label htmlFor="chg-vnotes">Resumo da versão (opcional)</Label><Input id="chg-vnotes" name="versionNotes" className="h-11" maxLength={2000} /></div></>}
          {error && <p className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive sm:col-span-2" role="alert">{error}</p>}
          <DialogFooter className="gap-2 sm:col-span-2"><Button type="button" variant="outline" className="h-11" onClick={() => onOpenChange(false)}>Cancelar</Button><Button className="h-11" disabled={busy}>{busy ? "Salvando…" : "Registrar alteração"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NewVersionDialog({ open, onOpenChange, campaign }: { open: boolean; onOpenChange: (v: boolean) => void; campaign: CampaignEvolutionProps["campaign"] }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  const submit = (f: FormData) => {
    setError("");
    start(async () => {
      const r = await createCampaignVersionAction({ campaignId: campaign.id, startsOn: String(f.get("startsOn") || ""), label: String(f.get("label") || ""), notes: String(f.get("notes") || "") });
      if (r.error) { setError(r.error); return; }
      toast.success(r.success ?? "Versão criada."); onOpenChange(false); router.refresh();
    });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Nova versão da estratégia</DialogTitle><DialogDescription>A versão anterior termina no dia anterior. A campanha e os resultados continuam os mesmos.</DialogDescription></DialogHeader>
        <form action={submit} className="grid gap-3">
          <div className="space-y-1"><Label htmlFor="ver-start">Começa em</Label><Input id="ver-start" name="startsOn" type="date" className="h-11" required max={todaySP()} defaultValue={todaySP()} /></div>
          <div className="space-y-1"><Label htmlFor="ver-label">Nome (opcional)</Label><Input id="ver-label" name="label" className="h-11" maxLength={120} /></div>
          <div className="space-y-1"><Label htmlFor="ver-notes">O que mudou (opcional)</Label><Textarea id="ver-notes" name="notes" rows={3} maxLength={2000} /></div>
          {error && <p className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{error}</p>}
          <DialogFooter className="gap-2"><Button type="button" variant="outline" className="h-11" onClick={() => onOpenChange(false)}>Cancelar</Button><Button className="h-11" disabled={busy}>{busy ? "Salvando…" : "Criar versão"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
