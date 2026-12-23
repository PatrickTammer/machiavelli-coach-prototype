-- Apply before deploying clients that use revision-checked workplace profile saves.
-- Existing rows keep their context and receive revision zero. Older clients'
-- updates also advance the revision.
begin;
alter table public.workplace_profiles
  add column if not exists revision bigint not null default 0 check (revision >= 0);

create or replace function public.advance_workplace_profile_revision()
returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    new.revision := 0;
  else
    new.revision := old.revision + 1;
  end if;
  return new;
end;
$$;
revoke all on function public.advance_workplace_profile_revision() from public, anon, authenticated;

create or replace trigger advance_workplace_profile_revision
before insert or update on public.workplace_profiles
for each row execute function public.advance_workplace_profile_revision();
commit;
notify pgrst, 'reload schema';
