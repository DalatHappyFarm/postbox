-- The same as db/migrations/0020 on Postgres: up to 100 entries in `logs`, at most 400,000 bytes (compact text, 354,600 at the longest).
-- SQLite cannot change a CHECK in place, so the column is rebuilt. Nothing else refers to `logs`: no index, trigger or view.
alter table feedback add column logs_new text
  check (logs_new is null or (json_valid(logs_new) and json_type(logs_new) = 'array' and json_array_length(logs_new) <= 100 and length(cast(logs_new as blob)) <= 400000));
update feedback set logs_new = logs where logs is not null;
alter table feedback drop column logs;
alter table feedback rename column logs_new to logs;
