import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ResultsPeriodBadge, ResultsPeriodNotes, ResultsPeriodPicker } from "./results-period-picker";
import { resolveResultsRange, resultsCaption } from "@/lib/clt/results-period";

/** “Período dos resultados” — opções, mês com dados, datas personalizadas, avisos e layout que empilha no celular. */
const noop = () => undefined;

describe("ResultsPeriodPicker", () => {
  it("opções do pedido + outros meses com dados; padrão “Este mês”", () => {
    const html = renderToStaticMarkup(<ResultsPeriodPicker id="p" value={{ kind: "this_month" }} onChange={noop} custom={{ from: "", to: "" }} onCustom={noop} currentMonth="2026-12" months={["2026-12", "2026-11", "2026-10"]} />);
    expect(html).toContain("Período dos resultados");
    for (const label of ["Este mês", "Mês anterior", "Campanha completa (acumulado)", "Período personalizado"]) expect(html).toContain(label);
    // Outubro aparece como mês extra; dezembro/novembro já são “Este mês”/“Mês anterior”.
    expect(html).toContain('value="m:2026-10"');
    expect(html).not.toContain('value="m:2026-11"');
    expect(html).toMatch(/<option value="this_month" selected="">/);
    expect(html).not.toContain('type="date"');
  });

  it("personalizado mostra data inicial e final; no modo compacto empilha no celular e alinha no computador", () => {
    const html = renderToStaticMarkup(<ResultsPeriodPicker compact id="p" value={{ kind: "custom", from: "2026-11-15", to: "2026-12-09" }} onChange={noop} custom={{ from: "2026-11-15", to: "2026-12-09" }} onCustom={noop} currentMonth="2026-12" />);
    expect(html).toContain("Data inicial");
    expect(html).toContain('value="2026-11-15"');
    expect(html).toContain("flex-col");
    expect(html).toContain("sm:flex-row");
  });

  it("selo discreto e avisos: sem resultados, parciais, sobreposição", () => {
    expect(renderToStaticMarkup(<ResultsPeriodBadge caption={resultsCaption(resolveResultsRange({ kind: "all" }, "2026-12"))} />)).toMatch(/acumulado/i);
    const html = renderToStaticMarkup(<ResultsPeriodNotes range={resolveResultsRange({ kind: "this_month" }, "2026-12")} rows={0} partial={2} superseded={1} conflicts={1} />);
    expect(html).toContain("Sem resultados registrados neste período.");
    expect(html).toContain("sem somar em dobro");
    expect(html).toContain("se sobrepõem parcialmente");
    const invalid = renderToStaticMarkup(<ResultsPeriodNotes range={resolveResultsRange({ kind: "custom", from: "2026-12-10", to: "2026-12-01" }, "2026-12")} rows={0} partial={0} />);
    expect(invalid).toMatch(/data final não pode ser antes/);
  });
});
