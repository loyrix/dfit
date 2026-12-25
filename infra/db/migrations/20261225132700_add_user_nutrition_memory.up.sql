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
