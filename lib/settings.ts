// Mailbox settings: one JSON document per mailbox (docs/settings.md, docs/design/configurable-mailbox-spec.md).
// Pure, no I/O. validateSettings() checks a document from a client. parseStored() reads one from the database and never throws.
// effectiveSettings() applies the instance limits: the server acts on this, never on the stored value.
// Secrets stay encrypted in the stored document; lib/crypto-settings.ts seals and opens them.
import { noteText, oneLine } from "./context.ts";
import type { Limits } from "./limits.ts";
import { MAX_ORIGINS, normalizeOrigin } from "./origins.ts";

export const SETTINGS_VERSION = 1;
/** The limits of the fields keep a document under about 300 KB, also when every value has the most 3-byte characters. The database and the PUT body check this as a backstop. */
export const MAX_SETTINGS_BYTES = 524_288;
export const MAX_CUSTOM_FIELDS = 10;
export const MAX_CHANNELS = 5;

export const FIELD_MODES = ["hidden", "optional", "required"] as const;
export const FIELD_SOURCES = ["auto", "ask", "auto-or-ask"] as const;
export const FIELD_TYPES = ["text", "email", "phone", "textarea", "select"] as const;
export const POSITIONS = ["bottom-right", "bottom-left", "top-right", "top-left"] as const;
export const BUILT_IN_KEYS = ["name", "email", "phone", "organization", "role", "userId", "environment", "appVersion", "screen"] as const;
export const CHANNEL_TYPES = ["telegram", "slack", "webhook"] as const;

export type FieldMode = (typeof FIELD_MODES)[number];
export type FieldSource = (typeof FIELD_SOURCES)[number];
export type FieldType = (typeof FIELD_TYPES)[number];
export type Position = (typeof POSITIONS)[number];
export type BuiltInKey = (typeof BUILT_IN_KEYS)[number];
export type ChannelType = (typeof CHANNEL_TYPES)[number];

/** `label` null: the widget's own (translated) label; a custom field always has one. `choices` only for `select`. */
export type FormField = { key: string; label: string | null; type: FieldType; choices?: string[]; mode: FieldMode; source: FieldSource };
/** A secret as stored: AES-GCM sealed. */
export type Secret = { enc: string };
/** A new secret value that is not sealed yet: only between validateSettings() and sealSettings(). */
export type Pending = { plain: string };
/** A secret as the API shows it. */
export type Seen = { set: boolean };
type Diag = { enabled: boolean; max: number };
/** Every channel field can be null, and must have a value when the channel is enabled. Fields in SECRET_FIELDS hold `S`. */
type Channel<S> = { id: string; enabled: boolean } & (
  | { type: "telegram"; botToken: S; chatId: S }
  | { type: "slack"; webhookUrl: S }
  | { type: "webhook"; url: string | null; secret: S }
);

/** The document, with `S` as the type of a secret: Secret (stored), Draft (just validated) or Seen (the API answer). */
export type Doc<S> = {
  version: number;
  form: { fields: FormField[] };
  access: {
    allowedOrigins: string[];
    allowAnonymous: boolean;
    /** Per hour; null is the instance value. */
    rateLimits: { perDeviceHour: number | null; perIpHour: number | null; perMailboxHour: number | null };
  };
  privacy: { maskSelectors: string[]; imageRetentionDays: number; closedLetterRetentionDays: number; notice: string | null };
  diagnostics: { console: Diag; network: Diag };
  notify: { quietMinutes: number; channels: Channel<S>[] };
  /** `position` null: where the widget puts the button today (right side, the tester can drag it). */
  widget: { launcher: { position: Position | null; label: string | null; background: string | null; text: string | null; hidden: boolean }; strings: Record<string, string> };
};
export type Settings = Doc<Secret | null>;
export type Draft = Doc<Secret | Pending | null>;
export type PublicSettings = Doc<Seen>;

