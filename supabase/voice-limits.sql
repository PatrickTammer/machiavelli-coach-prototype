-- Apply after chat-limits.sql. These counters are independent of chat messages.
begin;
drop function if exists public.reserve_voice_request();
create or replace function public.reserve_voice_request(p_server_token text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller uuid := auth.uid();
  day_bucket timestamptz := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  hour_bucket timestamptz := date_trunc('hour', now());
  minute_bucket timestamptz := date_trunc('minute', now());
  updated integer;
begin
  perform public.require_quota_server(p_server_token);
  if caller is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    raise exception 'VOICE_AUTH_REQUIRED';
  end if;

  insert into public.chat_usage_limits as counts (scope, bucket, requests)
    values ('voice:user:' || caller::text, day_bucket, 1)
    on conflict (scope, bucket) do update set requests = counts.requests + 1
    where counts.requests < 10 returning requests into updated;
  if updated is null then raise exception 'VOICE_DAILY_LIMIT'; end if;

  insert into public.chat_usage_limits as counts (scope, bucket, requests)
    values ('voice:global:day', day_bucket, 1)
    on conflict (scope, bucket) do update set requests = counts.requests + 1
    where counts.requests < 80 returning requests into updated;
  if updated is null then raise exception 'VOICE_DAILY_LIMIT'; end if;

  insert into public.chat_usage_limits as counts (scope, bucket, requests)
    values ('voice:global:hour', hour_bucket, 1)
    on conflict (scope, bucket) do update set requests = counts.requests + 1
    where counts.requests < 25 returning requests into updated;
  if updated is null then raise exception 'VOICE_HOURLY_LIMIT'; end if;

  insert into public.chat_usage_limits as counts (scope, bucket, requests)
    values ('voice:global:minute', minute_bucket, 1)
    on conflict (scope, bucket) do update set requests = counts.requests + 1
    where counts.requests < 8 returning requests into updated;
  if updated is null then raise exception 'VOICE_MINUTE_LIMIT'; end if;
end;
$$;
revoke all on function public.reserve_voice_request(text) from public, anon, authenticated;
grant execute on function public.reserve_voice_request(text) to authenticated;
commit;
