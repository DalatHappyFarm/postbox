import { describe, expect, it } from "vitest";
import { decryptSecret, sealSettings, settingsKey } from "../lib/crypto-settings.ts";
import { DEFAULTS } from "../lib/limits.ts";
import { BUILT_IN_KEYS, DEFAULT_SETTINGS, MAX_SETTINGS_BYTES, effectiveSettings, parseStored, publicConfig, redactSettings, secretPath, validateSettings, type Settings } from "../lib/settings.ts";

const KEY = Buffer.alloc(32, 7).toString("base64");
const ok = (input: unknown, current: Settings | null = null) => {
  const r = validateSettings(input, current);
  if ("error" in r) throw new Error(r.error);
  return r.ok;
};
const err = (input: unknown, current: Settings | null = null) => {
  const r = validateSettings(input, current);
  return "error" in r ? r.error : `accepted: ${JSON.stringify(r.ok).slice(0, 80)}`;
};
const field = (extra: object) => ({ form: { fields: [{ key: "ticket", label: "Ticket", ...extra }] } });

describe("defaults", () => {
  it("an empty document is the default document", () => {
    expect(ok({})).toEqual(DEFAULT_SETTINGS);
    expect(parseStored({})).toEqual(DEFAULT_SETTINGS);
    expect(parseStored(null)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.form.fields.map((f) => f.key)).toEqual([...BUILT_IN_KEYS]);
  });

  it("keeps today's widget behaviour: no reporter field is asked, the screen and the app version go along as context", () => {
    const by = Object.fromEntries(DEFAULT_SETTINGS.form.fields.map((f) => [f.key, f]));
    for (const k of ["name", "email", "phone", "organization", "role", "userId", "environment"]) expect(by[k].mode, k).toBe("hidden");
    expect([by.screen, by.appVersion].map((f) => [f.mode, f.source])).toEqual([["optional", "auto"], ["optional", "auto"]]);
    expect(DEFAULT_SETTINGS.access).toMatchObject({ allowedOrigins: [], allowAnonymous: true });
    expect(DEFAULT_SETTINGS.privacy).toMatchObject({ imageRetentionDays: 90, closedLetterRetentionDays: 180, notice: null });
    expect(DEFAULT_SETTINGS.diagnostics).toEqual({ console: { enabled: true, max: 20 }, network: { enabled: true, max: 20 } });
    expect(DEFAULT_SETTINGS.notify).toEqual({ quietMinutes: 10, channels: [] });
  });

  it("fills a missing section, field and built-in field; a built-in field you leave out comes back after the others", () => {
    const d = ok({ privacy: { notice: "Hello" }, form: { fields: [{ key: "email", mode: "required" }, { key: "ticket", label: "Ticket" }] } });
    expect(d.privacy).toEqual({ ...DEFAULT_SETTINGS.privacy, notice: "Hello" });
    expect(d.form.fields.map((f) => f.key)).toEqual(["email", "ticket", "name", "phone", "organization", "role", "userId", "environment", "appVersion", "screen"]);
    expect(d.form.fields[0]).toEqual({ key: "email", label: null, type: "email", mode: "required", source: "auto-or-ask" });
    expect(d.form.fields[1]).toEqual({ key: "ticket", label: "Ticket", type: "text", mode: "optional", source: "ask" });
  });

  it("returns a document that passes again, unchanged", () => {
    const d = ok({ access: { allowedOrigins: ["https://A.example.com/"] }, widget: { launcher: { background: "#ABC" } } });
    expect(ok(JSON.parse(JSON.stringify(d)))).toEqual(d);
  });
});

