-- Apply in the existing project SQL Editor. See AI_SETUP.md for the server secret.
begin;
-- Contains counters only, never prompts, replies, emails, or journal content.
create table if not exists public.chat_usage_limits (
  scope text not null,
  bucket timestamptz not null,
  requests integer not null default 0 check (requests >= 0),
  primary key (scope, bucket)
);
alter table public.chat_usage_limits enable row level security;
revoke all on public.chat_usage_limits from public, anon, authenticated;

-- The server submits a random secret with the verified user's JWT. Only its hash is stored.
create table if not exists public.chat_quota_guard (
  singleton boolean primary key check (singleton),
  token_digest bytea not null check (octet_length(token_digest) = 32)
);
alter table public.chat_quota_guard enable row level security;
revoke all on public.chat_quota_guard from public, anon, authenticated;

create or replace function public.require_quota_server(p_server_token text)
returns void language plpgsql security definer set search_path = pg_catalog, public, pg_temp
as $$
begin
  if p_server_token is null or length(p_server_token) <> 64 or not exists (
    select 1 from public.chat_quota_guard where singleton
      and token_digest = sha256(convert_to(p_server_token, 'UTF8'))
  ) then
    raise exception 'QUOTA_SERVER_REQUIRED';
  end if;
end;
$$;
revoke all on function public.require_quota_server(text) from public, anon, authenticated;

drop function if exists public.reserve_chat_request();
create or replace function public.reserve_chat_request(p_server_token text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller uuid := auth.uid();
  day_bucket timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  minute_bucket timestamptz := date_trunc('minute', now());
  updated integer;
begin
  perform public.require_quota_server(p_server_token);
  if caller is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    raise exception 'CHAT_AUTH_REQUIRED';
  end if;

  insert into public.chat_usage_limits as counts (scope, bucket, requests)
    values ('user:' || caller::text, day_bucket, 1)
    on conflict (scope, bucket) do update set requests = counts.requests + 1
    where counts.requests < 10 returning requests into updated;
  if updated is null then raise exception 'CHAT_DAILY_LIMIT'; end if;

  insert into public.chat_usage_limits as counts (scope, bucket, requests)
    values ('global:day', day_bucket, 1)
    on conflict (scope, bucket) do update set requests = counts.requests + 1
    where counts.requests < 80 returning requests into updated;
  if updated is null then raise exception 'CHAT_DAILY_LIMIT'; end if;

  insert into public.chat_usage_limits as counts (scope, bucket, requests)
    values ('global:minute', minute_bucket, 1)
    on conflict (scope, bucket) do update set requests = counts.requests + 1
    where counts.requests < 8 returning requests into updated;
  if updated is null then raise exception 'CHAT_MINUTE_LIMIT'; end if;
  -- Exceptions roll back every counter in this transaction.
end;
$$;
revoke all on function public.reserve_chat_request(text) from public, anon, authenticated;
grant execute on function public.reserve_chat_request(text) to authenticated;
commit;
