// What the web widget sends about the page besides the note: recent errors and failed requests (`logs`), the
// parts of the page the tester marked (`marks`) and their last steps on the page (`trail`). All are optional extras, so a
// bad value is dropped, never a reason to refuse the letter; every string is cut to a fixed length.

export const LOG_KINDS = ["error", "rejection", "console", "resource", "request"] as const;
export type Log = {
  kind: (typeof LOG_KINDS)[number]; message: string; source?: string; method?: string; url?: string; status?: number; seconds_before: number;
  /** Requests only: how long the answer took, and the id the server gave it (a response header such as x-request-id). */
  duration_ms?: number; request_id?: string;
};
/** The two diagnostics settings (lib/settings.ts) and the kinds each one covers: console (what the page threw or logged), network (what failed to load). */
export const LOG_GROUPS = { error: "console", rejection: "console", console: "console", resource: "network", request: "network" } as const;
export type LogCaps = Record<"console" | "network", { enabled: boolean; max: number }>;
/** A part of the page the tester marked: an element they clicked, or an area they dragged (its selector is the smallest element around it). */
export type Mark = { type: "element" | "area"; selector: string; html?: string; text?: string; style?: string; rect?: { x: number; y: number; w: number; h: number } };

/** One step of the tester before sending: a page opened or left, an element clicked, a field changed (never its value). */
export const STEP_KINDS = ["load", "navigate", "click", "change"] as const;
export type Step = { kind: (typeof STEP_KINDS)[number]; name?: string; text?: string; url?: string; seconds_before: number };

export const MAX_MARKS = 9;
const MAX_TRAIL = 10;

// Postgres refuses NUL and half of a surrogate pair (a cut through an emoji) in json and text, so a letter holding one was
// lost with a 500; a line break in a one-line value could start a forged heading in a brief.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const NOTE_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g; // a note keeps its tabs and line breaks
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const wellFormed = (s: string) => s.replace(LONE, "\uFFFD");
// Characters a person cannot see but an agent reads (tags, zero width, bidi, filler). An emoji sequence is matched first and kept whole,
// so its ZWJ, skin tone and FE0F survive; a ZWJ or FE0F anywhere else is dropped. Same regex in packages/cli/src/index.ts and public/lib.js (test/context.test.ts checks the three).
export const INVISIBLE = /\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?(?:\u200D\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?)*|[0-9#*]\uFE0F\u20E3|[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFF8\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;
export const stripInvisible = (s: string) => s.replace(INVISIBLE, (m) => (/^[\p{Extended_Pictographic}0-9#*]/u.test(m) ? m : ""));
/** A one-line value as stored: controls and line breaks become spaces, invisible characters go, half characters become U+FFFD. */
export const oneLine = (s: string) => wellFormed(stripInvisible(s).replace(CONTROL, " "));
/** The tester's note as stored: line breaks normalised, other controls and invisible characters dropped, half characters become U+FFFD. */
export const noteText = (s: string) => wellFormed(stripInvisible(s).replace(/\r\n?/g, "\n").replace(NOTE_CONTROL, ""));
/** Trimmed one-line text cut to `max` (the cut itself can split a pair, so it is made whole again); at most 3 bytes per character. */
const cut = (v: unknown, max: number) => {
  const s = typeof v === "string" ? wellFormed(oneLine(v).trim().slice(0, max)) : "";
  return s || undefined;
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const REQUEST_ID = /^[\w.:/+=-]{1,100}$/;

/** Valid entries only, oldest first, of each group the newest `max` (none when it is off); null when nothing valid is left. */
export function cleanLogs(v: unknown, caps: LogCaps): Log[] | null {
  if (!Array.isArray(v)) return null;
  const left = { console: caps.console.enabled ? caps.console.max : 0, network: caps.network.enabled ? caps.network.max : 0 };
  const out: Log[] = [];
  for (let i = v.length - 1; i >= 0 && (left.console > 0 || left.network > 0); i--) { // newest first, so the cap keeps the newest
    const x = v[i];
    if (!isObj(x) || !LOG_KINDS.includes(x.kind as Log["kind"])) continue;
    const group = LOG_GROUPS[x.kind as Log["kind"]];
    if (left[group] <= 0) continue;
    const message = cut(x.message, 300) ?? (x.kind === "request" ? "" : undefined);
    const seconds = Number(x.seconds_before);
    if (message === undefined || !Number.isFinite(seconds) || seconds < 0) continue;
    const e: Log = { kind: x.kind as Log["kind"], message, seconds_before: Math.min(86_400, Math.round(seconds)) };
    const source = cut(x.source, 300), url = cut(x.url, 500), method = cut(x.method, 10), id = cut(x.request_id, 100);
    if (source) e.source = source;
    if (url) e.url = url;
    if (method && /^[A-Za-z]+$/.test(method)) e.method = method.toUpperCase();
    if (Number.isInteger(x.status) && (x.status as number) >= 0 && (x.status as number) <= 999) e.status = x.status as number;
    if (Number.isInteger(x.duration_ms) && (x.duration_ms as number) >= 0) e.duration_ms = Math.min(3_600_000, x.duration_ms as number);
    if (id && REQUEST_ID.test(id)) e.request_id = id;
    left[group]--;
    out.push(e);
  }
  return out.length ? out.reverse() : null;
}

const coord = (v: unknown, min: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(100_000, Math.max(min, Math.round(v))) : null);

/**
 * Valid marks only, in order, at most 9 (null when none); a selector is required, the tag, text, style and box are optional.
 * `legacy` is the single `element` that widgets from before marks send (still cached in open tabs).
 */
export function cleanMarks(v: unknown, legacy?: unknown): Mark[] | null {
  const list = Array.isArray(v) ? v : isObj(legacy) ? [{ ...legacy, type: "element" }] : [];
  const out: Mark[] = [];
  for (const x of list.slice(0, MAX_MARKS)) {
    if (!isObj(x)) continue;
    const selector = cut(x.selector, 500);
    if (!selector) continue;
    const m: Mark = { type: x.type === "area" ? "area" : "element", selector };
    const html = cut(x.html, 500), t = cut(x.text, 200), style = cut(x.style, 500);
    if (html) m.html = html;
    if (t) m.text = t;
    if (style) m.style = style;
    const r = isObj(x.rect) ? x.rect : {};
    const rect = { x: coord(r.x, -100_000), y: coord(r.y, -100_000), w: coord(r.w, 0), h: coord(r.h, 0) };
    if (Object.values(rect).every((n) => n !== null)) m.rect = rect as Mark["rect"];
    out.push(m);
  }
  return out.length ? out : null;
}

/** Valid steps only, oldest first, newest 10; a page step needs a url, a click or change a name; null when nothing valid is left. */
export function cleanTrail(v: unknown): Step[] | null {
  if (!Array.isArray(v)) return null;
  const out: Step[] = [];
  for (const x of v.slice(-MAX_TRAIL)) {
    if (!isObj(x) || !STEP_KINDS.includes(x.kind as Step["kind"])) continue;
    const kind = x.kind as Step["kind"], seconds = Number(x.seconds_before);
    const name = cut(x.name, 120), text = cut(x.text, 80), url = cut(x.url, 500);
    if (!Number.isFinite(seconds) || seconds < 0 || !(kind === "load" || kind === "navigate" ? url : name)) continue;
    const s: Step = { kind, seconds_before: Math.min(86_400, Math.round(seconds)) };
    if (name) s.name = name;
    if (text) s.text = text;
    if (url) s.url = url;
    out.push(s);
  }
  return out.length ? out : null;
}
