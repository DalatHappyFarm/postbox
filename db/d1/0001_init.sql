-- Postbox on Cloudflare D1 (SQLite): the same schema as db/migrations/0001 to 0013 on Postgres, in one file.
-- Apply it with `wrangler d1 migrations apply` (migrations_dir = "db/d1"). Later changes go in 0002_*.sql and on.
-- Timestamps are ISO text (2026-12-03T01:02:03.456Z), so string order is time order. Arrays and objects are JSON text.
-- Sizes of the JSON columns count bytes of the compact text, the same limits as the Postgres checks (which count jsonb::text).
-- Checks that need a subquery (a label per element, a duplicate in the same project) are triggers.
-- D1 keeps foreign keys on, so `on delete cascade` and `on delete set null` work as they do on Postgres.

create table projects (
  id integer primary key autoincrement,
  slug text not null unique check (length(slug) <= 40 and slug glob '[a-z0-9]*' and slug not glob '*[^a-z0-9-]*'),
  name text not null check (length(name) between 1 and 100),
  public_key text not null unique check (length(public_key) >= 20),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  allowed_origins text not null default '[]' check (json_valid(allowed_origins) and json_type(allowed_origins) = 'array' and json_array_length(allowed_origins) <= 20),
  notified_at text
);

create table feedback (
  id integer primary key autoincrement,
  project_id integer not null references projects (id),
  kind text not null check (kind in ('bug', 'idea', 'other')),
  text text not null check (length(text) between 1 and 10000),
  status text not null default 'new' check (status in ('new', 'ready', 'doing', 'done', 'wont_fix', 'duplicate')),
  note text check (length(note) <= 10000),
  agent_note text check (length(agent_note) <= 10000),
  screen text check (length(screen) <= 200),
  app_version text check (length(app_version) <= 200),
  build text check (length(build) <= 200),
  platform text check (platform in ('ios', 'android', 'web')),
  device text check (length(device) <= 200),
  os text check (length(os) <= 200),
  locale text check (length(locale) <= 200),
  url text check (length(url) <= 2000),
  thumb_key text check (length(thumb_key) <= 300),
  attachment_count integer not null default 0,
  reporter_hash text,
  priority integer check (priority between 0 and 3), -- 0 urgent, 1 high, 2 normal, 3 low, null not set
  labels text not null default '[]' check (json_valid(labels) and json_type(labels) = 'array' and json_array_length(labels) <= 8),
  duplicate_of integer references feedback (id) on delete set null,
  source text not null default 'app' check (source in ('app', 'web')),
  logs text check (logs is null or (json_valid(logs) and json_type(logs) = 'array' and json_array_length(logs) <= 20 and length(cast(logs as blob)) <= 80000)),
  element text check (element is null or (json_valid(element) and json_type(element) = 'object' and length(cast(element as blob)) <= 2000)), -- legacy, read only
  marks text check (marks is null or (json_valid(marks) and json_type(marks) = 'array' and json_array_length(marks) <= 9 and length(cast(marks as blob)) <= 60000)),
  trail text check (trail is null or (json_valid(trail) and json_type(trail) = 'array' and json_array_length(trail) <= 10 and length(cast(trail as blob)) <= 30000)),
  -- Search copies: text, note and agent_note lowercased by the code (JS toLowerCase), because SQLite lower() and LIKE fold only ASCII.
  -- Every write of the three fields sets its copy (lib/store-d1.ts).
  text_lc text not null,
  note_lc text,
  agent_note_lc text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  check (duplicate_of is null or duplicate_of <> id)
);
create index feedback_project_idx on feedback (project_id, id desc);
create index feedback_status_idx on feedback (status, id desc);
create index feedback_triage_idx on feedback (project_id, status, priority);
create index feedback_duplicate_of_idx on feedback (duplicate_of) where duplicate_of is not null;
-- No index on labels or on the search copies; a filter scans the rows the other filters leave.

-- Each label 1 to 32 of a-z 0-9 dash (a value that is not JSON at all is left to the check on the column).
create trigger feedback_labels_insert before insert on feedback
when json_valid(new.labels) and exists (select 1 from json_each(new.labels) where type <> 'text' or length(value) not between 1 and 32 or value glob '*[^a-z0-9-]*')
begin select raise(abort, 'CHECK constraint failed: feedback.labels'); end;
create trigger feedback_labels_update before update of labels on feedback
when json_valid(new.labels) and exists (select 1 from json_each(new.labels) where type <> 'text' or length(value) not between 1 and 32 or value glob '*[^a-z0-9-]*')
begin select raise(abort, 'CHECK constraint failed: feedback.labels'); end;

-- Backstop for the API rule: a letter can only be a duplicate of a letter in the same project.
create trigger feedback_same_project_insert before insert on feedback
when new.duplicate_of is not null and (select project_id from feedback where id = new.duplicate_of) is not new.project_id
begin select raise(abort, 'CHECK constraint failed: duplicate_of must be in the same project'); end;
create trigger feedback_same_project_update before update of duplicate_of on feedback
when new.duplicate_of is not null and (select project_id from feedback where id = new.duplicate_of) is not new.project_id
begin select raise(abort, 'CHECK constraint failed: duplicate_of must be in the same project'); end;

create table attachments (
  feedback_id integer not null references feedback (id) on delete cascade,
  position integer not null check (position >= 0),
  kind text not null check (kind in ('screenshot', 'photo')),
  r2_key text not null check (length(r2_key) <= 300),
  bytes integer check (bytes >= 0),
  content_type text not null check (content_type in ('image/jpeg', 'image/png')),
  primary key (feedback_id, position)
);

-- One row per accepted submit; counted per hour for rate limiting, kept one day.
create table submit_log (
  id integer primary key autoincrement,
  project_id integer not null references projects (id),
  reporter_hash text not null,
  ip_hash text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
create index submit_log_reporter_idx on submit_log (reporter_hash, created_at);
create index submit_log_project_idx on submit_log (project_id, created_at);
create index submit_log_ip_idx on submit_log (ip_hash, created_at);

-- One-time codes that sign a phone in; only a SHA-256 of each code is kept.
create table pair_codes (
  code_hash text primary key,
  expires_at text not null
);
