-- 20261226132020_lock_down_public_table_access.down.sql
-- WARNING: this reopens user data to Supabase's public API roles. The API does not
-- need it; roll back only if something else turns out to depend on that access.

set local lock_timeout = '500ms';

do $$
declare
  app_table text;
  public_role text;
begin
  -- user_nutrition_memory was closed by its own migration and stays closed.
  for app_table in
    select relname
    from pg_class
    where relnamespace = 'public'::regnamespace
      and relkind in ('r', 'p')
      and pg_get_userbyid(relowner) = current_user
      and relname <> 'user_nutrition_memory'
    order by relname
  loop
    execute format('alter table public.%I disable row level security', app_table);
    for public_role in
      select rolname from pg_roles where rolname in ('anon', 'authenticated')
    loop
      execute format('grant all on table public.%I to %I', app_table, public_role);
    end loop;
  end loop;

  for public_role in
    select rolname from pg_roles where rolname in ('anon', 'authenticated')
  loop
    execute format('grant all on all sequences in schema public to %I', public_role);
    execute format(
      'alter default privileges in schema public grant all on tables to %I', public_role);
    execute format(
      'alter default privileges in schema public grant all on sequences to %I', public_role);
  end loop;
end
$$;
