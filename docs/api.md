# API

Every HTTP route of a Postbox server: the public routes that apps and websites call, and the admin routes behind the admin token.

[Back to the README](../README.md) · [All docs](README.md) · [Attachments spec](design/attachments-spec.md) · [Triage spec](design/triage-spec.md)

The API and the database keep their technical names (feedback, project, status values), so existing clients do not break.
The dashboard words for them are in the [glossary](glossary.md).

## Public routes

- `GET /api/limits`: the active size limits for clients, cached for an hour: `max_attachments`, `max_image_bytes`, `max_total_bytes`, `max_thumb_bytes`, `max_text`, `image_types` and `upload`.
  `upload` is `direct` when the image storage is S3-compatible, and `multipart` otherwise.
  The instance setting `DIRECT_UPLOAD=off` also makes it `multipart`, see [Self-hosting](self-hosting.md#direct-upload-from-the-browser).
  A client that sees `direct` may send its images with `POST /api/uploads`.
  An older client ignores the field and sends multipart.
- `POST /api/submit` (CORS open on every answer, errors included, so a web page can read the reason; used by the kit and the web widget): header `X-Project-Key`, optional `X-Device-Id` (the per-device rate limit is per ip without it).
  When the mailbox has allowed origins, a request whose `Origin` is not on the list gets 403 `origin not allowed`, before the rate limit; a request without `Origin` (an app) is accepted.
  Multipart (kit 0.2.0): field `meta` (JSON `{kind, text, screen, app_version, build, platform, device, os, locale, url, device_id, fields}`), optional `screenshot` file, `photo` files in display order, optional `thumb` (small JPEG of the first image).
  JSON (kit 0.1.0, still accepted): the same fields plus `screenshot` as base64, stored as attachment 0.
  Direct upload (web widget, see `POST /api/uploads`): JSON with the same fields plus `uploads`, in place of image files, sent to `/api/submit?uploads=1`.
  The query `uploads=1` says that the uploads call has counted this letter already, see the rate limits below.
  `uploads` is an array of `{id, kind}` with the `id` and the `kind` from the answer of `POST /api/uploads`, in display order.
  The server reads each staged object from the image storage, and holds it to the rules of an uploaded file.
  It checks the real size against the limits (413), the magic bytes (415) and the pixel count (415), and it strips JPEG metadata.
  It then writes the result to `<slug>/<letter id>/<n>.<ext>` and deletes the staging objects.
  It deletes them also when the submit fails, with the same error as a multipart submit.
  An `id` that is not a staging key (`uploads/<32 hex characters>/<n>.jpg` or `.png`) is 400 `invalid uploads`, so no other object can be claimed.
  An object that is gone is 400 `upload not found`.
  The bucket answers 404 for it, or 403 when the role has no `s3:ListBucket` right, and Postbox treats both the same way.
  Any other failure of the bucket is 500.
  `text` is required, `kind` is `bug|idea|other`, `platform` is `ios|android|web`; images are JPEG or PNG by magic bytes, and JPEG metadata (EXIF, GPS) is stripped on the server.
  `fields` is an object of reporter fields by key, for example `{"email": "tester@example.com", "plan": "pro"}`, see [Reporter fields](#reporter-fields).
  The header of each image must show at least 1 pixel and at most 40 million (8000 x 5000); otherwise 415.
  An IPv6 caller counts by its /64 in the rate limit, and an IPv4-mapped IPv6 address counts as the IPv4 address.
  A mailbox with `MAX_NEW_LETTERS` unread letters (default 1000) answers 429 `mailbox full`, until letters leave the status new.
  The allowed origins and the rate limits come from the mailbox settings. A rate limit of the mailbox never goes above the instance limit.
  Check order: project key, allowed origins, rate limit, mailbox full, `Content-Length` (411 if missing, 413 if too large, body unread).
  A submit goes into the rate-limit log after Postbox reads its body, whatever the result.
  The exception is a submit that claimed images from an uploads call, because that call logged the letter.
  Then the text and the meta values, then `fields`, then counts and sizes, magic bytes and pixel count, stripping, and parallel image writes.
  Before it stores the letter, a submit also deletes old data, for at most 200 letters per kind of work.
  It deletes the images of letters older than the `imageRetentionDays` of their mailbox (default 90).
  It deletes letters closed for longer than the `closedLetterRetentionDays` of their mailbox (default 180).
  `meta.logs` can carry `{kind, message, source?, method?, url?, status?, seconds_before, duration_ms?, request_id?}` entries.
  The kinds `error`, `rejection` and `console` are the group `console`, and `resource` and `request` are the group `network`.
  The server keeps the newest `max` entries of each group of the mailbox and drops a group that is off.
  A letter holds at most 100 entries.
  `duration_ms` is a whole number of milliseconds, at most 3600000.
  `request_id` is at most 100 characters of letters, digits and `._:/+=-`.
  The server drops a value that does not fit.
  Returns `{id}`.
- `POST /api/uploads` (CORS open on every answer; used by the web widget): the first step of a direct upload.
  The browser sends its images straight to the image storage with a presigned URL, so they do not pass through the function.
  The body limit of the host (about 4.5 MB on Vercel) then does not apply to the images.
  Only a mailbox on S3-compatible storage has this route.
  With R2 or no storage, or with `DIRECT_UPLOAD=off`, it answers 501 `direct upload is not available`, and `GET /api/limits` says `multipart`.
  Header `X-Project-Key`, optional `X-Device-Id`.
  Body: JSON of at most 16 KB, with `Content-Length`: `{"files": [{"kind": "screenshot", "type": "image/jpeg", "bytes": 52311}]}`.
  `kind` is `screenshot`, `photo` or `thumb`, with at most one screenshot and one thumb.
  `type` is `image/jpeg` or `image/png`, and a thumb is a JPEG.
  `bytes` is the exact size of the file.
  The files meet the limits of a multipart submit: `MAX_ATTACHMENTS` images (the thumb does not count), `MAX_IMAGE_BYTES` each, `MAX_TOTAL_BYTES` together and `MAX_THUMB_BYTES` for the thumb.
  An image over a limit is 413, and a type that is not allowed is 415.
  Check order and rate limits are those of submit: project key, allowed origins, rate limit, mailbox full, then the body.
  The call goes into the same log as a submit, so it cannot be used to flood.
  A letter counts once: this call logs it, and the submit that claims its images (`/api/submit?uploads=1`) logs nothing.
  That submit still checks the rate limits.
  The entry of this call does not refuse the submit of the same letter.
  So 20 letters with images from one device pass with the default limit of 20.
  The 21st gets 429 from this route.
  A submit without images, or with `uploads=1` but no images that it can claim, logs as any submit does.
  When a counter is exactly at its limit, a submit without `?uploads=1` gets 429 before Postbox reads its body.
  A submit with `?uploads=1` is read first, and it gets 429 when it has no images to claim.
  Answer 200 `{"uploads": [{"id", "url", "headers"}]}`, one entry for each file, in the same order, with `cache-control: no-store`.
  `url` is a presigned `PUT` URL for one object.
  It works for 5 minutes.
  It is signed for the content type and the exact length of the file.
  The browser sends one `PUT` to `url` with the bytes of the file, no credentials, and the `headers` of the entry (`content-type`).
  The browser adds `Content-Length` itself.
  The bucket needs a CORS rule for this `PUT`, see [Postbox on Vercel](hosting-vercel.md#direct-upload-from-the-browser).
  `id` is the key of the object: `uploads/<128 random bits in hex>/<n>.<ext>`, with the same prefix for all files of one call.
  It is secret.
  Whoever knows it can claim the image in a submit.
  A submit that claims it deletes it.
  Postbox cannot see an object that nobody claims, so the bucket needs a lifecycle rule that expires the prefix `uploads/` after 1 day.
- `GET /api/config` (CORS open on every answer): the parts of the mailbox settings that the widget reads. Header `X-Project-Key`.
  The answer has `form`, `privacy` (`maskSelectors`, `notice` and `imageRetentionDays`), `diagnostics`, `widget` and `access` (`allowAnonymous`).
  It never has `notify`, the allowed origins or the rate limits.
  It checks the key and the origin as submit does (401, 403), and the request does not count for the rate limit.
  The answer carries `cache-control: no-store`. See [Settings](settings.md).
- `POST /api/pair/claim`: trades a one-time `{code}` for `{token}` once.
  See `POST /api/pair` below.

## Tokens and roles

Every route below needs the header `Authorization: Bearer <token>`.
A missing or wrong token answers 401.
There are three kinds of token:

- `ADMIN_TOKEN` has the role `admin` and may call every route.
- A device token (`pbd_` plus 64 hex characters) has the role `admin`.
  A phone gets one when it claims a "Sign in on your phone" code.
  The owner can revoke it, see [Phones](#phones).
- `AGENT_TOKEN` (optional) has the role `agent`.
  It may call only these routes, and every other route answers `403 {"error": "forbidden for the agent token"}`:
  - `GET /api/feedback`, `GET /api/feedback/:id` and the image routes.
  - `POST /api/feedback/:id/claim`.
  - `PATCH /api/feedback/:id` with only `status` and `agent_note`.
    A body with `facts_confirmed` answers 403, whatever its value.
    `status` must be `new`, `ready`, `doing` or `done`, and the letter must be In progress, or the answer is `409 {"error": "not in progress", "status"}`.
    A body with `note`, `priority`, `labels` or `duplicate_of`, or with another status, answers 403.

## Admin routes

### Letters

- `GET /api/feedback`: filters `project`, `status` (comma list, `new,ready`), `kind`, `screen`, `build`, `priority` (`0`-`3` or `none`), `label`, `source` (`app|web`), `q` (case-insensitive search in the text, the decision and the agent's note); `sort` is `new` (default), `old` or `priority` (priority, then oldest); `limit` (max 200) and `cursor`.
  The first page (no `cursor`) also carries `counts`: `{status: {new, ready, doing, done, wont_fix, duplicate}, screen: [{screen, n}]}` with the top 20 screens, computed for the same `project`, `kind` and `q` but not the other filters, in two grouped queries.
- `GET /api/feedback/:id`: the letter with `priority`, `labels`, `duplicate_of`, `source`, `agent_note`, `facts_confirmed`, `fields` (the reporter fields, `null` when the letter has none, see [Reporter fields](#reporter-fields)), `attachments`, `duplicates` (`[{id, text, attachment_count}]`, the letters that point at this one) and `events` (the thread of the letter, see [Events](#events)).
  Every letter, in the list too, carries `facts_confirmed` (a boolean, `false` by default): see [Facts confirmation](#facts-confirmation).
- `PATCH /api/feedback/:id`: any of `status`, `note` (the owner's decision for the agent), `agent_note` (the agent's own note: progress, or what it changed and how it checked; the CLI writes it), `priority` (0 urgent, 1 high, 2 normal, 3 low, `null` unset), `labels` (at most 8 of 1-32 characters `a-z0-9-`), `duplicate_of` (id in the same project; sets status `duplicate`; `null` clears it).
  Leaving the `duplicate` status drops the pointer.
  `facts_confirmed` (a boolean) goes with the Ready decision, see [Facts confirmation](#facts-confirmation).
- `POST /api/feedback/:id/claim`: Ready to In progress in one statement, so two agents cannot both take a letter; returns the letter, or 409 `{error: "not ready", status}`.
- `POST /api/feedback/delete`: `{ids: [...]}`, at most 200; deletes the letters and their images for good, in one statement, all or nothing (404 if an id does not exist); letters that were duplicates of a deleted letter go back to Unread.
  Returns `{deleted, back_to_unread}`.
  The dashboard sends it 5 seconds after Delete (`#`), so Undo just puts the letters back.
- `POST /api/feedback/bulk`: `{ids: [...], patch: {status?, priority?, labels_add?, labels_remove?}}`, at most 200 ids, one statement; all ids must exist or nothing changes (404).
  Returns `{updated}`.
- `POST /api/feedback`: add a letter by hand (source `web`, no rate limit): multipart with `meta` (as for submit, plus `project` slug), `photo` files and an optional `thumb`; same limits, magic-byte, pixel-count and JPEG-metadata rules as submit, and no `MAX_NEW_LETTERS` cap.
  A `fields` value in `meta` gets the type checks of the form of the mailbox `project`, but not the `required` and `allowAnonymous` rules.
  Returns `{id}`.
- `GET /api/feedback/:id/attachments/:position`, `GET /api/feedback/:id/thumb`, `GET /api/feedback/:id/screenshot` (alias of attachment 0).

### Reporter fields

`fields` holds what the reporter typed and what the host page gave.
The built-in keys are `name`, `email`, `phone`, `organization`, `role`, `userId`, `environment`, `appVersion` and `screen`.
The custom fields of the form add their own keys.
The mailbox settings decide which keys it may have, see [Settings](settings.md#form).
A letter from before the migration, or from a client that sends none, has `fields: null`.

```json
{ "fields": { "email": "tester@example.com", "name": "Tester", "plan": "pro" } }
```

- Every value is a text.
  The server trims it, and cleans a one-line value to one line.
  An empty value counts as no value.
- The server keeps only the keys that the form of the mailbox has with a `mode` other than `hidden`.
  It drops any other key with no error.
- The server checks each kept value by the `type` of its field:
  - `email`: the form `a@b.c`, at most 254 characters.
  - `phone`: digits, spaces and `+-()`, with at least one digit, at most 40 characters.
  - `select`: one of the `choices`.
  - `text`: at most 200 characters. `textarea`: at most 2000.
- Errors, all before the letter is stored:
  - `400 {"error": "invalid fields"}`: `fields` is not an object.
  - `400 {"error": "invalid field: <key>"}`: a value is not a text or fails its check.
  - `400 {"error": "missing field: <key>"}`: a `required` field has no value.
  - `403 {"error": "identify required"}`: the mailbox has `access.allowAnonymous: false` and the letter has no `userId`, `email` or `name`.
- `fields` is in `GET /api/feedback/:id` and in the brief.
  The list `GET /api/feedback` does not return it.
- Postgres keeps `fields` as `jsonb`, which does not keep the order of the keys.
  Sort the keys yourself when the order matters.
- The migration `0019_letter_fields.sql` (D1: `0007_letter_fields.sql`) adds the column `fields`.
  A letter with `fields` has at most 100000 bytes of them, and the column checks that.
  The old columns `screen`, `app_version` and the rest stay.
- Deleting a letter deletes its `fields`.

### Facts confirmation

A letter from a stranger can hold a phone number, an address, a price, opening hours or a link.
`facts_confirmed` is the owner's word that the facts in the letter are right.
The brief tells the agent which one it is.
Either the agent uses the facts as written, or it writes `[to confirm]` in their place and lists them in the report.

- Send it with the Ready decision: `PATCH /api/feedback/:id` with `{"status": "ready", "note": "...", "facts_confirmed": true}`.
  `true` is only valid together with `status: "ready"`, or the answer is `400 {"error": "facts_confirmed needs status ready"}`.
  A value that is not a boolean answers `400 {"error": "invalid facts_confirmed"}`.
- Every Ready decision from the owner sets the flag from its own request: without `facts_confirmed`, it is `false`.
  So a letter set to Ready again does not keep an older confirmation.
- The server clears it (`false`) when the letter goes to a status other than Ready or In progress, for example back to Unread.
  It also clears it when the decision text (`note`) changes, and on a bulk status change (except to In progress).
  A claim, a note from the agent and a hand-back to Ready leave it as it is.
- The agent token can never set it: a body with `facts_confirmed` answers 403.
- `{"facts_confirmed": false}` alone takes the confirmation back.
- Telegram: the bot's answer to a decision has a button "Ready - facts are right", see [Telegram](telegram.md).

### Events

`events` in `GET /api/feedback/:id` is the thread of a letter: what changed, when, and who changed it.
It is an array, oldest first, with at most the 200 most recent events.
The list `GET /api/feedback` does not return it.

```json
{ "id": 7, "at": "2026-12-09T09:20:00.000Z", "actor": "owner", "status": "ready", "note": "Show the address", "agent_note": null, "facts": true }
```

- `actor` is `owner` or `agent`.
- `status` is the new status, only when this write set a different one. Otherwise it is `null`.
- `note` and `agent_note` are the new text, only when it changed. A cleared text gives `""`. A text that did not change gives `null`.
- `facts` is the new value of `facts_confirmed`, only when an owner's write leaves the letter Ready and sets the flag or changes it. Otherwise it is `null`.
- A write adds one event per letter, and only when the status, `note` or `agent_note` really changed, or when `facts` applies.
  A write that changes only `priority`, `labels` or the duplicate pointer adds nothing.
  Setting the status `duplicate` is a status change, so it adds one.
- These writes add events:
  - `PATCH /api/feedback/:id`: the actor is `agent` for the agent token, otherwise `owner`.
  - `POST /api/feedback/:id/claim`: actor `agent`, status `doing`.
  - `POST /api/feedback/bulk` with a `status`: actor `owner`, for each letter whose status changed.
  - A decision from Telegram: actor `owner`.
- The database writes the event in the same statement as the change, so a failed write leaves no event.
  A new letter has no event: use its `created_at`.
- Deleting a letter, or the daily clean-up of old closed letters, deletes its events.
- The migration `0017_letter_events.sql` (D1: `0005_letter_events.sql`) backfills the letters that exist.
  A letter with a decision gets one `owner` event, and a letter with an agent's note gets one `agent` event after it.
  Both have `at` set to the `updated_at` of the letter.

### Statuses

`new`, `ready` (decided, waiting for the agent), `doing`, `done`, `wont_fix`, `duplicate`.
Migration `0003_triage.sql` adds them; `pnpm db:migrate` applies it.

### Mailboxes (projects)

- `GET /api/projects` (with `counts` by status and `allowed_origins` per project).
- `POST /api/projects` (`slug`, `name`).
- `PATCH /api/projects/:slug` (`{allowed_origins: [...]}`, the whole list, at most 20; `[]` allows any origin).
  It writes `settings.access.allowedOrigins` too.

### Mailbox settings

One JSON document per mailbox. Every setting, default and limit is in [Settings](settings.md).
Both routes need the admin token. The agent token gets 403.

- `GET /api/projects/:slug/settings`: the document, with the defaults filled in. 404 for an unknown mailbox.
  Every secret shows as `{"set": true}` or `{"set": false}`. The answer never has a secret value or its ciphertext.
- `PUT /api/projects/:slug/settings`: replaces the whole document, and answers with it as `GET` shows it.
  A section or a field that you leave out takes its default.
  A secret field takes a new text, `{"set": true}` (keep the stored value of the channel with the same `id`) or `null` (clear it).
  Bodies over 512 KB answer 413.
  An error answers 400 `{"error": "path: reason"}` and stores nothing, for example `{"error": "privacy.imageRetentionDays: must be a whole number from 1 to 365"}`.
  A new secret needs the instance key `SETTINGS_KEY`, or the answer is `400 {"error": "SETTINGS_KEY is not set"}`.

```json
{
  "version": 1,
  "form": { "fields": [{ "key": "email", "label": null, "type": "email", "mode": "required", "source": "auto-or-ask" }, "..."] },
  "access": { "allowedOrigins": ["https://shop.example.com"], "allowAnonymous": true, "rateLimits": { "perDeviceHour": null, "perIpHour": null, "perMailboxHour": 100 } },
  "privacy": { "maskSelectors": [".price"], "imageRetentionDays": 90, "closedLetterRetentionDays": 180, "notice": null },
  "diagnostics": { "console": { "enabled": true, "max": 20 }, "network": { "enabled": true, "max": 20 } },
  "notify": { "quietMinutes": 10, "channels": [{ "id": "ops", "type": "slack", "enabled": true, "webhookUrl": { "set": true } }] },
  "widget": { "launcher": { "position": null, "label": null, "background": null, "text": null, "hidden": false }, "strings": {} }
}
```

The migration `0018_settings.sql` (D1: `0006_settings.sql`) adds the `settings` column and moves `allowed_origins` into it.
The old column stays, and the server writes both.
The migration `0020_logs_diagnostics.sql` (D1: `0008_logs_diagnostics.sql`) raises the limit of `logs` on a letter to 100 entries and 400,000 bytes.

### Sign in and Telegram

- `POST /api/pair`: a one-time code for "Sign in on your phone" (`{code, expires_at}`, 5 minutes); only its SHA-256 is stored.
  `POST /api/pair/claim` (public) trades `{code}` for `{token}` once.
  The token is a new device token for that phone, never the admin token.
- `POST /api/telegram/connect`: points the Telegram bot's webhook at this Postbox (`POST /api/telegram`, which only Telegram can call: it checks the secret header) and sets its commands.
  See [Telegram](telegram.md).

### Phones

- `GET /api/devices`: the phones signed in by QR code, oldest first: `[{id, label, created_at, last_used_at, current}]`.
  `label` is the start of the phone's user agent (at most 100 characters).
  `current` is true for the phone that sent the request.
  The token and its hash never leave the server.
- `DELETE /api/devices/:id`: signs that phone out. Its next request answers 401. Returns `{revoked}`, or 404.
- `DELETE /api/devices/current`: signs out the phone whose token sent the request (the dashboard calls it on sign out).
  It answers 404 when the request uses the admin token.

The server sets `last_used_at` at most once an hour for each phone.

The `--json` output of the CLI for these routes is described in the [Agent guide](agent-guide.md#json-shapes-stable).
