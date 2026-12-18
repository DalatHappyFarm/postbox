-- Reporter and context values of a letter by field key (lib/settings.ts form fields, cleaned by lib/api.ts). Additive: the old columns stay.
-- The worst case is 19 fields: 10 custom textareas of 2,000 characters at 3 bytes each plus the 9 built-in fields, 65,686 bytes as text, so the size check leaves room.
alter table feedback add column fields jsonb check (fields is null or (jsonb_typeof(fields) = 'object' and octet_length(fields::text) <= 100000));
