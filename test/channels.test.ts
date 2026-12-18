import { createHmac, timingSafeEqual } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signBody } from "../lib/channels.ts";
import { setup } from "./helpers.ts";

const KEY = Buffer.alloc(32, 7).toString("base64");
const SLACK_URL = "https://hooks.example.com/services/T0/B0/test-slack-path";
const HOOK_URL = "https://example.com/postbox-in";
const slack = { id: "ops", type: "slack", webhookUrl: SLACK_URL };
const hook = { id: "crm", type: "webhook", url: HOOK_URL, secret: "test-webhook-secret" };
const bot = { id: "tg", type: "telegram", botToken: "test-mailbox-bot", chatId: "777" };

let t: Awaited<ReturnType<typeof setup>>;
let log: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  t = await setup();
  t.env.SETTINGS_KEY = KEY;
  log = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const configure = async (notify: object, slug = "demo") => {
  const r = await t.admin(`/api/projects/${slug}/settings`, { method: "PUT", body: JSON.stringify({ notify }) });
  expect(r.status, JSON.stringify(await r.clone().json())).toBe(200);
};
const letter = async (text = "Nút Lưu không chạy", extra: object = {}) => {
  expect((await t.submit({ kind: "bug", text, screen: "/bao-cao", platform: "web", ...extra })).status).toBe(201);
  await t.settle();
};
const logged = () => JSON.stringify(log.mock.calls);

/** The receiver check of docs/notifications.md. */
function verify(header: string, rawBody: string, secret: string, nowSec: number): boolean {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(nowSec - Number(parts.t)) > 300) return false;
  const want = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest();
  const got = Buffer.from(parts.v1 ?? "", "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

describe("slack channel", () => {
  it("posts a Block Kit message with the mailbox, the kind, the first line of the note, the unread line and a button", async () => {
    await configure({ channels: [slack] });
    await letter("a < b & c > d\nsecond line is not sent");
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].url).toBe(SLACK_URL);
    expect(t.sent[0].body.text).toBe("Demo: new letter #1: a &lt; b &amp; c &gt; d");
    expect(t.sent[0].body.blocks).toEqual([
      { type: "header", text: { type: "plain_text", text: "Demo: new letter #1" } },
      { type: "section", text: { type: "mrkdwn", text: "Bug · /bao-cao · web\na &lt; b &amp; c &gt; d" } },
      { type: "context", elements: [{ type: "mrkdwn", text: "1 unread letter in this mailbox" }] },
      { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Open in Postbox" }, url: "https://hub.test/#/?id=1" }] },
    ]);
  });

  it("cuts the first line to 300 characters, and a link in the note cannot become a Slack link", async () => {
    await configure({ channels: [slack] });
    await letter(`<https://example.com/x|click> ${"é".repeat(400)}`);
    const note = t.sent[0].body.blocks[1].text.text.split("\n")[1] as string;
    expect(Array.from(note.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"))).toHaveLength(300);
    expect(note.startsWith("&lt;https://example.com/x|click&gt; ééé")).toBe(true);
    expect(note.endsWith("…")).toBe(true);
    expect(note).not.toContain("<");
  });

  it("sends no redirect-following request and gives every send a 10 second timeout", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await configure({ channels: [slack, hook, bot] });
    await letter();
    expect(t.sent).toHaveLength(3);
    for (const s of t.sent) expect(s.init.redirect).toBe("manual");
    expect(timeout).toHaveBeenCalledTimes(3);
    expect(timeout).toHaveBeenCalledWith(10_000);
  });
});

describe("webhook channel", () => {
  it("posts the letter.created event, signed so that a receiver can check it", async () => {
    await configure({ channels: [hook] });
    await letter("Nút Lưu không chạy", { marks: [{ selector: "#save" }] });
    const [s] = t.sent;
    expect(s.url).toBe(HOOK_URL);
    expect(s.body).toEqual({
      type: "letter.created",
      id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      mailbox: { slug: "demo", name: "Demo" },
      letter: { id: 1, kind: "bug", text: "Nút Lưu không chạy", screen: "/bao-cao", platform: "web", marks: 1, url: "https://hub.test/#/?id=1" },
      unread: 1,
    });
    const headers = s.init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["user-agent"]).toBe("Postbox-Webhook/1");
    const sig = headers["postbox-signature"];
    expect(sig).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    // an independent HMAC over the exact bytes that were sent
    const [, t0, v1] = /^t=(\d+),v1=(.*)$/.exec(sig)!;
    expect(v1).toBe(createHmac("sha256", "test-webhook-secret").update(`${t0}.${s.init.body}`).digest("hex"));
    expect(Math.abs(Date.now() / 1000 - Number(t0))).toBeLessThan(60);
  });

  it("the receiver check accepts it and refuses a changed body, an old time and a wrong secret", async () => {
    await configure({ channels: [hook] });
    await letter();
    const sig = (t.sent[0].init.headers as Record<string, string>)["postbox-signature"];
    const raw = String(t.sent[0].init.body);
    const now = Math.floor(Date.now() / 1000);
    expect(verify(sig, raw, "test-webhook-secret", now)).toBe(true);
    expect(verify(sig, raw.replace("Nút", "Nuts"), "test-webhook-secret", now)).toBe(false);
    expect(verify(sig, raw, "another-secret", now)).toBe(false);
    expect(verify(sig, raw, "test-webhook-secret", now + 301)).toBe(false);
    expect(await signBody("test-webhook-secret", 1_700_000_000, "{}")).toBe(`t=1700000000,v1=${createHmac("sha256", "test-webhook-secret").update("1700000000.{}").digest("hex")}`);
  });

  it("sends no signature when the channel has no secret", async () => {
    await configure({ channels: [{ id: "crm", type: "webhook", url: HOOK_URL }] });
    await letter();
    expect(t.sent).toHaveLength(1);
    expect(Object.keys(t.sent[0].init.headers as object)).not.toContain("postbox-signature");
  });
});

