import { beforeEach, describe, expect, it } from "vitest";
import { route, type Env } from "../lib/api.ts";
import { decryptSecret } from "../lib/crypto-settings.ts";
import { DEFAULT_SETTINGS, secretPath } from "../lib/settings.ts";
import { PG, TOKEN, setup } from "./helpers.ts";

const KEY = Buffer.alloc(32, 9).toString("base64");
const AGENT = "test-agent-token";
let t: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { t = await setup(); });

const auth = (token = TOKEN) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
const withKey = (): Env => ({ ...t.env, SETTINGS_KEY: KEY });
const get = (slug = "demo") => t.admin(`/api/projects/${slug}/settings`);
const put = (body: unknown, slug = "demo", env: Env = withKey()) =>
  t.call(`/api/projects/${slug}/settings`, { method: "PUT", headers: auth(), body: typeof body === "string" ? body : JSON.stringify(body) }, env);
const stored = async () => {
  const raw = (await t.db.query("select settings from projects where slug = 'demo'")).rows[0].settings;
  return typeof raw === "string" ? JSON.parse(raw) : raw; // D1 gives the text, Postgres the parsed jsonb
};
const column = async () => {
  const raw = (await t.db.query("select allowed_origins from projects where slug = 'demo'")).rows[0].allowed_origins;
  return typeof raw === "string" ? JSON.parse(raw) : raw;
};
const config = (headers: Record<string, string> = {}, env: Env = t.env) => t.call("/api/config", { headers: { "x-project-key": t.key, ...headers } }, env);
const telegram = { id: "tg", type: "telegram", botToken: "test-bot-token", chatId: "-1001234" };

describe("GET and PUT /api/projects/:slug/settings", () => {
  it("shows the default document for a new mailbox, and never caches it", async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual(DEFAULT_SETTINGS);
  });

  it("needs the admin token: 401 without one, 403 for the agent token, on both methods", async () => {
    const agent = { ...t.env, AGENT_TOKEN: AGENT };
    const before = await stored();
    for (const method of ["GET", "PUT"]) {
      const init = { method, ...(method === "PUT" && { body: "{}" }) };
      expect((await t.call("/api/projects/demo/settings", init)).status, method).toBe(401);
      const r = await t.call("/api/projects/demo/settings", { ...init, headers: auth(AGENT) }, agent);
      expect([r.status, await r.json()], method).toEqual([403, { error: "forbidden for the agent token" }]);
    }
    expect(await stored()).toEqual(before);
    expect((await t.admin("/api/projects/demo/settings", { method: "DELETE" })).status).toBe(404);
  });

  it("answers 404 for a mailbox that does not exist", async () => {
    for (const r of [await get("nope"), await put({}, "nope")]) expect([r.status, await r.json()]).toEqual([404, { error: "unknown project" }]);
  });

  it("stores the document, answers with it as GET shows it, and fills the defaults", async () => {
    const doc = { form: { fields: [{ key: "email", mode: "required", source: "ask" }, { key: "ticket", label: "Ticket" }] }, privacy: { notice: "We keep your screenshot 30 days.", imageRetentionDays: 30 }, widget: { launcher: { position: "top-right" } } };
    const r = await put(doc);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const shown = (await r.json()) as any;
    expect(shown.privacy).toEqual({ ...DEFAULT_SETTINGS.privacy, notice: "We keep your screenshot 30 days.", imageRetentionDays: 30 });
    expect(shown.form.fields.map((f: any) => f.key).slice(0, 2)).toEqual(["email", "ticket"]);
    expect(shown.form.fields).toHaveLength(10);
    expect(shown.widget.launcher.position).toBe("top-right");
    expect(await (await get()).json()).toEqual(shown);
    expect((await stored()).privacy.imageRetentionDays).toBe(30);
  });

  it("replaces the whole document: a field left out goes back to its default", async () => {
    await put({ form: { fields: [{ key: "email", mode: "optional" }] }, privacy: { notice: "x" }, access: { allowAnonymous: false } });
    expect(await (await put({})).json()).toEqual(DEFAULT_SETTINGS);
    expect(await (await get()).json()).toEqual(DEFAULT_SETTINGS);
  });

  it("refuses a bad document with the path and the reason, and stores nothing", async () => {
    await put({ privacy: { notice: "kept" } });
    const r = await put({ privacy: { imageRetentionDays: 400 }, notify: { quietMinutes: 5 } });
    expect([r.status, await r.json()]).toEqual([400, { error: "privacy.imageRetentionDays: must be a whole number from 1 to 365" }]);
    expect(((await (await get()).json()) as any).privacy.notice).toBe("kept");
    expect(((await (await put({ nope: 1 })).json()) as any).error).toBe("nope: is not a known setting");
  });

  it("refuses bodies that are not JSON or are too big", async () => {
    expect(await (await put("{oops")).json()).toEqual({ error: "invalid json" });
    expect(await (await put("[1]")).json()).toEqual({ error: "settings: must be an object" });
    const big = JSON.stringify({ widget: { strings: { a: "x".repeat(600_000) } } });
    expect((await put(big)).status).toBe(413);
    const r = await t.call("/api/projects/demo/settings", { method: "PUT", headers: { ...auth(), "content-length": "9999999" }, body: "{}" }, withKey());
    expect([r.status, await r.json()]).toEqual([413, { error: "body too large" }]);
  });
});