/** Where each channel type keeps its fields. */
export const CHANNEL_FIELDS: Record<ChannelType, { key: string; secret: boolean; max: number; url?: boolean; optional?: boolean }[]> = {
  telegram: [{ key: "botToken", secret: true, max: 200 }, { key: "chatId", secret: true, max: 100 }],
  slack: [{ key: "webhookUrl", secret: true, max: 2000, url: true }],
  webhook: [{ key: "url", secret: false, max: 2000, url: true }, { key: "secret", secret: true, max: 200, optional: true }], // no secret: the webhook goes out unsigned
};
export const secretFields = (type: ChannelType) => CHANNEL_FIELDS[type].filter((f) => f.secret).map((f) => f.key);
/** The authenticated data of a sealed secret. It follows the channel id, so a reorder keeps the secret readable. */
export const secretPath = (channelId: string, field: string) => `notify.channels[${channelId}].${field}`;

// What a new mailbox asks for. The widget asks no reporter field today, so these change nothing for a mailbox that already exists:
// the screen and the app version go along as context (the page gives them), and everything else stays hidden.
const BUILT_IN: Record<BuiltInKey, { type: FieldType; mode: FieldMode; source: FieldSource }> = {
  name: { type: "text", mode: "hidden", source: "auto-or-ask" },
  email: { type: "email", mode: "hidden", source: "auto-or-ask" },
  phone: { type: "phone", mode: "hidden", source: "auto-or-ask" },
  organization: { type: "text", mode: "hidden", source: "auto-or-ask" },
  role: { type: "text", mode: "hidden", source: "auto-or-ask" },
  userId: { type: "text", mode: "hidden", source: "auto" },
  environment: { type: "text", mode: "hidden", source: "auto" },
  appVersion: { type: "text", mode: "optional", source: "auto" },
  screen: { type: "text", mode: "optional", source: "auto" },
};
const builtInField = (key: BuiltInKey): FormField => ({ key, label: null, ...BUILT_IN[key] });

export const DEFAULT_SETTINGS: Settings = {
  version: SETTINGS_VERSION,
  form: { fields: BUILT_IN_KEYS.map(builtInField) },
  access: { allowedOrigins: [], allowAnonymous: true, rateLimits: { perDeviceHour: null, perIpHour: null, perMailboxHour: null } },
  privacy: { maskSelectors: [], imageRetentionDays: 90, closedLetterRetentionDays: 180, notice: null },
  diagnostics: { console: { enabled: true, max: 20 }, network: { enabled: true, max: 20 } },
  notify: { quietMinutes: 10, channels: [] },
  widget: { launcher: { position: null, label: null, background: null, text: null, hidden: false }, strings: {} },
};
const D = DEFAULT_SETTINGS;

// --- the validator: each helper returns the value or throws Bad("path: reason"). Messages never repeat a value (it may be a secret).

class Bad extends Error {}
const bad = (path: string, why: string): never => { throw new Bad(`${path || "settings"}: ${why}`); };
const at = (path: string, key: string | number) => (typeof key === "number" ? `${path}[${key}]` : path ? `${path}.${key}` : key);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const orList = (a: readonly string[]) => (a.length > 1 ? `${a.slice(0, -1).join(", ")} or ${a[a.length - 1]}` : a[0]);
type Ctx = { current: Settings | null; stored: boolean };

/** An object with only these keys; a missing one (undefined) is an empty object, so every field takes its default. */
function obj(v: unknown, path: string, keys: readonly string[]): Record<string, unknown> {
  if (v === undefined) return {};
  if (!isObj(v)) return bad(path, "must be an object");
  for (const k of Object.keys(v)) if (!keys.includes(k)) bad(at(path, k), "is not a known setting");
  return v;
}
const arr = (v: unknown, path: string, max: number): unknown[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return bad(path, "must be a list");
  return v.length > max ? bad(path, `must have at most ${max} items`) : v;
};
function oneOf<T extends string>(v: unknown, path: string, opts: readonly T[], dflt: T): T;
function oneOf<T extends string>(v: unknown, path: string, opts: readonly T[], dflt: null): T | null;
function oneOf<T extends string>(v: unknown, path: string, opts: readonly T[], dflt: T | null): T | null {
  if (v === undefined || (v === null && dflt === null)) return dflt;
  return opts.includes(v as T) ? (v as T) : bad(path, `must be ${orList(opts)}`);
}
const bool = (v: unknown, path: string, dflt: boolean) => (v === undefined ? dflt : typeof v === "boolean" ? v : bad(path, "must be true or false"));
const range = (min: number, max: number) => `must be a whole number from ${min} to ${max}`;
const int = (v: unknown, path: string, min: number, max: number, dflt: number) =>
  v === undefined ? dflt : Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : bad(path, range(min, max));
