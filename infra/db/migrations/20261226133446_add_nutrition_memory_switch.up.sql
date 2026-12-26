-- 20261226133446_add_nutrition_memory_switch.up.sql
-- Lets a user turn the nutritionist's memory off without deleting what is stored.
-- Apply before deploying the API that reads it. The previous API ignores it.

alter table user_nutrition_memory
  add column if not exists enabled boolean not null default true;
