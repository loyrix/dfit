-- 20261226135455_add_chat_memory_saving_setting.up.sql
-- Lets the admin backoffice turn saving memory from AI Nutritionist chat on and
-- off without a deploy. Off by default, so nothing changes until it is switched on.
-- Apply before deploying the API that reads it. The previous API ignores it.

alter table ai_chat_settings
  add column if not exists memory_saving_enabled boolean not null default false;
