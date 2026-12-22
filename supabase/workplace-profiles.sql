-- Optional, account-specific workplace context document. Apply once in Supabase.
create table if not exists public.workplace_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  workplace_context jsonb not null default '{}'::jsonb
    check (jsonb_typeof(workplace_context) = 'object' and octet_length(workplace_context::text) <= 10000),
  onboarding_seen boolean not null default false
);

alter table public.workplace_profiles enable row level security;
revoke all on public.workplace_profiles from anon, public;
grant select, insert, update, delete on public.workplace_profiles to authenticated;

create policy "Users read their own workplace profile" on public.workplace_profiles
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users create their own workplace profile" on public.workplace_profiles
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users update their own workplace profile" on public.workplace_profiles
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "Users delete their own workplace profile" on public.workplace_profiles
  for delete to authenticated using ((select auth.uid()) = user_id);
