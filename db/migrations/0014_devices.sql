-- Phones signed in by QR code (POST /api/pair/claim): each holds its own token, and only its SHA-256 is kept.
-- Deleting a row signs that phone out (DELETE /api/devices/:id). Additive.
create table devices (
  id bigserial primary key,
  token_hash text not null unique,
  label text check (char_length(label) <= 100),
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);