const intOrNull = (v: unknown, path: string, min: number, max: number) =>
  v === undefined || v === null ? null : Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : bad(path, `must be null or a whole number from ${min} to ${max}`);
/** Text as stored (see lib/context.ts): trimmed, controls gone. An empty value is null. `multi` keeps line breaks. */
function text(v: unknown, path: string, max: number, multi = false): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") return bad(path, "must be text or null");
  const s = (multi ? noteText(v) : oneLine(v)).trim();
  return s.length > max ? bad(path, `must have at most ${max} characters`) : s || null;
}
/** A list of 1 to `max` character texts; a repeat is dropped. */
function texts(v: unknown, path: string, items: number, max: number, forbid?: RegExp, why = ""): string[] {
  const out: string[] = [];
  arr(v, path, items).forEach((x, i) => {
    const s = typeof x === "string" ? oneLine(x).trim() : "";
    if (!s || s.length > max) bad(at(path, i), `must have 1 to ${max} characters`);
    if (forbid?.test(s)) bad(at(path, i), why);
    if (!out.includes(s)) out.push(s);
  });
  return out;
}
const color = (v: unknown, path: string) =>
  v === undefined || v === null ? null : typeof v === "string" && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) ? v.toLowerCase() : bad(path, "must be null or a color like #fff or #1a2b3c");
const httpsUrl = (s: string) => {
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password;
  } catch {
    return false;
  }
};

// --- the sections. Each takes the value (undefined: all defaults) and returns the section as stored.

const FIELD_KEY = /^[a-z][a-zA-Z0-9_]{0,31}$/;

function form(v: unknown, path: string): Draft["form"] {
  const fieldsPath = at(path, "fields");
  const items = arr(obj(v, path, ["fields"]).fields, fieldsPath, BUILT_IN_KEYS.length + MAX_CUSTOM_FIELDS);
  const fields: FormField[] = [];
  const seen = new Set<string>();
  let custom = 0;
  items.forEach((raw, i) => {
    const p = at(fieldsPath, i);
    const f = obj(raw, p, ["key", "label", "type", "choices", "mode", "source"]);
    const key = f.key;
    if (typeof key !== "string") return bad(at(p, "key"), "must be text");
    if (seen.has(key)) bad(at(p, "key"), "is used twice");
    seen.add(key);
    const builtIn = Object.hasOwn(BUILT_IN, key) ? BUILT_IN[key as BuiltInKey] : null;
    if (!builtIn && !FIELD_KEY.test(key)) bad(at(p, "key"), "must start with a lowercase letter and have at most 32 letters, digits or underscores");
    if (!builtIn && ++custom > MAX_CUSTOM_FIELDS) bad(fieldsPath, `must have at most ${MAX_CUSTOM_FIELDS} custom fields`);
    const label = text(f.label, at(p, "label"), 60);
    if (!builtIn && !label) bad(at(p, "label"), "is required for a custom field");
    const type = oneOf(f.type, at(p, "type"), FIELD_TYPES, builtIn?.type ?? "text");
    if (builtIn && type !== builtIn.type) bad(at(p, "type"), `must be ${builtIn.type} for the built-in field ${key}`);
    const field: FormField = { key, label, type, mode: oneOf(f.mode, at(p, "mode"), FIELD_MODES, builtIn?.mode ?? "optional"), source: oneOf(f.source, at(p, "source"), FIELD_SOURCES, builtIn?.source ?? "ask") };
    if (type === "select") {
      field.choices = texts(f.choices, at(p, "choices"), 20, 100);
      if (!field.choices.length) bad(at(p, "choices"), "is required for a select field");
    } else if (f.choices !== undefined) bad(at(p, "choices"), "is only for a select field");
    fields.push(field);
  });
  for (const key of BUILT_IN_KEYS) if (!seen.has(key)) fields.push(builtInField(key));
  return { fields };
}

