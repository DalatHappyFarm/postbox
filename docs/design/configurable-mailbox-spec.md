# Configurable mailboxes and portable hosting

Status: Approved plan (2026-12-17).

## Why

Postbox is open source. Each team that runs it has its own host, storage, chat tool and privacy rules.
Today the code fixes some of them: R2 storage, the Cloudflare IP header, Telegram only, the retention days and the form.
This plan makes them settings, and keeps the runtime free of new dependencies.

## Principles

1. No new runtime dependency. Use Web standards (fetch, Web Crypto) and the Node standard library.
2. One core, thin platform entries. `route(request, env, platform)` stays the only core entry.
3. Three layers of configuration, each limited by the layer above it:
   - instance (environment variables): defaults and hard limits;
   - mailbox (settings in the database): edited on the dashboard, through the API or the CLI;
   - host page (widget calls): gives values only, never changes a policy.
4. Privacy minimums are in code: password and card fields are always masked. No setting turns this off.
5. Secrets in settings are write-only: the API says "set" or "not set" and never returns the value.

## 1. Portable hosting

| Part | Today | After |
|---|---|---|
| Runtime | Cloudflare Pages Functions | Cloudflare Pages, Vercel, Node (`node:http`, for Docker or a VPS) |
| Database | Postgres (Neon) or D1 | no change |
| Images | R2 binding | `BlobStore` interface: `r2` (binding) or `s3` (any S3-compatible service: AWS S3, R2, MinIO, Backblaze B2) |
| Client IP | `cf-connecting-ip` | `CLIENT_IP_HEADER`, default per entry (`cf-connecting-ip`, `x-forwarded-for`, `x-real-ip`) |
| Work after the response | `ctx.waitUntil` | `platform.wait`. With no waitUntil, the entry waits before it answers |