describe("secrets in the settings", () => {
  const channels = (...c: object[]) => ({ notify: { channels: c } });
  const rawChannel = async (i = 0) => (await stored()).notify.channels[i];

  it("encrypts on write, and GET shows only set or not set", async () => {
    const r = await put(channels(telegram, { id: "hook", type: "webhook", url: "https://example.com/in", secret: "whsec-123" }));
    expect(r.status).toBe(200);
    const shown = (await r.json()) as any;
    expect(shown.notify.channels).toEqual([
      { id: "tg", type: "telegram", enabled: true, botToken: { set: true }, chatId: { set: true } },
      { id: "hook", type: "webhook", enabled: true, url: "https://example.com/in", secret: { set: true } },
    ]);
    expect(await (await get()).json()).toEqual(shown);
    const dump = JSON.stringify(await stored());
    for (const plain of ["test-bot-token", "-1001234", "whsec-123"]) expect(dump).not.toContain(plain);
    expect(await decryptSecret(KEY, (await rawChannel()).botToken, secretPath("tg", "botToken"))).toBe(telegram.botToken);
    expect(await decryptSecret(KEY, (await rawChannel(1)).secret, secretPath("hook", "secret"))).toBe("whsec-123");
  });

  it("keeps a secret with { set: true }, even without SETTINGS_KEY, and does not seal it again", async () => {
    await put(channels(telegram));
    const before = await rawChannel();
    const keep = channels({ id: "tg", type: "telegram", botToken: { set: true }, chatId: { set: true }, enabled: false });
    for (const env of [withKey(), t.env]) {
      expect((await put(keep, "demo", env)).status).toBe(200);
      expect(await rawChannel()).toEqual({ ...before, enabled: false });
    }
  });

  it("clears a secret with null", async () => {
    await put(channels(telegram));
    const r = await put(channels({ id: "tg", type: "telegram", botToken: { set: true }, chatId: null, enabled: false }));
    expect(((await r.json()) as any).notify.channels[0]).toMatchObject({ botToken: { set: true }, chatId: { set: false } });
    expect((await rawChannel()).chatId).toBeNull();
  });

  it("replaces a secret with a new value", async () => {
    await put(channels(telegram));
    await put(channels({ ...telegram, botToken: "999:NEW", chatId: { set: true } }));
    expect(await decryptSecret(KEY, (await rawChannel()).botToken, secretPath("tg", "botToken"))).toBe("999:NEW");
  });

  it("answers 400 SETTINGS_KEY is not set for a new secret without a valid key, and stores nothing", async () => {
    await put({ privacy: { notice: "kept" } });
    for (const key of [undefined, "", "too-short", Buffer.alloc(16).toString("base64")]) {
      const r = await put(channels(telegram), "demo", { ...t.env, SETTINGS_KEY: key });
      expect([r.status, await r.json()], String(key)).toEqual([400, { error: "SETTINGS_KEY is not set" }]);
    }
    expect((await stored()).notify.channels).toEqual([]);
    expect((await stored()).privacy.notice).toBe("kept");
  });

  it("refuses to keep a secret that is not stored", async () => {
    const r = await put(channels({ id: "tg", type: "telegram", botToken: { set: true }, chatId: "1" }));
    expect([r.status, await r.json()]).toEqual([400, { error: "notify.channels[0].botToken: has no stored value to keep" }]);
  });

  it("never sends a secret in an error answer", async () => {
    const r = await put(channels({ id: "s", type: "slack", webhookUrl: "http://hooks.example.com/SECRET-PATH" }));
    expect(r.status).toBe(400);
    expect(JSON.stringify(await r.json())).not.toContain("SECRET-PATH");
  });

  it("keeps secrets of one mailbox out of another's document", async () => {
    await t.admin("/api/projects", { method: "POST", body: JSON.stringify({ slug: "other", name: "Other" }) });
    await put(channels(telegram));
    const r = await put(channels({ id: "tg", type: "telegram", botToken: { set: true }, chatId: { set: true } }), "other");
    expect([r.status, ((await r.json()) as any).error]).toEqual([400, "notify.channels[0].botToken: has no stored value to keep"]);
  });
});

