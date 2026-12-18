# Mailbox settings

Every setting of a mailbox: what it does, its default and its limit.
A mailbox keeps all of them in one JSON document.

[Back to the README](../README.md) · [All docs](README.md) · [API](api.md) · [Design spec](design/configurable-mailbox-spec.md)

You edit the document in the dashboard, through the API, with the CLI, or as code, see [Edit settings](#edit-settings).
The server stores and checks every setting.
Every section acts now: the form, the access rules, the privacy settings, the diagnostics, the notify channels and the widget.
`GET /api/config` serves the parts that the widget reads.
For the notify channels and the quiet spell, see [Notifications](notifications.md).

## The three layers

Three layers set the behaviour of a mailbox.
The layer above limits each layer.

| Layer | Where | What it does |
|---|---|---|
| Instance | Environment variables and `wrangler.toml` | Sets the defaults and the hard limits for every mailbox, for example `RATE_PER_DEVICE_HOUR`. It also holds the choices of the host, for example `DIRECT_UPLOAD=off`, which stops direct upload of images for every mailbox. See [Self-hosting](self-hosting.md#limits) |
| Mailbox | The settings document in the database | Sets the policy of one mailbox, inside the instance limits |
| Host page | `data-` attributes and the widget calls `identify` and `setContext` | Gives values only, for example the name of the signed-in user. It never changes a policy |

A mailbox cannot go past the instance.
Postbox stores a rate limit above the instance limit as you wrote it, but the server uses the lower value.
The server also does this for a document that you saved before the instance limit went down.

Some privacy rules sit in code, and no setting turns them off.
The widget always masks password fields and card fields in the screenshot, and everything inside `data-postbox-mask`.

## Edit settings

There are four ways to edit the same document.
Each way needs the admin token, and the agent token gets 403.
Each way sends the whole document, and the server checks it as one: a document with an error stores nothing.

### In the dashboard

Open the Settings of a mailbox in one of these ways:

- Choose **Mailbox settings** in the mailbox menu of the filter bar, then the mailbox.
- Select the sliders button in the top bar. It opens the Settings of the mailbox that is selected, or asks which mailbox.
- Press `g` then `s`.

The page has one tab for each section: Form, Access, Privacy, Diagnostics, Notify and Widget.
You can change values on all tabs, then select **Save settings** (or press `Ctrl+Enter` or `Cmd+Enter`).
**Discard** goes back to the saved document.
The page keeps your changes when you change tab, and asks before it drops them.

- On the Form tab, the arrow buttons move a field up or down, and the form shows the fields in that order.
  A built-in field cannot be removed: set its mode to Hidden.
  You can add up to 10 custom fields.
- A secret shows **Set** or **Not set**, and never its value.
  **Replace** takes a new value, and **Clear** removes the value. Both take effect when you save.
- When the server refuses the document, the page shows the message at the field that it names, and opens the tab of that field.
  A message that names no field shows at the bottom of the page.

### Through the API

Both routes need the admin token.

```sh
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://<your-postbox>/api/projects/<slug>/settings
curl -X PUT -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d @settings.json https://<your-postbox>/api/projects/<slug>/settings
```

- `PUT` replaces the whole document. A section or a field that you leave out goes back to its default.
- `PUT` answers with the stored document, in the same shape as `GET`.
- To change one value, `GET` the document, change the value and `PUT` it back. The secrets stay, see [Secrets](#secrets).
- A document with an error answers 400 and stores nothing. The error has the form `path: reason`, for example `form.fields[3].mode: must be hidden, optional or required`.
- A key that Postbox does not know is an error.
  A typing mistake then shows at once, and it does not silently do nothing.
- The old `PATCH /api/projects/:slug` (the CLI `postbox project origins`) still works.
  It changes `access.allowedOrigins` and leaves the rest of the document alone.

The document has a `version` (now 1).
Leave it out or send 1.

### With the CLI

```sh
postbox settings get my-site                                  # one "path = value" line for each setting
postbox settings set my-site privacy.imageRetentionDays 30    # change one setting
postbox settings export my-site settings.json                 # the document, in a file
postbox settings import my-site settings.json                 # replace the settings with the file
```

The commands do the `GET` and `PUT` of the API for you.
`set` reads the document, changes one value and sends the whole document back.
The paths, the value rules and the exit codes are in [CLI](cli.md#settings-commands).

### Settings as code

To keep the settings of a mailbox in git, export them and commit the file:

```sh
postbox settings export my-site settings/my-site.json
```

To change them, edit the file, review the change as for any code, and import it:

```sh
postbox settings import my-site settings/my-site.json
```

The export holds no secret value: each secret shows as `{ "set": true }` or `{ "set": false }`.
An import into the same mailbox keeps the secrets that are set, and so the file is safe to commit.
For another mailbox, or a new one, put the plain value in place of each `{ "set": true }`, in a copy that is not in git.
Import with a `{ "set": true }` for a secret that the mailbox does not have is an error.

## Form

`form.fields` is the list of fields that the form shows, in order.
It holds the 9 built-in fields and up to 10 custom fields.
A built-in field that you leave out of the list comes back at the end with its default.

| Property | Meaning |
|---|---|
| `key` | The name of the field. A custom key matches `^[a-z][a-zA-Z0-9_]{0,31}$`, is unique, and is not a built-in key |
| `label` | The text next to the field, at most 60 characters. `null` on a built-in field means the widget's own (translated) label. A custom field needs a label |
| `type` | `text`, `email`, `phone`, `textarea` or `select`. A built-in field has a fixed type |
| `choices` | For `select` only: 1 to 20 texts of at most 100 characters |
| `mode` | `hidden`: the form does not show the field and the widget does not send it. `optional`: the reporter may leave it empty. `required`: the server rejects a letter with no value |
| `source` | `auto`: the host page gives the value, and the reporter sees it but cannot change it. `ask`: the reporter types it, and a value from the host page fills it first. `auto-or-ask`: `auto` when the host page gives a value, else `ask` |

The built-in fields and their defaults:

| Key | Type | Default mode | Default source |
|---|---|---|---|
| `name` | `text` | `hidden` | `auto-or-ask` |
| `email` | `email` | `hidden` | `auto-or-ask` |
| `phone` | `phone` | `hidden` | `auto-or-ask` |
| `organization` | `text` | `hidden` | `auto-or-ask` |
| `role` | `text` | `hidden` | `auto-or-ask` |
| `userId` | `text` | `hidden` | `auto` |
| `environment` | `text` | `hidden` | `auto` |
| `appVersion` | `text` | `optional` | `auto` |
| `screen` | `text` | `optional` | `auto` |

The defaults ask the reporter for nothing.
The widget already sends the screen and the app version as context, so those two stay on.

The form now acts in two places.

- The widget shows the fields in this order, see [Reporter fields](web-widget.md#reporter-fields).
  It shows a `hidden` field nowhere and sends no value for it.
- The server keeps the field values of a letter, in `fields`, by key.
  It drops the key of a `hidden` field and a key that the form does not have, with no error.
  A `required` field with no value answers 400 `missing field: <key>`.
  A value must be a text, and the server trims it.
- The server checks the value of a field by its `type`.
  A value that fails answers 400 `invalid field: <key>`.
  An `email` has the form `a@b.c`, at most 254 characters.
  A `phone` has digits, spaces and `+-()`, with at least one digit, at most 40 characters.
  A `select` value is one of the `choices`.
  A `text` has at most 200 characters, and a `textarea` at most 2000.
- A letter that an admin adds by hand (`POST /api/feedback`) gets the same type checks.
  It does not need the `required` fields.

A built-in key and a custom key are the same to the server.
The widget sends `screen` and `appVersion` in `fields` and also as the old values `screen` and `app_version`.
The letter keeps both.

## Access

| Setting | Default | Limit |
|---|---|---|
| `allowedOrigins` | `[]` (any origin) | At most 20 origins, as in [Security and privacy](security-and-privacy.md#allowed-origins) |
| `allowAnonymous` | `true` | When `false`, a letter must carry a `userId`, an `email` or a `name`, or the server answers 403 `identify required` |
| `rateLimits.perDeviceHour` | `null` | A whole number from 1 to 1000000. `null` is the instance value `RATE_PER_DEVICE_HOUR` |
| `rateLimits.perIpHour` | `null` | The same. `null` is `RATE_PER_IP_HOUR` |
| `rateLimits.perMailboxHour` | `null` | The same. `null` is `RATE_PER_PROJECT_HOUR` |

The server uses the lower of the mailbox value and the instance value.

`allowAnonymous: false` is a polite gate, not a login.
The host page gives the identity, and Postbox cannot verify it.
The server counts only fields that the form keeps.
So a `PUT` with `allowAnonymous: false` needs at least one of `userId`, `email` and `name` that is not `hidden`.
Otherwise it answers 400 `access.allowAnonymous: needs a visible userId, email or name field`.

## Privacy

| Setting | Default | Limit |
|---|---|---|
| `maskSelectors` | `[]` | At most 20 CSS selectors of at most 200 characters, with no `{`, `}` or `<`. The widget masks them in the screenshot, on top of `data-postbox-mask` |
| `imageRetentionDays` | 90 | 1 to 365. The age at which Postbox deletes the images of a letter |
| `closedLetterRetentionDays` | 180 | 30 to 730. The age at which Postbox deletes a closed letter |
| `notice` | `null` | At most 1000 characters. The text that tells the reporter what goes with the letter |

### Mask selectors

The widget covers each element that matches a selector with a grey box in the screenshot.
It also sends no text of these elements, or of anything inside them, in a mark or in a step.
The selectors come on top of the fixed list: password fields, card fields (`autocomplete="cc-..."`) and everything inside `data-postbox-mask`.
The fixed list stays on whatever you set.
A selector of the mailbox never takes a fixed selector away.

The widget reads the selectors from `GET /api/config` when the page loads.
Until the answer comes, only the fixed list applies, and the widget sends no text of the elements that the tester clicks.
If the call fails, the widget takes no screenshot and sends no text of an element.
It tries the call again when the tester opens the panel or sends the letter.
The widget skips a selector that the browser cannot read, and the other selectors still apply.
A selector finds the elements of the page, not the elements inside the shadow root of a component.

### Retention

Each mailbox keeps images and closed letters for its own number of days.
Postbox deletes the images of a letter `imageRetentionDays` days after the letter came in, whatever its status.
The letter stays, and a brief shows the images as gone.
Postbox deletes a closed letter (Done, Won't fix or Duplicate), with its images, `closedLetterRetentionDays` days after its last change.
A mailbox that has no valid value uses 90 and 180 days.
Postbox checks when a tester sends a letter, at most 200 letters of each kind per check, see [Self-hosting](self-hosting.md#image-retention).
A new value counts for the old letters too, from the next check.

### Notice

The panel shows the `notice` as plain text under the first-open text, and under the "Sent along" line of the form.
Line breaks stay.
The first-open text names the `imageRetentionDays` of the mailbox.

## Diagnostics

`console` and `network` each have `enabled` (default `true`) and `max` (default 20, from 0 to 50).

| Group | Entries |
|---|---|
| `console` | Uncaught errors, unhandled promise rejections and calls of `console.error` |
| `network` | Requests that failed (status 400 or more, or no answer) and files of the page that did not load |

The widget does not capture `console.warn` or other console calls.
A request entry has the method, the address, the status, how long it took in milliseconds, and the request id.
The request id is the first of the response headers `x-request-id`, `cf-ray` and `x-vercel-id` that the page can read.
A response from another origin shows its headers only when its server lists them in `Access-Control-Expose-Headers`.
The entry never has a body, a header value other than the request id, or a cookie.

The widget redacts the address of a request as it does the page address, see [Redaction and masking](web-widget.md#redaction-and-masking).
A query value becomes `redacted` when its name has a secret word.
Some of these words are `token`, `key`, `secret`, `password`, `auth`, `code`, `session` and `sig`.
It also becomes `redacted` when the value looks like a token, an email address or a JWT.
A path segment that looks like a secret becomes `:id`.

The widget starts to record when the page loads, so an error before the panel opens is not lost.
It keeps up to 50 entries of each group until it has read the settings.
Then it applies them: a group that is off stops and drops what it holds, and `max` keeps the newest entries.
The server applies the same limits, so a client that ignores the settings cannot store more.
A letter holds at most 100 entries.

## Notify

| Setting | Default | Limit |
|---|---|---|
| `quietMinutes` | 10 | 0 to 1440. After a message, the mailbox sends the next one only when this time has passed. With 0, every letter sends a message |
| `channels` | `[]` | At most 5 |

Every channel has an `id` (`^[a-z0-9-]{1,32}$`, unique in the mailbox), a `type` and `enabled` (default `true`).
An enabled channel must have a value in each field below, except the signing secret of a webhook.
A disabled channel may be incomplete.
The fields marked with * are secrets.

| Type | Fields | Message |
|---|---|---|
| `telegram` | `botToken`*, `chatId`* | The Telegram message of the mailbox's own bot, see [Telegram](telegram.md) |
| `slack` | `webhookUrl`* (an `https` URL) | A Slack message with a link to the letter |
| `webhook` | `url` (an `https` URL), `secret`* | A JSON `letter.created` event. With a `secret`, it carries a HMAC-SHA256 signature in the header `Postbox-Signature` |

A message goes to every enabled channel.
One channel that fails does not stop the others.
Every request has a timeout of 10 seconds and does not follow redirects.
The instance variables `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` stay the default channel of a mailbox that has no channels.
A mailbox that has channels does not use them.
See [Notifications](notifications.md) for the messages, the webhook event and how a receiver checks its signature.

## Widget

| Setting | Default | Limit |
|---|---|---|
| `launcher.position` | `null` (the right side, and the tester can drag the button) | `bottom-right`, `bottom-left`, `top-right` or `top-left` |
| `launcher.label` | `null` (the widget's own text) | At most 40 characters |
| `launcher.background` | `null` (the widget's own color) | `#rgb` or `#rrggbb` |
| `launcher.text` | `null` | `#rgb` or `#rrggbb` |
| `launcher.hidden` | `false` | When `true`, the button is not shown, and the host page opens the form with `Postbox.open()` |
| `strings` | `{}` | At most 100 texts. A key has 1 to 64 characters from `a-z`, `A-Z`, `0-9`, `_` and `.`. A value has 1 to 500 characters. Delete a key to use the widget's own text |

The widget applies this section as [The launcher and the texts](web-widget.md#the-launcher-and-the-texts) describes, with the list of keys of `strings`.

## Secrets

The secrets of the settings are the channel tokens and the webhook URLs.
They are write-only.
`GET` and `PUT` never return a value or the stored ciphertext.
They return `{ "set": true }` or `{ "set": false }` in its place.

To write a secret field in a `PUT`, send one of these:

- A new text: Postbox seals it and stores it.
- `{ "set": true }`: keep the value that the channel has now. Postbox matches the channel by its `id` and its `type`.
- `null`, or `{ "set": false }`: clear it.

Postbox clears a field that you leave out, as with any other field.
A `{ "set": true }` for a field that has no stored value is an error.

Postbox seals each secret with AES-GCM and the instance key `SETTINGS_KEY`, and stores `{ "enc": "<base64>" }`.
The authenticated data is the path of the field, so a sealed value does not open in another field.
Create the key once:

```sh
openssl rand -base64 32
```

Put it in the Pages secret `SETTINGS_KEY`, see [Self-hosting](self-hosting.md#configuration).
A `PUT` with a new secret answers `400 {"error":"SETTINGS_KEY is not set"}` when the key is missing or is not 32 bytes in base64.
A `PUT` with no new secret needs no key.
Keep a copy of the key.
After a new `SETTINGS_KEY`, the old secrets do not open, and you must enter them again.

## What the widget reads

`GET /api/config` is public, and the widget calls it with the header `X-Project-Key`.
It answers with `form`, `privacy.maskSelectors`, `privacy.notice`, `privacy.imageRetentionDays`, `diagnostics`, `widget` and `access.allowAnonymous`.
It never answers with `notify`, the allowed origins or the rate limits.
It checks the key and the origin as submit does, and the answer is not cached.

## Example

```json
{
  "version": 1,
  "form": {
    "fields": [
      { "key": "email", "mode": "required", "source": "auto-or-ask" },
      { "key": "plan", "label": "Plan", "type": "select", "choices": ["free", "pro"], "mode": "optional", "source": "ask" }
    ]
  },
  "access": {
    "allowedOrigins": ["https://shop.example.com", "http://localhost:*"],
    "allowAnonymous": true,
    "rateLimits": { "perDeviceHour": 10, "perIpHour": null, "perMailboxHour": 100 }
  },
  "privacy": {
    "maskSelectors": [".price", "#iban"],
    "imageRetentionDays": 30,
    "closedLetterRetentionDays": 365,
    "notice": "The letter carries the page address, a screenshot and the last errors."
  },
  "diagnostics": { "console": { "enabled": true, "max": 20 }, "network": { "enabled": false, "max": 0 } },
  "notify": {
    "quietMinutes": 10,
    "channels": [
      { "id": "ops", "type": "slack", "webhookUrl": "https://hooks.example.com/services/T000/B000/xxxx" },
      { "id": "crm", "type": "webhook", "url": "https://example.com/postbox", "secret": "a-long-random-text", "enabled": false }
    ]
  },
  "widget": {
    "launcher": { "position": "bottom-left", "label": "Feedback", "background": "#1a2b3c", "text": "#ffffff", "hidden": false },
    "strings": { "title": "Tell us what you think" }
  }
}
```

After this `PUT`, `GET` shows `"webhookUrl": { "set": true }` and `"secret": { "set": true }`, and shows no value.
