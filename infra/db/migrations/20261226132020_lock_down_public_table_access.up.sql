-- 20261226132020_lock_down_public_table_access.up.sql
-- Only the API may read or change app data. Supabase opens every new table to its
-- public API roles, which left user data readable and writable with the public key.
-- The API connects as the table owner, which neither step below restricts.

-- Give up quickly rather than queue behind, or deadlock with, live requests. If
-- this times out nothing has changed and the migration can simply be run again.
set local lock_timeout = '500ms';

do $$
declare
  app_table text;
  public_role text;
begin
  for app_table in
    select relname
    from pg_class
    where relnamespace = 'public'::regnamespace
      and relkind in ('r', 'p')
      and pg_get_userbyid(relowner) = current_user
    order by relname
  loop
    execute format('alter table public.%I enable row level security', app_table);
  end loop;

  -- These roles exist on Supabase but not on a plain local Postgres.
  for public_role in
    select rolname from pg_roles where rolname in ('anon', 'authenticated')
  loop
    execute format('revoke all on all tables in schema public from %I', public_role);
    execute format('revoke all on all sequences in schema public from %I', public_role);
    -- Tables added by later migrations start closed too.
    execute format(
      'alter default privileges in schema public revoke all on tables from %I', public_role);
    execute format(
      'alter default privileges in schema public revoke all on sequences from %I', public_role);
  end loop;
end
$$;
