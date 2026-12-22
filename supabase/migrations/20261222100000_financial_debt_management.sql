-- =============================================================================
-- VSPlanner — Gestão de dívidas (cancelar série, quitar, amortizar, estornar),
-- pagamento com cartão e categoria pessoal vinculada à empresa.
-- Migration: 20261222100000_financial_debt_management.sql
-- Requer: 007, 023, 20261110100000, 20261111100000, 20261113100000 (já aplicadas).
--
-- ADITIVA e idempotente. NÃO altera nenhum lançamento, pagamento, categoria ou
-- saldo existente: só cria colunas (nulas), tabelas, triggers e funções. Dados
-- só mudam quando o usuário confirma uma operação na tela.
--
-- Como o dinheiro anda (sem dupla contagem):
--   * quitar/amortizar um parcelamento gera UMA cobrança própria
--     ("Quitação · X" / "Amortização · X") com UM pagamento; as parcelas que
--     ela cobre são ENCERRADAS (status cancelado + closure_event_id), então
--     somem de A pagar/previsões e o gasto conta uma vez, no mês do pagamento;
--   * parcela com pagamento parcial fica com o valor já pago (o restante vai
--     para a quitação/amortização); parcela paga nunca é tocada;
--   * pagar com cartão: a despesa vira compra na fatura (nenhuma conta mexe)
--     e a parcela é encerrada; só o pagamento da fatura sai da conta;
--   * tudo fica em financial_debt_events com o retrato antes/depois, que é o
--     que permite estornar a operação inteira.
--
-- COMO EXECUTAR: Supabase Dashboard → SQL Editor → New query → colar → Run.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Estrutura
-- -----------------------------------------------------------------------------

create table if not exists public.financial_debt_events (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  origin_id uuid not null references public.financial_origins (id) on delete cascade,
  event_type text not null check (event_type in ('quitacao', 'amortizacao', 'pagamento', 'cancelamento')),
  -- amortizacao: valor | quantidade | manual; cancelamento: esta | proximas | pendentes | tudo.
  mode text,
  -- Total do parcelamento (parcelas ativas) antes da operação.
  contract_total numeric(12, 2) not null default 0,
  balance_before numeric(12, 2) not null default 0,
  balance_after numeric(12, 2) not null default 0,
  paid_amount numeric(12, 2) not null default 0 check (paid_amount >= 0),
  discount_amount numeric(12, 2) not null default 0 check (discount_amount >= 0),
  addition_amount numeric(12, 2) not null default 0 check (addition_amount >= 0),
  cancelled_amount numeric(12, 2) not null default 0,
  affected_count integer not null default 0,
  payment_date date,
  payment_method text,
  -- Nome da conta/cartão no momento (continua legível depois).
  source_label text,
  -- Sem FK: o pagamento deixa de existir quando é estornado.
  payment_id uuid,
  payment_charge_id uuid references public.financial_charges (id) on delete set null,
  card_purchase_id uuid references public.credit_card_purchases (id) on delete set null,
  snapshot jsonb not null default '{}'::jsonb,
  notes text,
  -- Um clique = um request_id: repetir a mesma requisição não repete a operação.
  request_id uuid not null,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  reversed_at timestamptz,
  reversed_by uuid references public.profiles (id),
  reversal_note text
);
create unique index if not exists uq_financial_debt_events_request on public.financial_debt_events (space_id, request_id);
create index if not exists idx_financial_debt_events_origin on public.financial_debt_events (origin_id, created_at);
create index if not exists idx_financial_debt_events_payment on public.financial_debt_events (payment_id) where payment_id is not null;

alter table public.financial_debt_events enable row level security;
drop policy if exists financial_debt_events_select on public.financial_debt_events;
create policy financial_debt_events_select on public.financial_debt_events for select
  using (public.has_module_permission(space_id, 'financeiro', 'view'));
revoke insert, update, delete on public.financial_debt_events from authenticated, anon;
grant select on public.financial_debt_events to authenticated;

alter table public.financial_charges add column if not exists closure_event_id uuid references public.financial_debt_events (id) on delete set null;
comment on column public.financial_charges.closure_event_id is
  'Operação (quitação, amortização, cartão ou cancelamento) que encerrou esta parcela. Nulo nas demais.';

alter table public.financial_personal_links add column if not exists personal_card_purchase_id uuid references public.credit_card_purchases (id) on delete set null;

-- Categoria do Pessoal ↔ empresa (space): no máximo uma por empresa.
alter table public.financial_categories add column if not exists linked_space_id uuid references public.spaces (id) on delete set null;
create unique index if not exists uq_financial_categories_linked_space
  on public.financial_categories (space_id, linked_space_id) where linked_space_id is not null;

create table if not exists public.financial_category_link_events (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  category_id uuid references public.financial_categories (id) on delete set null,
  linked_space_id uuid references public.spaces (id) on delete set null,
  action text not null check (action in ('vinculada', 'desvinculada', 'unificada')),
  -- [{ "charge_id" | "purchase_id": uuid, "from_category_id": uuid }]
  moved jsonb not null default '[]'::jsonb,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);
alter table public.financial_category_link_events enable row level security;
drop policy if exists financial_category_link_events_select on public.financial_category_link_events;
create policy financial_category_link_events_select on public.financial_category_link_events for select
  using (public.has_module_permission(space_id, 'financeiro', 'view'));
revoke insert, update, delete on public.financial_category_link_events from authenticated, anon;
grant select on public.financial_category_link_events to authenticated;

-- O vínculo é validado mesmo em escrita direta pela API.
create or replace function public.fin_category_link_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.linked_space_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.linked_space_id is not distinct from old.linked_space_id and new.kind = old.kind then return new; end if;
  if new.kind <> 'saida' then raise exception 'Só categorias de saída podem ser vinculadas a uma empresa.' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.spaces where id = new.space_id and type = 'personal' and owner_id = auth.uid()) then
    raise exception 'Só categorias do seu Financeiro Pessoal podem ser vinculadas a uma empresa.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.spaces where id = new.linked_space_id and type <> 'personal')
     or not public.has_module_permission(new.linked_space_id, 'financeiro', 'view') then
    raise exception 'Empresa não encontrada ou sem acesso ao financeiro dela.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists fin_category_link_guard on public.financial_categories;
create trigger fin_category_link_guard before insert or update on public.financial_categories
  for each row execute function public.fin_category_link_guard();

-- -----------------------------------------------------------------------------
-- 2. Categoria pessoal dos pagamentos de uma empresa
-- -----------------------------------------------------------------------------

