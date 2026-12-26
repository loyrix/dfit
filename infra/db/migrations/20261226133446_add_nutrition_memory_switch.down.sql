-- 20261226133446_add_nutrition_memory_switch.down.sql
-- Revert the API first: it reads this column. Dropping it forgets who had turned
-- memory off, so their stored entries would be used again.

alter table user_nutrition_memory
  drop column if exists enabled;