describe("allowed origins live in the settings and in the column", () => {
  it("a PUT writes both, GET /api/projects and the origin check follow it", async () => {
    await put({ access: { allowedOrigins: ["https://Shop.example.com/", "http://localhost:*"] } });
    expect(await column()).toEqual(["https://shop.example.com", "http://localhost:*"]);
    expect(((await (await t.admin("/api/projects")).json()) as any[])[0].allowed_origins).toEqual(["https://shop.example.com", "http://localhost:*"]);
    expect((await t.submit({ text: "elsewhere" }, { origin: "https://evil.test" })).status).toBe(403);
    expect((await t.submit({ text: "shop" }, { origin: "https://shop.example.com" })).status).toBe(201);
    await put({});
    expect(await column()).toEqual([]);
    expect((await t.submit({ text: "open again" }, { origin: "https://evil.test" })).status).toBe(201);
  });

  it("PATCH /api/projects/:slug writes both, and keeps the rest of the settings", async () => {
    await put({ privacy: { notice: "kept" } });
    const r = await t.admin("/api/projects/demo", { method: "PATCH", body: JSON.stringify({ allowed_origins: ["https://a.example.com"] }) });
    expect(((await r.json()) as any).allowed_origins).toEqual(["https://a.example.com"]);
    const shown = (await (await get()).json()) as any;
    expect(shown.access.allowedOrigins).toEqual(["https://a.example.com"]);
    expect(shown.privacy.notice).toBe("kept");
    expect((await t.submit({ text: "x" }, { origin: "https://b.example.com" })).status).toBe(403);
    await t.admin("/api/projects/demo", { method: "PATCH", body: JSON.stringify({ allowed_origins: [] }) });
    expect(((await (await get()).json()) as any).access.allowedOrigins).toEqual([]);
  });

  it("PATCH on a mailbox that never had settings gives a document with the defaults and the origins", async () => {
    await t.admin("/api/projects", { method: "POST", body: JSON.stringify({ slug: "fresh", name: "Fresh" }) });
    await t.admin("/api/projects/fresh", { method: "PATCH", body: JSON.stringify({ allowed_origins: ["https://f.example.com"] }) });
    expect(await (await get("fresh")).json()).toEqual({ ...DEFAULT_SETTINGS, access: { ...DEFAULT_SETTINGS.access, allowedOrigins: ["https://f.example.com"] } });
  });

  it("a broken document in the database does not break submit, and the mailbox stays closed to other websites", async () => {
    await t.admin("/api/projects/demo", { method: "PATCH", body: JSON.stringify({ allowed_origins: ["https://a.example.com"] }) });
    const broken = JSON.stringify({ privacy: { imageRetentionDays: -1 }, access: { allowedOrigins: "oops" }, notify: 5 });
    await t.db.query(`update projects set settings = '${broken}'${PG ? "::jsonb" : ""} where slug = 'demo'`);
    expect((await t.submit({ text: "from a" }, { origin: "https://a.example.com" })).status).toBe(201);
    expect((await t.submit({ text: "from b" }, { origin: "https://b.example.com" })).status).toBe(403);
    expect(((await (await get()).json()) as any).privacy.imageRetentionDays).toBe(90);
  });
});

