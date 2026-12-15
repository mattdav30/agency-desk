-- Phase 4: tag each AI call with the task type Auto picked.
alter table ai_usage add column task text;
