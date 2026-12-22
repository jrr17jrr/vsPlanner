"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { linkCategoryAction, previewCategoryLinkAction, type CategoryLinkEntry, type CategoryLinkPreview } from "@/lib/supabase/debt-management-actions";
import { formatCurrency, formatDate } from "@/lib/format";
import type { FinancialCategory } from "@/types/database.types";

export type CompanyOption = { id: string; name: string };
const NONE = "__nenhuma__";

/** Vincular/alterar/desvincular a empresa de uma categoria pessoal e unificar os lançamentos anteriores. */
export function CategoryLinkDialog({
  category,
  companies,
  categories,
  initialCompanyId,
  onOpenChange,
}: {
  category: Pick<FinancialCategory, "id" | "name" | "linked_space_id">;
  companies: CompanyOption[];
  categories: FinancialCategory[];
  initialCompanyId?: string;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const current = category.linked_space_id ?? null;
  const [companyId, setCompanyId] = useState<string | null>(initialCompanyId ?? current);
  const [merge, setMerge] = useState(true);
  const [loaded, setLoaded] = useState<{ companyId: string; preview?: CategoryLinkPreview; error?: string } | null>(null);
  const [extra, setExtra] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    previewCategoryLinkAction(category.id, companyId)
      .then((r) => { if (!cancelled) { setLoaded({ companyId, ...r }); setExtra([]); } })
      .catch(() => !cancelled && setLoaded({ companyId, error: "Não foi possível carregar a prévia." }));
    return () => { cancelled = true; };
  }, [category.id, companyId]);

  const ready = !companyId || loaded?.companyId === companyId;
  const preview = companyId && ready ? loaded?.preview : undefined;
  const taken = companyId ? categories.find((c) => c.linked_space_id === companyId && c.id !== category.id) : undefined;
  const moving: CategoryLinkEntry[] = preview && merge ? [...preview.auto, ...preview.other.filter((e) => extra.includes(e.id))] : [];
  const movingTotal = moving.reduce((s, e) => s + e.amount, 0);
  const nothing = companyId === current && moving.length === 0;
  const companyName = companies.find((c) => c.id === companyId)?.name;

  async function save() {
    setPending(true);
    const r = await linkCategoryAction(category.id, companyId, { merge, extraIds: extra, expectedMoved: merge ? moving.length : null });
    setPending(false);
    if (r.error) return void toast.error(r.error);
    toast.success(r.success);
    onOpenChange(false);
    router.refresh();
  }

  return (
    <Dialog open onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Vincular à empresa — {category.name}</DialogTitle>
          <DialogDescription>Despesas da empresa pagas com suas contas ou cartões pessoais entram nesta categoria automaticamente. O financeiro da empresa não muda.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label>Empresa vinculada</Label>
            <Select value={companyId ?? NONE} onValueChange={(v) => setCompanyId(v === NONE ? null : v)} disabled={pending}>
              <SelectTrigger aria-label="Empresa vinculada"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Nenhuma (sem vínculo)</SelectItem>
                {companies.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {taken && <p className="text-xs text-destructive">{companyName} já está vinculada à categoria “{taken.name}”. Desvincule-a primeiro.</p>}
          </div>

          {!companyId && current && <p className="text-xs text-muted-foreground">Ao desvincular, os lançamentos já classificados continuam nesta categoria. Novos pagamentos voltam para a categoria automática da empresa.</p>}

          {companyId && !taken && (
            <>
              <label className="flex items-start justify-between gap-3 rounded-lg border border-border p-3 text-sm">
                <span><span className="font-medium">Unificar pagamentos anteriores</span><span className="block text-xs text-muted-foreground">Só a categoria muda: data, valor, descrição, conta e vínculo com a empresa ficam iguais.</span></span>
                <Switch checked={merge} onCheckedChange={setMerge} disabled={pending} aria-label="Unificar pagamentos anteriores" />
              </label>
              {!ready ? <p className="text-xs text-muted-foreground">Carregando prévia…</p> : loaded?.error ? <p className="text-xs text-destructive">{loaded.error}</p> : preview && merge && (
                <div className="flex flex-col gap-3">
                  <dl className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-muted/30 p-3 text-sm sm:grid-cols-3">
                    <div><dt className="text-xs text-muted-foreground">{category.name} hoje</dt><dd className="font-semibold tabular-nums">{formatCurrency(preview.currentTotal)}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">Entram ({moving.length})</dt><dd className="font-semibold tabular-nums">{formatCurrency(movingTotal)}</dd></div>
                    <div><dt className="text-xs text-muted-foreground">Depois da unificação</dt><dd className="font-semibold tabular-nums text-success">{formatCurrency(preview.currentTotal + movingTotal)}</dd></div>
                  </dl>
                  {preview.auto.length > 0 ? (
                    <div>
                      <p className="mb-1 text-xs font-medium">De “{preview.autoCategoryName}”</p>
                      <ul className="max-h-44 divide-y divide-border overflow-y-auto rounded-lg border border-border text-xs">
                        {preview.auto.map((e) => <li key={e.id} className="flex justify-between gap-2 px-3 py-1.5"><span className="min-w-0 truncate">{formatDate(e.date)} · {e.description}</span><span className="shrink-0 font-medium tabular-nums">{formatCurrency(e.amount)}</span></li>)}
                      </ul>
                    </div>
                  ) : <p className="text-xs text-muted-foreground">Nenhum lançamento em “{preview.autoCategoryName}”.</p>}
                  {preview.other.length > 0 && (
                    <div>
                      <p className="mb-1 text-xs font-medium">Pagamentos de {companyName} em outras categorias (marque os que quer trazer)</p>
                      <ul className="max-h-44 divide-y divide-border overflow-y-auto rounded-lg border border-border text-xs">
                        {preview.other.map((e) => (
                          <li key={e.id}><label className="flex items-center gap-2 px-3 py-1.5">
                            <Checkbox checked={extra.includes(e.id)} onCheckedChange={(v) => setExtra((x) => (v === true ? [...x, e.id] : x.filter((i) => i !== e.id)))} disabled={pending} />
                            <span className="min-w-0 flex-1 truncate">{formatDate(e.date)} · {e.description} <span className="text-muted-foreground">({e.categoryName})</span></span>
                            <span className="shrink-0 font-medium tabular-nums">{formatCurrency(e.amount)}</span>
                          </label></li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>Cancelar</Button>
          <Button onClick={save} disabled={pending || !ready || !!taken || nothing || (!!companyId && !!loaded?.error)}>
            {pending ? "Salvando…" : !companyId ? "Desvincular" : moving.length > 0 ? `Vincular e unificar ${moving.length}` : "Salvar vínculo"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
