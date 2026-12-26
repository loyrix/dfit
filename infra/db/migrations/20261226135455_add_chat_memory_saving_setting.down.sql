-- 20261226135455_add_chat_memory_saving_setting.down.sql
-- Revert the API first: it reads this column.

alter table ai_chat_settings
  drop column if exists memory_saving_enabled;
