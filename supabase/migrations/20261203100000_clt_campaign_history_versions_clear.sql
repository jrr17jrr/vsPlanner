-- =============================================================================
-- VSPlanner — Histórico de alterações, versões da campanha e "Limpar resultados"
-- (CLT e MKT).
-- Migration: 20261203100000_clt_campaign_history_versions_clear.sql
--
-- ADITIVA e idempotente: não apaga nem altera nenhum dado existente.
-- Depende de 20261030110000_clt_smart_import.sql e
-- 20261105100000_clt_ad_result_period_edit.sql (e das anteriores do CLT).
--
--   1. clt_campaign_versions: versões da estratégia de UMA campanha. A campanha
--      continua a mesma (mesmo id, mesmos resultados); cada versão começa numa
--      data e vai até o dia anterior ao início da próxima (sem data final
--      gravada — nunca fica inconsistente).
--   2. clt_campaign_changes: histórico de alterações (público, localização,
--      faixa etária, orçamento, imagem, vídeo, texto, objetivo, estratégia,
--      status, configurações de conjuntos e anúncios). Registrado
--      automaticamente pelo Planner ou manualmente ("Registrar alteração",
--      para mudanças feitas direto no Meta Ads).
--   3. clt_clear_results(): "Limpar resultados" de uma campanha, conjunto ou
--      anúncio — tudo, um mês ou um período. Sem a lista confirmada devolve
--      só a PRÉVIA; com ela, exclui SOMENTE os registros de resultados
--      confirmados (e as atualizações ligadas a eles). Campanhas, conjuntos,
--      anúncios, públicos, configurações, histórico e versões ficam intactos.
--   4. clt_import_bundle(): numa campanha EXISTENTE, as datas importadas só
--      AMPLIAM o período (início = o menor, fim = o maior) — reimportar um mês
--      novo não "move" a campanha para fora dos meses anteriores.
--
-- COMO EXECUTAR: Supabase Dashboard → SQL Editor → New query → colar este
-- arquivo inteiro → Run. Seguro para reexecutar.
-- =============================================================================

-- 1. Versões ---------------------------------------------------------------------
create table if not exists public.clt_campaign_versions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid not null references public.clt_companies(id) on delete cascade,
  campaign_id uuid not null references public.clt_campaigns(id) on delete cascade,
  version_number integer not null check (version_number >= 1),
  label text,
  starts_on date not null,
  notes text,
  created_by_name text,
  created_at timestamptz not null default now(),
  unique (campaign_id, version_number),
  unique (campaign_id, starts_on)
);
create index if not exists clt_campaign_versions_company_idx on public.clt_campaign_versions (company_id, campaign_id);
alter table public.clt_campaign_versions enable row level security;
drop policy if exists "owner manages campaign versions" on public.clt_campaign_versions;
create policy "owner manages campaign versions" on public.clt_campaign_versions for all to authenticated
  using (user_id = auth.uid() and exists (select 1 from public.clt_campaigns c where c.id = campaign_id and c.company_id = clt_campaign_versions.company_id and c.user_id = auth.uid()))
  with check (user_id = auth.uid() and exists (select 1 from public.clt_campaigns c where c.id = campaign_id and c.company_id = clt_campaign_versions.company_id and c.user_id = auth.uid()));
grant select, insert, update, delete on public.clt_campaign_versions to authenticated;
revoke all on public.clt_campaign_versions from anon;

