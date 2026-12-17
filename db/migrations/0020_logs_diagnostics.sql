-- Diagnostics (docs/settings.md): a mailbox keeps up to 50 console and 50 network entries per letter, so up to 100 in all.
-- Each entry can also carry a duration and a request id. 100 entries at their longest are 356,300 bytes as text.
alter table feedback drop constraint if exists feedback_logs_check;
alter table feedback add constraint feedback_logs_check check (logs is null or (jsonb_typeof(logs) = 'array' and jsonb_array_length(logs) <= 100 and octet_length(logs::text) <= 400000));
