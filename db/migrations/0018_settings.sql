-- Mailbox settings (lib/settings.ts): one JSON document per mailbox, the whole set of options in docs/settings.md. Additive.
-- allowed_origins moves into it (settings.access.allowedOrigins). The column stays, and the code writes both, until the next release.
alter table projects add column settings jsonb not null default '{}'
  check (jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 524288);
update projects set settings = jsonb_build_object('version', 1, 'access', jsonb_build_object('allowedOrigins', to_jsonb(allowed_origins)));