describe("telegram channel of a mailbox", () => {
  it("uses the bot of the mailbox, and offers no reply or decision buttons that nothing would answer", async () => {
    Object.assign(t.env, { TELEGRAM_BOT_TOKEN: "test-instance-bot", TELEGRAM_CHAT_ID: "42" });
    await configure({ channels: [bot] });
    await letter();
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].url).toBe("https://api.telegram.org/bottest-mailbox-bot/sendMessage");
    expect(t.sent[0].body.chat_id).toBe("777");
    expect(t.sent[0].body.text).toContain("📬 Demo: new letter #1\nBug · /bao-cao · web");
    expect(t.sent[0].body.text).not.toContain("Reply to this message");
    expect(t.sent[0].body.reply_markup).toEqual({ inline_keyboard: [[{ text: "Open in Postbox", url: "https://hub.test/#/?id=1" }]] });
  });

  it("keeps the reply hint and the buttons when the channel is the instance bot, the one that Postbox listens to", async () => {
    Object.assign(t.env, { TELEGRAM_BOT_TOKEN: "test-mailbox-bot", TELEGRAM_CHAT_ID: "777" });
    await configure({ channels: [bot] });
    await letter();
    expect(t.sent[0].body.text).toContain("Reply to this message");
    expect(JSON.stringify(t.sent[0].body.reply_markup)).toContain("callback_data");
  });
});

describe("which channels send", () => {
  it("sends to every enabled channel, and skips a disabled one, also an incomplete one", async () => {
    await configure({ channels: [slack, { id: "old", type: "webhook", enabled: false }, { ...hook, id: "off", enabled: false }, bot] });
    await letter();
    expect(t.sent.map((s) => s.url).sort()).toEqual([SLACK_URL, "https://api.telegram.org/bottest-mailbox-bot/sendMessage"].sort());
  });

  it("uses the instance bot for a mailbox without channels, and no channel at all stays silent", async () => {
    Object.assign(t.env, { TELEGRAM_BOT_TOKEN: "test-instance-bot", TELEGRAM_CHAT_ID: "42" });
    await letter();
    expect(t.sent.map((s) => s.url)).toEqual(["https://api.telegram.org/bottest-instance-bot/sendMessage"]);
    expect(t.sent[0].body.text).toContain("Reply to this message");
  });

  it("does not add the instance bot to the channels of a mailbox, and a mailbox with only disabled channels is silent", async () => {
    Object.assign(t.env, { TELEGRAM_BOT_TOKEN: "test-instance-bot", TELEGRAM_CHAT_ID: "42" });
    await configure({ channels: [slack] });
    await letter();
    expect(t.sent.map((s) => s.url)).toEqual([SLACK_URL]);
    t.sent.length = 0;
    await configure({ channels: [{ ...slack, enabled: false }] });
    await t.age("projects", "notified_at", 3_600_000);
    await letter("again");
    expect(t.sent).toEqual([]);
  });

  it("does not use up the quiet spell when there is nothing to send", async () => {
    await configure({ channels: [{ ...slack, enabled: false }] });
    await letter();
    expect((await t.db.query("select notified_at from projects where slug = 'demo'")).rows[0].notified_at).toBeNull();
  });
});

