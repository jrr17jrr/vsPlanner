create table public.personal_notes (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
 title text not null default '' check (char_length(title) <= 200),
 content text not null default '' check (char_length(content) <= 50000),
 pinned boolean not null default false,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
alter table public.personal_notes enable row level security;
revoke all on public.personal_notes from anon, authenticated;
grant select, insert, update, delete on public.personal_notes to authenticated;
create policy personal_notes_owner on public.personal_notes for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create index personal_notes_user_order on public.personal_notes(user_id, pinned desc, updated_at desc);
create function public.personal_notes_touch() returns trigger language plpgsql security invoker set search_path = '' as $$
begin
 new.updated_at := now();
 new.created_at := old.created_at;
 return new;
end;
$$;
create trigger personal_notes_touch before update on public.personal_notes for each row execute function public.personal_notes_touch();