-- 2. Histórico de alterações ----------------------------------------------------
create table if not exists public.clt_campaign_changes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid not null references public.clt_companies(id) on delete cascade,
  campaign_id uuid not null references public.clt_campaigns(id) on delete cascade,
  ad_set_id uuid references public.clt_ad_sets(id) on delete set null,
  creative_id uuid references public.clt_ad_creatives(id) on delete set null,
  target_level text not null check (target_level in ('campanha', 'conjunto', 'anuncio')),
  target_name text,
  category text not null check (category in ('publico', 'localizacao', 'faixa_etaria', 'orcamento', 'imagem', 'video', 'texto',
    'objetivo', 'estrategia', 'status', 'config_conjunto', 'config_anuncio', 'outro')),
  field_label text,
  old_value text,
  new_value text,
  notes text,
  changed_on date not null,
  -- Versão que esta alteração INICIOU (quando marcou "nova versão"); a versão
  -- em vigor de qualquer alteração é calculada pela data.
  version_id uuid references public.clt_campaign_versions(id) on delete set null,
  origin text not null default 'manual' check (origin in ('planner', 'meta_ads', 'importacao', 'manual')),
  created_by_name text,
  created_at timestamptz not null default now()
);
create index if not exists clt_campaign_changes_campaign_idx on public.clt_campaign_changes (campaign_id, changed_on desc, created_at desc);
create index if not exists clt_campaign_changes_company_idx on public.clt_campaign_changes (company_id, changed_on desc);
alter table public.clt_campaign_changes enable row level security;
drop policy if exists "owner manages campaign changes" on public.clt_campaign_changes;
create policy "owner manages campaign changes" on public.clt_campaign_changes for all to authenticated
  using (user_id = auth.uid() and exists (select 1 from public.clt_campaigns c where c.id = campaign_id and c.company_id = clt_campaign_changes.company_id and c.user_id = auth.uid()))
  with check (user_id = auth.uid() and exists (select 1 from public.clt_campaigns c where c.id = campaign_id and c.company_id = clt_campaign_changes.company_id and c.user_id = auth.uid()));
grant select, insert, update, delete on public.clt_campaign_changes to authenticated;
revoke all on public.clt_campaign_changes from anon;

-- 3. Limpar resultados -----------------------------------------------------------
/*
 * Escopo: campanha (obrigatória) → conjunto (opcional) → anúncio (opcional),
 * e período opcional [p_from, p_to]. Só entram registros INTEIRAMENTE dentro
 * do período; registros que cruzam a borda são listados em "partial" e NÃO
 * são excluídos (nada é rateado nem cortado).
 *
 * p_confirm_ids NULL → só prévia (nada muda).
 * p_confirm_ids preenchido → exclui somente os ids confirmados que AINDA estão
 * no escopo (o que entrou depois da prévia não é excluído).
 *
 * SECURITY DEFINER porque o histórico de "Atualizar resultados" é imutável
 * pela API; o dono é conferido em todas as consultas (user_id = auth.uid()).
 */