create or replace function public.fin_auto_category_name(p_business_space_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case when slug = 'visionario-dev' then 'Pagamentos da Visionário Dev' else 'Pagamentos da ' || name end
    from public.spaces where id = p_business_space_id
$$;

create or replace function public.fin_personal_category_for(p_personal_space_id uuid, p_business_space_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_name text;
begin
  select id into v_id from public.financial_categories
   where space_id = p_personal_space_id and linked_space_id = p_business_space_id and kind = 'saida';
  if v_id is not null then return v_id; end if;
  v_name := public.fin_auto_category_name(p_business_space_id);
  insert into public.financial_categories (space_id, kind, name, created_by)
  values (p_personal_space_id, 'saida', v_name, auth.uid())
  on conflict (space_id, kind, name) do nothing;
  select id into v_id from public.financial_categories where space_id = p_personal_space_id and kind = 'saida' and name = v_name;
  return v_id;
end;
$$;

-- Mesma função da migration 20261110100000; muda SÓ a escolha da categoria.
create or replace function public.fin_attach_personal_debit(
  p_business_payment_id uuid,
  p_personal_account_id uuid,
  p_mode text,
  p_existing_personal_payment_id uuid default null,
  p_detach_business_account boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_bp public.financial_payments;
  v_charge public.financial_charges;
  v_business_space public.spaces;
  v_personal_space_id uuid;
  v_account public.financial_accounts;
  v_existing public.financial_payments;
  v_category_id uuid;
  v_origin_id uuid;
  v_pcharge_id uuid;
  v_ppayment_id uuid;
  v_before uuid;
  v_link_id uuid;
begin
  if v_uid is null then
    raise exception 'Sessão expirada. Entre novamente.' using errcode = 'P0001';
  end if;
  if p_mode not in ('novo', 'retroativo', 'existente') then
    raise exception 'Modo de vínculo inválido.' using errcode = 'P0001';
  end if;

  select * into v_bp from public.financial_payments where id = p_business_payment_id for update;
  if v_bp.id is null then
    raise exception 'Pagamento não encontrado.' using errcode = 'P0001';
  end if;
  select * into v_charge from public.financial_charges where id = v_bp.charge_id;
  select * into v_business_space from public.spaces where id = v_bp.space_id;

  if v_business_space.type = 'personal' then
    raise exception 'O pagamento precisa ser de um financeiro empresarial.' using errcode = 'P0001';
  end if;
  if v_charge.kind <> 'saida' then
    raise exception 'Só despesas (saídas) podem ser pagas com dinheiro pessoal.' using errcode = 'P0001';
  end if;
  if not public.has_module_permission(v_bp.space_id, 'financeiro', 'edit') then
    raise exception 'Sem permissão para editar o financeiro da empresa.' using errcode = 'P0001';
  end if;
  if v_bp.payer_label is distinct from 'junior' then
    raise exception 'Somente pagamentos feitos pelo Ricardo Júnior podem descontar de conta pessoal.' using errcode = 'P0001';
  end if;

  -- Sempre o Financeiro Pessoal de QUEM está logado (isolamento).
  select id into v_personal_space_id from public.spaces
   where type = 'personal' and owner_id = v_uid
   order by created_at limit 1;
  if v_personal_space_id is null then
    raise exception 'Financeiro Pessoal não encontrado para este usuário.' using errcode = 'P0001';
  end if;
  if not public.has_module_permission(v_personal_space_id, 'financeiro', 'edit') then
    raise exception 'Sem permissão para editar o Financeiro Pessoal.' using errcode = 'P0001';
  end if;

  select * into v_account from public.financial_accounts
   where id = p_personal_account_id and space_id = v_personal_space_id;
  if v_account.id is null then
    raise exception 'A conta escolhida não pertence ao seu Financeiro Pessoal.' using errcode = 'P0001';
  end if;
  if not v_account.is_active then
    raise exception 'A conta "%" está desativada.', v_account.name using errcode = 'P0001';
  end if;

  if exists (select 1 from public.financial_personal_links where business_payment_id = v_bp.id and status = 'ativo') then
    raise exception 'Este pagamento já está vinculado a uma conta pessoal — nada foi descontado de novo.' using errcode = 'P0001';
  end if;

  -- Pagamento antigo que movimentava uma conta da EMPRESA: deixa de
  -- movimentar (senão o mesmo gasto sairia de duas contas).
  if p_mode <> 'novo' and v_bp.account_id is not null then
    if not p_detach_business_account then
      raise exception 'Este pagamento já desconta de uma conta da Visionário Dev. Confirme a remoção desse desconto para vincular à conta pessoal.' using errcode = 'P0001';
    end if;
    v_before := v_bp.account_id;
    update public.financial_payments set account_id = null where id = v_bp.id;
  end if;

  if p_mode = 'existente' then
    select * into v_existing from public.financial_payments
     where id = p_existing_personal_payment_id and space_id = v_personal_space_id for update;
    if v_existing.id is null then
      raise exception 'Lançamento pessoal não encontrado.' using errcode = 'P0001';
    end if;
    if v_existing.account_id is distinct from v_account.id then
      raise exception 'O lançamento pessoal escolhido é de outra conta.' using errcode = 'P0001';
    end if;
    if v_existing.amount <> v_bp.amount then
      raise exception 'O lançamento pessoal tem valor diferente do pagamento.' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.financial_personal_links where personal_payment_id = v_existing.id and status = 'ativo') then
      raise exception 'Esse lançamento pessoal já está vinculado a outro pagamento.' using errcode = 'P0001';
    end if;
    v_ppayment_id := v_existing.id;
    v_pcharge_id := v_existing.charge_id;
  else
    -- Categoria vinculada à empresa; sem vínculo, a automática "Pagamentos da <empresa>".
    v_category_id := public.fin_personal_category_for(v_personal_space_id, v_business_space.id);

    insert into public.financial_origins (space_id, kind, origin_type, description, category_id, supplier_name, created_by)
    values (v_personal_space_id, 'saida', 'unico', v_business_space.name || ' · ' || v_charge.description,
            v_category_id, v_business_space.name, v_uid)
    returning id into v_origin_id;

    insert into public.financial_charges (space_id, origin_id, kind, description, category_id, supplier_name,
                                          original_amount, due_date, competency_date, notes, created_by)
    values (v_personal_space_id, v_origin_id, 'saida', v_business_space.name || ' · ' || v_charge.description,
            v_category_id, v_business_space.name, v_bp.amount, v_bp.payment_date,
            date_trunc('month', v_bp.payment_date)::date,
            'Pagamento de despesa da ' || v_business_space.name || ' feito com dinheiro pessoal.', v_uid)
    returning id into v_pcharge_id;

    insert into public.financial_payments (space_id, charge_id, amount, payment_date, payment_method, account_id, notes, created_by)
    values (v_personal_space_id, v_pcharge_id, v_bp.amount, v_bp.payment_date, v_bp.payment_method, v_account.id,
            'Usado para pagar "' || v_charge.description || '" da ' || v_business_space.name || '.', v_uid)
    returning id into v_ppayment_id;
  end if;

  insert into public.financial_personal_links (
    business_space_id, business_charge_id, business_payment_id, business_account_id_before,
    personal_space_id, personal_account_id, personal_charge_id, personal_payment_id,
    link_mode, amount, payment_date, description, account_name, created_by
  ) values (
    v_bp.space_id, v_charge.id, v_bp.id, v_before,
    v_personal_space_id, v_account.id, v_pcharge_id, v_ppayment_id,
    p_mode, v_bp.amount, v_bp.payment_date, v_charge.description, v_account.name, v_uid
  ) returning id into v_link_id;

  return v_link_id;
end;
$$;

revoke execute on function public.fin_attach_personal_debit(uuid, uuid, text, uuid, boolean) from public, authenticated, anon;

-- Despesa da empresa paga com CARTÃO pessoal: compra na fatura (nenhuma conta mexe agora).
create or replace function public.fin_attach_personal_card(p_business_payment_id uuid, p_card_id uuid, p_first_month date)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_bp public.financial_payments;
  v_charge public.financial_charges;
  v_space public.spaces;
  v_card public.credit_cards;
  v_purchase uuid;
  v_link uuid;
begin
  select * into v_bp from public.financial_payments where id = p_business_payment_id for update;
  select * into v_charge from public.financial_charges where id = v_bp.charge_id;
  select * into v_space from public.spaces where id = v_bp.space_id;
  if v_bp.id is null or v_space.type = 'personal' or v_charge.kind <> 'saida' then
    raise exception 'Só despesas de empresa podem ser pagas com cartão pessoal.' using errcode = 'P0001';
  end if;
  select c.* into v_card from public.credit_cards c join public.spaces s on s.id = c.space_id
   where c.id = p_card_id and s.type = 'personal' and s.owner_id = v_uid;
  if v_card.id is null then raise exception 'O cartão escolhido não pertence ao seu Financeiro Pessoal.' using errcode = 'P0001'; end if;
  if exists (select 1 from public.financial_personal_links where business_payment_id = v_bp.id and status = 'ativo') then
    raise exception 'Este pagamento já está vinculado ao Financeiro Pessoal.' using errcode = 'P0001';
  end if;
  v_purchase := public.card_create_purchase(v_card.id, v_space.name || ' · ' || v_charge.description,
    public.fin_personal_category_for(v_card.space_id, v_space.id), v_bp.payment_date, 'avista', array[v_bp.amount],
    coalesce(p_first_month, v_bp.payment_date), 'Usado para pagar "' || v_charge.description || '" da ' || v_space.name || '.');
  insert into public.financial_personal_links (business_space_id, business_charge_id, business_payment_id, personal_space_id,
    personal_card_purchase_id, link_mode, amount, payment_date, description, account_name, created_by)
  values (v_bp.space_id, v_charge.id, v_bp.id, v_card.space_id, v_purchase, 'novo', v_bp.amount, v_bp.payment_date,
    v_charge.description, 'Cartão ' || v_card.name, v_uid)
  returning id into v_link;
  return v_link;
end;
$$;

-- Estorno/desvínculo: além do débito em conta, cancela a compra no cartão pessoal.
create or replace function public.fin_release_personal_debit(p_link public.financial_personal_links)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_link.personal_payment_id is not null then
    delete from public.financial_payments where id = p_link.personal_payment_id;
  end if;
  if p_link.personal_charge_id is not null
     and not exists (select 1 from public.financial_payments where charge_id = p_link.personal_charge_id) then
    update public.financial_charges set status = 'cancelado' where id = p_link.personal_charge_id;
  end if;
  if p_link.personal_card_purchase_id is not null
     and exists (select 1 from public.credit_card_purchases where id = p_link.personal_card_purchase_id and status = 'ativa') then
    perform public.card_cancel_purchase(p_link.personal_card_purchase_id, 'Pagamento da empresa desfeito');
  end if;
end;
$$;

-- Compra que quitou uma dívida/despesa não pode mudar sozinha no módulo de cartões.
create or replace function public.fin_card_purchase_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(current_setting('app.debt_sync', true), '') = '1' then return new; end if;
  if (new.status is distinct from old.status or new.total_amount is distinct from old.total_amount or new.card_id is distinct from old.card_id)
     and (exists (select 1 from public.financial_personal_links where personal_card_purchase_id = old.id and status = 'ativo')
          or exists (select 1 from public.financial_debt_events where card_purchase_id = old.id and reversed_at is null)) then
    raise exception 'Esta compra pagou uma dívida ou despesa: desfaça o pagamento por lá para que os dois lados continuem iguais.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists fin_card_purchase_guard on public.credit_card_purchases;
create trigger fin_card_purchase_guard before update on public.credit_card_purchases
  for each row execute function public.fin_card_purchase_guard();

-- -----------------------------------------------------------------------------
-- 3. Funções internas das dívidas
-- -----------------------------------------------------------------------------

-- Retrato das parcelas (antes/depois) usado no histórico e no estorno.
create or replace function public.fin_charge_snapshot(p_ids uuid[])
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'number', c.installment_number, 'total', c.installment_total, 'description', c.description,
    'original_amount', c.original_amount, 'discount_amount', c.discount_amount, 'addition_amount', c.addition_amount,
    'due_date', c.due_date, 'competency_date', c.competency_date, 'status', c.status, 'closure_event_id', c.closure_event_id,
    'paid', public.fin_charge_paid(c.id)) order by c.due_date, c.id), '[]'::jsonb)
  from public.financial_charges c where c.id = any (p_ids)
