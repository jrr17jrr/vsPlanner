import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";

/** As Server Actions de verdade → funções do banco (parâmetros nomeados, como o PostgREST chama), num Postgres embutido. */
const state = vi.hoisted(() => ({ db: null as unknown as import("@electric-sql/pglite").PGlite, spaces: {} as Record<string, { id: string }> }));
const JR = "11111111-1111-1111-1111-111111111111";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/dal", () => ({ requireScopedModulePermission: async (scope: string) => ({ profile: { id: JR }, space: state.spaces[scope] }) }));
vi.mock("@/lib/supabase/finance-core", () => ({ revalidateFinancialViews: () => undefined }));
vi.mock("@/lib/supabase/financial-actions", () => ({ cancelChargeAction: async () => ({ success: "caminho antigo" }) }));
vi.mock("@/lib/supabase/server", () => {
  type Result = { data: unknown; error: { code?: string; message: string } | null };
  const run = async (sql: string, params: unknown[]): Promise<{ rows: Record<string, unknown>[]; error: Result["error"] }> => {
    try {
      return { rows: (await state.db.query<Record<string, unknown>>(sql, params)).rows, error: null };
    } catch (e) {
      return { rows: [], error: { code: (e as { code?: string }).code, message: (e as Error).message } };
    }
  };
  const date = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);
  const from = (table: string) => {
    const where: [string, unknown][] = [];
    let cols = "*";
    const exec = async (): Promise<Result> => {
      const filter = where.map(([c], i) => `${c}::text = $${i + 1}`).join(" and ");
      const r = await run(`select ${cols} from ${table}${filter ? ` where ${filter}` : ""}`, where.map(([, v]) => v));
      return { data: r.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, date(v)]))), error: r.error };
    };
    const q = {
      select: (c: string) => {
        cols = c;
        return q;
      },
      eq: (c: string, v: unknown) => {
        where.push([c, v]);
        return q;
      },
      maybeSingle: async () => {
        const r = await exec();
        return { data: (r.data as unknown[])[0] ?? null, error: r.error };
      },
      then: (ok: (r: Result) => unknown, fail: (e: unknown) => unknown) => exec().then(ok, fail),
    };
    return q;
  };
  const rpc = async (fn: string, args: Record<string, unknown>): Promise<Result> => {
    const keys = Object.keys(args);
    const r = await run(`select ${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`, keys.map((k) => args[k]));
    return { data: r.rows[0]?.r ?? null, error: r.error };
  };
  return { createSupabaseServerClient: async () => ({ from, rpc }) };
});

const { cancelSeriesAction, settleDebtAction, amortizeDebtAction, payInstallmentsAction, reverseDebtEventAction, previewCategoryLinkAction, linkCategoryAction } = await import(
  "@/lib/supabase/debt-management-actions"
);

const one = async (sql: string, params: unknown[] = []) => (await state.db.query<{ id: string }>(sql, params)).rows[0].id;
let personalAccount = "";
let bizOrigin = "";

async function loan(space: string, name: string) {
  const origin = await one(`insert into financial_origins (space_id, kind, origin_type, description, created_by) values ($1, 'saida', 'parcelado', $2, '${JR}') returning id`, [space, name]);
  const ids: string[] = [];
  for (let i = 1; i <= 4; i++) {
    ids.push(
      await one(
        `insert into financial_charges (space_id, origin_id, kind, description, installment_number, installment_total, original_amount, due_date, created_by) values ($1, $2, 'saida', $3, $4, 4, 100, $5, '${JR}') returning id`,
        [space, origin, `${name} (${i}/4)`, i, `2027-0${i}-10`]
      )
    );
  }
  return { origin, ids };
}
const details = (type: "account" | "personal_account", id: string) => ({ date: "2026-12-22", method: "pix" as const, requestId: crypto.randomUUID(), source: { type, id } });
const lastEvent = () => one(`select id from financial_debt_events order by created_at desc limit 1`);