describe("quiet spell of a mailbox", () => {
  it("follows quietMinutes of that mailbox: 0 sends every letter, 30 waits 30 minutes", async () => {
    await configure({ quietMinutes: 0, channels: [slack] });
    await letter("one");
    await letter("two");
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1].body.blocks[2].elements[0].text).toBe("2 unread letters in this mailbox");

    t.sent.length = 0;
    await configure({ quietMinutes: 30, channels: [slack] });
    await letter("three");
    await letter("four, same burst");
    expect(t.sent).toHaveLength(1);
    await t.age("projects", "notified_at", 11 * 60_000);
    await letter("five, after 11 minutes");
    expect(t.sent).toHaveLength(1);
    await t.age("projects", "notified_at", 31 * 60_000);
    await letter("six, after 31 minutes");
    expect(t.sent).toHaveLength(2);
  });

  it("is separate for each mailbox", async () => {
    const other = (await (await t.admin("/api/projects", { method: "POST", body: JSON.stringify({ slug: "other", name: "Other" }) })).json()) as { public_key: string };
    await configure({ quietMinutes: 0, channels: [slack] });
    await configure({ channels: [{ ...slack, id: "ops2" }] }, "other");
    const sendTo = async (key: string, text: string) => {
      const raw = JSON.stringify({ kind: "bug", text });
      await t.post(raw, { "x-project-key": key, "content-type": "application/json" }, Buffer.byteLength(raw));
    };
    for (const text of ["a", "b"]) await sendTo(t.key, text);
    for (const text of ["c", "d"]) await sendTo(other.public_key, text);
    await t.settle();
    expect(t.sent.map((s) => s.body.blocks[0].text.text).sort()).toEqual(["Demo: new letter #1", "Demo: new letter #2", "Other: new letter #3"]);
  });
});

describe("a failing channel", () => {
  it("does not stop the next one, and the log has the channel id, type and status only", async () => {
    await configure({ channels: [slack, hook, bot] });
    t.net.reply = (url) => (url === SLACK_URL ? new Response("no_service", { status: 500 }) : url.startsWith("https://api.telegram.org") ? new Response("denied", { status: 401 }) : Response.json({ ok: true }));
    expect((await t.submit({ text: "still stored" })).status).toBe(201);
    await t.settle();
    expect(t.sent).toHaveLength(3);
    expect(log.mock.calls).toEqual([
      ["notify failed:", "ops slack: answered 500"],
      ["notify failed:", "tg telegram: telegram sendMessage answered 401"],
    ]);
  });

  it("logs a thrown fetch error and a timeout without the URL, the token or the body", async () => {
    await configure({ channels: [slack, hook, bot] });
    t.net.reply = (url) => { throw new TypeError(`fetch failed: ${url}`); };
    await letter("a secret letter text");
    expect(log.mock.calls).toEqual([
      ["notify failed:", "ops slack: request failed"],
      ["notify failed:", "crm webhook: request failed"],
      ["notify failed:", "tg telegram: request failed"],
    ]);

    log.mockClear();
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new DOMException("The operation timed out", "TimeoutError")));
    t.net.reply = (_url, init) => { if (init.signal?.aborted) throw init.signal.reason; return Response.json({ ok: true }); };
    await t.age("projects", "notified_at", 3_600_000);
    await letter("later");
    expect(log.mock.calls.map((c: unknown[]) => c[1])).toEqual(["ops slack: timed out", "crm webhook: timed out", "tg telegram: timed out"]);
  });

  it("never logs a secret", async () => {
    await configure({ channels: [slack, hook, bot] });
    t.net.reply = () => new Response("test-webhook-secret test-mailbox-bot " + SLACK_URL, { status: 502, statusText: SLACK_URL });
    await letter("a secret letter text");
    expect(log).toHaveBeenCalled();
    for (const value of ["test-webhook-secret", "test-mailbox-bot", "777", "test-slack-path", "example.com", "a secret letter text", KEY]) expect(logged()).not.toContain(value);
  });

  it("logs a channel that cannot open its secret, and the others still send", async () => {
    await configure({ channels: [slack, { id: "plain", type: "webhook", url: HOOK_URL }] });
    delete t.env.SETTINGS_KEY;
    await letter();
    expect(t.sent.map((s) => s.url)).toEqual([HOOK_URL]);
    expect(log.mock.calls).toEqual([["notify failed:", "ops slack: SETTINGS_KEY is not set"]]);

    log.mockClear();
    t.env.SETTINGS_KEY = Buffer.alloc(32, 1).toString("base64");
    await t.age("projects", "notified_at", 3_600_000);
    await letter("later");
    expect(log.mock.calls).toEqual([["notify failed:", "ops slack: cannot decrypt the secret"]]);
  });
});
