import { beforeEach, describe, expect, it } from "vitest";
import { letterText, webhookSecret } from "../lib/telegram.ts";
import { TOKEN, setup } from "./helpers.ts";

const CHAT = 42;
let t: Awaited<ReturnType<typeof setup>>;
let secret: string;
beforeEach(async () => {
  t = await setup();
  Object.assign(t.env, { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_CHAT_ID: String(CHAT) });
  secret = await webhookSecret(TOKEN);
  for (const text of ["first letter", "1. Phần coaching rất OKE,\n2. Sửa BÀI TẬP", "third"]) await t.submit({ text, kind: "idea", platform: "web" });
  await t.settle();
  t.sent.length = 0;
});

const hook = (update: object, s = secret) =>
  t.call("/api/telegram", { method: "POST", headers: { "x-telegram-bot-api-secret-token": s, "content-type": "application/json" }, body: JSON.stringify(update) });
const letterMsg = (id: number, message_id = 500) => ({ message_id, chat: { id: CHAT }, from: { id: 999, is_bot: true }, text: `📬 Demo: new letter #${id}\nIdea · web\n\nfirst letter` });
const reply = (id: number, text: unknown, chat = CHAT) => ({ update_id: 1, message: { message_id: 600, chat: { id: chat }, from: { id: CHAT, is_bot: false }, text, reply_to_message: letterMsg(id) } });
const press = (data: string, chat = CHAT, message = letterMsg(1)) => ({ update_id: 2, callback_query: { id: "cb1", data, from: { id: CHAT }, message: { ...message, chat: { id: chat } } } });
const status = async (id: number) => ((await t.db.query(`select status, note from feedback where id = ${id}`)).rows[0] as { status: string; note: string | null });
const asMember = (update: any) => {
  const m = update.message ?? update.callback_query;
  m.from = { id: 999, is_bot: false };
  return update;
};
const calls = (method: string) => t.sent.filter((s) => s.url.endsWith(`/${method}`)).map((s) => s.body);

