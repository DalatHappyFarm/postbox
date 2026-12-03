// Tells the owner on Telegram that testers sent letters. Off unless both secrets are set (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID).
// One message per mailbox per quiet spell: a burst of letters (ten in twenty minutes is normal after a test session)
// sends the first one with the unread count, and the next message comes only after QUIET_MINUTES; "Next unread" in the
// message (lib/telegram.ts) walks through the rest.
import type { Row, Store } from "./store.ts";
import { configured, sendLetter, type TgEnv } from "./telegram.ts";

export const QUIET_MINUTES = 10;

export type NewLetter = { id: number; kind: string; text: string; screen: string | null; platform: string | null; marks: number };

export const unreadLine = (unread: number) => (unread > 1 ? `${unread} unread letters in this mailbox` : "1 unread letter in this mailbox");

export async function notifyNewLetter(env: TgEnv, store: Store, project: Row, letter: NewLetter, dashboard: string, fetchFn: typeof fetch = fetch): Promise<void> {
  if (!configured(env)) return;
  if (!(await store.claimNotify(project.id, QUIET_MINUTES * 60_000))) return;
  const unread = await store.unreadCount(project.id);
  await sendLetter(env, { ...letter, project_name: project.name }, unreadLine(unread), dashboard, true, fetchFn);
}
