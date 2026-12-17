-- Mailbox settings (lib/settings.ts): the same as db/migrations/0018 on Postgres. The JSON text is compact; the size counts bytes.
-- allowed_origins moves into it (settings.access.allowedOrigins). The column stays, and the code writes both, until the next release.
alter table projects add column settings text not null default '{}'
  check (json_valid(settings) and json_type(settings) = 'object' and length(cast(settings as blob)) <= 524288);
update projects set settings = json_object('version', 1, 'access', json_object('allowedOrigins', json(allowed_origins)));
