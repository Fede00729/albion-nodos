-- Shared albion-nodos database on Supabase (free plan).
-- How to use it: Supabase > SQL Editor > paste this WHOLE file > Run. It can be run again
-- without breaking anything (it does not delete data).
--
-- Security:
--  * Anyone with a Google account can sign in, but ONLY the emails in the `members` table can
--    read or write. Everyone else sees an empty page.
--  * Each person can edit or delete only THEIR OWN observations and sessions.
--  * The "anon" key in the page is public by design: what protects the data is these rules
--    (RLS), not the key.

-- ------------------------------------------------------------------ members
create table if not exists public.members (
  email     text primary key,
  nickname  text not null
);
alter table public.members enable row level security;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where lower(email) = lower(auth.jwt() ->> 'email'))
$$;

create or replace function public.my_email() returns text
language sql stable as $$ select lower(auth.jwt() ->> 'email') $$;

drop policy if exists "members see each other" on public.members;
create policy "members see each other" on public.members for select using (public.is_member());

-- ------------------------------------------------------------------ tables (same model as db.py)
create table if not exists public.zones (
  name      text primary key,
  tier      int,
  color     text check (color in ('blue', 'yellow', 'red', 'black', 'avalon')),
  position  bigint generated always as identity
);
-- What can appear on the map (3 materials per map, and mammoths only on some). Used by the page's
-- forms; null = not filled in, so everything is offered.
alter table public.zones add column if not exists resources text[]
  check (resources <@ array['wood', 'stone', 'ore', 'fiber', 'hide', 'mammoth']);

create table if not exists public.connections (
  zone_a   text not null references public.zones(name) on update cascade,
  zone_b   text not null references public.zones(name) on update cascade,
  minutes  real not null check (minutes > 0),
  primary key (zone_a, zone_b)
);

create table if not exists public.nodes (
  id          bigint generated always as identity primary key,
  zone        text not null references public.zones(name) on update cascade,
  label       text not null,
  resource    text not null check (resource in ('wood', 'stone', 'ore', 'fiber', 'hide', 'mammoth')),
  tier        int not null,
  x           real,
  y           real,
  created_by  text default public.my_email(),
  unique (zone, label)
);

-- Kind of mammoth (null = common). Only the common one respawns on a schedule.
alter table public.nodes add column if not exists kind text
  check (kind in ('common', 'ancient', 'aspect', 'guardian'));

create table if not exists public.observations (
  id           bigint generated always as identity primary key,
  node_id      bigint not null references public.nodes(id) on delete cascade,
  ts           timestamptz not null default now(),
  state        text not null check (state in ('full', 'empty', 'harvested')),
  enchantment  int check (enchantment between 0 and 4),
  calf         int check (calf in (0, 1)),
  minutes      real,
  note         text,
  player       text not null default public.my_email()
);

create table if not exists public.sessions (
  id          bigint generated always as identity primary key,
  started_at  timestamptz not null default now(),
  ended_at    timestamptz,
  strategy    text not null check (strategy in ('route', 'free', 'watch', 'hunt_route', 'hunt_free')),
  start_zone  text,
  silver      bigint,
  note        text,
  player      text not null default public.my_email()
);

create index if not exists ix_obs_node_ts on public.observations (node_id, ts);
create index if not exists ix_obs_ts on public.observations (ts);

-- ------------------------------------------------------------------ rules (RLS)
alter table public.zones        enable row level security;
alter table public.connections  enable row level security;
alter table public.nodes        enable row level security;
alter table public.observations enable row level security;
alter table public.sessions     enable row level security;

do $$
declare t text;
begin
  -- shared map: every member reads, adds and edits; nobody deletes from the page
  foreach t in array array['zones', 'connections', 'nodes'] loop
    execute format('drop policy if exists "read" on public.%I', t);
    execute format('drop policy if exists "add" on public.%I', t);
    execute format('drop policy if exists "edit" on public.%I', t);
    execute format('create policy "read" on public.%I for select using (public.is_member())', t);
    execute format('create policy "add" on public.%I for insert with check (public.is_member())', t);
    execute format('create policy "edit" on public.%I for update using (public.is_member())', t);
  end loop;
  -- personal data: everyone reads; each person writes, edits and deletes only their own
  foreach t in array array['observations', 'sessions'] loop
    execute format('drop policy if exists "read" on public.%I', t);
    execute format('drop policy if exists "add own" on public.%I', t);
    execute format('drop policy if exists "edit own" on public.%I', t);
    execute format('drop policy if exists "delete own" on public.%I', t);
    execute format('create policy "read" on public.%I for select using (public.is_member())', t);
    execute format('create policy "add own" on public.%I for insert with check (public.is_member() and player = public.my_email())', t);
    execute format('create policy "edit own" on public.%I for update using (public.is_member() and player = public.my_email())', t);
    execute format('create policy "delete own" on public.%I for delete using (public.is_member() and player = public.my_email())', t);
  end loop;
end $$;
-- A spot tapped by mistake: whoever added it can remove it while nobody has logged anything there
drop policy if exists "delete own unused" on public.nodes;
create policy "delete own unused" on public.nodes for delete using (public.is_member()
  and created_by = public.my_email() and not exists (select 1 from public.observations o where o.node_id = nodes.id));

-- ------------------------------------------------------------------ permissions (GRANT)
-- Since 2026 Supabase does not give automatic access to new tables: it has to be granted here.
-- This only opens the door to signed-in users; which rows they see or touch is decided by the
-- rules above. Without a session (role anon) nothing is granted.
grant usage on schema public to authenticated;
grant select on public.members to authenticated;
grant select, insert, update on public.zones, public.connections, public.nodes to authenticated;
grant delete on public.nodes to authenticated;  -- only the ones the rule above allows
grant select, insert, update, delete on public.observations, public.sessions to authenticated;
grant execute on function public.is_member(), public.my_email() to authenticated;

-- ------------------------------------------------------------------ realtime
-- So one person's page updates when the other logs something.
do $$
declare t text;
begin
  foreach t in array array['observations', 'nodes', 'zones', 'connections'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ------------------------------------------------------------------ adding members
-- Change the emails and nicknames and run only these lines whenever you want to add someone:
-- insert into public.members (email, nickname) values ('your-email@example.com', 'Me') on conflict do nothing;
-- insert into public.members (email, nickname) values ('your-friend@example.com', 'Friend') on conflict do nothing;
