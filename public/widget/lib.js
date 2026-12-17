// Pure helpers for the web widget (no DOM), tested in test/widget.test.ts.

export const MAX_EDGE = 1600;
export const JPEG_QUALITY = 0.7;
export const THUMB_EDGE = 320;
export const THUMB_QUALITY = 0.6;
export const DEFAULT_LIMITS = { max_attachments: 4, max_image_bytes: 5 * 1024 * 1024, max_total_bytes: 15 * 1024 * 1024, max_thumb_bytes: 64 * 1024, max_text: 4000, upload: "multipart" };
const FIELD_MAX = { screen: 200, app_version: 200, build: 200, device: 200, os: 200, locale: 200, url: 2000, device_id: 200 };

/** Long edge capped at max, never upscaled. */
export function resizeDims(w, h, max = MAX_EDGE) {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** Image slots left: max minus the screenshot when included, minus images already added. */
export const slotsLeft = (max, includeShot, images) => Math.max(0, max - (includeShot ? 1 : 0) - images);

/**
 * The images of one letter. `add` takes only what fits in `capacity`, counting the images still being prepared, and reserves their places
 * before the first one is decoded: two picks in a row can never pass the limit. `busy` counts the images taken and not finished.
 * `add` returns how many files did not fit and `done`, a promise (never rejected) of whether one image could not be prepared;
 * `idle()` waits until every pick is done.
 */
export function makePhotos(changed = () => {}) {
  const pending = new Set();
  const set = {
    items: [],
    busy: 0,
    add(files, capacity, prepare) {
      const take = files.slice(0, Math.max(0, capacity - set.items.length - set.busy));
      set.busy += take.length;
      changed();
      const done = (async () => {
        let failed = false;
        for (const f of take) {
          try {
            set.items.push(await prepare(f));
          } catch {
            failed = true;
          }
          set.busy--;
          changed();
        }
        return failed;
      })();
      pending.add(done);
      done.then(() => pending.delete(done));
      return { dropped: files.length - take.length, done };
    },
    async idle() {
      while (pending.size) await Promise.all(pending);
    },
  };
  return set;
}

/** 20 s plus 10 s per MB, capped at 90 s (same as the React Native kit). */
export const sendTimeout = (bytes) => Math.min(90_000, 20_000 + Math.ceil(bytes / (1024 * 1024)) * 10_000);

const posInt = (v, d) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : d);
/** Server limits (GET /api/limits) over the defaults; anything missing or invalid keeps the default. `upload` is "direct" only when the server says so (an older server has no field). */
export function readLimits(j) {
  const o = j && typeof j === "object" ? j : {};
  return Object.fromEntries(Object.entries(DEFAULT_LIMITS).map(([k, d]) => [k, k === "upload" ? (o[k] === "direct" ? "direct" : d) : posInt(o[k], d)]));
}

/** `fetch` that gives up after `ms` milliseconds: the request is aborted and the promise rejects. */
export async function fetchWithin(ms, url, init = {}, fetchFn = fetch) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetchFn(url, { ...init, signal: ctl.signal });
  } finally {
    clearTimeout(timer);
  }
}

const failed = (status, error = "") => ({ status, error });

/**
 * Direct upload: asks POST /api/uploads for a presigned URL for each part (`{kind, blob}`), then PUTs each blob to its URL, all at once.
 * Returns `{uploads: [{id, kind}]}` for the submit, or `{status, error}` of the step that failed (status 0: no answer, or a timeout).
 * `init` is for every request (no credentials, no referrer).
 */
export async function uploadParts(parts, { origin, key, deviceId, init = {} }, fetchFn = fetch) {
  const files = parts.map((p) => ({ kind: p.kind, type: p.blob.type || "image/jpeg", bytes: p.blob.size }));
  const headers = { "X-Project-Key": key, "X-Device-Id": deviceId, "Content-Type": "application/json" };
  let res;
  try {
    res = await fetchWithin(sendTimeout(0), `${origin}/api/uploads`, { ...init, method: "POST", headers, body: JSON.stringify({ files }) }, fetchFn);
  } catch {
    return failed(0);
  }
  if (!res.ok) return failed(res.status, await res.json().then((j) => j.error, () => ""));
  const slots = await res.json().then((j) => j?.uploads, () => null);
  if (!Array.isArray(slots) || slots.length !== parts.length) return failed(500, "bad uploads answer");
  const puts = await Promise.all(parts.map(async (p, n) => {
    const { id, url, headers: sent } = slots[n] ?? {};
    if (typeof id !== "string" || typeof url !== "string") return failed(500, "bad uploads answer");
    try {
      const r = await fetchWithin(sendTimeout(p.blob.size), url, { ...init, method: "PUT", headers: sent, body: p.blob }, fetchFn);
      return r.ok ? null : failed(r.status, "upload failed");
    } catch {
      return failed(0);
    }
  }));
  return puts.find(Boolean) ?? { uploads: parts.map((p, n) => ({ id: slots[n].id, kind: p.kind })) };
}

/** The list thumb is optional: it goes with the letter only when it fits the server's `max_thumb_bytes` (more gets a 413 for the whole letter). */
export const thumbFits = (thumb, limits) => !!thumb && thumb.size <= limits.max_thumb_bytes;

// ---- when the floating button shows ----

const PRIVATE_V4 = /^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/;
/** Development, preview and staging hosts, where testers are expected. */
export function isStagingHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  if (h === "localhost" || h === "127.0.0.1" || h === "[::1]" || PRIVATE_V4.test(h) || /\.(localhost|test|local)$/.test(h)) return true;
  if (/\.(pages\.dev|vercel\.app|netlify\.app|workers\.dev)$/.test(h)) return true;
  return /^(staging|stage|dev|preview|test|qa)[.-]/.test(h);
}