create or replace function public.clt_clear_results(
  p_company_id uuid,
  p_campaign_id uuid,
  p_ad_set_id uuid default null,
  p_creative_id uuid default null,
  p_from date default null,
  p_to date default null,
  p_confirm_ids uuid[] default null,
  p_include_campaign_totals boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_set uuid := p_ad_set_id;
  v_metrics uuid[]; v_levels uuid[]; v_entries uuid[]; v_recs uuid[]; v_updates uuid[];
  v_out jsonb;
  v_totals jsonb := null;
  n_metrics int := 0; n_levels int := 0; n_entries int := 0; n_recs int := 0; n_updates int := 0;
begin
  if v_uid is null then raise exception 'Sessão inválida.' using errcode = '28000'; end if;
  if not exists (select 1 from clt_campaigns c join clt_companies co on co.id = c.company_id
                 where c.id = p_campaign_id and c.company_id = p_company_id and c.user_id = v_uid and co.user_id = v_uid) then
    raise exception 'Campanha não encontrada.';
  end if;
  if p_creative_id is not null then
    select a.ad_set_id into v_set from clt_ad_creatives a join clt_ad_sets s on s.id = a.ad_set_id
     where a.id = p_creative_id and a.user_id = v_uid and s.campaign_id = p_campaign_id and (p_ad_set_id is null or a.ad_set_id = p_ad_set_id);
    if v_set is null then raise exception 'Anúncio não encontrado nesta campanha.'; end if;
  elsif p_ad_set_id is not null and not exists (select 1 from clt_ad_sets where id = p_ad_set_id and campaign_id = p_campaign_id and user_id = v_uid) then
    raise exception 'Conjunto não encontrado nesta campanha.';
  end if;
  if (p_from is null) <> (p_to is null) or p_to < p_from then raise exception 'Período inválido.'; end if;

  -- Registros por período (importados e "Atualizar resultados") inteiramente no período.
  select coalesce(array_agg(m.id), '{}') into v_metrics from clt_ad_period_metrics m
   where m.user_id = v_uid and m.company_id = p_company_id and m.campaign_id = p_campaign_id
     and (v_set is null or m.ad_set_id = v_set) and (p_creative_id is null or m.creative_id = p_creative_id)
     and (p_from is null or (m.period_start >= p_from and m.period_end <= p_to));
  -- Lançamentos antigos por anúncio/conjunto (um dia cada).
  select coalesce(array_agg(r.id), '{}') into v_levels from clt_ad_level_results r
   where r.user_id = v_uid and r.campaign_id = p_campaign_id
     and (v_set is null or r.ad_set_id = v_set) and (p_creative_id is null or r.creative_id = p_creative_id)
     and (p_from is null or r.entry_date between p_from and p_to);
  -- Lançamentos antigos da campanha e totais de reconciliação: só no escopo da campanha inteira.
  if v_set is null then
    select coalesce(array_agg(e.id), '{}') into v_entries from clt_campaign_result_entries e
     where e.user_id = v_uid and e.campaign_id = p_campaign_id and (p_from is null or e.entry_date between p_from and p_to);
    select coalesce(array_agg(x.id), '{}') into v_recs from clt_campaign_reconciliations x
     where x.user_id = v_uid and x.company_id = p_company_id and x.campaign_id = p_campaign_id
       and (p_from is null or (x.period_start >= p_from and x.period_end <= p_to));
  else
    v_entries := '{}'; v_recs := '{}';
  end if;

  if p_confirm_ids is null then
    -- PRÉVIA: nada é alterado.
    select coalesce(array_agg(u.id), '{}') into v_updates from clt_ad_result_updates u
     where u.user_id = v_uid and u.period_metric_id = any (v_metrics);
    if v_set is null and p_from is null then
      select jsonb_build_object('spent_amount', coalesce(spent_amount, 0), 'messages', coalesce(messages, 0), 'sales', coalesce(sales, 0), 'views', coalesce(views, 0))
        into v_totals from clt_campaigns where id = p_campaign_id;
    end if;
    return jsonb_build_object(
      'metrics', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'ad_set_id', m.ad_set_id, 'creative_id', m.creative_id,
          'period_start', m.period_start, 'period_end', m.period_end, 'source', coalesce(m.source, 'import'),
          'spend', m.spend, 'conversations', m.conversations, 'impressions', m.impressions, 'sales', m.sales, 'revenue', m.revenue)
          order by m.period_start, m.period_end) from clt_ad_period_metrics m where m.id = any (v_metrics)), '[]'::jsonb),
      'level_results', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'ad_set_id', r.ad_set_id, 'creative_id', r.creative_id,
          'entry_date', r.entry_date, 'spend', r.spent_amount, 'conversations', r.messages, 'sales', r.sales) order by r.entry_date)
          from clt_ad_level_results r where r.id = any (v_levels)), '[]'::jsonb),
      'campaign_entries', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'entry_date', e.entry_date, 'spend', e.spent_amount,
          'conversations', e.messages, 'sales', e.sales) order by e.entry_date)
          from clt_campaign_result_entries e where e.id = any (v_entries)), '[]'::jsonb),
      'reconciliations', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'period_start', x.period_start, 'period_end', x.period_end,
          'reported_spend', x.reported_spend, 'reported_conversations', x.reported_conversations) order by x.period_start)
          from clt_campaign_reconciliations x where x.id = any (v_recs)), '[]'::jsonb),
      'updates', cardinality(v_updates),
      -- Registros que cruzam a borda do período: NÃO são excluídos.
      'partial', case when p_from is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'creative_id', m.creative_id,
          'period_start', m.period_start, 'period_end', m.period_end, 'source', coalesce(m.source, 'import'), 'spend', m.spend) order by m.period_start)
          from clt_ad_period_metrics m
          where m.user_id = v_uid and m.company_id = p_company_id and m.campaign_id = p_campaign_id
            and (v_set is null or m.ad_set_id = v_set) and (p_creative_id is null or m.creative_id = p_creative_id)
            and m.period_start <= p_to and m.period_end >= p_from and not (m.period_start >= p_from and m.period_end <= p_to)), '[]'::jsonb) end,
      'campaign_totals', v_totals
    );
  end if;

  -- EXCLUSÃO: só o que foi confirmado e continua no escopo.
  v_metrics := array(select unnest(v_metrics) intersect select unnest(p_confirm_ids));
  v_levels := array(select unnest(v_levels) intersect select unnest(p_confirm_ids));
  v_entries := array(select unnest(v_entries) intersect select unnest(p_confirm_ids));
  v_recs := array(select unnest(v_recs) intersect select unnest(p_confirm_ids));

  -- Atualizações ligadas aos registros excluídos (as correções de período saem junto, em cascata).
  with d as (delete from clt_ad_result_updates u where u.user_id = v_uid and u.period_metric_id = any (v_metrics) returning 1)
  select count(*) into n_updates from d;
  with d as (delete from clt_ad_period_metrics m where m.user_id = v_uid and m.id = any (v_metrics) returning 1)
  select count(*) into n_metrics from d;
  with d as (delete from clt_ad_level_results r where r.user_id = v_uid and r.id = any (v_levels) returning 1)
  select count(*) into n_levels from d;
  with d as (delete from clt_campaign_result_entries e where e.user_id = v_uid and e.id = any (v_entries) returning 1)
  select count(*) into n_entries from d;
  with d as (delete from clt_campaign_reconciliations x where x.user_id = v_uid and x.id = any (v_recs) returning 1)
  select count(*) into n_recs from d;
  -- Totais digitados direto na campanha (formato antigo): só "tudo da campanha" e só se pedido.
  if p_include_campaign_totals and v_set is null and p_from is null then
    update clt_campaigns set spent_amount = 0, messages = 0, sales = 0, views = 0 where id = p_campaign_id and user_id = v_uid;
  end if;

  v_out := jsonb_build_object('metrics', n_metrics, 'level_results', n_levels, 'campaign_entries', n_entries,
    'reconciliations', n_recs, 'updates', n_updates, 'campaign_totals_cleared', p_include_campaign_totals and v_set is null and p_from is null);
  return v_out;
