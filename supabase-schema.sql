-- Aftertaste schema (strictly isolated with media_ prefix)
-- cover_url stores ONLY lightweight external https:// URLs (no base64/blobs).

create table if not exists public.media_items (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  creator text not null default '',
  type text not null check (type in ('album', 'film', 'game', 'anime', 'series', 'book')),
  year integer,
  cover_url text not null default '',
  status text not null default 'completed' check (status in ('completed', 'in_progress')),
  rating integer check (rating is null or (rating >= 1 and rating <= 10)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.media_logs (
  id text primary key,
  item_id text not null references public.media_items(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  log_date date not null,
  note text not null default '',
  prompt text not null default '',
  rating integer check (rating is null or (rating >= 1 and rating <= 10)),
  created_at timestamptz not null default now()
);

create index if not exists idx_media_items_user_updated on public.media_items(user_id, updated_at desc);
create index if not exists idx_media_logs_item_date on public.media_logs(item_id, log_date desc);
create index if not exists idx_media_logs_user_date on public.media_logs(user_id, log_date desc);

alter table public.media_items enable row level security;
alter table public.media_logs enable row level security;

drop policy if exists "media_items_select_own" on public.media_items;
drop policy if exists "media_items_insert_own" on public.media_items;
drop policy if exists "media_items_update_own" on public.media_items;
drop policy if exists "media_items_delete_own" on public.media_items;

create policy "media_items_select_own" on public.media_items
  for select to authenticated using (auth.uid() = user_id);
create policy "media_items_insert_own" on public.media_items
  for insert to authenticated with check (auth.uid() = user_id);
create policy "media_items_update_own" on public.media_items
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "media_items_delete_own" on public.media_items
  for delete to authenticated using (auth.uid() = user_id);

drop policy if exists "media_logs_select_own" on public.media_logs;
drop policy if exists "media_logs_insert_own" on public.media_logs;
drop policy if exists "media_logs_update_own" on public.media_logs;
drop policy if exists "media_logs_delete_own" on public.media_logs;

create policy "media_logs_select_own" on public.media_logs
  for select to authenticated using (auth.uid() = user_id);
create policy "media_logs_insert_own" on public.media_logs
  for insert to authenticated with check (auth.uid() = user_id);
create policy "media_logs_update_own" on public.media_logs
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "media_logs_delete_own" on public.media_logs
  for delete to authenticated using (auth.uid() = user_id);

grant select, insert, update, delete on table public.media_items to authenticated;
grant select, insert, update, delete on table public.media_logs to authenticated;

alter table public.media_logs add column if not exists rating integer check (rating is null or (rating >= 1 and rating <= 10));

notify pgrst, 'reload schema';
