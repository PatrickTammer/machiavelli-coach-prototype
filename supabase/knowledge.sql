-- Curated beta resources. Import source text privately through the SQL Editor.
-- This migration contains schema only, never PDF text or credentials.
create table if not exists public.knowledge_documents (
  id uuid primary key,
  slug text not null,
  title text not null,
  version text not null,
  sha256 text not null check (length(sha256) = 64),
  page_count integer not null check (page_count > 0),
  priority integer not null default 50 check (priority between 0 and 100),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (slug, version)
);

create table if not exists public.knowledge_chunks (
  id uuid primary key,
  document_id uuid not null references public.knowledge_documents(id) on delete cascade,
  ordinal integer not null check (ordinal >= 0),
  page_start integer not null check (page_start > 0),
  page_end integer not null check (page_end >= page_start),
  section text not null default '',
  section_title text not null default '',
  content text not null check (length(content) between 1 and 2400),
  search_vector tsvector generated always as (
    setweight(to_tsvector('english', section || ' ' || section_title), 'A') ||
    setweight(to_tsvector('english', content), 'B')
  ) stored,
  unique (document_id, ordinal)
);
create index if not exists knowledge_chunks_search_idx on public.knowledge_chunks using gin(search_vector);
create index if not exists knowledge_chunks_document_idx on public.knowledge_chunks(document_id, ordinal);

alter table public.knowledge_documents enable row level security;
alter table public.knowledge_chunks enable row level security;
revoke all on public.knowledge_documents, public.knowledge_chunks from public, anon, authenticated;
grant select on public.knowledge_documents, public.knowledge_chunks to authenticated;

drop policy if exists "Beta accounts read active resources" on public.knowledge_documents;
create policy "Beta accounts read active resources" on public.knowledge_documents for select to authenticated
using (active and auth.uid() is not null and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false));
drop policy if exists "Beta accounts read active passages" on public.knowledge_chunks;
create policy "Beta accounts read active passages" on public.knowledge_chunks for select to authenticated
using (auth.uid() is not null and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
  and exists (select 1 from public.knowledge_documents d where d.id = document_id and d.active));

create or replace function public.search_knowledge(query_text text)
returns table (
  id uuid, title text, version text, section text, section_title text,
  page_start integer, page_end integer, content text, rank double precision
)
language sql stable security invoker
set search_path = pg_catalog, public
as $$
  with query as (select websearch_to_tsquery('english', left(coalesce(query_text, ''), 1000)) as terms)
  select c.id, d.title, d.version, c.section, c.section_title, c.page_start, c.page_end, c.content,
    (ts_rank_cd(c.search_vector, q.terms, 32) * (1 + d.priority::double precision / 1000)) as rank
  from public.knowledge_chunks c
  join public.knowledge_documents d on d.id = c.document_id
  cross join query q
  where d.active and c.search_vector @@ q.terms
  order by rank desc, d.priority desc, c.ordinal
  limit 6;
$$;
revoke all on function public.search_knowledge(text) from public, anon;
grant execute on function public.search_knowledge(text) to authenticated;