/**
 * `?feedback` (or `=1`) turns tester mode on for this browser, `?feedback=0|off|false|no` turns it off;
 * otherwise the stored choice stays (null: never chosen).
 * @param {string | undefined} search
 * @param {boolean | null | undefined} stored
 * @returns {boolean | null}
 */
export function testerFlag(search, stored) {
  const v = new URLSearchParams(search || "").get("feedback");
  if (v === null) return stored ?? null;
  return !["0", "off", "false", "no"].includes(v.toLowerCase());
}

/**
 * data-button: "always", "never" or "auto" (default): on staging hosts and in tester mode;
 * a tester who switched it off (`?feedback=off`) does not see it, on staging hosts either.
 * @param {string | undefined} mode
 * @param {string} hostname
 * @param {boolean | null | undefined} tester
 */
export function showButton(mode, hostname, tester) {
  if (mode === "always") return true;
  if (mode === "never") return false;
  return tester ?? isStagingHost(hostname);
}

// ---- where the floating button sits: docked to a side edge at any height, moved by dragging (as in the React Native kit) ----

export const FAB_REST = 0.62; // default height of the button's centre, as a share of the viewport height
export const DRAG_SLOP = 10; // pointer movement below this (px) is a click, above it a drag

/** Click or drag: true once the pointer moved more than the slop. */
export const isDrag = (dx, dy, slop = DRAG_SLOP) => Math.hypot(dx, dy) > slop;

/** Where the button's centre was let go, to the nearest side edge and the centre height as a share of the viewport. */
export function snapFab(cx, cy, width, height) {
  const y = height > 0 ? Math.min(1, Math.max(0, cy / height)) : FAB_REST;
  return { side: cx < width / 2 ? "left" : "right", y: Math.round(y * 1000) / 1000 };
}

// A corner of the mailbox settings (widget.launcher.position) as the side and the height: y 0 and 1 sit at the safe-area edges (see .fab).
const CORNERS = { "top-left": { side: "left", y: 0 }, "top-right": { side: "right", y: 0 }, "bottom-left": { side: "left", y: 1 }, "bottom-right": { side: "right", y: 1 } };

/**
 * The position the tester left the button at (stored JSON), else the corner of the mailbox settings, else data-position (`left` or `right`) at the default height.
 * @param {string | null} stored
 * @param {string | null | undefined} position `top-left`, `top-right`, `bottom-left`, `bottom-right`, `left` or `right`
 * @returns {{ side: "left" | "right", y: number }}
 */
export function initialFab(stored, position) {
  try {
    const v = JSON.parse(stored ?? "null");
    if ((v?.side === "left" || v?.side === "right") && Number.isFinite(v.y) && v.y >= 0 && v.y <= 1) return { side: v.side, y: v.y };
  } catch {
    // not JSON: fall through to the default
  }
  if (Object.hasOwn(CORNERS, position ?? "")) return { ...CORNERS[position] };
  return { side: position === "left" ? "left" : "right", y: FAB_REST };
}

// ---- what is sent along ----

// A query name is secret when one of its words is listed (accessToken counts as access_token) or, with no separators, a long telling word is in it (sessionid).
const SECRET_WORDS = new Set(["token", "code", "key", "apikey", "secret", "session", "sessionid", "sid", "auth", "password", "pass", "pwd", "passwd", "otp", "signature", "sig", "email", "jwt", "ticket",
  "reset", "invite", "magic", "link", "credential", "credentials", "hash", "nonce", "state"]);
const SECRET_PARTS = /token|secret|passw|credential|signature|session|apikey|nonce|email/;
const secretName = (k) => {
  const name = k.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return name.split(/[^a-z0-9]+/).some((w) => SECRET_WORDS.has(w)) || SECRET_PARTS.test(name.replace(/[^a-z0-9]/g, ""));
};
// What a credential looks like in a path segment or a query value, whatever the name around it.
const JWT = /eyJ[\w-]*\.[\w-]+\.[\w-]*/;
const EMAIL = /[^\s@/]+@[^\s@]+\.[^\s@]{2,}/;
const TOKEN = [
  /^(?=.*\d)[0-9a-f]{16,}$/i, // object ids, hashes
  /^[0-9A-HJKMNP-TV-Z]{26}$/, // ULID
  /^(?=.*\d)(?=.*[a-zA-Z])[a-zA-Z0-9]{20,}$/, // Firestore-style ids (no dashes, so slugs stay)
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[\w-]{20,}$/, // base64url tokens with - and _
];
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
// Three or more short dashed words read as a slug ("Top-10-Homestay-Da-Lat-2024"), not a token.
const SLUG = /^[a-zA-Z0-9]{1,12}(?:-[a-zA-Z0-9]{1,12}){2,}$/;
const looksSecret = (v) => EMAIL.test(v) || JWT.test(v) || (!SLUG.test(v) && TOKEN.some((r) => r.test(v)));
const scrub = (params) => {
  for (const k of [...new Set(params.keys())]) {
    if (k.toLowerCase() === "feedback") params.delete(k);
    else if (secretName(k) || params.getAll(k).some(looksSecret)) params.set(k, "redacted");
  }
};
const cleanPath = (path) => path.split("/").map((s) => (looksSecret(decode(s)) ? ":id" : s)).join("/");
const HASH_ROUTE = /^#!?\//;

