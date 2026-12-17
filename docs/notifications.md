# Notifications

How Postbox tells you, your team or your own system that a tester sent a letter.

[Back to the README](../README.md) · [All docs](README.md) · [Mailbox settings](settings.md#notify) · [Telegram](telegram.md)

## How it works

Each mailbox has a list of channels in its settings (`notify.channels`, at most 5).
When a tester sends a letter, Postbox sends one message to every enabled channel.
Postbox sends the messages after it answers the tester, so a slow channel never slows a submit.
Letters that you add yourself with `postbox add` stay quiet.

There are three channel types:

| Type | You set | The message |
|---|---|---|
| `telegram` | `botToken`, `chatId` | The Telegram message, see [Telegram](telegram.md) |
| `slack` | `webhookUrl` | A Slack message with a link to the letter |
| `webhook` | `url`, `secret` (optional) | A JSON event, signed when the channel has a `secret` |

You write the channels with `PUT /api/projects/<slug>/settings`, see [Mailbox settings](settings.md#read-and-write-settings).
The tokens and the Slack URL are secrets: Postbox seals them with `SETTINGS_KEY`, and no answer or log line shows them, see [Secrets](settings.md#secrets).

```sh
curl -X PUT -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"notify":{"channels":[
        {"id":"ops","type":"slack","webhookUrl":"https://hooks.example.com/services/T000/B000/xxxx"},
        {"id":"crm","type":"webhook","url":"https://example.com/postbox","secret":"a-long-random-text"}]}}' \
  https://<your-postbox>/api/projects/<slug>/settings
```

`PUT` replaces the whole document.
To add a channel to a mailbox that has settings already, `GET` the document, add the channel and `PUT` it back.

## Which channels send

- A mailbox with channels sends to each channel that has `enabled` set to `true` (the default).
  A disabled channel stays in the list and sends nothing.
- A mailbox with no channels uses the instance bot, when `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set.
  With neither, it sends nothing.
- A mailbox with channels, all disabled, sends nothing.
  The instance bot is not added.
- One channel that fails does not stop the others.
  Postbox does not retry a failed message.
- Every request has a timeout of 10 seconds.
  Postbox does not follow a redirect, so a URL cannot send the message somewhere else.
  Every URL must start with `https://`.

A failure shows in the logs of your host as one line: `notify failed: <channel id> <type>: <reason>`.
The reason is `answered <HTTP status>`, `timed out`, `request failed` or a problem with the secret.
The line never holds a URL, a token or the text of a letter.

## Quiet spell

A mailbox sends at most one message per quiet spell, on every channel together.
`notify.quietMinutes` sets the length: 10 by default, from 0 to 1440.
A test session can send ten letters in a few minutes.
You get one message with the first letter and the unread count, and the next message comes after the quiet spell.
With `0`, Postbox sends a message for every letter.

## Slack

Create an incoming webhook in Slack ("Incoming Webhooks" app) and use its URL as `webhookUrl`.
The message has:

- a header: the mailbox name and the letter number,
- the kind, the screen, the platform and the number of marks,
- the first line of the note, cut to 300 characters,
- the unread line, for example `3 unread letters in this mailbox`,
- a button "Open in Postbox" (a link in the text when your dashboard is not on `https`).

Postbox escapes `&`, `<` and `>` in the note, so a tester cannot add a link or a mention to your channel.

## Webhook

The `webhook` channel sends this JSON with `POST` and the header `Content-Type: application/json`.
It also sends `User-Agent: Postbox-Webhook/1`.

```json
{
  "type": "letter.created",
  "id": "0b8f4c8e-6a54-4f4e-9d5b-2f6c1d8e9a10",
  "created_at": "2026-12-17T09:30:00.000Z",
  "mailbox": { "slug": "shop", "name": "Shop" },
  "letter": {
    "id": 24,
    "kind": "bug",
    "text": "The Save button does nothing",
    "screen": "/report",
    "platform": "web",
    "marks": 2,
    "url": "https://postbox.example.com/#/?id=24"
  },
  "unread": 3
}
```

- `id` is the id of the event.
  A new one comes with every message.
- `letter.kind` is `bug`, `idea` or `other`. `letter.screen` and `letter.platform` can be `null`.
- `letter.marks` is the number of marked parts of the page.
- `letter.url` opens the letter in the dashboard.
- `unread` is the number of unread letters in the mailbox, with this one.

Your receiver must answer with a status from 200 to 299.
Any other status counts as a failure.

### Check the signature

When the channel has a `secret`, every request carries this header:

```
Postbox-Signature: t=1766000000,v1=<64 hex characters>
```

- `t` is the time of the request, in seconds since 1970.
- `v1` is the hex HMAC-SHA256 of the text `<t>.<raw body>`, with your `secret` as the key.

Do three checks in the receiver:

1. Compute the HMAC over the raw body, as you received it. Do not parse the JSON first.
2. Compare it with `v1` in constant time.
3. Refuse a request when `t` is more than 5 minutes from your clock. This stops someone from sending an old request again.

A Node example:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(header, rawBody, secret, nowSec = Date.now() / 1000) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(nowSec - Number(parts.t)) > 300) return false;
  const want = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest();
  const got = Buffer.from(parts.v1 ?? "", "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}
```

A channel without a `secret` sends no signature.
Use a secret whenever the URL is open to the internet.

## Discord, Teams and other tools

Postbox has no native Discord or Teams message yet.
Use the `webhook` channel with a receiver that changes the JSON to the format of the tool:

- A small function on your own host (a Cloudflare Worker, for example) that checks the signature and posts to the Discord or Teams webhook.
- A relay service, such as Zapier or Make, that takes the JSON and posts the message.
  These services cannot check the signature, so keep the URL secret.
