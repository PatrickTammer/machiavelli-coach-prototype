-- Account-owned saved coaching conversations. Apply before the new chat UI.
begin;
create table if not exists public.chat_conversations (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index if not exists chat_conversations_owner_updated on public.chat_conversations(user_id, updated_at desc, id);
create table if not exists public.chat_turns (
  id uuid primary key,
  conversation_id uuid not null,
  user_id uuid not null,
  ordinal bigint generated always as identity,
  user_message text not null check (char_length(user_message) between 1 and 2000),
  assistant_message text not null check (char_length(assistant_message) between 1 and 8000),
  sources jsonb not null default '[]' check (jsonb_typeof(sources) = 'array' and octet_length(sources::text) <= 200000),
  citations jsonb not null default '[]' check (jsonb_typeof(citations) = 'array' and jsonb_array_length(citations) <= 3),
  learning_links jsonb not null default '[]' check (jsonb_typeof(learning_links) = 'array' and jsonb_array_length(learning_links) <= 12),
  foreign key (conversation_id,user_id) references public.chat_conversations(id,user_id) on delete cascade
);
create index if not exists chat_turns_owner_conversation on public.chat_turns(user_id,conversation_id,ordinal);
alter table public.chat_conversations enable row level security;
alter table public.chat_turns enable row level security;
revoke all on public.chat_conversations, public.chat_turns from public, anon, authenticated;
grant select, insert, update, delete on public.chat_conversations to authenticated;
grant select, insert on public.chat_turns to authenticated;
-- Both child and parent are independently scoped to the verified account.
drop policy if exists "Own conversations" on public.chat_conversations;
create policy "Own conversations" on public.chat_conversations for all to authenticated
  using ((select auth.uid()) = user_id and not coalesce((auth.jwt()->>'is_anonymous')::boolean,false))
  with check ((select auth.uid()) = user_id and not coalesce((auth.jwt()->>'is_anonymous')::boolean,false));
drop policy if exists "Own chat turns" on public.chat_turns;
create policy "Own chat turns" on public.chat_turns for all to authenticated
  using ((select auth.uid()) = user_id and not coalesce((auth.jwt()->>'is_anonymous')::boolean,false))
  with check ((select auth.uid()) = user_id and not coalesce((auth.jwt()->>'is_anonymous')::boolean,false));

-- Atomically create a thread if needed and append an idempotent completed turn.
create or replace function public.append_chat_turn(p_owner uuid, p_conversation uuid, p_turn uuid, p_create boolean, p_title text,
  p_user text, p_assistant text, p_sources jsonb, p_citations jsonb, p_learning_links jsonb)
returns void language plpgsql security invoker set search_path = pg_catalog, public, pg_temp as $$
declare
  owner_id uuid := auth.uid();
begin
  if owner_id is null or owner_id is distinct from p_owner or coalesce((auth.jwt()->>'is_anonymous')::boolean,false) then raise exception 'CHAT_AUTH_REQUIRED'; end if;
  if p_create then
    insert into public.chat_conversations(id,user_id,title) values(p_conversation,owner_id,p_title)
      on conflict (id) do nothing;
  end if;
  perform 1 from public.chat_conversations where id = p_conversation and user_id = owner_id for update;
  if not found then raise exception 'CHAT_CONVERSATION_NOT_FOUND'; end if;
  insert into public.chat_turns(id,conversation_id,user_id,user_message,assistant_message,sources,citations,learning_links)
    values(p_turn,p_conversation,owner_id,p_user,p_assistant,p_sources,p_citations,p_learning_links)
    on conflict (id) do nothing;
  if found then
    update public.chat_conversations set updated_at = now() where id = p_conversation and user_id = owner_id;
  end if;
end;
$$;
revoke all on function public.append_chat_turn(uuid,uuid,uuid,boolean,text,text,text,jsonb,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.append_chat_turn(uuid,uuid,uuid,boolean,text,text,text,jsonb,jsonb,jsonb) to authenticated;
commit;
notify pgrst, 'reload schema';
