# API

Every HTTP route of a Postbox server: the public routes that apps and websites call, and the admin routes behind the admin token.

[Back to the README](../README.md) · [All docs](README.md) · [Attachments spec](design/attachments-spec.md) · [Triage spec](design/triage-spec.md)

The API and the database keep their technical names (feedback, project, status values), so existing clients do not break.
The dashboard words for them are in the [glossary](glossary.md).

## Public routes

- `GET /api/limits`: the active limits for clients, cached for an hour.
- `POST /api/submit` (CORS open; used by the kit and the web widget): header `X-Project-Key`, optional `X-Device-Id` (the per-device rate limit is per ip without it).
  When the mailbox has allowed origins, a request whose `Origin` is not on the list gets 403 `origin not allowed`, before the rate limit; a request without `Origin` (an app) is accepted.
  Multipart (kit 0.2.0): field `meta` (JSON `{kind, text, screen, app_version, build, platform, device, os, locale, url, device_id}`), optional `screenshot` file, `photo` files in display order, optional `thumb` (small JPEG of the first image).
  JSON (kit 0.1.0, still accepted): the same fields plus `screenshot` as base64, stored as attachment 0.
  `text` is required, `kind` is `bug|idea|other`, `platform` is `ios|android|web`; images are JPEG or PNG by magic bytes, and JPEG metadata (EXIF, GPS) is stripped on the server.
  Check order: project key, allowed origins, rate limit, `Content-Length` (411 if missing, 413 if too large, body unread), counts and sizes, magic bytes, stripping, parallel R2 writes.
  Returns `{id}`.
- `POST /api/pair/claim`: trades a one-time `{code}` for `{token}` once.
  See `POST /api/pair` below.

## Admin routes

Send the header `Authorization: Bearer <ADMIN_TOKEN>`.

### Letters

- `GET /api/feedback`: filters `project`, `status` (comma list, `new,ready`), `kind`, `screen`, `build`, `priority` (`0`-`3` or `none`), `label`, `source` (`app|web`), `q` (case-insensitive search in the text, the decision and the agent's note); `sort` is `new` (default), `old` or `priority` (priority, then oldest); `limit` (max 200) and `cursor`.
  The first page (no `cursor`) also carries `counts`: `{status: {new, ready, doing, done, wont_fix, duplicate}, screen: [{screen, n}]}` with the top 20 screens, computed for the same `project`, `kind` and `q` but not the other filters, in two grouped queries.
- `GET /api/feedback/:id`: the letter with `priority`, `labels`, `duplicate_of`, `source`, `agent_note`, `attachments` and `duplicates` (`[{id, text, attachment_count}]`, the letters that point at this one).
- `PATCH /api/feedback/:id`: any of `status`, `note` (the owner's decision for the agent), `agent_note` (the agent's own note: progress, or what it changed and how it checked; the CLI writes it), `priority` (0 urgent, 1 high, 2 normal, 3 low, `null` unset), `labels` (at most 8 of 1-32 characters `a-z0-9-`), `duplicate_of` (id in the same project; sets status `duplicate`; `null` clears it).
  Leaving the `duplicate` status drops the pointer.
- `POST /api/feedback/:id/claim`: Ready to In progress in one statement, so two agents cannot both take a letter; returns the letter, or 409 `{error: "not ready", status}`.
- `POST /api/feedback/delete`: `{ids: [...]}`, at most 200; deletes the letters and their images for good, in one statement, all or nothing (404 if an id does not exist); letters that were duplicates of a deleted letter go back to Unread.
  Returns `{deleted, back_to_unread}`.
  The dashboard sends it 5 seconds after Delete (`#`), so Undo just puts the letters back.
- `POST /api/feedback/bulk`: `{ids: [...], patch: {status?, priority?, labels_add?, labels_remove?}}`, at most 200 ids, one statement; all ids must exist or nothing changes (404).
  Returns `{updated}`.
- `POST /api/feedback`: add a letter by hand (source `web`, no rate limit): multipart with `meta` (as for submit, plus `project` slug), `photo` files and an optional `thumb`; same limits, magic-byte and JPEG-metadata rules as submit.
  Returns `{id}`.
- `GET /api/feedback/:id/attachments/:position`, `GET /api/feedback/:id/thumb`, `GET /api/feedback/:id/screenshot` (alias of attachment 0).

### Statuses

`new`, `ready` (decided, waiting for the agent), `doing`, `done`, `wont_fix`, `duplicate`.
Migration `0003_triage.sql` adds them; `pnpm db:migrate` applies it.

### Mailboxes (projects)

- `GET /api/projects` (with `counts` by status and `allowed_origins` per project).
- `POST /api/projects` (`slug`, `name`).
- `PATCH /api/projects/:slug` (`{allowed_origins: [...]}`, the whole list, at most 20; `[]` allows any origin).

### Sign in and Telegram

- `POST /api/pair`: a one-time code for "Sign in on your phone" (`{code, expires_at}`, 5 minutes); only its SHA-256 is stored.
  `POST /api/pair/claim` (public) trades `{code}` for `{token}` once.
- `POST /api/telegram/connect`: points the Telegram bot's webhook at this Postbox (`POST /api/telegram`, which only Telegram can call: it checks the secret header) and sets its commands.
  See [Telegram](telegram.md).

The `--json` output of the CLI for these routes is described in the [Agent guide](agent-guide.md#json-shapes-stable).
