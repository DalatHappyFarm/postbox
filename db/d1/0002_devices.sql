-- The same as db/migrations/0014_devices.sql: phones signed in by QR code, each with its own token (only its SHA-256 is kept).
create table devices (
  id integer primary key autoincrement,
  token_hash text not null unique,
  label text check (length(label) <= 100),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
