-- Mimics the minimum of Supabase on a plain Postgres, to test schema.sql and its rules without
-- creating a project: anon/authenticated roles, auth.jwt() and the realtime publication.
-- Usage (see supabase/test_policies.sh): this file, then schema.sql, then test_policies.sql.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end $$;
create schema if not exists auth;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.jwt() to anon, authenticated;
do $$ begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;
-- Like new Supabase projects (2026), it grants NO permissions on tables or functions: that way we
-- test that schema.sql grants the ones that are needed.
alter default privileges revoke execute on functions from public;
grant usage on schema public to anon, authenticated;