describe("Telegram webhook", () => {
  it("answers only Telegram (the secret header) and only when the bot is configured", async () => {
    expect((await hook(reply(1, "x"), "wrong")).status).toBe(401);
    expect((await t.call("/api/telegram", { method: "POST", body: "{}" })).status).toBe(401);
    expect(await status(1)).toEqual({ status: "new", note: null });
    delete t.env.TELEGRAM_CHAT_ID;
    expect((await hook(reply(1, "x"))).status).toBe(404);
    expect(secret).toMatch(/^[0-9a-f]{64}$/); // Telegram accepts A-Z a-z 0-9 _ - only
  });

  it("a reply to a letter's message becomes the decision and moves it to Ready; Undo puts the status back", async () => {
    const r = await hook(reply(2, "  Build a homework list with check-off; do 2 to 6, skip 1  "));
    expect(r.status).toBe(200);
    expect(await status(2)).toEqual({ status: "ready", note: "Build a homework list with check-off; do 2 to 6, skip 1" });
    const [said] = calls("sendMessage");
    expect(said).toMatchObject({ chat_id: CHAT, text: "✓ #2 is Ready for the agent, with your reply as the decision.", reply_parameters: { message_id: 600 } });
    expect(said.reply_markup.inline_keyboard.at(-1)).toEqual([{ text: "Undo", callback_data: "u:2:new" }, { text: "Next unread", callback_data: "n" }]);

    await hook(press("u:2:new", CHAT, { message_id: 700, chat: { id: CHAT }, from: { id: 999, is_bot: true }, text: said.text }));
    expect(await status(2)).toEqual({ status: "new", note: "Build a homework list with check-off; do 2 to 6, skip 1" }); // the words are kept
    expect(calls("answerCallbackQuery")[0]).toMatchObject({ callback_query_id: "cb1", text: "↩ Undone: #2 is Unread again" });
    expect(calls("editMessageText")[0].text).toBe(`${said.text}\n\n↩ Undone: #2 is Unread again`);
  });

  it("a decision typed in Telegram is found by search in any case, accents included", async () => {
    await hook(reply(2, "Sửa NGAY nút Đăng nhập"));
    const found = async (q: string) => ((await (await t.admin(`/api/feedback?q=${encodeURIComponent(q)}`)).json()) as any).items.map((i: any) => i.id);
    for (const q of ["sửa ngay", "SỬA NGAY", "đăng nhập", "ĐĂNG NHẬP"]) expect(await found(q), q).toEqual([2]);
    expect(await found("sua ngay")).toEqual([]);
  });

  it("reopening a closed letter by reply says what it was; a letter that is gone, an empty or too long reply are explained", async () => {
    await t.db.query("update feedback set status = 'done' where id = 3");
    await hook(reply(3, "Do it again, the toast is back"));
    expect(calls("sendMessage")[0].text).toBe("✓ #3 is Ready for the agent (it was Done), with your reply as the decision.");
    await hook(reply(99, "x"));
    expect(calls("sendMessage")[1].text).toBe("#99 no longer exists.");
    await hook(reply(1, undefined));
    expect(calls("sendMessage")[2].text).toBe("Send the decision as text.");
    await hook(reply(1, "x".repeat(4001)));
    expect(calls("sendMessage")[3].text).toBe("That is 4001 characters; a decision can be at most 4000.");
    expect(await status(1)).toEqual({ status: "new", note: null });
  });

  describe("Ready - facts are right", () => {
    const facts = async (id: number) => Boolean(((await t.db.query(`select facts_confirmed from feedback where id = ${id}`)).rows[0] as any).facts_confirmed);
    const FACTS_ON = { text: "Ready - facts are right", callback_data: "f:2:1:new" };
    // The owner's reply readies letter 2; the bot's answer carries the button.
    const decided = async () => {
      await hook(reply(2, "Show the address in the footer"));
      const [said] = calls("sendMessage");
      t.sent.length = 0;
      return { ...letterMsg(2), message_id: 700, text: said.text as string, reply_markup: said.reply_markup };
    };

    it("is offered under the answer to a decision, after Open in Postbox and before Undo; a plain reply leaves the facts unconfirmed", async () => {
      await hook(reply(2, "Show the address in the footer"));
      const rows = calls("sendMessage")[0].reply_markup.inline_keyboard;
      expect(rows.slice(-2)).toEqual([[FACTS_ON], [{ text: "Undo", callback_data: "u:2:new" }, { text: "Next unread", callback_data: "n" }]]);
      expect(await status(2)).toMatchObject({ status: "ready" });
      expect(await facts(2)).toBe(false);
    });

    it("confirms the facts of a Ready letter, keeps the status and the words, and a second tap takes it back", async () => {
      const msg = await decided();
      await hook(press("f:2:1:new", CHAT, msg));
      expect(await facts(2)).toBe(true);
      expect(await status(2)).toEqual({ status: "ready", note: "Show the address in the footer" });
      expect(calls("answerCallbackQuery")[0].text).toBe("✓ #2: the facts in the letter are right");
      const edit = calls("editMessageText")[0];
      expect(edit).toMatchObject({ chat_id: CHAT, message_id: 700, text: `${msg.text}\n\n✓ #2: the facts in the letter are right` });
      expect(edit.reply_markup.inline_keyboard.slice(-2)).toEqual([[{ text: "Undo: facts are right", callback_data: "f:2:0:new" }], [{ text: "Undo", callback_data: "u:2:new" }, { text: "Next unread", callback_data: "n" }]]);
      await hook(press("f:2:0:new", CHAT, { ...msg, text: edit.text }));
      expect(await facts(2)).toBe(false);
      expect(calls("editMessageText")[1].text).toBe(`${msg.text}\n\n↩ Undone: the facts in #2 are not confirmed again`); // the earlier outcome line is replaced
      expect(calls("editMessageText")[1].reply_markup.inline_keyboard.at(-2)).toEqual([FACTS_ON]);
      expect(await status(2)).toMatchObject({ status: "ready" });
    });

    it("does nothing for a letter that is not Ready any more, or that is gone", async () => {
      await hook(press("f:1:1:new")); // letter 1 is unread
      expect(calls("answerCallbackQuery")[0].text).toBe("#1 is not Ready any more, so nothing changed.");
      await hook(press("f:99:1:new"));
      expect(calls("answerCallbackQuery")[1].text).toBe("#99 is not Ready any more, so nothing changed.");
      await t.db.query("update feedback set status = 'doing' where id = 3");
      await hook(press("f:3:1:new")); // the agent took it
      expect(calls("answerCallbackQuery")[2].text).toBe("#3 is not Ready any more, so nothing changed.");
      expect([await facts(1), await facts(3)]).toEqual([false, false]);
      expect(calls("editMessageText")).toEqual([]);
      await hook(press("f:2:1:bogus"));
      expect(calls("answerCallbackQuery")[3].text).toBe("That button is from an older version.");
    });

    it("is dropped by a new decision, by Won't fix and by Undo back to unread", async () => {
      const msg = await decided();
      await hook(press("f:2:1:new", CHAT, msg));
      await hook(reply(2, "Show the address and the phone number"));
      expect(await facts(2)).toBe(false); // new words, new decision
      await hook(press("f:2:1:new", CHAT, msg));
      await hook(press("u:2:new", CHAT, msg));
      expect(await status(2)).toMatchObject({ status: "new" });
      expect(await facts(2)).toBe(false);
      await hook(reply(2, "Again"));
      await hook(press("f:2:1:new", CHAT, msg));
      await hook(press("w:2"));
      expect(await facts(2)).toBe(false);
    });

    it("only the owner presses it", async () => {
      await hook(reply(2, "Show the address in the footer"));
      await hook(asMember(press("f:2:1:new")));
      await hook(press("f:2:1:new", 7));
      expect(await facts(2)).toBe(false);
      expect(calls("answerCallbackQuery")).toEqual([]);
    });

    it("the help text explains it", async () => {
      await hook({ update_id: 5, message: { message_id: 3, chat: { id: CHAT }, from: { id: CHAT }, text: "/start" } });
      expect(calls("sendMessage")[0].text).toContain("Ready - facts are right");
    });
  });

  it("Won't fix closes the letter and edits its message to show it, with Undo; Undo restores Unread", async () => {
    await hook(press("w:1"));
    expect(await status(1)).toMatchObject({ status: "wont_fix" });
    expect(calls("answerCallbackQuery")[0].text).toBe("✓ #1: Won't fix");
    const edit = calls("editMessageText")[0];
    expect(edit).toMatchObject({ chat_id: CHAT, message_id: 500, text: `${letterMsg(1).text}\n\n✓ #1: Won't fix` });
    expect(edit.reply_markup.inline_keyboard.at(-1)[0]).toEqual({ text: "Undo", callback_data: "u:1:new" });
    await hook(press("u:1:new", CHAT, { ...letterMsg(1), text: edit.text }));
    expect(await status(1)).toMatchObject({ status: "new" });
    expect(calls("editMessageText")[1].text).toBe(`${letterMsg(1).text}\n\n↩ Undone: #1 is Unread again`); // the earlier outcome line is replaced
    expect(calls("editMessageText")[1].reply_markup.inline_keyboard.at(-1)[0]).toEqual({ text: "Won't fix", callback_data: "w:1" });
  });

  it("Next unread and /next show the oldest unread letter with the count left; then all caught up", async () => {
    await hook(press("n"));
    const first = calls("sendMessage")[0];
    expect(first.text.split("\n").slice(0, 2)).toEqual(["📬 Demo: letter #1", "Idea · web"]);
    expect(first.text).toContain("2 more unread after this one");
    expect(first.reply_markup.inline_keyboard.at(-1)[0]).toEqual({ text: "Won't fix", callback_data: "w:1" });
    await t.db.query("update feedback set status = 'ready' where id in (1, 2)");
    await hook({ update_id: 3, message: { message_id: 1, chat: { id: CHAT }, from: { id: CHAT }, text: "/next" } });
    expect(calls("sendMessage")[1].text).toContain("This is the last unread letter.");
    await t.db.query("update feedback set status = 'done'");
    await hook({ update_id: 4, message: { message_id: 2, chat: { id: CHAT }, from: { id: CHAT }, text: "next" } });
    expect(calls("sendMessage")[2].text).toBe("All caught up: no unread letters.");
  });

  it("ignores every other chat, explains itself otherwise, and refuses stale or duplicate-restoring buttons", async () => {
    await hook(reply(1, "take over", 7));
    await hook(press("w:1", 7));
    expect(t.sent).toEqual([]);
    expect(await status(1)).toEqual({ status: "new", note: null });
    await hook({ update_id: 5, message: { message_id: 3, chat: { id: CHAT }, from: { id: CHAT }, text: "/start" } });
    expect(calls("sendMessage")[0].text).toMatch(/^I tell you about new letters/);
    await hook({ update_id: 6, message: { message_id: 4, chat: { id: CHAT }, from: { id: CHAT }, text: "hello", reply_to_message: { message_id: 9, from: { is_bot: true }, text: "I tell you about new letters" } } });
    expect(calls("sendMessage")[1].text).toMatch(/^Reply to a letter's message \(it starts with 📬\)/);
    await hook(press("delete:1"));
    expect(calls("answerCallbackQuery")[0].text).toBe("That button is from an older version.");
    await hook(press("u:1:duplicate"));
    expect(calls("answerCallbackQuery")[1].text).toBe("Open it in Postbox to mark it a duplicate again.");
    expect(await status(1)).toEqual({ status: "new", note: null });
    expect((await hook({ nonsense: true })).status).toBe(200);
  });
});

describe("only the owner decides", () => {
  // In a group the chat id is shared, so the sender decides: a member must not be able to write the owner's decision.
  const GROUP = -1001234567890;
  it("ignores a reply and a button press from another person in the owner's chat", async () => {
    await hook(asMember(reply(1, "take over")));
    await hook(asMember(press("w:1")));
    await hook(asMember({ update_id: 3, message: { message_id: 1, chat: { id: CHAT }, text: "/next" } }));
    expect(t.sent).toEqual([]);
    expect(await status(1)).toEqual({ status: "new", note: null });
  });

  it("ignores a message without a sender", async () => {
    await hook({ update_id: 3, message: { message_id: 1, chat: { id: CHAT }, text: "/next" } });
    expect(t.sent).toEqual([]);
  });

  it("a group chat id never decides: not for a member, and not for the owner either", async () => {
    t.env.TELEGRAM_CHAT_ID = String(GROUP);
    const inGroup = (update: any) => {
      (update.message ?? update.callback_query.message).chat = { id: GROUP, type: "supergroup" };
      return update;
    };
    await hook(inGroup(reply(1, "member decision")));
    await hook(inGroup(asMember(reply(1, "member decision"))));
    await hook(inGroup(asMember(press("w:1"))));
    await hook(inGroup(press("w:1")));
    expect(t.sent).toEqual([]);
    expect(await status(1)).toEqual({ status: "new", note: null });
  });

  it("connect refuses a chat id that is not a private chat", async () => {
    for (const id of [String(GROUP), "-42", "@channel", "4 2"]) {
      t.env.TELEGRAM_CHAT_ID = id;
      const r = await t.admin("/api/telegram/connect", { method: "POST" });
      expect(r.status, id).toBe(400);
      expect(((await r.json()) as { error: string }).error).toContain("private chat");
    }
    expect(calls("setWebhook")).toEqual([]);
  });
});

describe("marks in the letter message", () => {
  it("adds the count to the where line from 1 up: 1 mark, 3 marks, nothing for none", () => {
    const l = { id: 5, project_name: "Shop", kind: "bug", text: "x", screen: "/cart", platform: "web", marks: 0 };
    const where = (marks: number) => letterText({ ...l, marks }, "", "https://pb.test", true).split("\n")[1];
    expect([where(0), where(1), where(3)]).toEqual(["Bug · /cart · web", "Bug · /cart · web · 1 mark", "Bug · /cart · web · 3 marks"]);
    expect(letterText({ ...l, kind: "idea", screen: null, platform: null, marks: 2 }, "", "https://pb.test", false).split("\n")[1]).toBe("Idea · 2 marks");
  });

  it("a new letter says how many parts the tester marked", async () => {
    await t.db.query("update projects set notified_at = null");
    await t.submit({ text: "pay button", kind: "bug", platform: "web", marks: [{ type: "element", selector: "#pay" }, { type: "area", selector: "main" }, { selector: " " }] });
    await t.settle();
    expect(t.sent[0].body.text.split("\n").slice(0, 2)).toEqual(["📬 Demo: new letter #4", "Bug · web · 2 marks"]); // the blank selector is no mark
  });

  it("/next counts the marks of the letter it shows, the single element of an older widget as one", async () => {
    await t.db.query(`update feedback set marks = '[{"type":"element","selector":"#a"},{"type":"area","selector":"main"},{"type":"element","selector":"#b"}]' where id = 1`);
    await t.db.query(`update feedback set element = '{"selector": "#x"}' where id = 2`);
    const next = async () => { await hook(press("n")); return calls("sendMessage").at(-1).text.split("\n")[1]; };
    expect(await next()).toBe("Idea · web · 3 marks");
    await t.db.query("update feedback set status = 'ready' where id = 1");
    expect(await next()).toBe("Idea · web · 1 mark");
    await t.db.query("update feedback set status = 'ready' where id = 2");
    expect(await next()).toBe("Idea · web");
  });
});

describe("connect", () => {
  it("points the webhook at this Postbox with the secret and sets the commands; admin only; needs the bot secrets", async () => {
    expect((await t.call("/api/telegram/connect", { method: "POST" })).status).toBe(401);
    const r = await t.admin("/api/telegram/connect", { method: "POST" });
    expect(await r.json()).toEqual({ url: "https://hub.test/api/telegram" });
    expect(calls("setWebhook")[0]).toEqual({ url: "https://hub.test/api/telegram", secret_token: secret, allowed_updates: ["message", "callback_query"] });
    expect(calls("setMyCommands")[0].commands.map((c: { command: string }) => c.command)).toEqual(["next", "help"]);
    delete t.env.TELEGRAM_BOT_TOKEN;
    expect((await t.admin("/api/telegram/connect", { method: "POST" })).status).toBe(400);
  });
});
