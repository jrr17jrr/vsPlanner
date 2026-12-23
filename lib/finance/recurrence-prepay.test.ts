import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Supa } from "@/lib/supabase/finance-core";

/** Pagamento antecipado: `materializeOccurrence` cria só a competência pedida e nunca duplica. */
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => null }));
const { materializeOccurrence } = await import("@/lib/supabase/finance-core");

beforeAll(() => vi.useFakeTimers({ now: new Date("2026-12-23T15:00:00Z"), toFake: ["Date"] }));
afterAll(() => vi.useRealTimers());

type Row = Record<string, unknown>;
const baseOrigin: Row = { id: "o", space_id: "s", kind: "saida", origin_type: "recorrente", description: "Internet", is_active: true, recurrence_frequency: "mensal", recurrence_interval: null, recurrence_day: 28, recurrence_amount: 110, recurrence_end_type: "nunca" };
const occ = (id: string, due: string, status = "ativo"): Row => ({ id, space_id: "s", origin_id: "o", due_date: due, competency_date: `${due.slice(0, 7)}-01`, original_amount: 100, status, created_at: due });

function fake(charges: Row[], origin: Row = baseOrigin, raceWith?: Row) {
  const inserted: Row[] = [];
  const from = (table: string) => {
    const where: [string, unknown][] = [];
    let row: Row | null = null;
    const match = () => (table === "financial_origins" ? [origin] : charges).filter((r) => where.every(([k, v]) => r[k] === v));
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => (where.push([k, v]), q),
      order: async () => ({ data: [...match()], error: null }),
      maybeSingle: async () => ({ data: match()[0] ?? null, error: null }),
      insert: (r: Row) => ((row = r), q),
      single: async () => {
        if (raceWith) return charges.push(raceWith), { data: null, error: { code: "23505", message: "duplicate" } };
        const created = { ...row, id: "novo", status: "ativo" };
        charges.push(created);
        inserted.push(created);
        return { data: { id: "novo" }, error: null };
      },
    };
    return q;
  };
  return { client: { from } as unknown as Supa, inserted };
}
const run = (f: ReturnType<typeof fake>, due: string, space = "s") => materializeOccurrence(f.client, space, "u", "o", due);

describe("materializeOccurrence", () => {
  it("cria a competência prevista com o valor atual e, repetido, devolve a mesma", async () => {
    const f = fake([occ("dez", "2026-12-28")]);
    expect(await run(f, "2027-05-28")).toEqual({ id: "novo" });
    expect(f.inserted).toMatchObject([{ due_date: "2027-05-28", competency_date: "2027-05-01", original_amount: 110 }]);
    expect(await run(f, "2027-05-28")).toEqual({ id: "novo" });
    expect(f.inserted).toHaveLength(1);
  });
  it("já existente: usa a que existe; cancelada, fora da série, encerrada ou de outro espaço: recusa", async () => {
    const f = fake([occ("dez", "2026-12-28"), occ("jan", "2027-01-28"), occ("fev", "2027-02-28", "cancelado")]);
    expect(await run(f, "2027-01-28")).toEqual({ id: "jan" });
    expect((await run(f, "2027-02-28")).error).toMatch(/cancelada/);
    expect((await run(f, "2027-03-15")).error).toMatch(/não tem vencimento/);
    expect((await run(f, "2027-03-28", "outro")).error).toMatch(/não encontrada/);
    expect((await run(fake([occ("dez", "2026-12-28")], { ...baseOrigin, is_active: false }), "2027-03-28")).error).toMatch(/não tem vencimento/);
    expect(f.inserted).toHaveLength(0);
  });
  it("duas abas ao mesmo tempo: o índice único recusa e vale a da outra", async () => {
    expect(await run(fake([occ("dez", "2026-12-28")], baseOrigin, occ("outra-aba", "2027-05-28")), "2027-05-28")).toEqual({ id: "outra-aba" });
  });
});
