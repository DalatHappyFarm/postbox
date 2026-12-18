// Tells the owner that testers sent letters, on every enabled channel of the mailbox (lib/channels.ts, docs/notifications.md).
// A mailbox with no channels uses the instance bot (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID), as before. With neither, it stays silent.
// One message per mailbox per quiet spell (settings.notify.quietMinutes): a burst of letters (ten in twenty minutes is normal
// after a test session) sends the first one with the unread count, and the next message comes after the quiet spell;
// "Next unread" in the Telegram message (lib/telegram.ts) walks through the rest.
import { guardedFetch, sendChannel, sendTelegramLetter, type Send } from "./channels.ts";
import type { Project, Store } from "./store.ts";
import { configured, type TgEnv } from "./telegram.ts";

export type NewLetter = { id: number; kind: string; text: string; screen: string | null; platform: string | null; marks: number };
export type NotifyEnv = TgEnv & { SETTINGS_KEY?: string };

export const unreadLine = (unread: number) => (unread > 1 ? `${unread} unread letters in this mailbox` : "1 unread letter in this mailbox");

type Target = { id: string; type: string; send: (s: Send) => Promise<void> };

function targets(env: NotifyEnv, project: Project): Target[] {
  const { channels } = project.settings.notify;
  if (channels.length) return channels.filter((c) => c.enabled).map((c) => ({ id: c.id, type: c.type, send: (s) => sendChannel(c, s) }));
  return configured(env) ? [{ id: "instance", type: "telegram", send: (s) => sendTelegramLetter(env, s, true) }] : [];
}

/** One channel that fails does not stop the others. The log line has the channel id and type and a message without any URL, token or body. */
export async function notifyNewLetter(env: NotifyEnv, store: Store, project: Project, letter: NewLetter, dashboard: string, fetchFn: typeof fetch = fetch): Promise<void> {
  const to = targets(env, project);
  if (!to.length) return;
  const quiet = project.settings.notify.quietMinutes;
  if (quiet > 0 && !(await store.claimNotify(project.id, quiet * 60_000))) return;
  const unread = await store.unreadCount(project.id);
  const send: Send = { env, project, letter, unread, footer: unreadLine(unread), dashboard, fetchFn: guardedFetch(fetchFn) };
  const done = await Promise.allSettled(to.map((t) => t.send(send)));
  done.forEach((r, i) => {
    if (r.status === "rejected") console.error("notify failed:", `${to[i].id} ${to[i].type}: ${r.reason instanceof Error ? r.reason.message : "unknown"}`);
  });
}
