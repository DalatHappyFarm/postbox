# Telegram

How Postbox messages you when a tester sends a letter, and how you decide letters from the chat.

[Back to the README](../README.md) · [All docs](README.md)

## Notifications

With both Telegram secrets set (`TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`), Postbox sends you a Telegram message when a tester sends a letter.
This covers letters from the kit and from the web widget.
Letters you add yourself stay quiet.

Each mailbox sends at most one message per 10 minutes.
A test session that sends ten letters gives one message with the first letter and the unread count.
The next message comes after a quiet spell.

The message is plain text, so nothing a tester types can add formatting or links.
It carries no photos (Open in Postbox shows them).
The line of a web letter shows how many parts of the page the tester marked, for example `Bug · /checkout · web · 2 marks`.

## Decide from the chat

After `postbox telegram connect` you can also decide letters in the chat:

- **Reply** to a letter's message with what the agent should do.
  The letter goes to Ready with your reply as the decision.
  A closed letter is reopened, and the bot says what it was.
- **Won't fix** closes it. Every change has **Undo**, which puts the status back (your words stay as the decision).
- **Next unread** (or `/next`) shows the oldest unread letter of any mailbox, so you can work through the inbox from your phone.
- **Open in Postbox** opens the letter. Sign the phone in once with the phone button in the dashboard header (a QR code).

Telegram calls `POST /api/telegram` with a secret header derived from `ADMIN_TOKEN`.
There is no extra secret to keep.
Run `postbox telegram connect` again after you change the token.
Only the chat in `TELEGRAM_CHAT_ID` is listened to.

Postbox sends the message after the response (`waitUntil`), so it never slows a submit.
A Telegram failure is only logged, without the token.

## Set it up

1. In Telegram, open @BotFather, send `/newbot` and keep the token it gives you.
2. Open your new bot, press Start and send it any message.
3. Find your chat id: `curl -s https://api.telegram.org/bot<TOKEN>/getUpdates` and read `message.chat.id`.
   A group works too: add the bot to it and send a message there.
4. `npx wrangler pages secret put TELEGRAM_BOT_TOKEN --project-name <your-project>`, the same for `TELEGRAM_CHAT_ID`, then redeploy.
5. `postbox telegram connect` (with the CLI logged in to production) to decide letters from the chat. Before it, the bot only sends messages.

Set the secrets for production only, so staging and local tests do not message you.