describe("validateSettings: a good document", () => {
  const good = {
    version: 1,
    form: { fields: [
      { key: "name", label: "Your name", mode: "required", source: "ask" },
      { key: "plan", label: "Plan", type: "select", choices: ["free", "pro", "free"], mode: "optional", source: "auto-or-ask" },
      { key: "story", label: "More", type: "textarea" },
    ] },
    access: { allowedOrigins: ["https://shop.example.com", "http://localhost:*"], allowAnonymous: false, rateLimits: { perDeviceHour: 5, perIpHour: null, perMailboxHour: 50 } },
    privacy: { maskSelectors: [".price", "#card-number"], imageRetentionDays: 30, closedLetterRetentionDays: 365, notice: "We send the page and a screenshot." },
    diagnostics: { console: { enabled: true, max: 50 }, network: { enabled: false, max: 0 } },
    notify: { quietMinutes: 0, channels: [
      { id: "ops", type: "slack", webhookUrl: "https://hooks.example.com/T1/B2/x" },
      { id: "hook-2", type: "webhook", url: "https://example.com/hook", secret: "s3cret", enabled: false },
    ] },
    widget: { launcher: { position: "top-left", label: "Help", background: "#1A2B3C", text: "#fff", hidden: false }, strings: { "panel.title": "Góp ý", send: "Gửi" } },
  };

  it("keeps the values, clean and in order, and marks new secrets as pending", () => {
    const d = ok(good);
    expect(d.form.fields.slice(0, 3)).toEqual([
      { key: "name", label: "Your name", type: "text", mode: "required", source: "ask" },
      { key: "plan", label: "Plan", type: "select", choices: ["free", "pro"], mode: "optional", source: "auto-or-ask" },
      { key: "story", label: "More", type: "textarea", mode: "optional", source: "ask" },
    ]);
    expect(d.access).toEqual({ ...good.access, rateLimits: { perDeviceHour: 5, perIpHour: null, perMailboxHour: 50 } });
    expect(d.privacy).toEqual(good.privacy);
    expect(d.diagnostics).toEqual(good.diagnostics);
    expect(d.widget.launcher).toEqual({ ...good.widget.launcher, background: "#1a2b3c" });
    expect(d.widget.strings).toEqual(good.widget.strings);
    expect(d.notify.channels).toEqual([
      { id: "ops", type: "slack", enabled: true, webhookUrl: { plain: "https://hooks.example.com/T1/B2/x" } },
      { id: "hook-2", type: "webhook", enabled: false, url: "https://example.com/hook", secret: { plain: "s3cret" } },
    ]);
  });

  it("takes the largest values the limits allow, and the largest document stays under the size backstop", async () => {
    const wide = (n: number) => "\u20ac".repeat(n); // 3 bytes in UTF-8
    const d = ok({
      form: { fields: Array.from({ length: 10 }, (_, i) => ({ key: `c${i}`, label: wide(60), type: "select", choices: Array.from({ length: 20 }, (_, j) => `${j}`.padEnd(100, "\u20ac")) })) },
      access: { allowedOrigins: Array.from({ length: 20 }, (_, i) => `https://${"s".repeat(60)}${i}.example.com`), rateLimits: { perDeviceHour: 1_000_000 } },
      privacy: { maskSelectors: Array.from({ length: 20 }, (_, i) => `.${String(i).padEnd(199, "\u20ac")}`), imageRetentionDays: 365, closedLetterRetentionDays: 730, notice: wide(1000) },
      notify: { quietMinutes: 1440, channels: Array.from({ length: 5 }, (_, i) => ({ id: `c${i}`, type: "slack", webhookUrl: `https://example.com/${wide(1900)}` })) },
      widget: { launcher: { label: wide(40) }, strings: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`.padEnd(64, "k"), wide(500)])) },
    });
    expect(d.form.fields).toHaveLength(19);
    expect(d.notify.channels).toHaveLength(5);
    const stored = (await sealSettings(d, KEY))!;
    expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThan(MAX_SETTINGS_BYTES);
  });
});

describe("validateSettings: errors say where and why", () => {
  const bad: [string, unknown, string][] = [
    ["a body that is not an object", [], "settings: must be an object"],
    ["null", null, "settings: must be an object"],
    ["an unknown key", { colour: 1 }, "colour: is not a known setting"],
    ["an unknown key in a section", { privacy: { retention: 3 } }, "privacy.retention: is not a known setting"],
    ["a newer version", { version: 2 }, "version: must be 1"],
    ["a section that is not an object", { access: [] }, "access: must be an object"],

    ["a mode", { form: { fields: [{ key: "name" }, { key: "email" }, { key: "phone" }, { key: "organization", mode: "required" }, { key: "role", mode: "maybe" }] } }, "form.fields[4].mode: must be hidden, optional or required"],
    ["a source", { form: { fields: [{ key: "name", source: "guess" }] } }, "form.fields[0].source: must be auto, ask or auto-or-ask"],
    ["a field type", field({ type: "number" }), "form.fields[0].type: must be text, email, phone, textarea or select"],
    ["a field without a key", { form: { fields: [{ label: "x" }] } }, "form.fields[0].key: must be text"],
    ["a field that is not an object", { form: { fields: ["name"] } }, "form.fields[0]: must be an object"],
    ["a custom key that starts with a capital", { form: { fields: [{ key: "Ticket", label: "T" }] } }, "form.fields[0].key: must start with a lowercase letter and have at most 32 letters, digits or underscores"],
    ["a custom key with a dash", { form: { fields: [{ key: "ticket-id", label: "T" }] } }, "form.fields[0].key: must start with a lowercase letter and have at most 32 letters, digits or underscores"],
    ["a custom key of 33 characters", { form: { fields: [{ key: "a".repeat(33), label: "T" }] } }, "form.fields[0].key: must start with a lowercase letter and have at most 32 letters, digits or underscores"],
    ["a key used twice", { form: { fields: [{ key: "ticket", label: "T" }, { key: "ticket", label: "U" }] } }, "form.fields[1].key: is used twice"],
    ["a built-in key used twice", { form: { fields: [{ key: "name" }, { key: "name" }] } }, "form.fields[1].key: is used twice"],
    ["a custom field without a label", { form: { fields: [{ key: "ticket" }] } }, "form.fields[0].label: is required for a custom field"],
    ["a label that is too long", field({ label: "x".repeat(61) }), "form.fields[0].label: must have at most 60 characters"],
    ["a built-in field with another type", { form: { fields: [{ key: "email", type: "text" }] } }, "form.fields[0].type: must be email for the built-in field email"],
    ["a select without choices", field({ type: "select" }), "form.fields[0].choices: is required for a select field"],
    ["a select with an empty list", field({ type: "select", choices: [] }), "form.fields[0].choices: is required for a select field"],
    ["choices on a text field", field({ choices: ["a"] }), "form.fields[0].choices: is only for a select field"],
    ["21 choices", field({ type: "select", choices: Array.from({ length: 21 }, (_, i) => `c${i}`) }), "form.fields[0].choices: must have at most 20 items"],
    ["a choice that is too long", field({ type: "select", choices: ["a", "b".repeat(101)] }), "form.fields[0].choices[1]: must have 1 to 100 characters"],
    ["11 custom fields", { form: { fields: Array.from({ length: 11 }, (_, i) => ({ key: `c${i}`, label: "x" })) } }, "form.fields: must have at most 10 custom fields"],
    ["too many fields", { form: { fields: Array.from({ length: 20 }, (_, i) => ({ key: `c${i}`, label: "x" })) } }, "form.fields: must have at most 19 items"],

    ["an origin that is not one", { access: { allowedOrigins: ["https://ok.example.com", "example.com"] } }, "access.allowedOrigins[1]: must be an origin like https://example.com, https://*.example.com or http://localhost:*"],
    ["an origin that matches a whole domain suffix", { access: { allowedOrigins: ["https://*.com"] } }, "access.allowedOrigins[0]: must be an origin like https://example.com, https://*.example.com or http://localhost:*"],
    ["21 origins", { access: { allowedOrigins: Array.from({ length: 21 }, (_, i) => `https://s${i}.example.com`) } }, "access.allowedOrigins: must have at most 20 items"],
    ["allowAnonymous as text", { access: { allowAnonymous: "no" } }, "access.allowAnonymous: must be true or false"],
    ["allowAnonymous false with the default form", { access: { allowAnonymous: false } }, "access.allowAnonymous: needs a visible userId, email or name field"],
    ["allowAnonymous false with userId, email and name hidden", { access: { allowAnonymous: false }, form: { fields: [{ key: "name", mode: "hidden" }, { key: "email", mode: "hidden" }, { key: "role", mode: "required", source: "ask" }] } }, "access.allowAnonymous: needs a visible userId, email or name field"],
    ["a rate limit of 0", { access: { rateLimits: { perIpHour: 0 } } }, "access.rateLimits.perIpHour: must be null or a whole number from 1 to 1000000"],
    ["a rate limit with a fraction", { access: { rateLimits: { perDeviceHour: 1.5 } } }, "access.rateLimits.perDeviceHour: must be null or a whole number from 1 to 1000000"],
    ["a rate limit as text", { access: { rateLimits: { perMailboxHour: "9" } } }, "access.rateLimits.perMailboxHour: must be null or a whole number from 1 to 1000000"],

    ["21 mask selectors", { privacy: { maskSelectors: Array.from({ length: 21 }, (_, i) => `.a${i}`) } }, "privacy.maskSelectors: must have at most 20 items"],
    ["a selector that is too long", { privacy: { maskSelectors: ["." + "a".repeat(200)] } }, "privacy.maskSelectors[0]: must have 1 to 200 characters"],
    ["a selector with a brace", { privacy: { maskSelectors: [".a", ".b { color: red }"] } }, "privacy.maskSelectors[1]: must be a CSS selector without { } or <"],
    ["a selector with a tag", { privacy: { maskSelectors: ["<script>"] } }, "privacy.maskSelectors[0]: must be a CSS selector without { } or <"],
    ["an empty selector", { privacy: { maskSelectors: ["  "] } }, "privacy.maskSelectors[0]: must have 1 to 200 characters"],
    ["image retention of 0 days", { privacy: { imageRetentionDays: 0 } }, "privacy.imageRetentionDays: must be a whole number from 1 to 365"],
    ["image retention of 366 days", { privacy: { imageRetentionDays: 366 } }, "privacy.imageRetentionDays: must be a whole number from 1 to 365"],
    ["closed letter retention of 29 days", { privacy: { closedLetterRetentionDays: 29 } }, "privacy.closedLetterRetentionDays: must be a whole number from 30 to 730"],
    ["closed letter retention of 731 days", { privacy: { closedLetterRetentionDays: 731 } }, "privacy.closedLetterRetentionDays: must be a whole number from 30 to 730"],
    ["a notice that is too long", { privacy: { notice: "n".repeat(1001) } }, "privacy.notice: must have at most 1000 characters"],
    ["a notice that is a number", { privacy: { notice: 5 } }, "privacy.notice: must be text or null"],

    ["more than 50 console entries", { diagnostics: { console: { max: 51 } } }, "diagnostics.console.max: must be a whole number from 0 to 50"],
    ["a negative network limit", { diagnostics: { network: { max: -1 } } }, "diagnostics.network.max: must be a whole number from 0 to 50"],
    ["diagnostics enabled as a number", { diagnostics: { network: { enabled: 1 } } }, "diagnostics.network.enabled: must be true or false"],

    ["a quiet spell of 1441 minutes", { notify: { quietMinutes: 1441 } }, "notify.quietMinutes: must be a whole number from 0 to 1440"],
    ["6 channels", { notify: { channels: Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, type: "slack", webhookUrl: "https://a.example.com/x" })) } }, "notify.channels: must have at most 5 items"],
    ["a channel of an unknown type", { notify: { channels: [{ id: "a", type: "email" }] } }, "notify.channels[0].type: must be telegram, slack or webhook"],
    ["a channel without a type", { notify: { channels: [{ id: "a" }] } }, "notify.channels[0].type: is required: telegram, slack or webhook"],
    ["a channel with a bad id", { notify: { channels: [{ id: "Ops!", type: "slack", webhookUrl: "https://a.example.com/x" }] } }, "notify.channels[0].id: must have 1 to 32 characters: a-z, 0-9 and -"],
    ["a channel id used twice", { notify: { channels: [{ id: "a", type: "slack", webhookUrl: "https://a.example.com/x" }, { id: "a", type: "slack", webhookUrl: "https://b.example.com/x" }] } }, "notify.channels[1].id: is used twice"],
    ["a channel field of another type", { notify: { channels: [{ id: "a", type: "slack", webhookUrl: "https://a.example.com/x", chatId: "1" }] } }, "notify.channels[0].chatId: is not a known setting"],
    ["a slack webhook over http", { notify: { channels: [{ id: "a", type: "slack", webhookUrl: "http://a.example.com/x" }] } }, "notify.channels[0].webhookUrl: must be an https URL"],
    ["a slack webhook that is not a URL", { notify: { channels: [{ id: "a", type: "slack", webhookUrl: "hooks" }] } }, "notify.channels[0].webhookUrl: must be an https URL"],
    ["a slack webhook with a password in it", { notify: { channels: [{ id: "a", type: "slack", webhookUrl: "https://u:p@example.com/x" }] } }, "notify.channels[0].webhookUrl: must be an https URL"],
    ["a webhook url over http", { notify: { channels: [{ id: "a", type: "webhook", url: "http://a.example.com/x" }] } }, "notify.channels[0].url: must be an https URL"],
    ["an enabled webhook without a url", { notify: { channels: [{ id: "a", type: "webhook" }] } }, "notify.channels[0].url: is required when the channel is enabled"],
    ["an enabled telegram channel without a chat", { notify: { channels: [{ id: "a", type: "telegram", botToken: "1:abc" }] } }, "notify.channels[0].chatId: is required when the channel is enabled"],
    ["a secret that is a number", { notify: { channels: [{ id: "a", type: "telegram", botToken: 5, chatId: "1" }] } }, 'notify.channels[0].botToken: must be a new value, { "set": true } or null'],
    ["a secret that is too long", { notify: { channels: [{ id: "a", type: "telegram", botToken: "t".repeat(201), chatId: "1" }] } }, "notify.channels[0].botToken: must have 1 to 200 characters"],
    ["a secret with a line break", { notify: { channels: [{ id: "a", type: "telegram", botToken: "1:ab\ncd", chatId: "1" }] } }, "notify.channels[0].botToken: must not contain control characters"],
    ["a sealed secret sent by a client", { notify: { channels: [{ id: "a", type: "telegram", botToken: { enc: "AAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, chatId: "1" }] } }, 'notify.channels[0].botToken: must be a new value, { "set": true } or null'],
    ["a secret to keep that is not stored", { notify: { channels: [{ id: "a", type: "telegram", botToken: { set: true }, chatId: "1" }] } }, "notify.channels[0].botToken: has no stored value to keep"],

    ["a launcher position", { widget: { launcher: { position: "middle" } } }, "widget.launcher.position: must be bottom-right, bottom-left, top-right or top-left"],
    ["a launcher label that is too long", { widget: { launcher: { label: "l".repeat(41) } } }, "widget.launcher.label: must have at most 40 characters"],
    ["a color name", { widget: { launcher: { background: "red" } } }, "widget.launcher.background: must be null or a color like #fff or #1a2b3c"],
    ["a color of 4 digits", { widget: { launcher: { text: "#abcd" } } }, "widget.launcher.text: must be null or a color like #fff or #1a2b3c"],
    ["101 strings", { widget: { strings: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, "v"])) } }, "widget.strings: must have at most 100 strings"],
    ["a string key with a space", { widget: { strings: { "a b": "v" } } }, "widget.strings.a b: is not a valid string key (1 to 64 characters: letters, digits, _ and .)"],
    ["a string key of 65 characters", { widget: { strings: { ["k".repeat(65)]: "v" } } }, `widget.strings.${"k".repeat(65)}: is not a valid string key (1 to 64 characters: letters, digits, _ and .)`],
    ["a string value that is too long", { widget: { strings: { send: "v".repeat(501) } } }, "widget.strings.send: must have at most 500 characters"],
    ["an empty string value", { widget: { strings: { send: "" } } }, "widget.strings.send: must have 1 to 500 characters"],
    ["a string value that is a number", { widget: { strings: { send: 1 } } }, "widget.strings.send: must be text or null"],
    ["strings as a list", { widget: { strings: ["a"] } }, "widget.strings: must be an object"],
  ];
  for (const [name, input, message] of bad) {
    it(`refuses ${name}`, () => {
      expect(err(input)).toBe(message);
    });
  }

  it("never repeats a value in an error", () => {
    const secret = "SUPER-SECRET-VALUE";
    for (const input of [{ notify: { channels: [{ id: "a", type: "slack", webhookUrl: `http://${secret}.example.com` }] } }, { notify: { channels: [{ id: "a", type: "telegram", botToken: secret.repeat(20), chatId: "1" }] } }])
      expect(err(input)).not.toContain(secret);
  });
});

describe("validateSettings: text and unusual keys", () => {
  it("cleans control and invisible characters, and trims; an empty label or notice is null", () => {
    const d = ok({ privacy: { notice: "  Line one\nLine\u0000 two\u200b  " }, widget: { launcher: { label: " Help\u0000me " }, strings: { a: "x\ny" } }, ...field({ label: "Tick\net" }) });
    expect(d.privacy.notice).toBe("Line one\nLine two");
    expect(d.widget.launcher.label).toBe("Help me");
    expect(d.widget.strings.a).toBe("x\ny");
    expect(d.form.fields[0].label).toBe("Tick et");
    expect(ok({ privacy: { notice: "   " }, widget: { launcher: { label: "" } } })).toMatchObject({ privacy: { notice: null }, widget: { launcher: { label: null } } });
  });

  it("takes a custom key that is also a property of every object", () => {
    expect(ok(field({ key: "constructor" })).form.fields[0]).toMatchObject({ key: "constructor", label: "Ticket", type: "text", mode: "optional", source: "ask" });
  });

  it("takes a string key __proto__ as an own key, not as the prototype", () => {
    const d = ok(JSON.parse('{"widget":{"strings":{"__proto__":"x"}}}'));
    expect(Object.keys(d.widget.strings)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(d.widget.strings)).toBe(Object.prototype);
    expect(({} as any).x).toBeUndefined();
  });
});

describe("effectiveSettings: the instance wins", () => {
  const withLimits = (rateLimits: object) => ok({ access: { rateLimits } }) as Settings;

  it("uses the instance limit when the mailbox sets none, and the lower value otherwise", () => {
    const L = { ...DEFAULTS, RATE_PER_DEVICE_HOUR: 20, RATE_PER_IP_HOUR: 100, RATE_PER_PROJECT_HOUR: 200 };
    expect(effectiveSettings(parseStored({}), L).access.rateLimits).toEqual({ perDeviceHour: 20, perIpHour: 100, perMailboxHour: 200 });
    expect(effectiveSettings(withLimits({ perDeviceHour: 5, perIpHour: 100, perMailboxHour: 1 }), L).access.rateLimits).toEqual({ perDeviceHour: 5, perIpHour: 100, perMailboxHour: 1 });
    expect(effectiveSettings(withLimits({ perDeviceHour: 21, perIpHour: 5000, perMailboxHour: 201 }), L).access.rateLimits).toEqual({ perDeviceHour: 20, perIpHour: 100, perMailboxHour: 200 });
  });

  it("clamps a document saved before the instance limit went down, and leaves the stored document alone", () => {
    const stored = withLimits({ perDeviceHour: 50 });
    const eff = effectiveSettings(stored, { ...DEFAULTS, RATE_PER_DEVICE_HOUR: 10 });
    expect(eff.access.rateLimits.perDeviceHour).toBe(10);
    expect(stored.access.rateLimits.perDeviceHour).toBe(50);
  });
});

describe("parseStored: a stored document never breaks a submit", () => {
  const good = ok({ access: { allowedOrigins: ["https://a.example.com"] }, privacy: { imageRetentionDays: 30 } }) as Settings;

  it("reads JSON text (D1) and an object (Postgres)", () => {
    expect(parseStored(JSON.stringify(good))).toEqual(good);
    expect(parseStored(good)).toEqual(good);
  });

  it("reads an older or partial document: version missing, sections missing", () => {
    expect(parseStored({ access: { allowedOrigins: ["https://a.example.com"] } }).access.allowedOrigins).toEqual(["https://a.example.com"]);
    expect(parseStored({ version: 0 }).form).toEqual(DEFAULT_SETTINGS.form);
  });

  it("falls back to the defaults for text that is not JSON, and for anything that is not an object", () => {
    for (const raw of ["{not json", "[]", "7", 7, true, [], undefined]) expect(parseStored(raw), String(raw)).toEqual(DEFAULT_SETTINGS);
  });

  it("falls back for one broken section only, and keeps the origins of the column", () => {
    const raw = { ...good, privacy: { imageRetentionDays: -4 }, access: { allowedOrigins: "https://x.example.com" }, form: { fields: [{ key: "name", mode: "required" }] } };
    const s = parseStored(raw, ["https://col.example.com"]);
    expect(s.privacy).toEqual(DEFAULT_SETTINGS.privacy);
    expect(s.access.allowedOrigins).toEqual(["https://col.example.com"]);
    expect(s.form.fields[0]).toMatchObject({ key: "name", mode: "required" });
  });

  it("limits a document that has no origins by the column", () => {
    for (const raw of [{}, { access: {} }, { access: { allowAnonymous: false } }]) expect(parseStored(raw, ["https://col.example.com"]).access.allowedOrigins).toEqual(["https://col.example.com"]);
    expect(parseStored({ access: { allowedOrigins: [] } }, ["https://col.example.com"]).access.allowedOrigins).toEqual([]);
  });

  it("ignores a key it does not know at the top, and drops a section with one", () => {
    const s = parseStored({ ...good, future: { a: 1 }, diagnostics: { console: { enabled: false, max: 5 }, trace: true } });
    expect(s.privacy.imageRetentionDays).toBe(30);
    expect(s.diagnostics).toEqual(DEFAULT_SETTINGS.diagnostics);
  });

  it("refuses a secret that is not sealed, so a plain value in the database never reaches a channel", () => {
    const raw = { notify: { channels: [{ id: "a", type: "slack", enabled: true, webhookUrl: "https://a.example.com/x" }] } };
    expect(parseStored(raw).notify.channels).toEqual([]);
  });
});

describe("allowAnonymous false", () => {
  it("needs one of userId, email and name that the form does not hide", () => {
    for (const key of ["userId", "email", "name"]) expect(ok({ access: { allowAnonymous: false }, form: { fields: [{ key, mode: "optional" }] } }).access.allowAnonymous).toBe(false);
    expect(ok({ form: { fields: [{ key: "email", mode: "hidden" }] } }).access.allowAnonymous).toBe(true); // true needs no visible field
  });
  it("is not checked when a stored document is read, so an older document still loads", () => {
    expect(parseStored({ access: { allowAnonymous: false } }).access.allowAnonymous).toBe(false);
  });
});

describe("the public config and the redacted document", () => {
  const draft = ok({
    form: { fields: [{ key: "email", mode: "optional" }] }, // allowAnonymous false needs a visible userId, email or name
    access: { allowedOrigins: ["https://a.example.com"], allowAnonymous: false, rateLimits: { perIpHour: 3 } },
    notify: { channels: [{ id: "tg", type: "telegram", botToken: "123:abc", chatId: "-100" }, { id: "wh", type: "webhook", url: "https://example.com/h" }] },
    privacy: { maskSelectors: [".p"], notice: "Hi" },
  });

  it("publicConfig has the parts the widget needs and nothing else", async () => {
    const stored = (await sealSettings(draft, KEY))!;
    const cfg = publicConfig(effectiveSettings(stored, DEFAULTS));
    expect(Object.keys(cfg)).toEqual(["form", "privacy", "diagnostics", "widget", "access"]);
    expect(cfg.privacy).toEqual({ maskSelectors: [".p"], notice: "Hi", imageRetentionDays: 90 });
    expect(cfg.access).toEqual({ allowAnonymous: false });
    const text = JSON.stringify(cfg);
    for (const hidden of ["botToken", "a.example.com", "rateLimits", "123:abc", "channels", "enc", "closedLetterRetentionDays"]) expect(text).not.toContain(hidden);
  });

  it("redactSettings shows set or not set, never a value or ciphertext", async () => {
    const stored = (await sealSettings(draft, KEY))!;
    const shown = redactSettings(stored);
    expect(shown.notify.channels).toEqual([
      { id: "tg", type: "telegram", enabled: true, botToken: { set: true }, chatId: { set: true } },
      { id: "wh", type: "webhook", enabled: true, url: "https://example.com/h", secret: { set: false } },
    ]);
    const text = JSON.stringify(shown);
    expect(text).not.toContain("123:abc");
    expect(text).not.toContain((stored.notify.channels[0] as any).botToken.enc);
  });
});

describe("secrets", () => {
  const tg = { id: "tg", type: "telegram", botToken: "123:abc", chatId: "-100200" };
  const seal = async (extra: object = tg, current: Settings | null = null) => (await sealSettings(ok({ notify: { channels: [extra] } }, current), KEY))!;
  const sealed = async () => (await seal()).notify.channels[0] as any;

  it("seals every new secret and opens it again with the field path", async () => {
    const c = await sealed();
    expect(c.botToken).toEqual({ enc: expect.stringMatching(/^[A-Za-z0-9+/]+=*$/) });
    expect(JSON.stringify(c)).not.toContain("123:abc");
    expect(await decryptSecret(KEY, c.botToken, secretPath("tg", "botToken"))).toBe("123:abc");
    expect(await decryptSecret(KEY, c.chatId, secretPath("tg", "chatId"))).toBe("-100200");
  });

  it("uses a new random iv each time: the same value seals to a different text", async () => {
    expect((await sealed()).botToken.enc).not.toBe((await sealed()).botToken.enc);
  });

  it("does not open with another path, another key or changed data", async () => {
    const c = await sealed();
    await expect(decryptSecret(KEY, c.botToken, secretPath("tg", "chatId"))).rejects.toThrow("cannot decrypt the secret");
    await expect(decryptSecret(KEY, c.botToken, secretPath("other", "botToken"))).rejects.toThrow("cannot decrypt the secret");
    await expect(decryptSecret(Buffer.alloc(32, 8).toString("base64"), c.botToken, secretPath("tg", "botToken"))).rejects.toThrow("cannot decrypt the secret");
    const raw = Buffer.from(c.botToken.enc, "base64");
    raw[raw.length - 1] ^= 1;
    await expect(decryptSecret(KEY, { enc: raw.toString("base64") }, secretPath("tg", "botToken"))).rejects.toThrow("cannot decrypt the secret");
    await expect(decryptSecret(KEY, { enc: "not base64 !" }, secretPath("tg", "botToken"))).rejects.toThrow("cannot decrypt the secret");
  });

  it("keeps a stored secret with { set: true }, matched by channel id and type, and clears it with null", async () => {
    const current = await seal();
    const before = (current.notify.channels[0] as any).botToken.enc;
    const kept = ok({ notify: { channels: [{ id: "tg", type: "telegram", botToken: { set: true }, chatId: null, enabled: false }] } }, current);
    expect((kept.notify.channels[0] as any).botToken).toEqual({ enc: before });
    expect((kept.notify.channels[0] as any).chatId).toBeNull();
    expect(err({ notify: { channels: [{ id: "renamed", type: "telegram", botToken: { set: true }, chatId: "1" }] } }, current)).toBe("notify.channels[0].botToken: has no stored value to keep");
    expect(err({ notify: { channels: [{ id: "tg", type: "slack", webhookUrl: { set: true } }] } }, current)).toBe("notify.channels[0].webhookUrl: has no stored value to keep");
    const back = ok({ notify: { channels: [{ id: "tg", type: "telegram", botToken: { set: false }, chatId: { set: true }, enabled: false }] } }, current);
    expect((back.notify.channels[0] as any).botToken).toBeNull();
  });

  it("keeps a secret when the channels change order", async () => {
    const current = (await sealSettings(ok({ notify: { channels: [tg, { id: "s", type: "slack", webhookUrl: "https://a.example.com/x" }] } }), KEY))!;
    const moved = ok({ notify: { channels: [{ id: "s", type: "slack", webhookUrl: { set: true } }, { id: "tg", type: "telegram", botToken: { set: true }, chatId: { set: true } }] } }, current);
    const stored = (await sealSettings(moved, KEY))!;
    expect(await decryptSecret(KEY, (stored.notify.channels[0] as any).webhookUrl, secretPath("s", "webhookUrl"))).toBe("https://a.example.com/x");
    expect(await decryptSecret(KEY, (stored.notify.channels[1] as any).botToken, secretPath("tg", "botToken"))).toBe("123:abc");
  });

  it("a document read from the database has its secrets as stored", async () => {
    const current = await seal();
    expect(parseStored(JSON.stringify(current))).toEqual(current);
  });

  it("answers null when a new secret needs SETTINGS_KEY and it is missing or not valid; no secret needs no key", async () => {
    const draft = ok({ notify: { channels: [tg] } });
    for (const key of [undefined, "", "short", Buffer.alloc(16, 1).toString("base64"), "!!!not base64!!!"]) {
      expect(await settingsKey(key), String(key)).toBeNull();
      expect(await sealSettings(draft, key), String(key)).toBeNull();
    }
    expect(await sealSettings(ok({ privacy: { notice: "x" } }), undefined)).toMatchObject({ privacy: { notice: "x" } });
    await expect(decryptSecret(undefined, { enc: "AAAA" }, "x")).rejects.toThrow("SETTINGS_KEY is not set");
  });
});