function access(v: unknown, path: string): Draft["access"] {
  const o = obj(v, path, ["allowedOrigins", "allowAnonymous", "rateLimits"]);
  const originsPath = at(path, "allowedOrigins");
  const allowedOrigins: string[] = [];
  arr(o.allowedOrigins, originsPath, MAX_ORIGINS).forEach((x, i) => {
    const origin = typeof x === "string" ? normalizeOrigin(x) : null;
    if (!origin) bad(at(originsPath, i), "must be an origin like https://example.com, https://*.example.com or http://localhost:*");
    if (!allowedOrigins.includes(origin!)) allowedOrigins.push(origin!);
  });
  const rp = at(path, "rateLimits");
  const r = obj(o.rateLimits, rp, ["perDeviceHour", "perIpHour", "perMailboxHour"]);
  const rate = (k: string) => intOrNull(r[k], at(rp, k), 1, 1_000_000);
  return {
    allowedOrigins,
    allowAnonymous: bool(o.allowAnonymous, at(path, "allowAnonymous"), D.access.allowAnonymous),
    rateLimits: { perDeviceHour: rate("perDeviceHour"), perIpHour: rate("perIpHour"), perMailboxHour: rate("perMailboxHour") },
  };
}

function privacy(v: unknown, path: string): Draft["privacy"] {
  const o = obj(v, path, ["maskSelectors", "imageRetentionDays", "closedLetterRetentionDays", "notice"]);
  const p = D.privacy;
  return {
    maskSelectors: texts(o.maskSelectors, at(path, "maskSelectors"), 20, 200, /[{}<]/, "must be a CSS selector without { } or <"),
    imageRetentionDays: int(o.imageRetentionDays, at(path, "imageRetentionDays"), 1, 365, p.imageRetentionDays),
    closedLetterRetentionDays: int(o.closedLetterRetentionDays, at(path, "closedLetterRetentionDays"), 30, 730, p.closedLetterRetentionDays),
    notice: text(o.notice, at(path, "notice"), 1000, true),
  };
}

function diagnostics(v: unknown, path: string): Draft["diagnostics"] {
  const o = obj(v, path, ["console", "network"]);
  const one = (k: "console" | "network"): Diag => {
    const p = at(path, k);
    const d = obj(o[k], p, ["enabled", "max"]);
    return { enabled: bool(d.enabled, at(p, "enabled"), D.diagnostics[k].enabled), max: int(d.max, at(p, "max"), 0, 50, D.diagnostics[k].max) };
  };
  return { console: one("console"), network: one("network") };
}

/** A secret field. A new value is Pending. `{set: true}` keeps what the mailbox has now for this channel and field. */
function secret(v: unknown, path: string, max: number, url: boolean, ctx: Ctx, keep: Secret | null | undefined): Secret | Pending | null {
  if (v === undefined || v === null) return null;
  if (ctx.stored) return isObj(v) && Object.keys(v).join() === "enc" && typeof v.enc === "string" && /^[A-Za-z0-9+/]{16,9000}={0,2}$/.test(v.enc) ? { enc: v.enc } : bad(path, "must be null or a sealed secret");
  if (isObj(v) && Object.keys(v).join() === "set" && typeof v.set === "boolean") return v.set ? keep ?? bad(path, "has no stored value to keep") : null;
  if (typeof v !== "string") return bad(path, "must be a new value, { \"set\": true } or null");
  const s = v.trim();
  if (!s || s.length > max) bad(path, `must have 1 to ${max} characters`);
  if (oneLine(s) !== s) bad(path, "must not contain control characters");
  if (url && !httpsUrl(s)) bad(path, "must be an https URL");
  return { plain: s };
}

