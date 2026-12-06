-- Machiavelli beta journal storage. Run this in Supabase SQL Editor.
create table if not exists public.journal_widgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null check (type in ('Reflect', 'Apply', 'Note')),
  title text not null default '',
  content text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists journal_widgets_user_created_idx on public.journal_widgets (user_id, created_at desc);
alter table public.journal_widgets enable row level security;

drop policy if exists "Users read their own journal widgets" on public.journal_widgets;
create policy "Users read their own journal widgets" on public.journal_widgets for select using (auth.uid() = user_id);
drop policy if exists "Users create their own journal widgets" on public.journal_widgets;
create policy "Users create their own journal widgets" on public.journal_widgets for insert with check (auth.uid() = user_id);
drop policy if exists "Users update their own journal widgets" on public.journal_widgets;
create policy "Users update their own journal widgets" on public.journal_widgets for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "Users delete their own journal widgets" on public.journal_widgets;
create policy "Users delete their own journal widgets" on public.journal_widgets for delete using (auth.uid() = user_id);
