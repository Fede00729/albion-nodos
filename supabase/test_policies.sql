-- Security rule tests. If something fails, it stops with an error that says what.
insert into public.members values ('owner@x.com', 'Owner'), ('friend@x.com', 'Friend') on conflict do nothing;

create or replace function pg_temp.act_as(mail text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('email', mail, 'role', 'authenticated')::text, false);
  execute 'set role authenticated';
end $$;

-- 1. a member fills in the map and logs
select pg_temp.act_as('owner@x.com');
insert into public.zones (name, tier, color) values ('Steppe', 8, 'red');
insert into public.zones (name, tier, color, resources) values ('Steppe', 8, 'red', '{hide,mammoth}')
  on conflict (name) do update set resources = excluded.resources;   -- how the page edits a zone
do $$ begin
  if (select resources from public.zones where name = 'Steppe') is distinct from array['hide', 'mammoth'] then
    raise exception 'FAIL: a member could not edit a zone'; end if;
  begin
    insert into public.zones (name, resources) values ('Wrong', '{gold}');
    raise exception 'FAIL: accepted an unknown resource';
  exception when check_violation then null;
  end;
end $$;
insert into public.nodes (zone, label, resource, tier) values ('Steppe', 'lake-1', 'mammoth', 8);
do $$ begin
  insert into public.nodes (zone, label, resource, tier, kind) values ('Steppe', 'wrong', 'mammoth', 6, 'pink');
  raise exception 'FAIL: accepted an unknown kind of mammoth';
exception when check_violation then null;
end $$;
insert into public.observations (node_id, state, calf) select id, 'harvested', 0 from public.nodes where label = 'lake-1';
insert into public.sessions (strategy) values ('hunt_free');
do $$ begin
  if (select player from public.observations limit 1) <> 'owner@x.com' then raise exception 'FAIL: player was not filled in automatically'; end if;
end $$;
reset role;

-- 2. the other member sees everything, logs their own and can NOT touch the owner's entries or sign as the owner
select pg_temp.act_as('FRIEND@x.com');   -- uppercase on purpose
do $$ declare n int; begin
  if (select count(*) from public.observations) <> 1 then raise exception 'FAIL: the friend cannot see the shared data'; end if;
  insert into public.observations (node_id, state) select id, 'empty' from public.nodes limit 1;
  update public.observations set note = 'hacked' where player = 'owner@x.com';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: the friend edited someone else''s data'; end if;
  delete from public.observations where player = 'owner@x.com';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: the friend deleted someone else''s data'; end if;
  begin
    insert into public.observations (node_id, state, player) select id, 'empty', 'owner@x.com' from public.nodes limit 1;
    raise exception 'FAIL: could log in someone else''s name';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- a spot can only be removed by whoever added it, and only while it has no entries
select pg_temp.act_as('friend@x.com');
insert into public.nodes (zone, label, resource, tier, x, y) values ('Steppe', '-120,45 hide', 'hide', 6, -120, 45);
do $$ declare n int; begin
  delete from public.nodes where label = 'lake-1';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: deleted a node someone else added'; end if;
end $$;
reset role;
select pg_temp.act_as('owner@x.com');
do $$ declare n int; begin
  delete from public.nodes where label in ('lake-1', '-120,45 hide');
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL: deleted a node with entries or someone else''s'; end if;
end $$;
reset role;
select pg_temp.act_as('friend@x.com');
do $$ declare n int; begin
  delete from public.nodes where label = '-120,45 hide';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL: could not remove their own unused node'; end if;
end $$;
reset role;

-- 3. someone with an account but not on the list sees and writes nothing
select pg_temp.act_as('stranger@x.com');
do $$ begin
  if (select count(*) from public.observations) <> 0 then raise exception 'FAIL: a stranger sees data'; end if;
  if (select count(*) from public.members) <> 0 then raise exception 'FAIL: a stranger sees the member list'; end if;
  begin
    insert into public.zones (name) values ('Spam');
    raise exception 'FAIL: a stranger could write';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- 4. without a session (anon), nothing either
select set_config('request.jwt.claims', '{}', false);
set role anon;
do $$ begin
  if (select count(*) from public.nodes) <> 0 then raise exception 'FAIL: anon sees data'; end if;
exception when insufficient_privilege then null;  -- no permission on the table: also fine
end $$;
reset role;

select 'ALL RULES OK' as result;
