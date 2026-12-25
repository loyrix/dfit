-- 20261225132700_add_user_nutrition_memory.up.sql
-- Stores persistent per-profile coaching memory across single-sitting nutritionist chats.

create table if not exists user_nutrition_memory (
  profile_id uuid primary key references profiles(id) on delete cascade,
  dietary_preferences text[] not null default '{}'::text[],
  allergies text[] not null default '{}'::text[],
  disliked_foods text[] not null default '{}'::text[],
  coaching_notes text[] not null default '{}'::text[],
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Allergies are health data and only the API may read them. Supabase grants its
-- public roles access to every new table, so close that here. The API connects
-- as the table owner, which row-level security does not restrict.
alter table user_nutrition_memory enable row level security;

do $$
declare
  public_role text;
begin
  for public_role in
    select rolname from pg_roles where rolname in ('anon', 'authenticated')
  loop
    execute format('revoke all on table user_nutrition_memory from %I', public_role);
  end loop;
end
$$;