function channel(raw: unknown, path: string, ctx: Ctx): Draft["notify"]["channels"][number] {
  if (!isObj(raw)) return bad(path, "must be an object");
  const type = oneOf(raw.type, at(path, "type"), CHANNEL_TYPES, null) ?? bad(at(path, "type"), `is required: ${orList(CHANNEL_TYPES)}`);
  const fields = CHANNEL_FIELDS[type];
  const o = obj(raw, path, ["id", "type", "enabled", ...fields.map((f) => f.key)]);
  const id = o.id;
  if (typeof id !== "string" || !/^[a-z0-9-]{1,32}$/.test(id)) return bad(at(path, "id"), "must have 1 to 32 characters: a-z, 0-9 and -");
  const before = ctx.current?.notify.channels.find((c) => c.id === id && c.type === type) as Record<string, unknown> | undefined;
  const out: Record<string, unknown> = { id, type, enabled: bool(o.enabled, at(path, "enabled"), true) };
  for (const f of fields) {
    const p = at(path, f.key);
    if (f.secret) out[f.key] = secret(o[f.key], p, f.max, !!f.url, ctx, before?.[f.key] as Secret | null | undefined);
    else {
      const s = text(o[f.key], p, f.max);
      if (s && f.url && !httpsUrl(s)) bad(p, "must be an https URL");
      out[f.key] = s;
    }
    if (out.enabled && out[f.key] === null && !f.optional) bad(p, "is required when the channel is enabled");
  }
  return out as Draft["notify"]["channels"][number];
}

function notify(v: unknown, path: string, ctx: Ctx): Draft["notify"] {
  const o = obj(v, path, ["quietMinutes", "channels"]);
  const cp = at(path, "channels");
  const ids = new Set<string>();
  const channels = arr(o.channels, cp, MAX_CHANNELS).map((raw, i) => {
    const c = channel(raw, at(cp, i), ctx);
    if (ids.has(c.id)) bad(at(at(cp, i), "id"), "is used twice");
    ids.add(c.id);
    return c;
  });
  return { quietMinutes: int(o.quietMinutes, at(path, "quietMinutes"), 0, 1440, D.notify.quietMinutes), channels };
}

function widget(v: unknown, path: string): Draft["widget"] {
  const o = obj(v, path, ["launcher", "strings"]);
  const lp = at(path, "launcher");
  const l = obj(o.launcher, lp, ["position", "label", "background", "text", "hidden"]);
  const sp = at(path, "strings");
  if (o.strings !== undefined && !isObj(o.strings)) bad(sp, "must be an object");
  const entries = Object.entries((o.strings ?? {}) as Record<string, unknown>);
  if (entries.length > 100) bad(sp, "must have at most 100 strings");
  const strings = entries.map(([k, x]): [string, string] => {
    if (!/^[a-zA-Z0-9_.]{1,64}$/.test(k)) bad(at(sp, k), "is not a valid string key (1 to 64 characters: letters, digits, _ and .)");
    return [k, text(x, at(sp, k), 500, true) ?? bad(at(sp, k), "must have 1 to 500 characters")];
  });
  return {
    launcher: {
      position: oneOf(l.position, at(lp, "position"), POSITIONS, null),
      label: text(l.label, at(lp, "label"), 40),
      background: color(l.background, at(lp, "background")),
      text: color(l.text, at(lp, "text")),
      hidden: bool(l.hidden, at(lp, "hidden"), D.widget.launcher.hidden),
    },
    strings: Object.fromEntries(strings), // not `{}` plus assignments: a key like __proto__ would set the prototype
  };
}

const SECTIONS = { form, access, privacy, diagnostics, notify, widget } as const;
const SECTION_KEYS = Object.keys(SECTIONS) as (keyof typeof SECTIONS)[];

/**
 * Checks a document a client sends and fills the defaults. A secret takes a new value, `{ "set": true }` (keep the one in `current`) or null.
 * A new value comes back as `{ plain }`: seal it with sealSettings() before it is stored. The error is "path: reason".
 */
