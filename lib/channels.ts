// Notification channels of a mailbox (docs/notifications.md): one sender per channel type.
// A sender throws an Error whose message holds no URL, token or body, because lib/notify.ts logs it.
// Every sender gets its fetch from guardedFetch(), which also hides the message of a native fetch error.
import { decryptSecret } from "./crypto-settings.ts";
import type { NewLetter } from "./notify.ts";
import { hex } from "./secure.ts";
import { secretPath, type Secret, type Settings } from "./settings.ts";
import { sendLetter, whereLine } from "./telegram.ts";

export type Channel = Settings["notify"]["channels"][number];
export type Send = {
  env: { SETTINGS_KEY?: string; TELEGRAM_BOT_TOKEN?: string; TELEGRAM_CHAT_ID?: string };
  project: { slug: string; name: string };
  letter: NewLetter;
  unread: number;
  /** The unread line of the message, for example "3 unread letters in this mailbox". */
  footer: string;
  dashboard: string;
  fetchFn: typeof fetch;
};

export const SEND_TIMEOUT_MS = 10_000;
const SLACK_NOTE_MAX = 300;

/** fetch with a timeout and no redirects (a channel cannot bounce a message elsewhere). A failure keeps a fixed message: a native error can hold the URL. */
export const guardedFetch = (fetchFn: typeof fetch): typeof fetch => (url, init) =>
  fetchFn(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(SEND_TIMEOUT_MS) }).catch((e) => {
    throw new Error(e?.name === "TimeoutError" ? "timed out" : "request failed");
  });

const letterUrl = (dashboard: string, id: number) => `${dashboard}/#/?id=${id}`;
const cut = (s: string, max: number) => (Array.from(s).length > max ? `${Array.from(s).slice(0, max - 1).join("")}…` : s);
const firstLine = (s: string) => s.trim().split(/\r?\n/)[0];
// Slack mrkdwn: these three characters start a link or a mention, so a tester cannot add one.
const slackText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function open(c: Channel, field: string, s: Send): Promise<string> {
  const secret = (c as Record<string, unknown>)[field] as Secret | null;
  if (!secret) throw new Error(`${field} is not set`);
  return decryptSecret(s.env.SETTINGS_KEY, secret, secretPath(c.id, field));
}

async function post(s: Send, url: string, body: string, headers: Record<string, string> = {}) {
  const res = await s.fetchFn(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
  if (!res.ok) throw new Error(`answered ${res.status}`);
}

/** The message of the instance bot, or of the bot of a mailbox. `decide`: Postbox listens to this bot, so the reply and the buttons work. */
export const sendTelegramLetter = (bot: { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_CHAT_ID?: string }, s: Send, decide: boolean) =>
  sendLetter(bot, { ...s.letter, project_name: s.project.name }, s.footer, s.dashboard, true, s.fetchFn, decide);

async function telegram(c: Extract<Channel, { type: "telegram" }>, s: Send) {
  const bot = { TELEGRAM_BOT_TOKEN: await open(c, "botToken", s), TELEGRAM_CHAT_ID: await open(c, "chatId", s) };
  // The Telegram webhook (lib/telegram.ts) only answers the instance bot, so only that bot gets the decision buttons.
  await sendTelegramLetter(bot, s, bot.TELEGRAM_BOT_TOKEN === s.env.TELEGRAM_BOT_TOKEN && bot.TELEGRAM_CHAT_ID === s.env.TELEGRAM_CHAT_ID);
}

async function slack(c: Extract<Channel, { type: "slack" }>, s: Send) {
  const url = await open(c, "webhookUrl", s);
  const { letter: l, project } = s;
  const title = `${project.name}: new letter #${l.id}`;
  const note = slackText(cut(firstLine(l.text), SLACK_NOTE_MAX));
  const link = letterUrl(s.dashboard, l.id);
  await post(s, url, JSON.stringify({
    text: `${slackText(title)}${note ? `: ${note}` : ""}`, // what a notification shows
    blocks: [
      { type: "header", text: { type: "plain_text", text: cut(title, 150) } },
      { type: "section", text: { type: "mrkdwn", text: [slackText(whereLine(l)), note].filter(Boolean).join("\n") } },
      { type: "context", elements: [{ type: "mrkdwn", text: slackText(s.footer) }] },
      // A button needs https; a local dashboard gets a link in the text.
      link.startsWith("https://")
        ? { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Open in Postbox" }, url: link }] }
        : { type: "section", text: { type: "mrkdwn", text: `<${link}|Open in Postbox>` } },
    ],
  }));
}

/** The value of the `Postbox-Signature` header: HMAC-SHA256 of "<t>.<body>" with the channel secret, in hex. */
export async function signBody(secret: string, t: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `t=${t},v1=${hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`))))}`;
}

async function webhook(c: Extract<Channel, { type: "webhook" }>, s: Send) {
  if (!c.url) throw new Error("url is not set");
  const { letter: l, project } = s;
  const body = JSON.stringify({
    type: "letter.created",
    id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
    mailbox: { slug: project.slug, name: project.name },
    letter: { id: l.id, kind: l.kind, text: l.text, screen: l.screen, platform: l.platform, marks: l.marks, url: letterUrl(s.dashboard, l.id) },
    unread: s.unread,
  });
  const headers: Record<string, string> = { "user-agent": "Postbox-Webhook/1" };
  if (c.secret) headers["postbox-signature"] = await signBody(await open(c, "secret", s), Math.floor(Date.now() / 1000), body);
  await post(s, c.url, body, headers);
}

export function sendChannel(c: Channel, s: Send): Promise<void> {
  return c.type === "telegram" ? telegram(c, s) : c.type === "slack" ? slack(c, s) : webhook(c, s);
}
