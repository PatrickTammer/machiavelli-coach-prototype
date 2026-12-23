-- Apply before deploying the v2 retriever, then privately import units.csv.
-- The original chunks remain available for rollback. No source text is public.
create table if not exists public.knowledge_units (
  id uuid primary key,
  document_id uuid not null references public.knowledge_documents(id) on delete cascade,
  ordinal integer not null check (ordinal >= 0),
  section text not null default '',
  section_title text not null default '',
  page_start integer not null check (page_start > 0),
  page_end integer not null check (page_end >= page_start),
  content text not null check (length(content) between 1 and 20000),
  page_blocks jsonb not null check (jsonb_typeof(page_blocks) = 'array'),
  cross_references jsonb not null default '[]' check (jsonb_typeof(cross_references) = 'array'),
  search_vector tsvector generated always as (
    setweight(to_tsvector('english', section || ' ' || section_title), 'A') ||
    setweight(to_tsvector('english', content), 'D')
  ) stored,
  unique (document_id, ordinal)
);
create index if not exists knowledge_units_search_idx on public.knowledge_units using gin(search_vector);
create index if not exists knowledge_units_section_idx on public.knowledge_units(document_id, lower(section));
alter table public.knowledge_units enable row level security;
revoke all on public.knowledge_units from public, anon, authenticated;
grant select on public.knowledge_units to authenticated;
drop policy if exists "Beta accounts read active units" on public.knowledge_units;
create policy "Beta accounts read active units" on public.knowledge_units for select to authenticated
using (auth.uid() is not null and not coalesce((auth.jwt()->>'is_anonymous')::boolean, false)
  and exists (select 1 from public.knowledge_documents d where d.id = document_id and d.active));

create or replace function public.search_reference_units(
  query_text text, exact_sections text[] default '{}', document_filter uuid default null
)
returns table (
  id uuid, document_id uuid, title text, version text, section text, section_title text,
  page_start integer, page_end integer, content text, page_blocks jsonb,
  cross_references jsonb, rank double precision
)
language sql stable security invoker set search_path = pg_catalog, public
as $$
  with query as (select websearch_to_tsquery('english', left(coalesce(query_text, ''), 1000)) as terms)
  select u.id, d.id, d.title, d.version, u.section, u.section_title, u.page_start, u.page_end,
    u.content, u.page_blocks, u.cross_references,
    case when cardinality(exact_sections) > 0 then 1::double precision
      else ts_rank_cd(u.search_vector, q.terms, 32)::double precision end as rank
  from public.knowledge_units u join public.knowledge_documents d on d.id = u.document_id
  cross join query q
  where d.active and (document_filter is null or d.id = document_filter)
    and case when cardinality(exact_sections) > 0 then lower(u.section) = any(exact_sections[1:6])
      else u.search_vector @@ q.terms end
  order by rank desc, d.priority desc, u.ordinal
  limit 24;
$$;
revoke all on function public.search_reference_units(text,text[],uuid) from public, anon;
grant execute on function public.search_reference_units(text,text[],uuid) to authenticated;
