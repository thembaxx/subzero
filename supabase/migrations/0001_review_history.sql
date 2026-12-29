-- Account review history, stored server-side per Supabase user.
--
-- Replaces the per-browser localStorage store as the source of truth. The
-- browser keeps a cache; this table is what survives a device wipe, follows the
-- user to another device, and gives the data export / deletion paths something
-- to act on.
--
-- Run in the Supabase SQL editor or with `supabase db push`.

create table if not exists public.account_reviews (
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Lower-cased website domain, validated in the app with validDomain().
  domain text not null check (domain = lower(domain) and length(domain) between 1 and 253),
  decision text not null check (decision in ('confirmed', 'not-mine', 'unsure')),
  next_step text not null check (next_step in ('keep', 'secure', 'close', 'investigate')),
  note text not null default '' check (length(note) <= 1000),
  reviewed_at timestamptz not null default now(),
  primary key (user_id, domain)
);

comment on table public.account_reviews is
  'User review decisions for possible accounts. One row per user and website domain.';

alter table public.account_reviews enable row level security;

drop policy if exists "account_reviews select own" on public.account_reviews;
create policy "account_reviews select own"
  on public.account_reviews for select
  using (auth.uid() = user_id);

drop policy if exists "account_reviews insert own" on public.account_reviews;
create policy "account_reviews insert own"
  on public.account_reviews for insert
  with check (auth.uid() = user_id);

drop policy if exists "account_reviews update own" on public.account_reviews;
create policy "account_reviews update own"
  on public.account_reviews for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "account_reviews delete own" on public.account_reviews;
create policy "account_reviews delete own"
  on public.account_reviews for delete
  using (auth.uid() = user_id);

create index if not exists account_reviews_user_reviewed_at
  on public.account_reviews (user_id, reviewed_at desc);
