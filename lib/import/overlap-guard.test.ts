import { describe, expect, it } from "vitest";
import { parseImportInput } from "./parse";
import { validateImport } from "./validate";
import type { ExistingSnapshot } from "./types";

/**
 * Importação com estrutura nova + anúncio existente: antes, um período
 * SOBREPOSTO a outro já gravado era só um alerta confirmável ("os dois serão
 * mantidos") — e somava investimento/conversas em dobro. Agora bloqueia.
 */
const snap = (periods: ExistingSnapshot["periodMetrics"]): ExistingSnapshot => ({
  company: { id: "co", name: "AIV" },
  audiences: [],
  campaigns: [{ id: "cmp-1", name: "AIV | Mensagens", meta_campaign_id: "111" }],
  adSets: [{ id: "set-a", campaign_id: "cmp-1", name: "Público local", meta_adset_id: null }],
  ads: [{ id: "ad-1", ad_set_id: "set-a", name: "Anúncio vídeo", meta_ad_id: null }],
  legacyResultCampaignIds: [],
  periodMetrics: periods,
});
const TEXT = `Campanha: AIV | Mensagens
ID da campanha: 111
Conjunto: Público local
Anúncio: Anúncio vídeo
Investimento: 200
Conversas: 20
Anúncio: Anúncio novo
Investimento: 50`;
const bundle = () => { const r = parseImportInput(TEXT); if (!r.ok) throw new Error(r.error); return r.bundle; };

describe("importação com período — sem duplicar resultados", () => {
  it("período sobreposto a um importado diferente: ERRO (nada é gravado)", () => {
    const p = validateImport(bundle(), snap([{ creative_id: "ad-1", period_start: "2026-11-01", period_end: "2026-11-15", source: "import" }]), { today: "2026-12-03", period: { start: "2026-11-01", end: "2026-11-30" } });
    expect(p.mode).toBe("import");
    expect(p.canImport).toBe(false);
    expect(p.issues.find((i) => i.id.startsWith("ad-period-overlap"))).toMatchObject({ level: "error" });
  });

  it("mesmo período já importado: permitido e marcado como 'substituir'; anúncio novo = 'adicionar'", () => {
    const p = validateImport(bundle(), snap([{ creative_id: "ad-1", period_start: "2026-11-01", period_end: "2026-11-30", source: "import" }]), { today: "2026-12-03", period: { start: "2026-11-01", end: "2026-11-30" } });
    expect(p.canImport).toBe(true);
    const ads = p.campaigns[0].adSets[0].ads;
    expect(ads.map((a) => [a.name, a.action, a.resultAction])).toEqual([["Anúncio vídeo", "update", "substituir"], ["Anúncio novo", "create", "adicionar"]]);
  });

  it("atualização manual INTEIRA dentro do período importado não bloqueia (o importado prevalece, sem dupla contagem)", () => {
    const p = validateImport(bundle(), snap([{ creative_id: "ad-1", period_start: "2026-11-10", period_end: "2026-11-20", source: "manual_update" }]), { today: "2026-12-03", period: { start: "2026-11-01", end: "2026-11-30" } });
    expect(p.canImport).toBe(true);
  });

  it("atualização manual que atravessa a borda do período: bloqueia (somaria em dobro)", () => {
    const p = validateImport(bundle(), snap([{ creative_id: "ad-1", period_start: "2026-11-20", period_end: "2026-12-02", source: "manual_update" }]), { today: "2026-12-03", period: { start: "2026-11-01", end: "2026-11-30" } });
    expect(p.canImport).toBe(false);
  });
});