/** The page address without credentials, secrets in the query, the path or the fragment (kept only for #/ routes, cleaned too); null for anything but http and https. */
export function cleanUrl(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null; // mailto:, tel:, javascript: have no origin and may hold an address
  u.username = ""; u.password = "";
  scrub(u.searchParams);
  let hash = "";
  const m = HASH_ROUTE.exec(u.hash);
  if (m) {
    const r = new URL("http://x" + u.hash.slice(m[0].length - 1)); // "//" after the host would be read as a host, and throw
    scrub(r.searchParams);
    hash = m[0].slice(0, -1) + cleanPath(r.pathname) + r.search;
  }
  const search = u.searchParams.toString();
  return (u.origin + cleanPath(u.pathname) + (search ? "?" + search : "") + hash).slice(0, FIELD_MAX.url);
}

const NUMBER_OR_UUID = [/^\d+$/, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i];

/** Screen name from the address: the path (plus a #/ route) with ids folded to `:id`, so letters group by page. */
export function normalizeScreen(pathname, hash = "") {
  const m = HASH_ROUTE.exec(hash);
  const route = m ? hash.slice(m[0].length - 1).split(/[?#]/)[0] : "";
  const path = route ? String(pathname || "/").replace(/\/+$/, "") + route : String(pathname || "/");
  const segs = path.split("/").filter(Boolean).map((s) => { const d = decode(s); return NUMBER_OR_UUID.some((r) => r.test(d)) || looksSecret(d) ? ":id" : d; });
  return ("/" + segs.join("/")).slice(0, FIELD_MAX.screen);
}

const BROWSERS = [
  [/Edg(?:e|A|iOS)?\/(\d+)/, "Edge"],
  [/OPR\/(\d+)/, "Opera"],
  [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
  [/CocCoc\/(\d+)/, "Coc Coc"],
  [/(?:Chrome|CriOS)\/(\d+)/, "Chrome"],
  [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
  [/Version\/(\d+(?:\.\d+)?).*Safari/, "Safari"],
];
const IN_APP = [[/Zalo/i, "Zalo"], [/FBAN|FBAV|FB_IAB/, "Facebook"], [/Instagram/, "Instagram"], [/Line\//, "LINE"]];

/**
 * Browser and viewport for `device`, the OS for `os`, both from the user agent (in-app browsers are named, they are a common source of bugs).
 * @param {string} ua
 * @param {{ w?: number, h?: number, dpr?: number, touch?: number }} [view]
 * @returns {{ device: string, os: string | null }}
 */
export function describe(ua, { w, h, dpr = 1, touch = 0 } = {}) {
  const s = String(ua || "");
  const b = BROWSERS.find(([r]) => r.test(s));
  const app = IN_APP.find(([r]) => r.test(s));
  let browser = b ? `${b[1]} ${b[0].exec(s)[1]}` : "Browser";
  if (app) browser += ` (${app[1]} in-app)`;
  const ratio = Math.round(dpr * 100) / 100;
  const view = w && h ? ` · ${Math.round(w)}x${Math.round(h)}${ratio !== 1 ? ` @${ratio}x` : ""}` : "";
  const ios = /(?:iPhone|iPad|iPod).*? OS (\d+)[_.](\d+)/.exec(s);
  const android = /Android (\d+(?:\.\d+)?)/.exec(s);
  // ponytail: Windows and macOS versions are frozen in the user agent; read navigator.userAgentData high-entropy values if they ever matter.
  const os = ios ? `iOS ${ios[1]}.${ios[2]}`
    : android ? `Android ${android[1]}`
    : /Windows NT/.test(s) ? "Windows"
    : /CrOS/.test(s) ? "ChromeOS"
    : /Mac OS X/.test(s) ? (touch > 1 ? "iPadOS" : "macOS")
    : /Linux/.test(s) ? "Linux"
    : null;
  return { device: (browser + view).slice(0, FIELD_MAX.device), os };
}

const clip = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/**
 * The `meta` field of a submit; empty values are left out, every value fits the server's limits. `f.fields` (see fieldsToSend) goes along when it has a value.
 * @param {Record<string, unknown>} f
 * @returns {Record<string, any>}
 */
export function buildMeta(f, maxText = DEFAULT_LIMITS.max_text) {
  const meta = { kind: f.kind, text: String(f.text || "").trim().slice(0, maxText), platform: "web" };
  for (const k of Object.keys(FIELD_MAX)) { const v = clip(f[k], FIELD_MAX[k]); if (v !== undefined) meta[k] = v; }
  if (f.fields && Object.keys(f.fields).length) meta.fields = f.fields;
  return meta;
}

// ---- the form: what the mailbox asks for (GET /api/config), what the host page gives, what the reporter types ----
// The server checks the same rules (lib/fields.ts); the panel checks them first, so the reporter sees an error at the field before anything is sent.

const FIELD_MODES = ["hidden", "optional", "required"];
const FIELD_SOURCES = ["auto", "ask", "auto-or-ask"];
const FIELD_TYPES = ["text", "email", "phone", "textarea", "select"];
const POSITIONS = ["top-left", "top-right", "bottom-left", "bottom-right"];
/** The longest value of each type, in characters. */
export const FIELD_LIMITS = { text: 200, email: 254, phone: 40, textarea: 2000, select: 100 };
const FIELD_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FIELD_PHONE = /^(?=.*\d)[\d\s+\-()]+$/;
const COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const NOTE_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const FIELD_KEY = /^[a-z][a-zA-Z0-9_]{0,31}$/;
/** Who the reporter is, by the keys of Postbox.identify() (its `id` is the field `userId`). */
const WHO = ["name", "email", "phone", "organization", "role"];
/** A letter is from an identified person when one of these fields has a value (the setting access.allowAnonymous). */
export const IDENTITY_KEYS = ["userId", "email", "name"];

const own = (o, k) => (o && typeof o === "object" && Object.hasOwn(o, k) ? o[k] : undefined);
const line = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const color = (v) => (typeof v === "string" && COLOR.test(v) ? v : null);

/** What the widget does when GET /api/config fails: no reporter field, no override, today's button. */
export const NO_CONFIG = Object.freeze({
  fields: [], allowAnonymous: true, strings: {}, launcher: { position: null, label: null, background: null, text: null, hidden: false },
});

/** The part of GET /api/config that the widget uses. Every value is checked: one that does not pass is left out, so a bad answer cannot break the panel. */
export function readConfig(j) {
  const fields = [];
  const list = own(own(j, "form"), "fields");
  for (const f of Array.isArray(list) ? list.slice(0, 19) : []) {
    const key = own(f, "key"), type = own(f, "type");
    if (typeof key !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key) || !FIELD_TYPES.includes(type)) continue;
    if (!FIELD_MODES.includes(own(f, "mode")) || !FIELD_SOURCES.includes(own(f, "source"))) continue;
    const choices = type === "select" && Array.isArray(f.choices) ? f.choices.filter((c) => typeof c === "string" && c) : [];
    if (type === "select" && !choices.length) continue;
    fields.push({ key, label: line(f.label, 60), type, mode: f.mode, source: f.source, ...(type === "select" ? { choices } : {}) });
  }
  const widget = own(j, "widget"), L = own(widget, "launcher"), raw = own(widget, "strings");
  const strings = Object.fromEntries(raw && typeof raw === "object" ? Object.entries(raw).slice(0, 100).filter(([, v]) => typeof v === "string" && v) : []);
  const position = own(L, "position");
  return {
    fields, strings,
    allowAnonymous: own(own(j, "access"), "allowAnonymous") !== false,
    launcher: { position: POSITIONS.includes(position) ? position : null, label: line(own(L, "label"), 40), background: color(own(L, "background")), text: color(own(L, "text")), hidden: own(L, "hidden") === true },
  };
}

/** The widget's texts with the mailbox's overrides on top. A key is the path of a text (`send`, `errors.empty`); a key that names no text is ignored. */
export function withStrings(base, overrides = {}) {
  const out = structuredClone(base);
  for (const [path, text] of Object.entries(overrides)) {
    if (typeof text !== "string" || !text) continue;
    const names = path.split(".");
    const last = names.pop();
    let node = out;
    for (const n of names) node = node && Object.hasOwn(node, n) && node[n] && typeof node[n] === "object" ? node[n] : null;
    if (node && Object.hasOwn(node, last) && typeof node[last] === "string") node[last] = text;
  }
  return out;
}

/** The label of a field: its own, else the widget's text for a built-in field, else its key. */
export function fieldLabel(t, f) {
  if (f.label) return f.label;
  const builtIn = own(t.fields, f.key);
  return typeof builtIn === "string" ? builtIn : f.key;
}

const hostText = (v) => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "");

/** The values of `Postbox.identify(...)` by field key: `id` becomes `userId`. Text and numbers only; an empty value is left out. */
export function cleanIdentity(o) {
  const out = {};
  if (!o || typeof o !== "object") return out;
  for (const [key, v] of [["userId", o.id], ...WHO.map((k) => [k, o[k]])]) {
    const s = hostText(v).trim();
    if (s) out[key] = s;
  }
  return out;
}

/** The values of `Postbox.setContext(...)` by field key: `environment`, `appVersion`, `screen` and the custom keys of the form. Who the reporter is belongs to identify() and is dropped. An empty value stays, to clear a key. */
export function cleanContext(o) {
  const out = {};
  if (!o || typeof o !== "object" || Array.isArray(o)) return out;
  for (const [k, v] of Object.entries(o)) if (FIELD_KEY.test(k) && k !== "userId" && !WHO.includes(k)) out[k] = hostText(v).trim();
  return out;
}

/** `patch` (from cleanContext) over `page`: an empty value removes its key. */
export function mergeContext(page, patch) {
  const out = { ...page };
  for (const [k, v] of Object.entries(patch)) { if (v) out[k] = v; else delete out[k]; }
  return out;
}

/** A value as the server stores it: one line for every type but textarea, trimmed. */
export function fieldText(f, v) {
  const s = hostText(v);
  return (f.type === "textarea" ? s.replace(/\r\n?/g, "\n").replace(NOTE_CONTROL, "") : s.replace(CONTROL, " ")).trim();
}
const good = (f, v) => v.length <= FIELD_LIMITS[f.type] && (f.type === "email" ? FIELD_EMAIL.test(v) : f.type === "phone" ? FIELD_PHONE.test(v) : f.type === "select" ? !!f.choices?.includes(v) : true);

/** `required` for an empty required field, `invalid` for a value that fails the check of its type, else an empty text. */
export function fieldProblem(f, value) {
  const v = fieldText(f, value);
  return !v ? (f.mode === "required" ? "required" : "") : good(f, v) ? "" : "invalid";
}

/**
 * How the panel shows the fields. `fields` is the form of the mailbox, `host` the values the page gave by field key, `typed` what the reporter typed.
 * A hidden field is left out. A field is `auto` (the page's value, shown read-only) or asked (an input, filled from the page's value first).
 * A page value that fails the checks of its field counts as none.
 * @returns {{ key: string, label: string | null, type: string, choices?: string[], mode: string, source: string, auto: boolean, value: string }[]}
 */
export function planFields(fields, host = {}, typed = {}) {
  const plan = [];
  for (const f of fields) {
    if (f.mode === "hidden") continue;
    let given = fieldText(f, own(host, f.key));
    if (given && !good(f, given)) given = "";
    const auto = f.source === "auto" || (f.source === "auto-or-ask" && !!given);
    plan.push({ ...f, auto, value: auto ? given : Object.hasOwn(typed, f.key) ? typed[f.key] : given });
  }
  return plan;
}

/** What is wrong before the letter goes: `required` or `invalid` for a field that the reporter fills in, `host` for a required `auto` field that the page did not give. */
export function fieldProblems(plan) {
  const out = [];
  for (const p of plan) {
    const problem = fieldProblem(p, p.value);
    if (problem) out.push({ key: p.key, problem: p.auto ? "host" : problem });
  }
  return out;
}

/** The `fields` of a letter: the planned values that are not empty, by key, in the order of the form. */
export function fieldsToSend(plan) {
  const out = {};
  for (const p of plan) { const v = fieldText(p, p.value); if (v && good(p, v)) out[p.key] = v; }
  return out;
}

/** The key in `t.errors` for a problem of a field. */
export const problemKey = (type, problem) => (problem === "required" ? "required" : type === "email" || type === "phone" ? type : type === "select" ? "choice" : "invalid");

/** `missing field: email` and `invalid field: email` of the server as the field and the problem; null for any other answer. */
export function serverFieldProblem(status, error) {
  const m = status === 400 ? /^(missing|invalid) field: (\w+)$/.exec(error ?? "") : null;
  return m ? { key: m[2], problem: m[1] === "missing" ? "required" : "invalid" } : null;
}

/** The mailbox refuses anonymous letters and `fields` holds no value that says who sends this one. */
export const needsIdentity = (allowAnonymous, fields) => !allowAnonymous && !IDENTITY_KEYS.some((k) => fields[k]);

/** The origin of the Postbox server: the `endpoint` option when it is an absolute http(s) URL, else where the widget script came from. */
export function serverOrigin(endpoint, scriptSrc) {
  for (const u of [endpoint, scriptSrc]) {
    if (typeof u !== "string" || !u) continue;
    try {
      const url = new URL(u);
      if (/^https?:$/.test(url.protocol)) return url.origin;
    } catch { /* try the next */ }
  }
  return "";
}

// ---- the page around the note: recent errors and failed requests, the last steps, and the parts the tester marked ----

export const LOG_MAX = 20;
export const TRAIL_MAX = 10;
const LOG_TEXT = 300;

/** One readable line for anything thrown, rejected or logged. */
export function errText(v) {
  if (v && typeof v === "object" && "message" in v) return `${v.name || "Error"}: ${v.message}`.slice(0, LOG_TEXT);
  if (typeof v === "string") return v.slice(0, LOG_TEXT);
  try { return String(JSON.stringify(v) ?? v).slice(0, LOG_TEXT); } catch { return String(v).slice(0, LOG_TEXT); }
}

/** Keep the newest LOG_MAX entries. */
export function pushLog(list, entry, max = LOG_MAX) {
  list.push(entry);
  if (list.length > max) list.splice(0, list.length - max);
  return list;
}

/** Entries as sent: `at` (ms) becomes seconds before sending, so the server never depends on the tester's clock. */
export function logsForSend(list, now) {
  return list.map(({ at, ...e }) => ({ ...e, seconds_before: Math.max(0, Math.round((now - at) / 1000)) }));
}

// What the mailbox allows (diagnostics in GET /api/config): console is errors, rejections and console.error; network is failed requests and files.
const GROUP = { error: "console", rejection: "console", console: "console", resource: "network", request: "network" };
/** The most a mailbox may keep per group. Before the settings arrive the widget records up to this, so an early error is not lost. */
export const LOG_CEILING = { console: { enabled: true, max: 50 }, network: { enabled: true, max: 50 } };

/** The mailbox's diagnostics settings over the defaults (on, 20 of each); a value that is not valid keeps the default. */
export function readDiagnostics(j) {
  const o = j && typeof j === "object" ? j : {};
  const one = (v) => ({ enabled: typeof v?.enabled === "boolean" ? v.enabled : true, max: Number.isInteger(v?.max) && v.max >= 0 && v.max <= 50 ? v.max : LOG_MAX });
  return { console: one(o.console), network: one(o.network) };
}

/** Whether entries of this kind are recorded at all. */
export const logEnabled = (kind, diag) => { const d = diag[GROUP[kind]]; return !!d && d.enabled && d.max > 0; };

/** In place: drops the entries of a group that is off, and keeps the newest `max` of each group. */
export function trimLogs(list, diag) {
  const left = { console: diag.console.enabled ? diag.console.max : 0, network: diag.network.enabled ? diag.network.max : 0 };
  const keep = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const g = GROUP[list[i].kind];
    if (g && left[g] > 0) { left[g]--; keep.push(list[i]); }
  }
  list.splice(0, list.length, ...keep.reverse());
  return list;
}

/** The server keeps only this much of each string; more would only make the letter larger. */
export function fitLog(e) {
  const out = { ...e, message: String(e.message ?? "").slice(0, LOG_TEXT) };
  if (e.source) out.source = e.source.slice(0, LOG_TEXT);
  if (e.url) out.url = e.url.slice(0, 500);
  return out;
}

const REQUEST_ID_HEADERS = ["x-request-id", "cf-ray", "x-vercel-id"];
/** The id the server gave a response, from the first of these headers that is there and that the page may read (`get(name)` gives null for the others). */
export function requestId(get) {
  for (const name of REQUEST_ID_HEADERS) {
    const v = get(name);
    if (typeof v === "string" && /^[\w.:/+=-]{1,100}$/.test(v.trim())) return v.trim();
  }
  return undefined;
}

/** A failed request as it is logged: method, address, status, how long it took and the request id; never a body, a cookie or another header. `url` is already cleaned (cleanUrl). */
export const requestEntry = (method, url, status, message, ms, id) =>
  ({ kind: "request", method, url, status, message, duration_ms: Math.max(0, Math.round(ms)), ...(id ? { request_id: id } : {}) });

const PLAIN_ID = /^[A-Za-z][\w-]{0,63}$/;
/**
 * A CSS selector for an element: tag names with :nth-of-type where siblings share a tag, starting from the nearest
 * ancestor with a hand-written id; it stops as soon as `count(selector)` finds exactly one match.
 * Generated ids (React's :r1:, long numbers) are skipped, they change on every render.
 * @param {{ tagName: string, id?: string, parentElement: any, children?: any }} el
 * @param {(selector: string) => number} count
 */
export function cssPath(el, count) {
  const parts = [];
  for (let n = el; n && n.tagName && n.tagName.toUpperCase() !== "HTML"; n = n.parentElement) {
    const tag = n.tagName.toLowerCase();
    if (n.id && PLAIN_ID.test(n.id) && !/\d{4,}/.test(n.id)) parts.unshift(`#${n.id}`);
    else {
      const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [n];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
    }
    const sel = parts.join(" > ");
    if (count(sel) === 1) return sel;
  }
  return parts.join(" > ");
}

// aria-label, title, alt and placeholder are free text that can hold a name or an address, so they are not sent.
const SAFE_ATTRS = ["id", "class", "name", "type", "role", "href", "data-testid"];
/** The opening tag with a few telling attributes and never a value, for the agent to find the code: `<button class="pay" type="submit">`. A data-* value over 40 characters is not a test id. */
export function openingTag(tag, attrs) {
  const keep = attrs.filter(([k, v]) => SAFE_ATTRS.includes(k) && typeof v === "string" && v.trim() && !(k.startsWith("data-") && v.trim().length > 40))
    .map(([k, v]) => `${k}="${v.trim().replace(/\s+/g, " ").slice(0, 80).replace(/"/g, "&quot;")}"`);
  return `<${[tag.toLowerCase(), ...keep].join(" ")}>`.slice(0, 500);
}

/** Short name of an element for the picker label: `button.pay`, `#cart`. */
export function shortName(tag, id, classes = []) {
  if (id && PLAIN_ID.test(id)) return `#${id}`;
  return [tag.toLowerCase(), ...classes.filter((c) => /^[A-Za-z_-][\w-]*$/.test(c)).slice(0, 2)].join(".").slice(0, 60);
}

/** Name of a form field for the steps: its short name when the id is hand-written, else `input[name="email"]`, else its short name. */
export function fieldName(tag, id, classes = [], nameAttr = "") {
  if (id && PLAIN_ID.test(id)) return shortName(tag, id, classes);
  const name = String(nameAttr ?? "").replace(/["\\]/g, "").slice(0, 60);
  return name ? `${tag.toLowerCase()}[name="${name}"]` : shortName(tag, id, classes);
}

// ---- what is covered: always password and card fields and data-postbox-mask, and the mailbox's own selectors ----

/** Covered in the screenshot and left out of the text of marks and steps. No setting turns these off. */
export const FIXED_MASK = ['input[type="password"]', '[autocomplete^="cc-"]', "[data-postbox-mask]"];
/** The fixed selectors, then the mailbox's own (privacy.maskSelectors in GET /api/config); anything that is not text is dropped. */
export const maskList = (extra) => [...FIXED_MASK, ...(Array.isArray(extra) ? extra.filter((x) => typeof x === "string" && x.trim()) : [])];
// A selector this browser cannot parse throws: it is skipped, and the others still apply.
const anySelector = (list, test) => list.some((x) => { try { return test(x); } catch { return false; } });
/** Whether the element is covered by one of the selectors. */
export const matchesMask = (el, list) => anySelector(list, (x) => el.matches(x));
/** Whether the element holds a covered one, so its own text would include what is covered. */
export const holdsMask = (el, list) => anySelector(list, (x) => !!el.querySelector(x));
/** Every element under `root` that one of the selectors covers. */
export function maskedElements(root, list) {
  const found = new Set();
  for (const x of list) {
    try { root.querySelectorAll(x).forEach((el) => found.add(el)); } catch { /* an invalid selector covers nothing */ }
  }
  return [...found];
}

// ---- marks: the parts of the page the tester marked, numbered like their frames on the screenshot ----

export const MAX_MARKS = 9;
export const MAX_HIDES = 20; // boxes the tester can cover in the screenshot; they are not marks and stay in the browser
export const BADGE = 22; // px, the numbered circle at the top-left corner of a mark's frame

/** The box between where a drag started and where the pointer is, in whole viewport px. */
export function boxBetween(x0, y0, x1, y1) {
  return { x: Math.round(Math.min(x0, x1)), y: Math.round(Math.min(y0, y1)), w: Math.round(Math.abs(x1 - x0)), h: Math.round(Math.abs(y1 - y0)) };
}

/** The frame drawn for a mark: an element gets 4 px of room around it, an area is framed where it was dragged. */
export const frameOf = (m) => (m.type === "area" ? m.rect : { x: m.rect.x - 4, y: m.rect.y - 4, w: m.rect.w + 8, h: m.rect.h + 8 });

/**
 * Top-left of each mark's number, centred on a corner of its frame and kept inside the viewport: the top-left corner,
 * else the first corner that no earlier number covers, else further right along the top edge.
 */
export function placeBadges(frames, width, height, size = BADGE) {
  const keep = (v, max) => Math.min(Math.max(v, 2), Math.max(2, max - size - 2));
  const at = (x, y) => ({ x: keep(x - size / 2, width), y: keep(y - size / 2, height) });
  const placed = [];
  const free = (p) => placed.every((q) => Math.abs(p.x - q.x) >= size || Math.abs(p.y - q.y) >= size);
  for (const f of frames) {
    let p = [at(f.x, f.y), at(f.x + f.w, f.y), at(f.x, f.y + f.h), at(f.x + f.w, f.y + f.h)].find(free);
    for (let i = 1; !p; i++) { const q = at(f.x + i * (size + 2), f.y); if (free(q) || i >= 40) p = q; }
    placed.push(p);
  }
  return placed;
}

const EDITABLE = '[contenteditable]:not([contenteditable="false" i])';
/** A form field, an editable element (a rich editor or a chat box holds what the person typed) or an element holding one: its text is never recorded. */
export const holdsInput = (el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable === true || !!el.querySelector(EDITABLE);

/** Whether the element box `r` (a DOMRect) holds the dragged box `b`, with 1 px of slack for sub-pixel layout. */
export const holds = (r, b) => r.left <= b.x + 1 && r.top <= b.y + 1 && r.right >= b.x + b.w - 1 && r.bottom >= b.y + b.h - 1;

/** Whether two boxes `{x, y, w, h}` share any area (touching edges do not count). */
export const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const TRANSPARENT = /^transparent$|rgba\(.*,\s*0\)$|\/\s*0\)$/;
/** Shortest CSS shorthand of four values given top, right, bottom, left (or the corners from top-left clockwise). */
const box4 = ([a, b, c, d]) => (a === c && b === d ? (a === b ? a : `${a} ${b}`) : b === d ? `${a} ${b} ${c}` : `${a} ${b} ${c} ${d}`);
const SIDES = ["top", "right", "bottom", "left"];

/**
 * The look of an element in one line for the agent, at most 500 characters: font, color, background, padding, margin,
 * border, radius, display and opacity, leaving out what is zero, transparent or not drawn. `get(prop)` reads a computed value.
 * @param {(prop: string) => string} get
 */
export function styleSummary(get) {
  const family = get("font-family").split(",")[0].trim().replace(/^["']|["']$/g, "");
  const parts = [`font: ${get("font-weight")} ${get("font-size")}/${get("line-height")} ${family}`, `color: ${get("color")}`];
  const bg = get("background-color");
  if (!TRANSPARENT.test(bg)) parts.push(`background: ${bg}`);
  for (const k of ["padding", "margin"]) {
    const v = SIDES.map((s) => get(`${k}-${s}`));
    if (!v.every((x) => x === "0px")) parts.push(`${k}: ${box4(v)}`);
  }
  const edges = SIDES.map((s) => [get(`border-${s}-width`), get(`border-${s}-style`), get(`border-${s}-color`)]);
  const lines = edges.map((e) => e.join(" "));
  const drawn = edges.map(([w, st]) => w !== "0px" && st !== "none");
  if (lines.every((l) => l === lines[0])) { if (drawn[0]) parts.push(`border: ${lines[0]}`); }
  else SIDES.forEach((s, i) => { if (drawn[i]) parts.push(`border-${s}: ${lines[i]}`); });
  const radius = ["top-left", "top-right", "bottom-right", "bottom-left"].map((c) => get(`border-${c}-radius`));
  if (!radius.every((x) => x === "0px")) parts.push(`border-radius: ${box4(radius)}`);
  parts.push(`display: ${get("display")}`);
  const opacity = get("opacity");
  if (parseFloat(opacity) < 1) parts.push(`opacity: ${opacity}`);
  return parts.join("; ").slice(0, 500);
}

/** Which message to show for a failed send: status 0 is a network failure or timeout. */
export function errorKey(status, error) {
  if (status === 0) return "offline";
  if (status === 429) return "rate";
  if (status === 403 && error === "identify required") return "identify";
  if (status === 401 || status === 403) return "setup";
  if (status === 413) return error === "text too long" ? "textLong" : "tooLarge";
  if (status === 415) return "badImage";
  if (status === 400 && error === "text is required") return "empty";
  return "server";
}

// ---- words ----

export const STRINGS = {
  en: {
    button: "Send feedback", move: "drag to move", title: "Send feedback", close: "Close",
    consent: "Your note, a screenshot of this page, any images you add and the parts of the page you mark go to the team that builds this site. With them go this page's address, your browser, system, screen size and language, the page's recent errors, your last clicks on it (never what you type) and a random device id kept in this browser. Images are deleted after {days} days.",
    consentOk: "OK, continue",
    kinds: { bug: "Bug", idea: "Idea", other: "Other" }, kindLabel: "Kind",
    placeholder: "What happened, or what would help?", textLabel: "Your note",
    include: "Include screenshot", capturing: "Taking a screenshot…",
    shotFailed: "Could not capture this page. Paste or add a screenshot instead.",
    addImage: "Add image", paste: "or paste", remove: "Remove image", screenshot: "Screenshot of this page", image: "Image",
    drop: "Drop images to add them", full: "No more images can be added.",
    context: "Sent along", logs: "recent errors\u00a0({n})", steps: "your last steps\u00a0({n})",
    mark: "Mark the problem", markMore: "Mark more", markHelp: "Click a part or drag a box", markHelpTouch: "Tap a part or drag a box",
    markFull: "Up to {n} marks", undo: "Undo", markDone: "Done", area: "Area in", removeMark: "Remove mark {n}",
    markMode: "Mark", hideMode: "Hide", hideHelp: "Click or drag over what to hide", hideHelpTouch: "Tap or drag over what to hide",
    hideFull: "Up to {n} hidden areas", unhide: "Show again", hidden: "Hidden from the screenshot ({n})",
    send: "Send", sending: "Sending…", sent: "Sent. Thank you!", sentRef: "Letter #{id}",
    errors: {
      empty: "Write a few words first.", offline: "Could not reach the server. Check the connection and try again.",
      rate: "You have sent a lot in the last hour. Try again later.", setup: "Feedback is not set up correctly on this site.",
      tooLarge: "The images are too large. Remove one and try again.", textLong: "The note is too long.",
      badImage: "This image cannot be used. Add a JPEG or PNG.", server: "Something went wrong on the server. Try again.",
      identify: "Sign in to this site first, then send your feedback.", hostMissing: "This site did not give a value that is needed: {name}.",
      required: "Fill in this field.", email: "Enter a valid email address.", phone: "Enter a valid phone number.",
      choice: "Choose one of the options.", invalid: "This value cannot be used.",
    },
    required: "required", choose: "Choose\u2026",
    fields: { name: "Name", email: "Email", phone: "Phone", organization: "Organization", role: "Role", userId: "User ID", environment: "Environment", appVersion: "App version", screen: "Screen" },
  },
  vi: {
    button: "Gửi góp ý", move: "kéo để di chuyển", title: "Gửi góp ý", close: "Đóng",
    consent: "Ghi chú, ảnh chụp trang này, ảnh bạn thêm và các phần của trang bạn đánh dấu sẽ được gửi cho đội làm website. Gửi kèm: địa chỉ trang này, trình duyệt, hệ điều hành, kích thước màn hình và ngôn ngữ của bạn, các lỗi gần đây của trang, các thao tác gần nhất của bạn trên trang (không gồm nội dung bạn gõ) và một mã thiết bị ngẫu nhiên lưu trong trình duyệt này. Ảnh được xoá sau {days} ngày.",
    consentOk: "Đồng ý, tiếp tục",
    kinds: { bug: "Lỗi", idea: "Ý tưởng", other: "Khác" }, kindLabel: "Loại",
    placeholder: "Có gì chưa ổn, hoặc điều gì sẽ giúp bạn?", textLabel: "Ghi chú của bạn",
    include: "Kèm ảnh màn hình", capturing: "Đang chụp màn hình…",
    shotFailed: "Không chụp được trang này. Hãy dán hoặc thêm ảnh chụp.",
    addImage: "Thêm ảnh", paste: "hoặc dán", remove: "Xoá ảnh", screenshot: "Ảnh chụp trang này", image: "Ảnh",
    drop: "Thả ảnh vào đây để thêm", full: "Đã đủ số ảnh tối đa.",
    context: "Gửi kèm", logs: "lỗi gần đây\u00a0({n})", steps: "thao tác gần đây\u00a0({n})",
    mark: "Đánh dấu chỗ có vấn đề", markMore: "Đánh dấu thêm", markHelp: "Bấm chọn một phần hoặc kéo để khoanh vùng", markHelpTouch: "Chạm chọn một phần hoặc kéo để khoanh vùng",
    markFull: "Tối đa {n} dấu", undo: "Hoàn tác", markDone: "Xong", area: "Vùng trong", removeMark: "Bỏ dấu {n}",
    markMode: "Đánh dấu", hideMode: "Che", hideHelp: "Bấm hoặc kéo qua chỗ cần che", hideHelpTouch: "Chạm hoặc kéo qua chỗ cần che",
    hideFull: "Che tối đa {n} vùng", unhide: "Bỏ che", hidden: "Đã che khỏi ảnh ({n})",
    send: "Gửi", sending: "Đang gửi…", sent: "Đã gửi. Cảm ơn bạn!", sentRef: "Mã thư #{id}",
    errors: {
      empty: "Hãy viết vài chữ trước đã.", offline: "Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.",
      rate: "Bạn đã gửi khá nhiều trong một giờ qua. Hãy thử lại sau.", setup: "Góp ý chưa được cài đúng trên website này.",
      tooLarge: "Ảnh quá lớn. Bỏ bớt một ảnh rồi thử lại.", textLong: "Ghi chú quá dài.",
      badImage: "Không dùng được ảnh này. Hãy thêm ảnh JPEG hoặc PNG.", server: "Máy chủ gặp lỗi. Hãy thử lại.",
      identify: "Hãy đăng nhập vào trang này trước, rồi gửi góp ý.", hostMissing: "Trang này chưa cung cấp một giá trị cần thiết: {name}.",
      required: "Hãy điền ô này.", email: "Hãy nhập địa chỉ email hợp lệ.", phone: "Hãy nhập số điện thoại hợp lệ.",
      choice: "Hãy chọn một trong các lựa chọn.", invalid: "Không dùng được giá trị này.",
    },
    required: "bắt buộc", choose: "Chọn\u2026",
    fields: { name: "Họ tên", email: "Email", phone: "Số điện thoại", organization: "Tổ chức", role: "Vai trò", userId: "Mã người dùng", environment: "Môi trường", appVersion: "Phiên bản ứng dụng", screen: "Màn hình" },
  },
};

/**
 * The first of data-lang, the page's <html lang> and the browser's languages that the widget speaks (the whole tag such
 * as `zh-tw` first, then its language such as `zh`), else English. A language it does not speak passes to the next one.
 */
export function pickLang(dataLang, htmlLang, navLangs = []) {
  for (const l of [dataLang, htmlLang, ...navLangs]) {
    if (typeof l !== "string" || !l.trim()) continue;
    const tag = l.trim().toLowerCase().replace(/_/g, "-");
    for (const k of [tag, tag.split("-")[0]]) if (Object.hasOwn(STRINGS, k)) return k; // hasOwn: "constructor" is no language
  }
  return "en";
}
