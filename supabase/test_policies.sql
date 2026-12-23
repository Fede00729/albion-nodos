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
insert into public.nodes (zone, label, resource, tier) values ('Steppe', 'lake-1', 'mammoth', 8);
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