S3 adapter:
- AWS Signature V4 written on Web Crypto, checked against the AWS test vectors. No AWS SDK.
- Browser uploads go straight to storage with a presigned PUT URL (short expiry, fixed content type and size). This removes the body limit of a function (about 4.5 MB on Vercel).
- The server checks the object (size, type, image header) before it attaches it to a letter.
- Settings: `STORAGE=r2|s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, and the credentials.
  Credentials come from `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`.
  Or they come from a web identity token (`AWS_ROLE_ARN` plus an OIDC token from the host), so no long-lived key is kept.

## 2. Mailbox settings

One `settings` JSON document per mailbox, with a `version` number.
A hand-written validator checks it on every write. The server clamps each value to the instance limits.
Read and write it through:
- the dashboard (a Settings tab per mailbox);
- the API: `GET` and `PUT /api/projects/:slug/settings` (the admin routes keep their technical name, project);
- the CLI: `postbox settings get|set|export|import`, so a team can keep settings as code.

Sections:

### 2.1 `form`: reporter and context fields

Each field has:
- `key`, `label` and `type`: `text`, `email`, `phone`, `textarea` or `select` (with `choices`);
- `mode`: `hidden`, `optional` or `required`;
- `source`:
  - `auto`: the host page gives the value, and the reporter sees it but cannot change it;
  - `ask`: the reporter types it, and a host value fills it first;
  - `auto-or-ask`: `auto` when the host page gives a value, else `ask`.

Built-in fields: name, email, phone, organization, role, user id, environment, app version, screen.
A mailbox can add up to 10 custom fields.
The server rejects a letter that has no value in a `required` field.
The form shows the fields in the order of the settings.

### 2.2 `access`

- `allowedOrigins`: exists today, moves here.
- `allowAnonymous`: default true. When false, a letter needs a value from `identify`.
- `rateLimits`: per device, per IP and per mailbox, per hour. Each limit must stay at or below the instance limit.

### 2.3 `privacy`

- `maskSelectors`: extra CSS selectors to mask in the screenshot. Masking by `data-postbox-mask` is always on.
- `imageRetentionDays`: default 90, from 1 to 365.
- `closedLetterRetentionDays`: default 180, from 30 to 730.
- `notice`: the text that tells the reporter what goes with the letter.

### 2.4 `diagnostics`

- `console`: on or off, and how many entries (default 20, at most 50): errors and warnings.
- `network`: on or off, and how many entries (default 20, at most 50) failed requests.
  Each entry has the method, path, status, duration and request id.
  Postbox never sends bodies, headers or cookies.
  Query values that look secret are replaced with "redacted".

### 2.5 `notify`: a list of channels

| Type | Settings | Message |
|---|---|---|
| `telegram` | bot token, chat id (secrets) | as today |
| `slack` | incoming webhook URL (secret) | Block Kit message with a link to the letter |
| `webhook` | URL, signing secret | JSON `letter.created` event, signed with HMAC-SHA256 in the `Postbox-Signature` header. Use it for Discord, Teams, Zapier or a custom receiver |

The quiet spell (one message per burst, with the unread count) applies to each mailbox, with a setting for the number of minutes (default 10).
The instance variables `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` still work, as the default channel of a mailbox that has no channels.
Postbox encrypts the secrets with AES-GCM, using the instance key `SETTINGS_KEY`.

### 2.6 `widget`

- the launcher: position, label, colors, or hidden (the host page opens the form);
- the text strings of the form, for translation.

## 3. Host page API

```js
Postbox.init({ key, endpoint })          // or the script tag attributes, as today
Postbox.identify({ id, name, email, phone, organization, role })
Postbox.setContext({ environment, appVersion, screen, ...customKeys })
Postbox.reset()                          // at sign-out
Postbox.open()
```

The widget sends only the keys that the mailbox form has. It drops the other keys.

## 4. Data changes

- `projects.settings jsonb` (Postgres) or `text` (D1), with a default document.
  A migration moves `allowed_origins` into it, and keeps the old column until the next release.
- Retention reads each mailbox's days in place of the constants.
- Letters store the field values as `fields jsonb`. The current columns stay.

## 5. Delivery units

| Unit | Content | Depends on |
|---|---|---|
| U0 | settings document, validator, defaults, migration, API get and put | - |
| U1 | `BlobStore` (r2, s3 with SigV4), `CLIENT_IP_HEADER`, Vercel and Node entries | - |
| U1b | browser direct upload with presigned URLs, and the server check of the object | U1, U2 |
| U2 | form fields: widget `identify`, `setContext` and `reset`, form rendering, server checks | U0 |
| U3 | privacy: mask selectors, retention per mailbox | U0 |
| U4 | diagnostics capture with limits | U0 |
| U5 | notify channels: slack, webhook, secret encryption | U0 |
| U6 | dashboard Settings tab and CLI `settings` commands | U0 |

U0 and U1 start together. U2 to U6 start when U0 is merged. U1b starts when U1 and U2 are merged, because it changes the widget's send path.
Each unit adds its tests (vitest, PGlite) and updates its user docs (`docs/`).
`pnpm test` and `pnpm typecheck` must pass before a merge.

## Decisions made during the build

- The Node entry uses Neon (`DATABASE_URL`) or a SQLite file through `node:sqlite` (`SQLITE_PATH`). A plain Postgres server needs a driver, which is a new dependency, so it is not offered.
- Client IP defaults: `cf-connecting-ip` on Cloudflare, `x-real-ip` on Vercel, and the socket address on Node unless `CLIENT_IP_HEADER` is set. For `x-forwarded-for`, Postbox takes the right-most address.
- The widget captures `console.error` only, not warnings, so warnings do not push errors out of the cap.
- When the widget cannot read `GET /api/config`, it sends no screenshot and no element text, because it cannot know what the mailbox masks.
- `access.allowAnonymous: false` needs a visible `userId`, `email` or `name` field; the validator refuses it otherwise.
- A mailbox's own Telegram bot only notifies. Deciding from the chat stays on the instance bot, because only that bot's webhook reaches Postbox.
- `SETTINGS_KEY` has no rotation yet: a new key makes the stored secrets unreadable, so the owner enters them again.

## Not in this plan

- Custom domains: each host sets them up.
- Discord and Teams native formats: the `webhook` channel covers them for now.
- Flutter client: later, through the HTTP API.