beforeAll(async () => {
  const db = new PGlite();
  state.db = db;
  await db.exec(`create role authenticated nologin; create role anon nologin; create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select '${JR}'::uuid $$;
    create table profiles (id uuid primary key, name text);
    create table spaces (id uuid primary key default gen_random_uuid(), name text, slug text, type text, owner_id uuid, created_at timestamptz default now());
    create table clients (id uuid primary key); create table client_services (id uuid primary key); create table domains (domain text, financial_origin_id uuid);
    create function set_updated_at() returns trigger language plpgsql as $$ begin return new; end $$;
    create function has_module_permission(p uuid, m text, a text) returns boolean language sql stable as $$ select exists (select 1 from public.spaces where id = p) $$;
    insert into profiles values ('${JR}', 'Ricardo Júnior');`);
  const files = [
    "007_financial.sql", "023_partner_expenses.sql", "20261110100000_financial_personal_link.sql", "20261111100000_financial_payment_undo.sql",
    "20261113100000_installments_credit_cards.sql", "20261222100000_financial_debt_management.sql",
  ];
  for (const name of files) await db.exec(readFileSync(join(__dirname, "../../supabase/migrations", name), "utf8"));
  state.spaces.pessoal = { id: await one(`insert into spaces (name, slug, type, owner_id) values ('Pessoal', 'p', 'personal', '${JR}') returning id`) };
  state.spaces.visionario = { id: await one(`insert into spaces (name, slug, type, owner_id) values ('Visionário Dev', 'visionario-dev', 'business', '${JR}') returning id`) };
  personalAccount = await one(
    `insert into financial_accounts (space_id, name, initial_balance, initial_balance_date, created_by) values ($1, 'Nubank', 5000, '2026-01-01', '${JR}') returning id`,
    [state.spaces.pessoal.id]
  );
}, 60_000);

describe("Server Actions da gestão de dívidas", () => {
  it("paga, amortiza, quita, estorna e cancela", async () => {
    const { origin, ids } = await loan(state.spaces.pessoal.id, "Empréstimo");
    const base = { originId: origin };
    expect(
      await payInstallmentsAction("pessoal", { ...base, ...details("account", personalAccount), chargeIds: [ids[0]], amount: null, settle: false, expectedTotal: 100 })
    ).toEqual({ success: expect.stringContaining("Pagamento registrado") });
    const rows = ids.slice(1).map((id, i) => ({ id, amount: 50, dueDate: `2027-0${i + 2}-10` }));
    expect(
      await amortizeDebtAction("pessoal", { ...base, ...details("account", personalAccount), amount: 150, expectedBalance: 300, mode: "valor", allowDifference: false, rows })
    ).toEqual({ success: expect.stringMatching(/Amortização de R\$\s150,00.*R\$\s150,00/) });
    expect(await settleDebtAction("pessoal", { ...base, ...details("account", personalAccount), amount: 120, expectedBalance: 150 })).toEqual({
      success: expect.stringMatching(/desconto de R\$\s30,00/),
    });
    expect(await reverseDebtEventAction("pessoal", origin, await lastEvent())).toEqual({ success: expect.stringContaining("estornada") });
    expect(
      await cancelSeriesAction("pessoal", { ...base, chargeId: null, mode: "tudo", refundPayments: false, expectedTotal: 150, requestId: crypto.randomUUID() })
    ).toEqual({ success: expect.stringContaining("3 lançamento(s) cancelado(s)") });
  });

  it("recusa origem de outro financeiro e dados inválidos", async () => {
    bizOrigin = (await loan(state.spaces.visionario.id, "Da empresa")).origin;
    expect((await settleDebtAction("pessoal", { originId: bizOrigin, ...details("account", personalAccount), amount: 400, expectedBalance: 400 })).error).toMatch(/não encontrada/);
    expect((await settleDebtAction("visionario", { originId: bizOrigin, ...details("personal_account", personalAccount), amount: -1, expectedBalance: 400 })).error).toMatch(/valor pago/);
  });

  it("empresa paga com conta pessoal → prévia da unificação bate com o que o banco move", async () => {
    const paid = await settleDebtAction("visionario", { originId: bizOrigin, ...details("personal_account", personalAccount), amount: 400, expectedBalance: 400 });
    expect(paid).toEqual({ success: expect.stringContaining("quitada") });
    const cat = await one(`insert into financial_categories (space_id, kind, name, created_by) values ($1, 'saida', 'Visionario dev', '${JR}') returning id`, [state.spaces.pessoal.id]);
    const company = state.spaces.visionario.id;
    const { preview, error } = await previewCategoryLinkAction(cat, company);
    expect(error).toBeUndefined();
    expect(preview).toMatchObject({
      autoCategoryName: "Pagamentos da Visionário Dev", currentTotal: 0, other: [], auto: [{ amount: 400, categoryName: "Pagamentos da Visionário Dev" }],
    });
    expect((await linkCategoryAction(cat, company, { merge: true, extraIds: [], expectedMoved: 1 })).success).toContain("1 lançamento(s) unificado(s)");
    expect((await previewCategoryLinkAction(cat, company)).preview).toMatchObject({ currentTotal: 400, currentCount: 1, auto: [] });
    expect((await linkCategoryAction(cat, null, { merge: false, extraIds: [], expectedMoved: null })).success).toContain("desvinculada");
  });
});