export function validateSettings(input: unknown, current: Settings | null): { ok: Draft } | { error: string } {
  try {
    const o = obj(input, "", ["version", ...SECTION_KEYS]);
    if (o.version !== undefined && o.version !== SETTINGS_VERSION) bad("version", `must be ${SETTINGS_VERSION}`);
    const ctx: Ctx = { current, stored: false };
    const doc = { version: SETTINGS_VERSION } as Draft;
    for (const k of SECTION_KEYS) (doc as Record<string, unknown>)[k] = SECTIONS[k](o[k], k, ctx);
    // The server counts only the fields the form keeps, so a mailbox with all three hidden would answer 403 to every letter.
    if (!doc.access.allowAnonymous && !doc.form.fields.some((f) => ["userId", "email", "name"].includes(f.key) && f.mode !== "hidden")) bad("access.allowAnonymous", "needs a visible userId, email or name field");
    return { ok: doc };
  } catch (e) {
    if (e instanceof Bad) return { error: e.message };
    throw e;
  }
}

/**
 * Reads a document from the database: JSON text (D1) or an object (Postgres), also `{}` or an older version. Never throws.
 * A section that does not pass the checks falls back to its defaults, so a bad value cannot stop a submit.
 * `origins` (the allowed_origins column) stands in for a broken access section: the mailbox must not open to every website.
 */
export function parseStored(raw: unknown, origins: readonly string[] = []): Settings {
  let o: unknown = raw;
  if (typeof raw === "string") {
    try {
      o = JSON.parse(raw);
    } catch {
      o = null;
    }
  }
  const src = isObj(o) ? o : {};
  const doc = structuredClone(DEFAULT_SETTINGS);
  doc.access.allowedOrigins = [...origins];
  const ctx: Ctx = { current: null, stored: true };
  for (const k of SECTION_KEYS) {
    try {
      (doc as Record<string, unknown>)[k] = SECTIONS[k](src[k], k, ctx);
    } catch (e) {
      if (!(e instanceof Bad)) throw e;
    }
  }
  // A document without origins was not written by this code: the column limits it, so it cannot open a mailbox that the column closes.
  if (!isObj(src.access) || src.access.allowedOrigins === undefined) doc.access.allowedOrigins = [...origins];
  return doc;
}

// --- what the server and the widget read

export type Effective = Omit<Settings, "access"> & {
  access: Omit<Settings["access"], "rateLimits"> & { rateLimits: { perDeviceHour: number; perIpHour: number; perMailboxHour: number } };
};

/** The document as the server acts on it: a rate limit of the mailbox never goes above the instance limit (lib/limits.ts). */
export function effectiveSettings(s: Settings, L: Limits): Effective {
  const r = s.access.rateLimits;
  const cap = (own: number | null, instance: number) => Math.min(own ?? instance, instance);
  return {
    ...s,
    access: { ...s.access, rateLimits: { perDeviceHour: cap(r.perDeviceHour, L.RATE_PER_DEVICE_HOUR), perIpHour: cap(r.perIpHour, L.RATE_PER_IP_HOUR), perMailboxHour: cap(r.perMailboxHour, L.RATE_PER_PROJECT_HOUR) } },
  };
}

/** The part of the settings the widget may read (GET /api/config): never the channels, the origins or the rate limits. */
export const publicConfig = (e: Effective) => ({
  form: e.form,
  privacy: { maskSelectors: e.privacy.maskSelectors, notice: e.privacy.notice, imageRetentionDays: e.privacy.imageRetentionDays }, // the consent text names the days
  diagnostics: e.diagnostics,
  widget: e.widget,
  access: { allowAnonymous: e.access.allowAnonymous },
});

/** The document as the API shows it: every secret is `{ set: true }` or `{ set: false }`, never the value or the ciphertext. */
export function redactSettings(s: Settings): PublicSettings {
  const channels = s.notify.channels.map((c) => {
    const out: Record<string, unknown> = { ...c };
    for (const f of secretFields(c.type)) out[f] = { set: out[f] !== null };
    return out;
  });
  return { ...s, notify: { ...s.notify, channels } } as PublicSettings;
}
