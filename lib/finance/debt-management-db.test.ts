import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

/**
 * Migration 20261222100000 (cancelar série, quitar, amortizar, estornar,
 * cartão e categoria vinculada) sobre as migrations REAIS do Financeiro,
 * num Postgres embutido — nenhum dado real é usado.
 */
const migration = (name: string) => readFileSync(join(__dirname, "../../supabase/migrations", name), "utf8");
const JR = "11111111-1111-1111-1111-111111111111";
const GUI = "22222222-2222-2222-2222-222222222222";
const uuid = () => crypto.randomUUID();
const MONTHS = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];

/** Banco com as migrations aplicadas uma vez; cada teste parte de uma cópia limpa. */
let snapshot: Promise<File | Blob> | null = null;
async function migrated() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated nologin; create role anon nologin;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema public, auth to authenticated, anon;
    create table public.profiles (id uuid primary key, name text not null);
    create table public.spaces (id uuid primary key default gen_random_uuid(), name text not null, slug text not null,
      type text not null, owner_id uuid not null references public.profiles(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now());
    create table public.space_members (space_id uuid, user_id uuid);
    create table public.clients (id uuid primary key default gen_random_uuid());
    create table public.client_services (id uuid primary key default gen_random_uuid());
    create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
    create function public.has_module_permission(p uuid, m text, a text) returns boolean language sql stable security definer as $$
      select exists (select 1 from public.spaces where id = p and owner_id = auth.uid())
          or exists (select 1 from public.space_members where space_id = p and user_id = auth.uid()) $$;
    insert into public.profiles values ('${JR}', 'Ricardo Júnior'), ('${GUI}', 'Guilherme');
    grant select on public.spaces, public.profiles to authenticated;
  `);
  const NEW = "20261222100000_financial_debt_management.sql";
  for (const m of ["007_financial.sql", "023_partner_expenses.sql", "20261110100000_financial_personal_link.sql", "20261111100000_financial_payment_undo.sql", "20261113100000_installments_credit_cards.sql"]) await db.exec(migration(m));
  await db.exec(`
    create table public.domains (domain text, financial_origin_id uuid);
    create unique index uq_financial_charges_origin_due on public.financial_charges (origin_id, due_date);
    create unique index uq_financial_charges_origin_competency on public.financial_charges (origin_id, competency_date)
      where status = 'ativo' and installment_number is null and competency_date is not null;`);
  await db.exec(migration(NEW));
  await db.exec(migration(NEW)); // idempotente
  const dump = await db.dumpDataDir("none");
  await db.close();
  return dump;
}

async function setup() {
  snapshot ??= migrated();
  const db = new PGlite({ loadDataDir: await snapshot });

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  const id = async (sql: string, params: unknown[] = []) => (await q<{ id: string }>(sql, params))[0].id;
  const as = (user: string) => db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [user]);
  await as(JR);
  const pes = await id(`insert into spaces (name, slug, type, owner_id) values ('Pessoal', 'pessoal', 'personal', '${JR}') returning id`);
  const biz = await id(`insert into spaces (name, slug, type, owner_id) values ('Visionário Dev', 'visionario-dev', 'business', '${JR}') returning id`);
  const tik = await id(`insert into spaces (name, slug, type, owner_id) values ('TikTok', 'tiktok', 'tiktok', '${JR}') returning id`);
  await db.exec(`insert into space_members values ('${biz}', '${GUI}')`);
  const account = (space: string, name: string) =>
    id(`insert into financial_accounts (space_id, name, initial_balance, initial_balance_date, created_by) values ($1, $2, 5000, '2026-01-01', '${JR}') returning id`, [space, name]);
  const nubank = await account(pes, "Nubank");
  const bizAccount = await account(biz, "Caixa PJ");
  const card = await id(`insert into credit_cards (space_id, name, closing_day, due_day, created_by) values ($1, 'Roxinho', 20, 27, '${JR}') returning id`, [pes]);

  const balance = async (accountId = nubank) =>
    Number((await q<{ b: string }>(`select a.initial_balance - coalesce(sum(p.amount), 0) as b from financial_accounts a left join financial_payments p on p.account_id = a.id where a.id = $1 group by a.id`, [accountId]))[0].b);
  /** 12x de 125 = 1.500, vencendo todo dia 10 de 2027. */
  const loan = async (space = pes, amounts: number[] = Array(12).fill(125), name = "Empréstimo", category: string | null = null) => {
    const origin = await id(`insert into financial_origins (space_id, kind, origin_type, description, installment_count, category_id, created_by) values ($1, 'saida', 'parcelado', $2, $3, $4, '${JR}') returning id`, [space, name, amounts.length, category]);
    const ids: string[] = [];
    for (let i = 0; i < amounts.length; i++) {
      ids.push(await id(`insert into financial_charges (space_id, origin_id, kind, description, installment_number, installment_total, original_amount, due_date, competency_date, category_id, created_by)
        values ($1, $2, 'saida', $3, $4, $5, $6, $7::date, date_trunc('month', $7::date)::date, $8, '${JR}') returning id`,
        [space, origin, `${name} (${i + 1}/${amounts.length})`, i + 1, amounts.length, amounts[i], `2027-${MONTHS[i]}-10`, category]));
    }
    return { origin, ids };
  };
  const single = async (space: string, description: string, amount: number, type = "unico") => {
    const origin = await id(`insert into financial_origins (space_id, kind, origin_type, description, recurrence_frequency, created_by) values ($1, 'saida', $3, $2, $4, '${JR}') returning id`, [space, description, type, type === "recorrente" ? "mensal" : null]);
    const charge = await id(`insert into financial_charges (space_id, origin_id, kind, description, original_amount, due_date, competency_date, created_by) values ($1, $2, 'saida', $3, $4, '2027-01-05', '2027-01-01', '${JR}') returning id`, [space, origin, description, amount]);
    return { origin, charge };
  };
  const rpc = async <T = Record<string, unknown>>(sql: string, params: unknown[]) => (await q<{ r: T }>(sql, params))[0].r;
  type R = { event_id: string; duplicate: boolean; paid: number; discount: number; addition: number; balance_before: number; balance_after: number; affected: number; cancelled: number };
  const src = (type: string, sid?: string, extra: object = {}) => JSON.stringify({ type, id: sid, ...extra });
  const pay = (charge: string, amount: number, acc: string | null = nubank) => rpc<{ payment_id: string }>(`select fin_register_payment($1, $2, '2026-12-20', 'pix', $3, false) as r`, [charge, amount, acc]);
  const cancel = (origin: string, mode: string, charge: string | null = null, refund = false, expected: number | null = null, req = uuid()) =>
    rpc<R>(`select fin_cancel_series($1, $2, $3, $4, $5, $6) as r`, [origin, charge, mode, refund, expected, req]);
  const settle = (origin: string, amount: number, expected: number, source = src("account", nubank), req = uuid()) =>
    rpc<R>(`select fin_debt_settle($1, $2, '2026-12-22', 'pix', $3::jsonb, $4, $5) as r`, [origin, amount, source, expected, req]);
  const amortize = (origin: string, amount: number, mode: string, rows: object[], expected: number, opts: { source?: string; allow?: boolean; req?: string } = {}) =>
    rpc<R>(`select fin_debt_amortize($1, $2, '2026-12-22', 'pix', $3::jsonb, $4, $5::jsonb, $6, $7, $8) as r`,
      [origin, amount, opts.source ?? src("account", nubank), mode, JSON.stringify(rows), opts.allow ?? false, expected, opts.req ?? uuid()]);
  const payCharges = (origin: string, ids: string[], expected: number, source = src("account", nubank), amount: number | null = null, doSettle = false) =>
    rpc<R>(`select fin_debt_pay_charges($1, $2, $3, $4, '2026-12-22', 'pix', $5::jsonb, $6, $7) as r`, [origin, ids, amount, doSettle, source, expected, uuid()]);
  const reverse = (event: string) => rpc(`select fin_debt_reverse_event($1) as r`, [event]);
  const rows = (origin: string) =>
    q<{ id: string; n: number; amount: number; due: string; status: string; paid: number; closed: boolean }>(`
      select id, installment_number as n, amount::float8 as amount, due_date::text as due, status, fin_charge_paid(id)::float8 as paid, closure_event_id is not null as closed
        from financial_charges where origin_id = $1 order by due_date, installment_number`, [origin]);
  const open = async (origin: string) => (await rows(origin)).filter((r) => r.status === "ativo" && r.amount > r.paid);
  const openTotal = async (space = pes) =>
    Number((await q<{ t: number }>(`select coalesce(sum(amount - fin_charge_paid(id)), 0)::float8 as t from financial_charges where space_id = $1 and status = 'ativo'`, [space]))[0].t);
  const expense = async (month: string, space = pes) =>
    Number((await q<{ t: number }>(`select coalesce(sum(amount), 0)::float8 as t from financial_charges where space_id = $1 and status = 'ativo' and to_char(competency_date, 'YYYY-MM') = $2`, [space, month]))[0].t);
  return { db, q, id, as, pes, biz, tik, nubank, bizAccount, card, balance, loan, single, src, pay, cancel, settle, amortize, payCharges, reverse, rows, open, openTotal, expense };
}

describe("cancelamento", () => {
  it("cancela só uma parcela; e esta com as próximas", async () => {
    const t = await setup();
    const { origin, ids } = await t.loan();
    expect(await t.cancel(origin, "esta", ids[2], false, 125)).toMatchObject({ affected: 1, cancelled: 125 });
    expect(await t.openTotal()).toBe(1375);
    expect(await t.cancel(origin, "proximas", ids[9])).toMatchObject({ affected: 3, cancelled: 375 });
    expect((await t.open(origin)).map((r) => r.n)).toEqual([1, 2, 4, 5, 6, 7, 8, 9]);
  });

  it("empréstimo duplicado: cancela tudo de uma vez, preserva pagas e não toca no outro", async () => {
    const t = await setup();
    const a = await t.loan();
    const b = await t.loan();
    await t.pay(b.ids[0], 125);
    await t.pay(b.ids[1], 50);
    expect(await t.cancel(b.origin, "tudo", null, false, 1325)).toMatchObject({ affected: 11, cancelled: 1325 });
    const rb = await t.rows(b.origin);
    expect(rb[0]).toMatchObject({ status: "ativo", amount: 125, paid: 125 });
    expect(rb[1]).toMatchObject({ status: "ativo", amount: 50, paid: 50 }); // parcial: fica o que foi pago
    expect(await t.open(b.origin)).toHaveLength(0);
    expect(await t.open(a.origin)).toHaveLength(12);
    expect(await t.balance()).toBe(4825); // pagamentos preservados
  });

  it("pagamentos errados: estorno explícito junto do cancelamento devolve o valor", async () => {
    const t = await setup();
    const { origin, ids } = await t.loan();
    await t.pay(ids[0], 125);
    await expect(t.cancel(origin, "pendentes", null, true)).rejects.toThrow(/estorno em conjunto/);
    await t.cancel(origin, "tudo", null, true, 1500);
    expect(await t.balance()).toBe(5000);
    expect(await t.openTotal()).toBe(0);
    expect(await t.q(`select 1 from financial_payment_reversals where mode = 'devolvido'`)).toHaveLength(1);
  });

  it("recorrência completa: para de gerar; desfazer reativa; valor mudou desde a prévia → recusa", async () => {
    const t = await setup();
    const { origin, charge } = await t.single(t.pes, "Internet", 100, "recorrente");
    await expect(t.cancel(origin, "tudo", null, false, 999)).rejects.toThrow(/mudaram desde a prévia/);
    const active = async () => (await t.q<{ is_active: boolean }>(`select is_active from financial_origins where id = $1`, [origin]))[0].is_active;
    await t.cancel(origin, "pendentes");
    expect(await active()).toBe(true); // só o que já foi gerado
    const r = await t.cancel(origin, "tudo");
    expect(await active()).toBe(false);
    await t.reverse(r.event_id);
    expect(await active()).toBe(true);
    await t.q(`insert into domains values ('site.com', $1)`, [origin]);
    await expect(t.cancel(origin, "proximas", charge)).rejects.toThrow(/site\.com/);
  });
});

describe("quitação", () => {
  it("valor total: um pagamento, parcelas encerradas, sem contar de novo nos meses futuros", async () => {
    const t = await setup();
    const { origin, ids } = await t.loan();
    await t.pay(ids[0], 125);
    expect(await t.settle(origin, 1375, 1375)).toMatchObject({ paid: 1375, discount: 0, balance_after: 0, affected: 11 });
    expect(await t.balance()).toBe(3500);
    expect(await t.openTotal()).toBe(0);
    expect(await t.expense("2027-05")).toBe(0);
    expect(await t.expense("2026-12")).toBe(1375);
    expect((await t.rows(origin))[0]).toMatchObject({ status: "ativo", paid: 125 });
    await expect(t.settle(origin, 1, 0)).rejects.toThrow(/já está quitada/);
  });

  it("com desconto: 1.500 por 1.200 registra 1.200 pago e 300 de desconto; estorno devolve tudo", async () => {
    const t = await setup();
    const { origin } = await t.loan();
    const before = await t.rows(origin);
    const r = await t.settle(origin, 1200, 1500);
    expect(r).toMatchObject({ paid: 1200, discount: 300 });
    expect(await t.balance()).toBe(3800);
    const [ev] = await t.q<{ payment_id: string; payment_charge_id: string; source_label: string; payment_method: string; d: string }>(`select *, payment_date::text as d from financial_debt_events where id = $1`, [r.event_id]);
    expect(ev).toMatchObject({ source_label: "Nubank", payment_method: "pix", d: "2026-12-22" });
    expect((await t.q(`select original_amount::float8 as o, discount_amount::float8 as d, amount::float8 as a from financial_charges where id = $1`, [ev.payment_charge_id]))[0]).toEqual({ o: 1500, d: 300, a: 1200 });
    // O pagamento não se desfaz sozinho (as parcelas não voltariam).
    await expect(t.q(`select fin_undo_payment($1, true)`, [ev.payment_id])).rejects.toThrow(/estorne pela dívida/);
    await expect(t.q(`delete from financial_payments where id = $1`, [ev.payment_id])).rejects.toThrow(/estorne pela dívida/);
    await t.reverse(r.event_id);
    expect(await t.balance()).toBe(5000);
    expect(await t.rows(origin)).toEqual(before);
    expect(await t.openTotal()).toBe(1500);
    await expect(t.reverse(r.event_id)).rejects.toThrow(/já foi desfeita/);
  });

  it("clique repetido (mesma requisição) não paga duas vezes; saldo desatualizado é recusado", async () => {
    const t = await setup();
    const { origin } = await t.loan();
    const req = uuid();
    await t.settle(origin, 1500, 1500, undefined, req);
    expect(await t.settle(origin, 1500, 1500, undefined, req)).toMatchObject({ duplicate: true });
    expect(await t.balance()).toBe(3500);
    const other = await t.loan();
    await expect(t.settle(other.origin, 1000, 1400)).rejects.toThrow(/saldo devedor mudou/);
    expect(await t.balance()).toBe(3500);
  });

  it("dívida única com pagamento parcial: quita com desconto na própria cobrança e desfaz pelo pagamento", async () => {
    const t = await setup();
    const { origin, charge } = await t.single(t.pes, "Dívida — Ana", 1000);
    await t.pay(charge, 172);
    const r = await t.settle(origin, 700, 828);
    expect(r).toMatchObject({ discount: 128 });
    expect((await t.rows(origin))[0]).toMatchObject({ amount: 872, paid: 872 });
    const [ev] = await t.q<{ payment_id: string }>(`select payment_id from financial_debt_events where id = $1`, [r.event_id]);
    await t.q(`select fin_undo_payment($1, true)`, [ev.payment_id]);
    expect((await t.rows(origin))[0]).toMatchObject({ amount: 1000, paid: 172 });
    expect(await t.q(`select 1 from financial_debt_events where reversed_at is not null`)).toHaveLength(1);
  });
});

describe("amortização", () => {
  it("reduz o valor das parcelas (1.500 − 1.000 = 500), sem mexer nas pagas", async () => {
    const t = await setup();
    const { origin, ids } = await t.loan(undefined, Array(5).fill(300));
    const plan = ids.map((id, i) => ({ id, amount: 100, due_date: `2027-${MONTHS[i]}-10` }));
    await expect(t.amortize(origin, 1000, "valor", plan.slice(1), 1500)).rejects.toThrow(/não confere/);
    expect(await t.amortize(origin, 1000, "valor", plan, 1500)).toMatchObject({ balance_after: 500, paid: 1000 });
    expect((await t.open(origin)).map((r) => r.amount)).toEqual([100, 100, 100, 100, 100]);
    expect(await t.balance()).toBe(4000);
    expect(await t.openTotal()).toBe(500);
  });

  it("reduz a quantidade, com parcela paga e parcial preservadas; estorno restaura e respeita a ordem", async () => {
    const t = await setup();
    const { origin, ids } = await t.loan();
    await t.pay(ids[0], 125);
    await t.pay(ids[1], 25);
    const before = await t.rows(origin);
    const r = await t.amortize(origin, 1000, "quantidade", [
      { id: ids[2], amount: 125, due_date: "2027-03-10" }, { id: ids[3], amount: 125, due_date: "2027-04-10" }, { id: ids[4], amount: 100, due_date: "2027-05-10" },
    ], 1350);
    const after = await t.rows(origin);
    expect(after[0]).toMatchObject({ amount: 125, paid: 125, status: "ativo" });
    expect(after[1]).toMatchObject({ amount: 25, paid: 25, status: "ativo" });
    expect(await t.openTotal()).toBe(350);
    const p = await t.pay(ids[2], 125);
    await expect(t.reverse(r.event_id)).rejects.toThrow(/Desfaça-os primeiro/);
    await t.q(`select fin_undo_payment($1, true)`, [p.payment_id]);
    await t.reverse(r.event_id);
    expect(await t.rows(origin)).toEqual(before);
    expect(await t.balance()).toBe(4850);
  });

  it("ajuste manual: novas datas e parcela nova; diferença só com confirmação; paga não pode entrar", async () => {
    const t = await setup();
    const { origin, ids } = await t.loan(undefined, [500, 500, 500]);
    await t.pay(ids[0], 500);
    const before = await t.rows(origin);
    const plan = [{ id: ids[1], amount: 200, due_date: "2027-02-20" }, { id: ids[2], amount: 200, due_date: "2027-04-20" }, { id: null, amount: 120, due_date: "2027-02-10" }];
    await expect(t.amortize(origin, 500, "manual", plan, 1000)).rejects.toThrow(/não confere/);
    await expect(t.amortize(origin, 500, "manual", [{ id: ids[0], amount: 500, due_date: "2027-09-10" }], 1000)).rejects.toThrow(/inválida/);
    const r = await t.amortize(origin, 500, "manual", plan, 1000, { allow: true });
    expect(r).toMatchObject({ addition: 20, balance_after: 520 });
    expect((await t.open(origin)).map((x) => [x.due, x.amount])).toEqual([["2027-02-10", 120], ["2027-02-20", 200], ["2027-04-20", 200]]);
    await t.reverse(r.event_id);
    expect(await t.rows(origin)).toEqual(before);
  });

  it("nova parcela na data de uma encerrada antes: reabre a mesma e o estorno, na ordem, restaura tudo", async () => {
    const t = await setup();
    const { origin, ids } = await t.loan(undefined, [100, 100, 100, 100]);
    const before = await t.rows(origin);
    const a = await t.amortize(origin, 200, "quantidade", [{ id: ids[0], amount: 100, due_date: "2027-01-10" }, { id: ids[1], amount: 100, due_date: "2027-02-10" }], 400);
    const mid = await t.rows(origin);
    const b = await t.amortize(origin, 50, "manual", [{ id: ids[0], amount: 50, due_date: "2027-01-10" }, { id: ids[1], amount: 50, due_date: "2027-02-10" }, { id: null, amount: 50, due_date: "2027-03-10" }], 200);
    expect(await t.rows(origin)).toHaveLength(4);
    expect((await t.open(origin)).map((r) => r.id)).toEqual(ids.slice(0, 3));
    await expect(t.reverse(a.event_id)).rejects.toThrow(/Desfaça-os primeiro/);
    await t.reverse(b.event_id);
    expect(await t.rows(origin)).toEqual(mid);
    await t.reverse(a.event_id);
    expect(await t.rows(origin)).toEqual(before);
  });

  it("valor que cobre o saldo é direcionado à quitação; falha no pagamento desfaz tudo (atômico)", async () => {
    const t = await setup();
    const { origin, ids } = await t.loan(undefined, [100, 100]);
    const plan = [{ id: ids[0], amount: 100, due_date: "2027-01-10" }];
    await expect(t.amortize(origin, 200, "quantidade", plan, 200)).rejects.toThrow(/Quitar dívida/);
    const before = await t.rows(origin);
    await expect(t.amortize(origin, 100, "quantidade", plan, 200, { source: t.src("account", t.bizAccount) })).rejects.toThrow(/Conta financeira inválida/);
    expect(await t.rows(origin)).toEqual(before);
    expect(await t.q(`select 1 from financial_debt_events`)).toHaveLength(0);
  });
});

describe("cartão e pagamentos", () => {
  it("paga todas as pendentes, cada parcela com seu pagamento", async () => {
    const t = await setup();
    const { origin, ids } = await t.loan(undefined, [100, 100, 100]);
    await t.payCharges(origin, ids, 300);
    expect(await t.balance()).toBe(4700);
    expect((await t.rows(origin)).every((r) => r.paid === 100 && r.status === "ativo")).toBe(true);
    await expect(t.payCharges(origin, ids, 300)).rejects.toThrow(/já paga/);
  });

  it("quitar no cartão: entra só na fatura, não mexe na conta, compra protegida e estorno retira", async () => {
    const t = await setup();
    const { origin } = await t.loan();
    const r = await t.settle(origin, 1200, 1500, t.src("card", t.card, { first_month: "2027-01-01" }));
    expect(await t.balance()).toBe(5000);
    expect(await t.openTotal()).toBe(1200); // só a fatura
    const [p] = await t.q<{ id: string }>(`select id from credit_card_purchases`);
    await expect(t.q(`select card_cancel_purchase($1)`, [p.id])).rejects.toThrow(/pagou uma dívida/);
    await t.reverse(r.event_id);
    expect(await t.openTotal()).toBe(1500);
  });

  it("parcela no cartão: encerrada e lançada uma vez", async () => {
    const t = await setup();
    const { origin, ids } = await t.loan(undefined, [100, 100]);
    const r = await t.payCharges(origin, [ids[0]], 100, t.src("card", t.card, { first_month: "2027-01-01" }));
    expect(await t.openTotal()).toBe(200);
    await t.reverse(r.event_id);
    expect(await t.openTotal()).toBe(200);
    expect(await t.open(origin)).toHaveLength(2);
  });

  it("empresa quitada com conta pessoal e com cartão pessoal: categoria vinculada, estorno devolve", async () => {
    const t = await setup();
    const cat = await t.id(`insert into financial_categories (space_id, kind, name, created_by) values ($1, 'saida', 'Visionário Dev', '${JR}') returning id`, [t.pes]);
    await t.q(`select fin_link_category($1, $2)`, [cat, t.biz]);
    const a = await t.loan(t.biz, [100, 100]);
    const r = await t.settle(a.origin, 200, 200, t.src("personal_account", t.nubank));
    expect(await t.balance()).toBe(4800);
    expect((await t.q(`select category_id, description, amount::float8 as amount from financial_charges where space_id = $1`, [t.pes]))[0]).toEqual({ category_id: cat, description: "Visionário Dev · Quitação · Empréstimo", amount: 200 });
    await t.reverse(r.event_id);
    expect(await t.balance()).toBe(5000);
    expect(await t.openTotal(t.biz)).toBe(200);

    const b = await t.single(t.biz, "Hospedagem", 90);
    await t.payCharges(b.origin, [b.charge], 90, t.src("personal_card", t.card, { first_month: "2027-01-01" }));
    expect(await t.balance()).toBe(5000);
    expect((await t.q(`select category_id, total_amount::float8 as v from credit_card_purchases`))[0]).toEqual({ category_id: cat, v: 90 });
    const [bp] = await t.q<{ id: string }>(`select id from financial_payments where charge_id = $1`, [b.charge]);
    await t.q(`select fin_undo_payment($1, true)`, [bp.id]);
    expect(await t.q(`select 1 from credit_card_purchases where status = 'ativa'`)).toHaveLength(0);
    expect((await t.rows(b.origin))[0]).toMatchObject({ paid: 0, status: "ativo" });
  });
});

describe("categoria vinculada à empresa", () => {
  it("unifica 300 + 200 = 500 sem mudar valores, contas ou vínculo; troca e desvincula", async () => {
    const t = await setup();
    const payPersonal = async (space: string, name: string, amount: number) => {
      const c = await t.single(space, name, amount);
      await t.q(`select fin_pay_with_personal_account($1, $2, '2026-12-20', 'pix', $3, true)`, [c.charge, amount, t.nubank]);
    };
    await payPersonal(t.biz, "ChatGPT", 100);
    await payPersonal(t.biz, "Claude", 200);
    await payPersonal(t.tik, "Luz", 50);
    const cat = await t.id(`insert into financial_categories (space_id, kind, name, created_by) values ($1, 'saida', 'Visionario dev', '${JR}') returning id`, [t.pes]);
    const byCat = () => t.q(`select k.name, sum(c.amount)::float8 as total from financial_charges c join financial_categories k on k.id = c.category_id where c.space_id = $1 and c.status = 'ativo' group by k.name order by k.name`, [t.pes]);
    expect(await byCat()).toEqual([{ name: "Pagamentos da TikTok", total: 50 }, { name: "Pagamentos da Visionário Dev", total: 300 }]);
    const payments = () => t.q(`select id, amount, payment_date, account_id, notes, charge_id from financial_payments order by id`);
    const links = () => t.q(`select * from financial_personal_links order by id`);
    const [p0, l0] = [await payments(), await links()];

    await expect(t.q(`select fin_link_category($1, $2, true, '{}', 7)`, [cat, t.biz])).rejects.toThrow(/prévia/);
    expect((await t.q<{ r: object }>(`select fin_link_category($1, $2, true, '{}', 2) as r`, [cat, t.biz]))[0].r).toEqual({ linked: true, moved: 2 });
    expect(await payments()).toEqual(p0);
    expect(await links()).toEqual(l0);
    expect(await t.balance()).toBe(4650);
    await t.q(`insert into financial_origins (id, space_id, kind, origin_type, description, created_by) values ('99999999-9999-4999-8999-999999999999', $1, 'saida', 'unico', 'Manual', '${JR}')`, [t.pes]);
    await t.q(`insert into financial_charges (space_id, origin_id, kind, description, category_id, original_amount, due_date, created_by) values ($1, '99999999-9999-4999-8999-999999999999', 'saida', 'Manual', $2, 200, '2026-12-21', '${JR}')`, [t.pes, cat]);
    expect(await byCat()).toEqual([{ name: "Pagamentos da TikTok", total: 50 }, { name: "Visionario dev", total: 500 }]);

    await payPersonal(t.biz, "Figma", 10); // novo pagamento: automático, sem recriar a categoria antiga
    expect(await byCat()).toContainEqual({ name: "Visionario dev", total: 510 });

    const other = await t.id(`insert into financial_categories (space_id, kind, name, created_by) values ($1, 'saida', 'Outra', '${JR}') returning id`, [t.pes]);
    await expect(t.q(`select fin_link_category($1, $2)`, [other, t.biz])).rejects.toThrow(/já está vinculada/);
    await t.q(`select fin_link_category($1, $2)`, [cat, t.tik]); // altera o vínculo
    await t.q(`select fin_link_category($1, null)`, [cat]); // desvincula: lançamentos ficam
    expect(await byCat()).toContainEqual({ name: "Visionario dev", total: 510 });
    await payPersonal(t.biz, "Notion", 5);
    expect(await byCat()).toContainEqual({ name: "Pagamentos da Visionário Dev", total: 5 });
  });

  it("isolamento: outro usuário não vincula, não quita e não chama funções internas", async () => {
    const t = await setup();
    const { origin } = await t.loan();
    const cat = await t.id(`insert into financial_categories (space_id, kind, name, created_by) values ($1, 'saida', 'X', '${JR}') returning id`, [t.pes]);
    await t.as(GUI);
    await expect(t.settle(origin, 1500, 1500)).rejects.toThrow(/não encontrada/);
    await expect(t.q(`select fin_link_category($1, $2)`, [cat, t.biz])).rejects.toThrow(/não encontrada/);
    await t.db.exec(`set role authenticated`);
    expect(await t.q(`select 1 from financial_debt_events`)).toHaveLength(0);
    await expect(t.q(`select fin_close_charges('{}', null)`)).rejects.toThrow(/permission denied/);
    await expect(t.q(`insert into financial_debt_events (space_id, origin_id, event_type, request_id) values ($1, $2, 'quitacao', gen_random_uuid())`, [t.pes, origin])).rejects.toThrow(/permission denied/);
    await t.as(JR);
    expect(await t.settle(origin, 1500, 1500)).toMatchObject({ paid: 1500 }); // dono, pela API
  });
});