describe("GET /api/config", () => {
  it("answers with what the widget needs, and nothing of notify, origins or rate limits", async () => {
    await put({
      form: { fields: [{ key: "email", mode: "required", source: "ask" }] },
      access: { allowedOrigins: ["https://a.example.com"], allowAnonymous: false, rateLimits: { perDeviceHour: 3 } },
      privacy: { maskSelectors: [".price"], notice: "Hi", imageRetentionDays: 10 },
      diagnostics: { console: { enabled: false, max: 5 } },
      notify: { channels: [telegram] },
      widget: { launcher: { label: "Help" }, strings: { send: "Gửi" } },
    });
    const r = await config({ origin: "https://a.example.com" });
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await r.json()) as any;
    expect(Object.keys(body)).toEqual(["form", "privacy", "diagnostics", "widget", "access"]);
    expect(body.form.fields[0]).toMatchObject({ key: "email", mode: "required", source: "ask" });
    expect(body.privacy).toEqual({ maskSelectors: [".price"], notice: "Hi", imageRetentionDays: 10 }); // not closedLetterRetentionDays
    expect(body.diagnostics.console).toEqual({ enabled: false, max: 5 });
    expect(body.widget).toMatchObject({ launcher: { label: "Help" }, strings: { send: "Gửi" } });
    expect(body.access).toEqual({ allowAnonymous: false });
    const text = JSON.stringify(body);
    for (const hidden of ["notify", "channels", "botToken", "SECRET", "a.example.com", "rateLimits", "closedLetterRetentionDays", "enc"]) expect(text, hidden).not.toContain(hidden);
  });

  it("answers the defaults for a mailbox with no settings", async () => {
    const body = (await (await config()).json()) as any;
    expect(body.form).toEqual(DEFAULT_SETTINGS.form);
    expect(body.access).toEqual({ allowAnonymous: true });
  });

  it("needs a project key, checks the origin like submit, and carries CORS on every answer", async () => {
    const noKey = await t.call("/api/config");
    expect([noKey.status, await noKey.json(), noKey.headers.get("access-control-allow-origin")]).toEqual([401, { error: "missing project key" }, "*"]);
    const wrong = await config({ "x-project-key": "pbk_wrong" });
    expect([wrong.status, await wrong.json()]).toEqual([401, { error: "invalid project key" }]);
    expect(wrong.headers.get("access-control-allow-origin")).toBe("*");
    await put({ access: { allowedOrigins: ["https://a.example.com"] } });
    const refused = await config({ origin: "https://evil.test" });
    expect([refused.status, await refused.json(), refused.headers.get("access-control-allow-origin")]).toEqual([403, { error: "origin not allowed" }, "*"]);
    expect((await config({ origin: "https://a.example.com" })).status).toBe(200);
    expect((await config()).status).toBe(200); // an app sends no Origin
  });

  it("does not count for the rate limit", async () => {
    for (let i = 0; i < 3; i++) await config();
    expect((await t.db.query("select cast(count(*) as int) as n from submit_log")).rows[0]).toEqual({ n: 0 });
  });

  it("answers the preflight with GET allowed, and refuses other methods", async () => {
    const pre = await t.call("/api/config", { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    expect(pre.headers.get("access-control-allow-headers")).toContain("x-project-key");
    const post = await t.call("/api/config", { method: "POST", headers: { "x-project-key": t.key } });
    expect([post.status, post.headers.get("access-control-allow-origin")]).toEqual([405, "*"]);
  });

  it("without a database: the preflight works and the errors carry CORS", async () => {
    const req = (init: RequestInit) => new Request("https://hub.test/api/config", init);
    const pre = await route(req({ method: "OPTIONS" }), { ADMIN_TOKEN: TOKEN });
    expect(pre.status).toBe(204);
    const r = await route(req({ headers: { "x-project-key": "pbk_x" } }), { ADMIN_TOKEN: TOKEN });
    expect([r.status, await r.json(), r.headers.get("access-control-allow-origin")]).toEqual([500, { error: "misconfigured" }, "*"]);
  });
});

describe("rate limits from the settings", () => {
  const letter = JSON.stringify({ text: "a letter" });
  const submitWith = (env: Env) => t.call("/api/submit", { method: "POST", headers: { "x-project-key": t.key, "cf-connecting-ip": "1.1.1.1", "content-length": String(letter.length) }, body: letter }, env);

  it("a lower limit of the mailbox applies, per mailbox and per device", async () => {
    await put({ access: { rateLimits: { perMailboxHour: 2 } } });
    expect([201, 201, 429]).toEqual([(await t.submit({ text: "1" })).status, (await t.submit({ text: "2" })).status, (await t.submit({ text: "3" })).status]);
    await t.db.query("delete from submit_log");
    await put({ access: { rateLimits: { perDeviceHour: 1 } } });
    expect([(await t.submit({ text: "1" }, { "x-device-id": "phone-a" })).status, (await t.submit({ text: "2" }, { "x-device-id": "phone-a" })).status, (await t.submit({ text: "3" }, { "x-device-id": "phone-b" })).status]).toEqual([201, 429, 201]);
  });

  it("per ip", async () => {
    await put({ access: { rateLimits: { perIpHour: 1 } } });
    expect([(await t.submit({ text: "1" }, { "x-device-id": "a" })).status, (await t.submit({ text: "2" }, { "x-device-id": "b" })).status]).toEqual([201, 429]);
  });

  it("the instance limit wins when it is lower, also for a document saved before it went down", async () => {
    await put({ access: { rateLimits: { perMailboxHour: 50 } } });
    expect((await submitWith({ ...t.env, RATE_PER_PROJECT_HOUR: "1" })).status).toBe(201);
    expect((await submitWith({ ...t.env, RATE_PER_PROJECT_HOUR: "1" })).status).toBe(429);
    expect((await submitWith(t.env)).status).toBe(201); // the instance limit of 200 and the mailbox value of 50 let it through
    expect(((await (await get()).json()) as any).access.rateLimits.perMailboxHour).toBe(50); // stored as given
  });

  it("a mailbox with no rate limits uses the instance limits", async () => {
    await put({});
    expect((await submitWith({ ...t.env, RATE_PER_PROJECT_HOUR: "1" })).status).toBe(201);
    expect((await submitWith({ ...t.env, RATE_PER_PROJECT_HOUR: "1" })).status).toBe(429);
  });
});