$$;

-- Parcelas em aberto (ativas, com restante > 0).
create or replace function public.fin_open_charge_ids(p_origin_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(c.id order by c.due_date, c.installment_number), '{}')
    from public.financial_charges c
   where c.origin_id = p_origin_id and c.status = 'ativo' and c.amount - public.fin_charge_paid(c.id) > 0
$$;

create or replace function public.fin_charges_remaining(p_ids uuid[])
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(greatest(c.amount - public.fin_charge_paid(c.id), 0)), 0)::numeric(12, 2)
    from public.financial_charges c where c.id = any (p_ids)
$$;

-- Encerra o que está em aberto: sem pagamento → encerrada; com pagamento parcial → fica com o valor já pago.
create or replace function public.fin_close_charges(p_ids uuid[], p_event_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.financial_charges;
  v_paid numeric(12, 2);
  v_orig numeric(12, 2);
begin
  for v_c in select * from public.financial_charges where id = any (p_ids) for update loop
    v_paid := public.fin_charge_paid(v_c.id);
    if v_paid = 0 then
      update public.financial_charges set status = 'cancelado', closure_event_id = p_event_id, updated_by = auth.uid() where id = v_c.id;
    else
      v_orig := v_c.original_amount - (v_c.amount - v_paid);
      update public.financial_charges
         set original_amount = greatest(v_orig, 0), addition_amount = addition_amount + least(v_orig, 0),
             closure_event_id = p_event_id, updated_by = auth.uid()
       where id = v_c.id;
    end if;
  end loop;
end;
$$;

-- Trava a dívida, confere permissão. Devolve a origem.
create or replace function public.fin_debt_lock(p_origin_id uuid, p_action text)
returns public.financial_origins
language plpgsql
security definer
set search_path = public
as $$
declare
  v_o public.financial_origins;
begin
  if auth.uid() is null then raise exception 'Sessão expirada. Entre novamente.' using errcode = 'P0001'; end if;
  select * into v_o from public.financial_origins where id = p_origin_id for update;
  if v_o.id is null or not public.has_module_permission(v_o.space_id, 'financeiro', 'view') then
    raise exception 'Dívida não encontrada.' using errcode = 'P0001';
  end if;
  if not public.has_module_permission(v_o.space_id, 'financeiro', p_action) then
    raise exception 'Sem permissão neste financeiro.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.financial_charges where origin_id = p_origin_id and card_invoice_id is not null) then
    raise exception 'Esta cobrança é a fatura de um cartão: use o módulo Cartões de crédito.' using errcode = 'P0001';
  end if;
  perform 1 from public.financial_charges where origin_id = p_origin_id for update;
  return v_o;
end;
$$;

-- Registra o pagamento de UMA cobrança pela origem do dinheiro escolhida.
-- p_source: { type: account|none|personal_account|personal_card, id, payer, category_id, first_month }
create or replace function public.fin_pay_from_source(
  p_charge_id uuid, p_amount numeric, p_date date, p_method text, p_source jsonb, p_settle boolean, p_notes text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := p_source ->> 'type';
  v_id uuid := nullif(p_source ->> 'id', '')::uuid;
  v_cat uuid := nullif(p_source ->> 'category_id', '')::uuid;
  v_personal boolean;
  v_res jsonb;
  v_link public.financial_personal_links;
  v_label text;
begin
  select s.type = 'personal' into v_personal from public.financial_charges c join public.spaces s on s.id = c.space_id where c.id = p_charge_id;
  if v_type = 'account' then
    if v_id is null then raise exception 'Escolha a conta que pagou.' using errcode = 'P0001'; end if;
    v_res := public.fin_register_payment(p_charge_id, p_amount, p_date, p_method, v_id, p_settle, p_notes, case when v_personal then null else 'empresa' end);
    select name into v_label from public.financial_accounts where id = v_id;
  elsif v_type = 'none' then
    v_res := public.fin_register_payment(p_charge_id, p_amount, p_date, p_method, null, p_settle, p_notes,
               case when v_personal then null else nullif(p_source ->> 'payer', '') end);
    v_label := 'Sem conta';
  elsif v_type in ('personal_account', 'personal_card') then
    if v_type = 'personal_account' then
      v_res := public.fin_pay_with_personal_account(p_charge_id, p_amount, p_date, p_method, v_id, p_settle, p_notes);
    else
      v_res := public.fin_register_payment(p_charge_id, p_amount, p_date, 'credito', null, p_settle, p_notes, 'junior');
      perform public.fin_attach_personal_card((v_res ->> 'payment_id')::uuid, v_id, nullif(p_source ->> 'first_month', '')::date);
    end if;
    select * into v_link from public.financial_personal_links where business_payment_id = (v_res ->> 'payment_id')::uuid and status = 'ativo';
    v_label := v_link.account_name || ' (Pessoal)';
    if v_cat is not null then
      if not exists (select 1 from public.financial_categories where id = v_cat and space_id = v_link.personal_space_id and kind = 'saida') then
        raise exception 'Categoria inválida para despesas do Financeiro Pessoal.' using errcode = 'P0001';
      end if;
      update public.financial_origins set category_id = v_cat where id = (select origin_id from public.financial_charges where id = v_link.personal_charge_id);
      update public.financial_charges set category_id = v_cat where id = v_link.personal_charge_id;
      update public.credit_card_purchases set category_id = v_cat where id = v_link.personal_card_purchase_id;
    end if;
  else
    raise exception 'Escolha de onde saiu o dinheiro.' using errcode = 'P0001';
  end if;
  return v_res || jsonb_build_object('source_label', v_label);
end;
$$;

-- Compra num cartão do MESMO espaço da dívida.
create or replace function public.fin_debt_card_purchase(p_origin public.financial_origins, p_category uuid, p_description text, p_amount numeric, p_date date, p_source jsonb, p_notes text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_card public.credit_cards;
  v_id uuid;
begin
  select * into v_card from public.credit_cards where id = nullif(p_source ->> 'id', '')::uuid and space_id = p_origin.space_id;
  if v_card.id is null then raise exception 'Escolha um cartão deste financeiro.' using errcode = 'P0001'; end if;
  v_id := public.card_create_purchase(v_card.id, p_description, p_category, p_date, 'avista', array[p_amount],
            coalesce(nullif(p_source ->> 'first_month', '')::date, p_date), p_notes);
  return jsonb_build_object('purchase_id', v_id, 'source_label', 'Cartão ' || v_card.name);
end;
$$;

-- Categoria/fornecedor/descrição usados no lançamento da quitação/amortização.
create or replace function public.fin_debt_base_description(p_origin public.financial_origins)
returns text
language sql
immutable
as $$ select regexp_replace(p_origin.description, '\s*\(\d+/\d+\)\s*$', '') $$;

-- Cobrança própria + pagamento (ou compra no cartão) de uma quitação/amortização de parcelamento.
create or replace function public.fin_debt_settlement_payment(
  p_origin public.financial_origins, p_event_id uuid, p_label text, p_gross numeric, p_amount numeric,
  p_date date, p_method text, p_source jsonb, p_notes text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_desc text := p_label || ' · ' || public.fin_debt_base_description(p_origin);
  v_t public.financial_charges;
  v_cat uuid;
  v_origin uuid;
  v_charge uuid;
  v_res jsonb;
begin
  select * into v_t from public.financial_charges where origin_id = p_origin.id order by due_date desc limit 1;
  v_cat := coalesce(v_t.category_id, p_origin.category_id);
  if p_source ->> 'type' = 'card' then
    v_res := public.fin_debt_card_purchase(p_origin, v_cat, v_desc, p_amount, p_date, p_source, p_notes);
    update public.financial_debt_events set card_purchase_id = (v_res ->> 'purchase_id')::uuid, payment_method = 'credito',
           source_label = v_res ->> 'source_label' where id = p_event_id;
    return;
  end if;
  insert into public.financial_origins (space_id, kind, origin_type, description, client_id, reference_type_id, category_id, supplier_name, created_by)
  values (p_origin.space_id, p_origin.kind, 'unico', v_desc, p_origin.client_id, p_origin.reference_type_id, v_cat, p_origin.supplier_name, auth.uid())
  returning id into v_origin;
  insert into public.financial_charges (space_id, origin_id, kind, description, client_id, reference_type_id, category_id, supplier_name,
    original_amount, discount_amount, addition_amount, due_date, competency_date, notes, created_by)
  values (p_origin.space_id, v_origin, p_origin.kind, v_desc, p_origin.client_id, coalesce(v_t.reference_type_id, p_origin.reference_type_id), v_cat, p_origin.supplier_name,
    p_gross, greatest(p_gross - p_amount, 0), greatest(p_amount - p_gross, 0), p_date, date_trunc('month', p_date)::date,
    nullif(trim(p_notes), ''), auth.uid())
  returning id into v_charge;
  v_res := public.fin_pay_from_source(v_charge, p_amount, p_date, p_method, p_source, false, p_notes);
  update public.financial_debt_events set payment_charge_id = v_charge, payment_id = (v_res ->> 'payment_id')::uuid,
         payment_method = case when p_source ->> 'type' = 'personal_card' then 'credito' else p_method end,
         source_label = v_res ->> 'source_label' where id = p_event_id;
end;
$$;

create or replace function public.fin_debt_result(p_event_id uuid, p_duplicate boolean)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('event_id', id, 'duplicate', p_duplicate, 'paid', paid_amount, 'discount', discount_amount, 'addition', addition_amount,
    'balance_before', balance_before, 'balance_after', balance_after, 'affected', affected_count, 'cancelled', cancelled_amount)
  from public.financial_debt_events where id = p_event_id
$$;

-- -----------------------------------------------------------------------------
-- 4. RPC: cancelar parcela(s) / recorrência
-- -----------------------------------------------------------------------------

create or replace function public.fin_cancel_series(
  p_origin_id uuid, p_charge_id uuid, p_mode text, p_refund_payments boolean, p_expected_total numeric, p_request_id uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_o public.financial_origins;
  v_c public.financial_charges;
  v_event uuid;
  v_ids uuid[];
  v_total numeric(12, 2);
  v_contract numeric(12, 2);
  v_balance numeric(12, 2);
  v_before jsonb;
  v_stop boolean;
  v_domain text;
  v_pay uuid;
begin
  if p_mode not in ('esta', 'proximas', 'pendentes', 'tudo') then raise exception 'Opção de cancelamento inválida.' using errcode = 'P0001'; end if;
  if p_request_id is null then raise exception 'Requisição inválida.' using errcode = 'P0001'; end if;
  select * into v_o from public.financial_origins where id = p_origin_id;
  v_stop := v_o.origin_type = 'recorrente' and p_mode in ('proximas', 'tudo');
  v_o := public.fin_debt_lock(p_origin_id, case when v_stop then 'edit' else 'delete' end);
  select id into v_event from public.financial_debt_events where space_id = v_o.space_id and request_id = p_request_id;
  if v_event is not null then return public.fin_debt_result(v_event, true); end if;

  if v_stop then
    if v_o.client_service_id is not null then
      raise exception 'Esta recorrência vem de um serviço contratado — edite, pause ou encerre o serviço na ficha do cliente.' using errcode = 'P0001';
    end if;
    select domain into v_domain from public.domains where financial_origin_id = v_o.id limit 1;
    if v_domain is not null then
      raise exception 'Esta recorrência é a renovação do domínio % — altere na página Domínios.', v_domain using errcode = 'P0001';
    end if;
  end if;

  if p_mode in ('esta', 'proximas') then
    select * into v_c from public.financial_charges where id = p_charge_id and origin_id = p_origin_id;
    if v_c.id is null then raise exception 'Parcela não encontrada.' using errcode = 'P0001'; end if;
  end if;
  if p_refund_payments and p_mode <> 'tudo' then
    raise exception 'O estorno em conjunto só existe ao cancelar todo o parcelamento ou recorrência.' using errcode = 'P0001';
  end if;

  select coalesce(sum(amount), 0) into v_contract from public.financial_charges where origin_id = p_origin_id and status = 'ativo';

  -- Pagamentos registrados por engano: cada um pelo estorno normal (volta à conta de origem, com histórico).
  if p_refund_payments then
    for v_pay in select p.id from public.financial_payments p join public.financial_charges c on c.id = p.charge_id
                  where c.origin_id = p_origin_id order by p.payment_date desc loop
      perform public.fin_undo_payment(v_pay, true, coalesce(nullif(trim(p_note), ''), 'Estornado ao cancelar o parcelamento/recorrência'));
    end loop;
  end if;

  v_ids := public.fin_open_charge_ids(p_origin_id);
  v_balance := public.fin_charges_remaining(v_ids);
  if p_mode = 'esta' then
    v_ids := array(select x from unnest(v_ids) x where x = p_charge_id);
  elsif p_mode = 'proximas' then
    v_ids := array(select c.id from public.financial_charges c where c.id = any (v_ids) and c.due_date >= v_c.due_date);
  end if;
  if cardinality(v_ids) = 0 and not (v_stop and v_o.is_active) then
    raise exception 'Não há nada em aberto para cancelar.' using errcode = 'P0001';
  end if;
  v_total := public.fin_charges_remaining(v_ids);
  if p_expected_total is not null and v_total <> round(p_expected_total, 2) then
    raise exception 'Os valores mudaram desde a prévia. Recarregue a página e confira de novo.' using errcode = 'P0001';
  end if;
  v_before := public.fin_charge_snapshot(v_ids);

  insert into public.financial_debt_events (space_id, origin_id, event_type, mode, contract_total, balance_before, balance_after,
    cancelled_amount, affected_count, notes, request_id, created_by)
  values (v_o.space_id, p_origin_id, 'cancelamento', p_mode, v_contract, v_balance, v_balance - v_total, v_total, cardinality(v_ids),
    nullif(trim(p_note), ''), p_request_id, auth.uid())
  returning id into v_event;

  perform public.fin_close_charges(v_ids, v_event);
  if v_stop or p_mode = 'tudo' then
    update public.financial_origins set is_active = false where id = p_origin_id;
  end if;
  update public.financial_debt_events
     set snapshot = jsonb_build_object('before', v_before, 'after', public.fin_charge_snapshot(v_ids), 'created', '[]'::jsonb, 'origin_active', v_o.is_active)
   where id = v_event;
  return public.fin_debt_result(v_event, false);
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. RPC: quitar dívida (com desconto negociado ou acréscimo)
-- -----------------------------------------------------------------------------

create or replace function public.fin_debt_settle(
  p_origin_id uuid, p_amount numeric, p_date date, p_method text, p_source jsonb, p_expected_balance numeric, p_request_id uuid, p_notes text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_o public.financial_origins;
  v_event uuid;
  v_ids uuid[];
  v_before jsonb;
  v_balance numeric(12, 2);
  v_contract numeric(12, 2);
  v_amount numeric(12, 2) := round(p_amount, 2);
  v_res jsonb;
begin
  if p_request_id is null then raise exception 'Requisição inválida.' using errcode = 'P0001'; end if;
  v_o := public.fin_debt_lock(p_origin_id, 'edit');
  select id into v_event from public.financial_debt_events where space_id = v_o.space_id and request_id = p_request_id;
  if v_event is not null then return public.fin_debt_result(v_event, true); end if;
  if v_o.kind <> 'saida' or v_o.origin_type = 'recorrente' then raise exception 'Só dívidas, empréstimos e despesas parceladas podem ser quitados.' using errcode = 'P0001'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'Informe o valor pago na quitação.' using errcode = 'P0001'; end if;
  if p_date is null then raise exception 'Informe a data do pagamento.' using errcode = 'P0001'; end if;

  v_ids := public.fin_open_charge_ids(p_origin_id);
  v_balance := public.fin_charges_remaining(v_ids);
  if v_balance <= 0 then raise exception 'Esta dívida já está quitada.' using errcode = 'P0001'; end if;
  if v_balance <> round(p_expected_balance, 2) then
    raise exception 'O saldo devedor mudou desde a prévia. Recarregue a página e confira de novo.' using errcode = 'P0001';
  end if;
  select coalesce(sum(amount), 0) into v_contract from public.financial_charges where origin_id = p_origin_id and status = 'ativo';
  v_before := public.fin_charge_snapshot(v_ids);

  insert into public.financial_debt_events (space_id, origin_id, event_type, contract_total, balance_before, balance_after, paid_amount,
    discount_amount, addition_amount, affected_count, payment_date, payment_method, notes, request_id, created_by)
  values (v_o.space_id, p_origin_id, 'quitacao', v_contract, v_balance, 0, v_amount, greatest(v_balance - v_amount, 0), greatest(v_amount - v_balance, 0),
    cardinality(v_ids), p_date, p_method, nullif(trim(p_notes), ''), p_request_id, auth.uid())
  returning id into v_event;

  if v_o.origin_type = 'unico' and p_source ->> 'type' <> 'card' then
    -- Dívida de cobrança única: o pagamento entra nela mesma, com o desconto/acréscimo rastreável.
    v_res := public.fin_pay_from_source(v_ids[1], v_amount, p_date, p_method, p_source, true, p_notes);
    update public.financial_debt_events set payment_id = (v_res ->> 'payment_id')::uuid, payment_charge_id = v_ids[1],
           source_label = v_res ->> 'source_label' where id = v_event;
  else
    perform public.fin_close_charges(v_ids, v_event);
    perform public.fin_debt_settlement_payment(v_o, v_event, 'Quitação', v_balance, v_amount, p_date, p_method, p_source, p_notes);
  end if;
  update public.financial_debt_events
     set snapshot = jsonb_build_object('before', v_before, 'after', public.fin_charge_snapshot(v_ids), 'created', '[]'::jsonb, 'origin_active', v_o.is_active)
   where id = v_event;
  return public.fin_debt_result(v_event, false);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. RPC: amortizar (pagamento antecipado parcial + novo parcelamento)
--    p_rows = [{ "id": uuid|null, "amount": numeric, "due_date": date }] — só as parcelas em aberto.
--    A soma precisa bater com o novo saldo; diferença só no modo manual e com
--    confirmação explícita (juros/desconto informados pelo usuário, nunca inventados).
-- -----------------------------------------------------------------------------

create or replace function public.fin_debt_amortize(
  p_origin_id uuid, p_amount numeric, p_date date, p_method text, p_source jsonb, p_mode text, p_rows jsonb, p_allow_difference boolean,
  p_expected_balance numeric, p_request_id uuid, p_notes text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_o public.financial_origins;
  v_event uuid;
  v_open uuid[];
  v_free uuid[];
  v_listed uuid[] := '{}';
  v_created uuid[] := '{}';
  v_reused uuid[] := '{}';
  v_before jsonb;
  v_balance numeric(12, 2);
  v_new numeric(12, 2);
  v_contract numeric(12, 2);
  v_sum numeric(12, 2) := 0;
  v_diff numeric(12, 2);
  v_amount numeric(12, 2) := round(p_amount, 2);
  v_row jsonb;
  v_id uuid;
  v_c public.financial_charges;
  v_t public.financial_charges;
  v_old jsonb := '{}'::jsonb;
  v_max integer;
  v_total integer;
  v_k integer := 0;
begin
  if p_mode not in ('valor', 'quantidade', 'manual') then raise exception 'Escolha como reorganizar as parcelas.' using errcode = 'P0001'; end if;
  if p_request_id is null then raise exception 'Requisição inválida.' using errcode = 'P0001'; end if;
  v_o := public.fin_debt_lock(p_origin_id, 'edit');
  select id into v_event from public.financial_debt_events where space_id = v_o.space_id and request_id = p_request_id;
  if v_event is not null then return public.fin_debt_result(v_event, true); end if;
  if v_o.kind <> 'saida' or v_o.origin_type <> 'parcelado' then raise exception 'Só parcelamentos podem ser amortizados assim.' using errcode = 'P0001'; end if;
  if v_amount is null or v_amount <= 0 then raise exception 'Informe o valor do pagamento.' using errcode = 'P0001'; end if;
  if p_date is null then raise exception 'Informe a data do pagamento.' using errcode = 'P0001'; end if;

  v_open := public.fin_open_charge_ids(p_origin_id);
  v_balance := public.fin_charges_remaining(v_open);
  if v_balance <= 0 then raise exception 'Esta dívida já está quitada.' using errcode = 'P0001'; end if;
  if v_balance <> round(p_expected_balance, 2) then
    raise exception 'O saldo devedor mudou desde a prévia. Recarregue a página e confira de novo.' using errcode = 'P0001';
  end if;
  if v_amount >= v_balance then raise exception 'O valor cobre todo o saldo devedor: use "Quitar dívida".' using errcode = 'P0001'; end if;
  v_new := v_balance - v_amount;
  -- Só parcelas sem nenhum pagamento são reorganizadas.
  v_free := array(select x from unnest(v_open) x where public.fin_charge_paid(x) = 0);

  if jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) not between 1 and 120 then raise exception 'Informe de 1 a 120 parcelas restantes.' using errcode = 'P0001'; end if;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    if coalesce(round((v_row ->> 'amount')::numeric, 2), 0) <= 0 or (v_row ->> 'due_date') is null then
      raise exception 'Cada parcela precisa de valor maior que zero e vencimento.' using errcode = 'P0001';
    end if;
    v_id := nullif(v_row ->> 'id', '')::uuid;
    if v_id is not null then
      if not (v_id = any (v_free)) or v_id = any (v_listed) then raise exception 'Parcela inválida na lista (já paga, encerrada ou repetida).' using errcode = 'P0001'; end if;
      v_listed := v_listed || v_id;
    end if;
    v_sum := v_sum + round((v_row ->> 'amount')::numeric, 2);
  end loop;
  v_diff := v_sum - v_new;
  if v_diff <> 0 and not (p_mode = 'manual' and coalesce(p_allow_difference, false)) then
    raise exception 'A soma das parcelas (%) não confere com o novo saldo (%).', replace(v_sum::text, '.', ','), replace(v_new::text, '.', ',') using errcode = 'P0001';
  end if;

  select coalesce(sum(amount), 0) into v_contract from public.financial_charges where origin_id = p_origin_id and status = 'ativo';
  select max(installment_number), max(installment_total) into v_max, v_total from public.financial_charges where origin_id = p_origin_id;
  select * into v_t from public.financial_charges where origin_id = p_origin_id order by due_date desc limit 1;
  v_before := public.fin_charge_snapshot(v_open);

  insert into public.financial_debt_events (space_id, origin_id, event_type, mode, contract_total, balance_before, balance_after, paid_amount,
    discount_amount, addition_amount, affected_count, payment_date, payment_method, notes, request_id, created_by)
  values (v_o.space_id, p_origin_id, 'amortizacao', p_mode, v_contract, v_balance, v_sum, v_amount, greatest(-v_diff, 0), greatest(v_diff, 0),
    cardinality(v_open), p_date, p_method, nullif(trim(p_notes), ''), p_request_id, v_uid)
  returning id into v_event;

  -- Encerra as que saem do plano; as com pagamento parcial ficam com o valor já pago.
  perform public.fin_close_charges(array(select x from unnest(v_open) x where not (x = any (v_listed))), v_event);

  -- Duas fases por causa do índice único (origem, vencimento).
  for v_c in select * from public.financial_charges where id = any (v_listed) loop
    v_k := v_k + 1;
    v_old := v_old || jsonb_build_object(v_c.id::text, v_c.due_date);
    update public.financial_charges set due_date = date '2999-01-01' + v_k where id = v_c.id;
  end loop;
  begin
    for v_row in select * from jsonb_array_elements(p_rows) loop
      v_id := nullif(v_row ->> 'id', '')::uuid;
      if v_id is not null then
        update public.financial_charges
           set original_amount = round((v_row ->> 'amount')::numeric, 2), discount_amount = 0, addition_amount = 0,
               due_date = (v_row ->> 'due_date')::date,
               competency_date = case when competency_date is null or competency_date = date_trunc('month', (v_old ->> v_id::text)::date)::date
                                      then date_trunc('month', (v_row ->> 'due_date')::date)::date else competency_date end,
               updated_by = v_uid
         where id = v_id;
      elsif exists (select 1 from public.financial_charges c where c.origin_id = p_origin_id and c.status = 'cancelado'
                       and c.due_date = (v_row ->> 'due_date')::date and not (c.id = any (v_open)) and public.fin_charge_paid(c.id) = 0) then
        -- Já existe parcela encerrada antes nessa data (índice único): reabre a mesma em vez de criar outra.
        select c.id into v_id from public.financial_charges c where c.origin_id = p_origin_id and c.status = 'cancelado'
           and c.due_date = (v_row ->> 'due_date')::date and not (c.id = any (v_open)) and public.fin_charge_paid(c.id) = 0 limit 1;
        v_before := v_before || public.fin_charge_snapshot(array[v_id]);
        update public.financial_charges
           set status = 'ativo', closure_event_id = null, original_amount = round((v_row ->> 'amount')::numeric, 2), discount_amount = 0, addition_amount = 0,
               updated_by = v_uid
         where id = v_id;
        v_reused := v_reused || v_id;
      else
        v_max := coalesce(v_max, 0) + 1;
        v_total := greatest(coalesce(v_total, 0), v_max);
        insert into public.financial_charges (space_id, origin_id, kind, description, client_id, client_service_id, reference_type_id, category_id,
          supplier_name, installment_number, installment_total, original_amount, due_date, competency_date, notes, created_by)
        values (v_o.space_id, p_origin_id, v_o.kind, public.fin_debt_base_description(v_o) || ' (' || v_max || '/' || v_total || ')', v_o.client_id,
          v_o.client_service_id, coalesce(v_t.reference_type_id, v_o.reference_type_id), coalesce(v_t.category_id, v_o.category_id),
          coalesce(v_t.supplier_name, v_o.supplier_name), v_max, v_total, round((v_row ->> 'amount')::numeric, 2),
          (v_row ->> 'due_date')::date, date_trunc('month', (v_row ->> 'due_date')::date)::date, v_t.notes, v_uid)
        returning id into v_id;
        v_created := v_created || v_id;
      end if;
    end loop;
  exception when unique_violation then
    raise exception 'Duas parcelas ficariam com o mesmo vencimento (inclusive uma já paga ou encerrada). Escolha outra data.' using errcode = 'P0001';
  end;

  perform public.fin_debt_settlement_payment(v_o, v_event, 'Amortização', v_amount, v_amount, p_date, p_method, p_source, p_notes);
  update public.financial_debt_events
     set snapshot = jsonb_build_object('before', v_before, 'after', public.fin_charge_snapshot(v_open || v_created || v_reused), 'created', to_jsonb(v_created), 'origin_active', v_o.is_active)
   where id = v_event;
  return public.fin_debt_result(v_event, false);
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. RPC: pagar parcela(s) — uma ou todas as pendentes, cada uma pelo seu valor
--    p_amount: só com uma parcela (nulo = restante de cada uma).
-- -----------------------------------------------------------------------------

create or replace function public.fin_debt_pay_charges(
  p_origin_id uuid, p_charge_ids uuid[], p_amount numeric, p_settle boolean, p_date date, p_method text, p_source jsonb,
  p_expected_total numeric, p_request_id uuid, p_notes text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_o public.financial_origins;
  v_event uuid;
  v_ids uuid[];
  v_id uuid;
  v_before jsonb;
  v_total numeric(12, 2);
  v_paid numeric(12, 2);
  v_balance numeric(12, 2);
  v_contract numeric(12, 2);
  v_res jsonb;
  v_t public.financial_charges;
  v_card boolean := p_source ->> 'type' = 'card';
begin
  if p_request_id is null then raise exception 'Requisição inválida.' using errcode = 'P0001'; end if;
  v_o := public.fin_debt_lock(p_origin_id, 'edit');
  select id into v_event from public.financial_debt_events where space_id = v_o.space_id and request_id = p_request_id;
  if v_event is not null then return public.fin_debt_result(v_event, true); end if;
  if p_date is null then raise exception 'Informe a data do pagamento.' using errcode = 'P0001'; end if;
  if v_card and v_o.kind <> 'saida' then raise exception 'Só despesas podem ser pagas com cartão.' using errcode = 'P0001'; end if;

  v_ids := public.fin_open_charge_ids(p_origin_id);
  v_balance := public.fin_charges_remaining(v_ids);
  if exists (select 1 from unnest(p_charge_ids) x where not (x = any (v_ids))) or coalesce(cardinality(p_charge_ids), 0) = 0 then
    raise exception 'Parcela já paga, cancelada ou de outra dívida. Recarregue a página.' using errcode = 'P0001';
  end if;
  v_ids := array(select x from unnest(v_ids) x where x = any (p_charge_ids));
  v_total := public.fin_charges_remaining(v_ids);
  if v_total <> round(p_expected_total, 2) then
    raise exception 'O valor em aberto mudou desde a prévia. Recarregue a página e confira de novo.' using errcode = 'P0001';
  end if;
  v_paid := coalesce(round(p_amount, 2), v_total);
  if v_paid <= 0 then raise exception 'Informe um valor válido.' using errcode = 'P0001'; end if;
  if v_paid <> v_total and cardinality(v_ids) <> 1 then raise exception 'Valor diferente só pagando uma parcela por vez.' using errcode = 'P0001'; end if;
  if v_card and v_paid <> v_total and not coalesce(p_settle, false) then
    raise exception 'No cartão, a parcela é paga por inteiro. Para pagar só uma parte da dívida, use "Amortizar dívida".' using errcode = 'P0001';
  end if;
  select coalesce(sum(amount), 0) into v_contract from public.financial_charges where origin_id = p_origin_id and status = 'ativo';
  v_before := public.fin_charge_snapshot(v_ids);

  insert into public.financial_debt_events (space_id, origin_id, event_type, contract_total, balance_before, balance_after, paid_amount,
    discount_amount, addition_amount, affected_count, payment_date, payment_method, notes, request_id, created_by)
  values (v_o.space_id, p_origin_id, 'pagamento', v_contract, v_balance,
    v_balance - case when coalesce(p_settle, false) then v_total else least(v_paid, v_total) end, v_paid,
    case when p_settle then greatest(v_total - v_paid, 0) else 0 end, case when p_settle then greatest(v_paid - v_total, 0) else 0 end,
    cardinality(v_ids), p_date, case when p_source ->> 'type' in ('card', 'personal_card') then 'credito' else p_method end,
    nullif(trim(p_notes), ''), p_request_id, auth.uid())
  returning id into v_event;

  if v_card then
    select * into v_t from public.financial_charges where id = v_ids[1];
    v_res := public.fin_debt_card_purchase(v_o, coalesce(v_t.category_id, v_o.category_id),
      case when cardinality(v_ids) = 1 then v_t.description else public.fin_debt_base_description(v_o) || ' · ' || cardinality(v_ids) || ' parcelas' end,
      v_paid, p_date, p_source, p_notes);
    perform public.fin_close_charges(v_ids, v_event);
    update public.financial_debt_events set card_purchase_id = (v_res ->> 'purchase_id')::uuid where id = v_event;
  else
    foreach v_id in array v_ids loop
      v_res := public.fin_pay_from_source(v_id, case when cardinality(v_ids) = 1 then v_paid else public.fin_charges_remaining(array[v_id]) end,
                 p_date, p_method, p_source, coalesce(p_settle, false), p_notes);
    end loop;
  end if;
  update public.financial_debt_events
     set source_label = v_res ->> 'source_label',
         snapshot = jsonb_build_object('before', v_before, 'after', public.fin_charge_snapshot(v_ids), 'created', '[]'::jsonb, 'origin_active', v_o.is_active)
   where id = v_event;
  return public.fin_debt_result(v_event, false);
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. RPC: estornar quitação/amortização/pagamento no cartão ou desfazer cancelamento
-- -----------------------------------------------------------------------------

create or replace function public.fin_debt_reverse_event(p_event_id uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_e public.financial_debt_events;
  v_o public.financial_origins;
  v_row jsonb;
  v_ids uuid[];
  v_k integer := 0;
begin
  select * into v_e from public.financial_debt_events where id = p_event_id;
  if v_e.id is null then raise exception 'Operação não encontrada.' using errcode = 'P0001'; end if;
  v_o := public.fin_debt_lock(v_e.origin_id, 'edit');
  select * into v_e from public.financial_debt_events where id = p_event_id for update;
  if v_e.reversed_at is not null then raise exception 'Esta operação já foi desfeita — nada foi devolvido de novo.' using errcode = 'P0001'; end if;
  if v_e.event_type = 'pagamento' and v_e.card_purchase_id is null then
    raise exception 'Desfaça o pagamento de cada parcela pelo histórico de pagamentos.' using errcode = 'P0001';
  end if;

  -- Pagamento dentro da própria cobrança (dívida única): o estorno normal já resolve tudo.
  if v_e.payment_id is not null and exists (select 1 from public.financial_charges where id = v_e.payment_charge_id and origin_id = v_e.origin_id) then
    perform public.fin_undo_payment(v_e.payment_id, true, p_note);
    return jsonb_build_object('event_id', v_e.id, 'refunded', v_e.paid_amount);
  end if;

  select coalesce(array_agg((x ->> 'id')::uuid), '{}') into v_ids from jsonb_array_elements(v_e.snapshot -> 'after') x;
  if public.fin_charge_snapshot(v_ids) <> (v_e.snapshot -> 'after') then
    raise exception 'Há pagamentos ou alterações nas parcelas depois desta operação. Desfaça-os primeiro (do mais recente para o mais antigo).' using errcode = 'P0001';
  end if;

  update public.financial_debt_events set reversed_at = now(), reversed_by = auth.uid(), reversal_note = nullif(trim(p_note), '') where id = v_e.id;
  if v_e.payment_id is not null then
    perform public.fin_undo_payment(v_e.payment_id, true, coalesce(nullif(trim(p_note), ''), 'Estorno de quitação/amortização'));
    update public.financial_charges set status = 'cancelado', closure_event_id = v_e.id, updated_by = auth.uid() where id = v_e.payment_charge_id;
  end if;
  if v_e.card_purchase_id is not null then
    perform public.card_cancel_purchase(v_e.card_purchase_id, coalesce(nullif(trim(p_note), ''), 'Estorno do pagamento da dívida'));
  end if;

  -- Restaura as parcelas exatamente como eram.
  for v_row in select * from jsonb_array_elements(v_e.snapshot -> 'after') loop
    v_k := v_k + 1;
    if (v_row ->> 'id') in (select jsonb_array_elements_text(v_e.snapshot -> 'created')) then
      -- Parcela que só existia nesta operação e nunca foi paga (continua no retrato do histórico).
      delete from public.financial_charges where id = (v_row ->> 'id')::uuid;
    else
      update public.financial_charges set due_date = date '2999-01-01' + v_k where id = (v_row ->> 'id')::uuid;
    end if;
  end loop;
  begin
    for v_row in select * from jsonb_array_elements(v_e.snapshot -> 'before') loop
      update public.financial_charges
         set original_amount = (v_row ->> 'original_amount')::numeric, discount_amount = (v_row ->> 'discount_amount')::numeric,
             addition_amount = (v_row ->> 'addition_amount')::numeric, due_date = (v_row ->> 'due_date')::date,
             competency_date = (v_row ->> 'competency_date')::date, status = v_row ->> 'status',
             closure_event_id = nullif(v_row ->> 'closure_event_id', '')::uuid, updated_by = auth.uid()
       where id = (v_row ->> 'id')::uuid;
    end loop;
  exception when unique_violation then
    raise exception 'Já existe outra cobrança desta série na mesma competência — não dá para restaurar sem duplicar.' using errcode = 'P0001';
  end;
  update public.financial_origins set is_active = coalesce((v_e.snapshot ->> 'origin_active')::boolean, is_active) where id = v_e.origin_id;
  return jsonb_build_object('event_id', v_e.id, 'refunded', v_e.paid_amount);
end;
$$;

-- Pagamento de quitação/amortização só se desfaz pela operação inteira
-- (senão as parcelas encerradas não voltariam).
create or replace function public.fin_debt_payment_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_e public.financial_debt_events;
  v_own boolean;
begin
  select * into v_e from public.financial_debt_events where payment_id = old.id and reversed_at is null;
  if v_e.id is not null then
    select exists (select 1 from public.financial_charges where id = old.charge_id and origin_id = v_e.origin_id) into v_own;
    if tg_op = 'DELETE' or new.charge_id is distinct from old.charge_id then
      if v_own then
        update public.financial_debt_events set reversed_at = now(), reversed_by = auth.uid(), reversal_note = 'Pagamento desfeito' where id = v_e.id;
      else
        raise exception 'Este pagamento é de uma quitação/amortização: estorne pela dívida para que as parcelas voltem junto.' using errcode = 'P0001';
      end if;
    elsif new.amount is distinct from old.amount then
      raise exception 'Este pagamento é de uma quitação/amortização: estorne e registre de novo para mudar o valor.' using errcode = 'P0001';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
drop trigger if exists fin_debt_payment_guard on public.financial_payments;
create trigger fin_debt_payment_guard before update or delete on public.financial_payments
  for each row execute function public.fin_debt_payment_guard();

-- -----------------------------------------------------------------------------
-- 9. RPC: vincular categoria pessoal à empresa e unificar lançamentos anteriores
--    p_merge_auto: move tudo que está na categoria automática "Pagamentos da <empresa>".
--    p_extra_charge_ids: lançamentos vinculados à empresa que estão em outra categoria (escolhidos na prévia).
--    Só category_id muda: valor, data, conta, descrição e vínculo ficam iguais.
-- -----------------------------------------------------------------------------

create or replace function public.fin_link_category(
  p_category_id uuid, p_space_id uuid, p_merge_auto boolean default false, p_extra_charge_ids uuid[] default '{}', p_expected_count integer default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_cat public.financial_categories;
  v_other text;
  v_auto uuid;
  v_ids uuid[] := '{}';
  v_purchases uuid[] := '{}';
  v_moved jsonb;
  v_count integer;
begin
  if v_uid is null then raise exception 'Sessão expirada. Entre novamente.' using errcode = 'P0001'; end if;
  select c.* into v_cat from public.financial_categories c join public.spaces s on s.id = c.space_id
   where c.id = p_category_id and s.type = 'personal' and s.owner_id = v_uid for update of c;
  if v_cat.id is null then raise exception 'Categoria não encontrada no seu Financeiro Pessoal.' using errcode = 'P0001'; end if;
  if not public.has_module_permission(v_cat.space_id, 'financeiro', 'edit') then raise exception 'Sem permissão neste financeiro.' using errcode = 'P0001'; end if;

  if p_space_id is null then
    if v_cat.linked_space_id is not null then
      update public.financial_categories set linked_space_id = null where id = v_cat.id;
      insert into public.financial_category_link_events (space_id, category_id, linked_space_id, action, created_by)
      values (v_cat.space_id, v_cat.id, v_cat.linked_space_id, 'desvinculada', v_uid);
    end if;
    return jsonb_build_object('linked', false, 'moved', 0);
  end if;

  select name into v_other from public.financial_categories
   where space_id = v_cat.space_id and linked_space_id = p_space_id and id <> v_cat.id;
  if v_other is not null then
    raise exception 'Esta empresa já está vinculada à categoria "%". Desvincule-a primeiro.', v_other using errcode = 'P0001';
  end if;
  if v_cat.linked_space_id is distinct from p_space_id then
    update public.financial_categories set linked_space_id = p_space_id, is_active = true where id = v_cat.id;
    insert into public.financial_category_link_events (space_id, category_id, linked_space_id, action, created_by)
    values (v_cat.space_id, v_cat.id, p_space_id, 'vinculada', v_uid);
  end if;

  if exists (
    select 1 from unnest(coalesce(p_extra_charge_ids, '{}')) x
     where not exists (select 1 from public.financial_personal_links l join public.financial_charges c on c.id = l.personal_charge_id
                        where l.personal_charge_id = x and l.personal_space_id = v_cat.space_id and l.business_space_id = p_space_id
                          and l.status = 'ativo' and c.kind = 'saida' and c.space_id = v_cat.space_id)
  ) then
    raise exception 'Um dos lançamentos escolhidos não pertence a esta empresa.' using errcode = 'P0001';
  end if;

  if p_merge_auto then
    select id into v_auto from public.financial_categories
     where space_id = v_cat.space_id and kind = 'saida' and name = public.fin_auto_category_name(p_space_id) and id <> v_cat.id;
  end if;
  v_ids := array(select id from public.financial_charges where space_id = v_cat.space_id and category_id is distinct from v_cat.id
                    and (category_id = v_auto or id = any (coalesce(p_extra_charge_ids, '{}'))) order by id for update);
  v_purchases := array(select id from public.credit_card_purchases where space_id = v_cat.space_id and category_id = v_auto);
  select count(*) into v_count from public.financial_charges where id = any (v_ids) and status = 'ativo';
  if p_expected_count is not null and v_count + cardinality(v_purchases) <> p_expected_count then
    raise exception 'Os lançamentos mudaram desde a prévia. Abra a prévia de novo.' using errcode = 'P0001';
  end if;

  if cardinality(v_ids) > 0 or cardinality(v_purchases) > 0 or v_auto is not null then
    select coalesce((select jsonb_agg(jsonb_build_object('charge_id', id, 'from_category_id', category_id)) from public.financial_charges where id = any (v_ids)), '[]'::jsonb)
        || coalesce((select jsonb_agg(jsonb_build_object('purchase_id', id, 'from_category_id', category_id)) from public.credit_card_purchases where id = any (v_purchases)), '[]'::jsonb)
      into v_moved;
    update public.financial_origins set category_id = v_cat.id
     where space_id = v_cat.space_id and (category_id = v_auto
        or (origin_type = 'unico' and id in (select origin_id from public.financial_charges where id = any (v_ids))));
    update public.financial_charges set category_id = v_cat.id where id = any (v_ids);
    update public.credit_card_purchases set category_id = v_cat.id where id = any (v_purchases);
    update public.credit_card_subscriptions set category_id = v_cat.id where space_id = v_cat.space_id and category_id = v_auto;
    -- A automática fica vazia: sai das listas, mas não é apagada.
    update public.financial_categories set is_active = false where id = v_auto;
    insert into public.financial_category_link_events (space_id, category_id, linked_space_id, action, moved, created_by)
    values (v_cat.space_id, v_cat.id, p_space_id, 'unificada', v_moved, v_uid);
  end if;
  return jsonb_build_object('linked', true, 'moved', v_count + cardinality(v_purchases));
end;
$$;

-- -----------------------------------------------------------------------------
-- 10. Permissões de execução
-- -----------------------------------------------------------------------------

do $$
declare
  f text;
begin
  -- Chamáveis pelas Server Actions (cada uma confere permissão e espaço).
  foreach f in array array[
    'fin_cancel_series(uuid, uuid, text, boolean, numeric, uuid, text)',
    'fin_debt_settle(uuid, numeric, date, text, jsonb, numeric, uuid, text)',
    'fin_debt_amortize(uuid, numeric, date, text, jsonb, text, jsonb, boolean, numeric, uuid, text)',
    'fin_debt_pay_charges(uuid, uuid[], numeric, boolean, date, text, jsonb, numeric, uuid, text)',
    'fin_debt_reverse_event(uuid, text)',
    'fin_link_category(uuid, uuid, boolean, uuid[], integer)'
  ] loop
    execute 'revoke execute on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
  -- Internas: nunca direto pela API.
  foreach f in array array[
    'fin_auto_category_name(uuid)', 'fin_personal_category_for(uuid, uuid)', 'fin_attach_personal_card(uuid, uuid, date)',
    'fin_release_personal_debit(public.financial_personal_links)', 'fin_charge_snapshot(uuid[])', 'fin_open_charge_ids(uuid)',
    'fin_charges_remaining(uuid[])', 'fin_close_charges(uuid[], uuid)', 'fin_debt_lock(uuid, text)',
    'fin_pay_from_source(uuid, numeric, date, text, jsonb, boolean, text)',
    'fin_debt_card_purchase(public.financial_origins, uuid, text, numeric, date, jsonb, text)',
    'fin_debt_settlement_payment(public.financial_origins, uuid, text, numeric, numeric, date, text, jsonb, text)',
    'fin_debt_result(uuid, boolean)', 'fin_debt_base_description(public.financial_origins)'
  ] loop
    execute 'revoke execute on function public.' || f || ' from public, anon, authenticated';
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';