end;
$$;

revoke all on function public.clt_clear_results(uuid, uuid, uuid, uuid, date, date, uuid[], boolean) from public, anon;
grant execute on function public.clt_clear_results(uuid, uuid, uuid, uuid, date, date, uuid[], boolean) to authenticated;

-- 4. Importador: campanha existente mantém a identidade e o período original --------
-- Mesma função de 20261030110000_clt_smart_import.sql; muda só o cálculo das datas
-- da campanha EXISTENTE (início = menor, fim = maior). Mesma assinatura e permissão.
create or replace function public.clt_import_bundle(p_company_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_period_start date := nullif(p_payload #>> '{period,start}', '')::date;
  v_period_end date := nullif(p_payload #>> '{period,end}', '')::date;
  v_refs jsonb := '{}'::jsonb;
  v_aud jsonb; v_cmp jsonb; v_set jsonb; v_ad jsonb; v_m jsonb; v_rec jsonb;
  v_id uuid; v_src uuid; v_cmp_id uuid; v_set_id uuid; v_ad_id uuid; v_aud_id uuid;
  v_run_id uuid := gen_random_uuid();
  v_starts date; v_ends date;
  n jsonb := jsonb_build_object(
    'audiences_created', 0, 'audiences_updated', 0, 'campaigns_created', 0, 'campaigns_updated', 0,
    'ad_sets_created', 0, 'ad_sets_updated', 0, 'ads_created', 0, 'ads_updated', 0, 'metrics_saved', 0, 'reconciliations_saved', 0);
begin
  if v_uid is null then
    raise exception 'Sessão inválida.' using errcode = '28000';
  end if;
  if not exists (select 1 from clt_companies where id = p_company_id and user_id = v_uid) then
    raise exception 'Empresa não encontrada.';
  end if;
  if (v_period_start is null) <> (v_period_end is null) or v_period_end < v_period_start then
    raise exception 'Período das métricas inválido.';
  end if;

  -- Públicos: semelhantes por último, para a origem já existir.
  for v_aud in
    select value from jsonb_array_elements(coalesce(p_payload -> 'audiences', '[]'::jsonb))
    order by (value ->> 'audience_type') = 'semelhante'
  loop
    v_src := null;
    if v_aud ->> 'audience_type' = 'semelhante' then
      v_src := coalesce(nullif(v_aud ->> 'source_existing_id', '')::uuid, nullif(v_refs ->> (v_aud ->> 'source_ref'), '')::uuid);
      if v_src is null or not exists (select 1 from clt_audiences where id = v_src and company_id = p_company_id and user_id = v_uid) then
        raise exception 'Público de origem não encontrado para "%".', v_aud ->> 'name';
      end if;
    end if;
    v_id := null;
    if nullif(v_aud ->> 'existing_id', '') is not null then
      update clt_audiences set
        name = v_aud ->> 'name',
        external_key = coalesce(external_key, nullif(v_aud ->> 'external_key', '')),
        settings = coalesce(settings, '{}'::jsonb) || coalesce(v_aud -> 'settings', '{}'::jsonb),
        source_audience_id = coalesce(v_src, source_audience_id),
        updated_at = now()
      where id = (v_aud ->> 'existing_id')::uuid and company_id = p_company_id and user_id = v_uid
        and audience_type = v_aud ->> 'audience_type'
      returning id into v_id;
      if v_id is null then raise exception 'Público "%" não pôde ser atualizado (tipo ou empresa divergente).', v_aud ->> 'name'; end if;
      n := jsonb_set(n, '{audiences_updated}', to_jsonb((n ->> 'audiences_updated')::int + 1));
    else
      insert into clt_audiences (user_id, company_id, name, audience_type, settings, source_audience_id, external_key)
      values (v_uid, p_company_id, v_aud ->> 'name', v_aud ->> 'audience_type', coalesce(v_aud -> 'settings', '{}'::jsonb), v_src, nullif(v_aud ->> 'external_key', ''))
      returning id into v_id;
      n := jsonb_set(n, '{audiences_created}', to_jsonb((n ->> 'audiences_created')::int + 1));
    end if;
    v_refs := v_refs || jsonb_build_object(v_aud ->> 'ref', v_id);
  end loop;

  for v_cmp in select value from jsonb_array_elements(coalesce(p_payload -> 'campaigns', '[]'::jsonb)) loop
    v_cmp_id := null;
    if nullif(v_cmp ->> 'existing_id', '') is not null then
      -- Campanha existente: as datas importadas só AMPLIAM o período (a mesma campanha segue valendo nos meses anteriores).
      select least(coalesce(nullif(v_cmp ->> 'starts_on', '')::date, starts_on), starts_on), greatest(coalesce(nullif(v_cmp ->> 'ends_on', '')::date, ends_on), ends_on)
        into v_starts, v_ends from clt_campaigns where id = (v_cmp ->> 'existing_id')::uuid and company_id = p_company_id and user_id = v_uid;
      update clt_campaigns set
        name = v_cmp ->> 'name',
        meta_campaign_id = coalesce(meta_campaign_id, nullif(v_cmp ->> 'meta_campaign_id', '')),
        objective = coalesce(nullif(v_cmp ->> 'objective', ''), objective),
        daily_budget = coalesce(nullif(v_cmp ->> 'daily_budget', '')::numeric, daily_budget),
        starts_on = v_starts,
        ends_on = greatest(v_ends, v_starts),
        campaign_status = case when (v_cmp ->> 'status_explicit')::boolean then v_cmp ->> 'campaign_status' else campaign_status end,
        created_in_meta = created_in_meta or nullif(v_cmp ->> 'meta_campaign_id', '') is not null
      where id = (v_cmp ->> 'existing_id')::uuid and company_id = p_company_id and user_id = v_uid
      returning id into v_cmp_id;
      if v_cmp_id is null then raise exception 'Campanha "%" não encontrada nesta empresa.', v_cmp ->> 'name'; end if;
      n := jsonb_set(n, '{campaigns_updated}', to_jsonb((n ->> 'campaigns_updated')::int + 1));
    else
      insert into clt_campaigns (user_id, company_id, name, objective, description, starts_on, ends_on, budget_type, daily_budget,
        planned_amount, campaign_status, spent_amount, messages, sales, views, meta_campaign_id, created_in_meta)
      values (v_uid, p_company_id, v_cmp ->> 'name', nullif(v_cmp ->> 'objective', ''), nullif(v_cmp ->> 'notes', ''),
        (v_cmp ->> 'starts_on')::date, (v_cmp ->> 'ends_on')::date, v_cmp ->> 'budget_type', nullif(v_cmp ->> 'daily_budget', '')::numeric,
        0, v_cmp ->> 'campaign_status', 0, 0, 0, 0, nullif(v_cmp ->> 'meta_campaign_id', ''), nullif(v_cmp ->> 'meta_campaign_id', '') is not null)
      returning id into v_cmp_id;
      n := jsonb_set(n, '{campaigns_created}', to_jsonb((n ->> 'campaigns_created')::int + 1));
    end if;

    v_rec := v_cmp -> 'reconciliation';
    if v_rec is not null and jsonb_typeof(v_rec) = 'object' and v_period_start is not null then
      insert into clt_campaign_reconciliations (user_id, company_id, campaign_id, period_start, period_end, reported_spend,
        reported_conversations, reported_impressions, unallocated_spend, unallocated_conversations, notes)
      values (v_uid, p_company_id, v_cmp_id, v_period_start, v_period_end, nullif(v_rec ->> 'reported_spend', '')::numeric,
        nullif(v_rec ->> 'reported_conversations', '')::int, nullif(v_rec ->> 'reported_impressions', '')::int,
        nullif(v_rec ->> 'unallocated_spend', '')::numeric, nullif(v_rec ->> 'unallocated_conversations', '')::int, nullif(v_cmp ->> 'notes', ''))
      on conflict (campaign_id, period_start, period_end) do update set
        reported_spend = coalesce(excluded.reported_spend, clt_campaign_reconciliations.reported_spend),
        reported_conversations = coalesce(excluded.reported_conversations, clt_campaign_reconciliations.reported_conversations),
        reported_impressions = coalesce(excluded.reported_impressions, clt_campaign_reconciliations.reported_impressions),
        unallocated_spend = coalesce(excluded.unallocated_spend, clt_campaign_reconciliations.unallocated_spend),
        unallocated_conversations = coalesce(excluded.unallocated_conversations, clt_campaign_reconciliations.unallocated_conversations),
        notes = coalesce(excluded.notes, clt_campaign_reconciliations.notes),
        updated_at = now();
      n := jsonb_set(n, '{reconciliations_saved}', to_jsonb((n ->> 'reconciliations_saved')::int + 1));
    end if;

    for v_set in select value from jsonb_array_elements(coalesce(v_cmp -> 'ad_sets', '[]'::jsonb)) loop
      v_aud_id := coalesce(nullif(v_set ->> 'audience_existing_id', '')::uuid, nullif(v_refs ->> (v_set ->> 'audience_ref'), '')::uuid);
      if nullif(v_set ->> 'audience_ref', '') is not null and v_aud_id is null then
        raise exception 'Público do conjunto "%" não resolvido.', v_set ->> 'name';
      end if;
      if v_aud_id is not null and not exists (select 1 from clt_audiences where id = v_aud_id and company_id = p_company_id and user_id = v_uid) then
        raise exception 'O público do conjunto "%" é de outra empresa.', v_set ->> 'name';
      end if;
      v_set_id := null;
      if nullif(v_set ->> 'existing_id', '') is not null then
        update clt_ad_sets set
          name = v_set ->> 'name',
          meta_adset_id = coalesce(meta_adset_id, nullif(v_set ->> 'meta_adset_id', '')),
          saved_audience_id = coalesce(v_aud_id, saved_audience_id),
          daily_budget = coalesce(nullif(v_set ->> 'daily_budget', '')::numeric, daily_budget),
          starts_at_local = coalesce(nullif(v_set ->> 'starts_at', '')::timestamp, starts_at_local),
          ends_at_local = coalesce(nullif(v_set ->> 'ends_at', '')::timestamp, ends_at_local),
          reported_status = coalesce(nullif(v_set ->> 'status', ''), reported_status),
          placements = coalesce(nullif(v_set ->> 'placements', ''), placements),
          notes = coalesce(nullif(v_set ->> 'notes', ''), notes)
        where id = (v_set ->> 'existing_id')::uuid and campaign_id = v_cmp_id and user_id = v_uid
        returning id into v_set_id;
        if v_set_id is null then raise exception 'Conjunto "%" não pertence à campanha.', v_set ->> 'name'; end if;
        n := jsonb_set(n, '{ad_sets_updated}', to_jsonb((n ->> 'ad_sets_updated')::int + 1));
      else
        insert into clt_ad_sets (user_id, campaign_id, name, saved_audience_id, budget_amount, daily_budget, meta_adset_id,
          starts_at_local, ends_at_local, reported_status, placements, notes)
        values (v_uid, v_cmp_id, v_set ->> 'name', v_aud_id, coalesce(nullif(v_set ->> 'daily_budget', '')::numeric, 0),
          nullif(v_set ->> 'daily_budget', '')::numeric, nullif(v_set ->> 'meta_adset_id', ''), nullif(v_set ->> 'starts_at', '')::timestamp,
          nullif(v_set ->> 'ends_at', '')::timestamp, nullif(v_set ->> 'status', ''), nullif(v_set ->> 'placements', ''), nullif(v_set ->> 'notes', ''))
        returning id into v_set_id;
        n := jsonb_set(n, '{ad_sets_created}', to_jsonb((n ->> 'ad_sets_created')::int + 1));
      end if;

      for v_ad in select value from jsonb_array_elements(coalesce(v_set -> 'ads', '[]'::jsonb)) loop
        v_ad_id := null;
        if nullif(v_ad ->> 'existing_id', '') is not null then
          update clt_ad_creatives set
            name = v_ad ->> 'name',
            meta_ad_id = coalesce(meta_ad_id, nullif(v_ad ->> 'meta_ad_id', '')),
            post_id = coalesce(nullif(v_ad ->> 'post_id', ''), post_id),
            notes = coalesce(nullif(v_ad ->> 'notes', ''), notes)
          where id = (v_ad ->> 'existing_id')::uuid and ad_set_id = v_set_id and user_id = v_uid
          returning id into v_ad_id;
          if v_ad_id is null then raise exception 'Anúncio "%" não pertence ao conjunto.', v_ad ->> 'name'; end if;
          n := jsonb_set(n, '{ads_updated}', to_jsonb((n ->> 'ads_updated')::int + 1));
        else
          insert into clt_ad_creatives (user_id, ad_set_id, name, format, notes, meta_ad_id, post_id)
          values (v_uid, v_set_id, v_ad ->> 'name', coalesce(nullif(v_ad ->> 'format', ''), 'outro'), nullif(v_ad ->> 'notes', ''),
            nullif(v_ad ->> 'meta_ad_id', ''), nullif(v_ad ->> 'post_id', ''))
          returning id into v_ad_id;
          n := jsonb_set(n, '{ads_created}', to_jsonb((n ->> 'ads_created')::int + 1));
        end if;

        v_m := v_ad -> 'metrics';
        if v_m is not null and jsonb_typeof(v_m) = 'object' then
          if v_period_start is null then raise exception 'Período das métricas não informado.'; end if;
          insert into clt_ad_period_metrics (user_id, company_id, campaign_id, ad_set_id, creative_id, period_start, period_end,
            spend, conversations, sales, revenue, impressions, reach, link_clicks, leads, notes, source, import_run_id)
          values (v_uid, p_company_id, v_cmp_id, v_set_id, v_ad_id, v_period_start, v_period_end,
            nullif(v_m ->> 'spend', '')::numeric, nullif(v_m ->> 'conversations', '')::int, nullif(v_m ->> 'sales', '')::int,
            nullif(v_m ->> 'revenue', '')::numeric, nullif(v_m ->> 'impressions', '')::int, nullif(v_m ->> 'reach', '')::int,
            nullif(v_m ->> 'linkClicks', '')::int, nullif(v_m ->> 'leads', '')::int, nullif(v_ad ->> 'notes', ''),
            coalesce(p_payload ->> 'source_format', 'import'), v_run_id)
          on conflict (creative_id, period_start, period_end) do update set
            -- Valor ausente na reimportação NÃO apaga o valor já salvo.
            spend = coalesce(excluded.spend, clt_ad_period_metrics.spend),
            conversations = coalesce(excluded.conversations, clt_ad_period_metrics.conversations),
            sales = coalesce(excluded.sales, clt_ad_period_metrics.sales),
            revenue = coalesce(excluded.revenue, clt_ad_period_metrics.revenue),
            impressions = coalesce(excluded.impressions, clt_ad_period_metrics.impressions),
            reach = coalesce(excluded.reach, clt_ad_period_metrics.reach),
            link_clicks = coalesce(excluded.link_clicks, clt_ad_period_metrics.link_clicks),
            leads = coalesce(excluded.leads, clt_ad_period_metrics.leads),
            notes = coalesce(excluded.notes, clt_ad_period_metrics.notes),
            import_run_id = excluded.import_run_id,
            updated_at = now();
          n := jsonb_set(n, '{metrics_saved}', to_jsonb((n ->> 'metrics_saved')::int + 1));
        end if;
      end loop;
    end loop;
  end loop;

  insert into clt_import_runs (id, user_id, company_id, source_format, period_start, period_end, summary)
  values (v_run_id, v_uid, p_company_id, coalesce(p_payload ->> 'source_format', 'import'), v_period_start, v_period_end, n);

  return n || jsonb_build_object('import_run_id', v_run_id);
end;
$$;

grant execute on function public.clt_import_bundle(uuid, jsonb) to authenticated;
