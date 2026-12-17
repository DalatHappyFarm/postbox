// Postbox web widget: floating button, feedback panel, viewport screenshot, submit. Loaded by /widget.js.
// Everything lives in one shadow root, styled through a constructed stylesheet and the CSSOM only,
// so it works under a strict CSP (no inline styles, no innerHTML) and the page's CSS cannot reach it.
import {
  STRINGS, DEFAULT_LIMITS, MAX_EDGE, JPEG_QUALITY, THUMB_EDGE, THUMB_QUALITY,
  pickLang, readLimits, fetchWithin, uploadParts, showButton, testerFlag, initialFab, snapFab, isDrag, cleanUrl, normalizeScreen, describe, buildMeta, errorKey, sendTimeout, slotsLeft, makePhotos, resizeDims, thumbFits,
  errText, pushLog, logsForSend, LOG_CEILING, readDiagnostics, logEnabled, trimLogs, fitLog, requestId, requestEntry, maskList, matchesMask, holdsMask, maskedElements, cssPath, openingTag, holdsInput, shortName, fieldName, TRAIL_MAX, MAX_MARKS, MAX_HIDES, BADGE, boxBetween, frameOf, placeBadges, holds, overlaps, styleSummary, TRANSPARENT,
  FIELD_LIMITS, NO_CONFIG, readConfig, withStrings, fieldLabel, cleanIdentity, cleanContext, mergeContext, planFields, fieldProblems, fieldsToSend, problemKey, serverFieldProblem, needsIdentity, serverOrigin,
} from "./lib.js";

const KINDS = ["bug", "idea", "other"];
const CAPTURE_TIMEOUT_MS = 15_000;
const CONFIG_TIMEOUT_MS = 2_500; // the panel opens without the mailbox's settings after this
const SHIFT = "data-postbox-shift";
const RED = "#e5484d";
const MASK_PAD = 4;
const GREY = "#8e8e93"; // what covers a secret, in the screenshot and on the page while marking
// What is covered (lib.js maskList): password and card fields and data-postbox-mask always, then the mailbox's selectors once the settings are read.
let masks = maskList();
let policyKnown = false; // false until GET /api/config answered or failed: until then no text of an element is sent
const KEY = { consent: "postbox.consent.v4", device: "postbox.device-id.v1", tester: "postbox.tester.v1", draft: "postbox.draft.v1:", fab: "postbox.button-position.v1" };

// localStorage can be missing or throw (private mode, blocked site data): fall back to memory for this page.
const memory = new Map();
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return memory.get(k) ?? null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { memory.set(k, v); } },
  del: (k) => { try { localStorage.removeItem(k); } catch { memory.delete(k); } },
};

function deviceId() {
  let id = store.get(KEY.device);
  if (!id) {
    // getRandomValues works on plain http too (a site opened by LAN IP), randomUUID does not.
    id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    store.set(KEY.device, id);
  }
  return id;
}

// ---------- DOM helpers (no innerHTML, so Trusted Types pages work) ----------

function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
}
const ICONS = {
  bubble: "M5 4.5h14A1.5 1.5 0 0 1 20.5 6v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5z",
  close: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  plus: "M12 5.5v13M5.5 12h13",
  check: "M5.5 12.5l4 4 9-9.5",
  target: "M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4M12 6.5a5.5 5.5 0 1 1 0 11a5.5 5.5 0 1 1 0-11z",
};
function icon(name) {
  const NS = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", ICONS[name]);
  s.append(p);
  return s;
}

const CSS = `
:host { all: initial; }
:host { --bg: #fff; --fg: #1f1f21; --muted: #6e6e73; --line: #e3e3e1; --soft: #f3f3f2; --focus: #1868db; --danger: #c4314b; --ok: #2f8f4e;
  --fab: #1f1f21; --fab-fg: #fff; --shadow: 0 12px 40px rgba(0,0,0,.16), 0 2px 8px rgba(0,0,0,.08); --lift: 0 18px 48px rgba(0,0,0,.24), 0 4px 12px rgba(0,0,0,.12);
  --scrim: rgba(0,0,0,.14); color-scheme: light; }
:host([data-postbox-theme="dark"]) { --bg: #1c1c1e; --fg: #f2f2f3; --muted: #a1a1a6; --line: #3a3a3c; --soft: #2c2c2e; --focus: #5b9bff; --danger: #ff6b81; --ok: #4cc777;
  --fab: #f2f2f3; --fab-fg: #1f1f21; --shadow: 0 12px 40px rgba(0,0,0,.55); --lift: 0 18px 48px rgba(0,0,0,.7); --scrim: rgba(0,0,0,.4); color-scheme: dark; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.fab, .panel { font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; color: var(--fg);
  letter-spacing: normal; word-spacing: normal; text-transform: none; text-align: start; text-indent: 0; text-shadow: none; white-space: normal;
  visibility: visible; direction: ltr; -webkit-font-smoothing: antialiased; }
svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; flex: none; }
button, input, textarea, select { font: inherit; color: inherit; }
button { cursor: pointer; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); border: 0; white-space: nowrap; }

/* Docked to a side edge; --pb-y is the height of its centre as a share of the viewport, kept inside the safe area. */
.fab { position: fixed; z-index: 2147483647; right: calc(12px + env(safe-area-inset-right, 0px)); bottom: auto;
  top: clamp(calc(env(safe-area-inset-top, 0px) + 12px), calc(var(--pb-y, .62) * 100% - 22px), calc(100% - env(safe-area-inset-bottom, 0px) - 56px));
  width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; display: grid; place-items: center;
  background: var(--fab); color: var(--fab-fg); box-shadow: var(--shadow); opacity: .9; transition: opacity .15s, transform .15s, box-shadow .15s;
  touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
.fab:hover { opacity: 1; transform: translateY(-1px); }
.fab:active { transform: scale(.96); }
.fab.left { right: auto; left: calc(12px + env(safe-area-inset-left, 0px)); }
.fab.dragging { opacity: 1; transform: scale(1.08); box-shadow: var(--lift); cursor: grabbing; }
.fab.away { opacity: 0; pointer-events: none; }
.fab.typing { visibility: hidden; }
.fab svg { width: 22px; height: 22px; }
.fab.pill { width: auto; padding: 0 16px 0 12px; border-radius: 22px; display: flex; align-items: center; gap: 8px; }
.fab .lbl { font-size: 14px; font-weight: 600; white-space: nowrap; }

.panel { position: fixed; margin: 0; padding: 0; inset: auto calc(20px + env(safe-area-inset-right, 0px)) calc(20px + env(safe-area-inset-bottom, 0px)) auto;
  width: min(380px, calc(100vw - 40px)); max-height: calc(100dvh - 40px); border: 1px solid var(--line); border-radius: 16px;
  background: var(--bg); box-shadow: var(--shadow); display: flex; flex-direction: column; overflow: hidden; }
.panel:not([open]) { display: none; }
.panel.left { inset: auto auto calc(20px + env(safe-area-inset-bottom, 0px)) calc(20px + env(safe-area-inset-left, 0px)); }
.panel::backdrop { background: var(--scrim); }
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 10px 4px 18px; }
h2 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -.01em; }
.x { width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%; display: grid; place-items: center; background: transparent; color: var(--muted); }
.x:hover { background: var(--soft); color: var(--fg); }
.body { padding: 8px 18px 18px; overflow: auto; display: flex; flex-direction: column; gap: 12px; }
.body p { margin: 0; }
.body > * { flex-shrink: 0; } /* a long form scrolls; it does not squeeze the screenshot */

.kinds { display: flex; gap: 2px; margin: 0; padding: 2px; border: 0; border-radius: 10px; background: var(--soft); min-width: 0; }
.kinds label { flex: 1; position: relative; }
.kinds input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.kinds span { display: block; padding: 6px 8px; border-radius: 8px; text-align: center; font-weight: 500; color: var(--muted); }
.kinds input:checked + span { background: var(--bg); color: var(--fg); box-shadow: 0 1px 3px rgba(0,0,0,.14); }
.kinds input:focus-visible + span { outline: 2px solid var(--focus); outline-offset: 1px; }

textarea { display: block; width: 100%; min-height: 96px; max-height: 40vh; resize: vertical; margin: 0; padding: 10px 12px; line-height: 1.45;
  border: 1px solid var(--line); border-radius: 10px; background: var(--bg); }
textarea::placeholder { color: var(--muted); opacity: 1; }
textarea:focus { outline: 2px solid var(--focus); outline-offset: -1px; border-color: transparent; }
textarea[aria-invalid="true"], textarea[aria-invalid="true"]:focus { border-color: var(--danger); }
textarea[aria-invalid="true"]:focus { outline-color: var(--danger); }

.fields { display: grid; gap: 12px; }
.field { min-width: 0; }
.field label { display: block; margin: 0 0 4px; font-size: 13px; font-weight: 500; }
.field .req { color: var(--danger); }
.fld { display: block; width: 100%; height: 40px; margin: 0; padding: 0 12px; line-height: 1.45; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); }
select.fld { padding: 0 8px; }
textarea.fld { height: auto; min-height: 64px; max-height: 30vh; padding: 8px 12px; resize: vertical; }
.fld:focus { outline: 2px solid var(--focus); outline-offset: -1px; border-color: transparent; }
.fld[aria-invalid="true"], .fld[aria-invalid="true"]:focus { border-color: var(--danger); }
.fld[aria-invalid="true"]:focus { outline-color: var(--danger); }
.field .err { margin: 4px 0 0; }
.auto { display: flex; gap: 8px; font-size: 13px; line-height: 20px; }
.auto .k { flex: none; width: 7em; color: var(--muted); overflow-wrap: anywhere; }
.auto .v { min-width: 0; overflow-wrap: anywhere; }

.shot { height: 150px; border: 1px solid var(--line); border-radius: 10px; background: var(--soft); display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); place-items: center; overflow: hidden; }
.shot img { display: block; width: 100%; height: 100%; object-fit: contain; transition: opacity .15s; }
.shot.off img { opacity: .3; }
.shot .note { padding: 0 16px; color: var(--muted); font-size: 13px; text-align: center; }
.shot.wait { background: linear-gradient(100deg, var(--soft) 30%, var(--bg) 50%, var(--soft) 70%) 0 0 / 300% 100%; animation: shimmer 1.4s linear infinite; }
@keyframes shimmer { to { background-position: -150% 0; } }
.check { display: flex; align-items: center; gap: 8px; width: fit-content; cursor: pointer; user-select: none; }
.check input { width: 16px; height: 16px; margin: 0; accent-color: var(--fg); cursor: pointer; }

.tiles { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.tile { position: relative; width: 56px; height: 56px; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; background: var(--soft); }
.tile img { display: block; width: 100%; height: 100%; object-fit: cover; }
.tile button { position: absolute; top: 3px; right: 3px; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 50%; display: grid; place-items: center;
  background: rgba(0,0,0,.62); color: #fff; }
.tile button svg { width: 14px; height: 14px; stroke-width: 2.2; }
.add { display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 12px; border: 1px dashed var(--muted); border-radius: 8px;
  background: transparent; font-weight: 500; }
.add:hover:not(:disabled) { background: var(--soft); }
.add:disabled { opacity: .45; cursor: default; }
.add svg { width: 16px; height: 16px; }
.hint { color: var(--muted); font-size: 13px; }
@media (pointer: coarse) { .hint { display: none; } }

.ctx { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.notice { white-space: pre-line; overflow-wrap: anywhere; }
.marking { display: grid; justify-items: start; gap: 6px; min-width: 0; }
.marks { display: grid; gap: 2px; width: 100%; margin: 0; padding: 0; list-style: none; }
.marks li { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; }
.marks .what { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.marks b { font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
.marks .x { width: 28px; height: 28px; }
.marks .x svg { width: 16px; height: 16px; }
.num { flex: none; display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 50%; background: #e5484d; color: #fff;
  font: 600 12px/1 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; font-variant-numeric: tabular-nums; box-shadow: 0 0 0 1.5px #fff; }
.marks .num { width: 20px; height: 20px; font-size: 11px; box-shadow: none; }
.muted { margin: 0; color: var(--muted); font-size: 13px; }

.layer { position: fixed; inset: 0; z-index: 2147483646; cursor: crosshair; touch-action: pinch-zoom; direction: ltr;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
.mk { position: fixed; pointer-events: none; border: 2px solid #e5484d; border-radius: 4px; background: rgba(229, 72, 77, .08); box-shadow: 0 0 0 1px rgba(255, 255, 255, .8); }
.mk.area { border-style: dashed; border-radius: 2px; }
.mk.draft { background: rgba(229, 72, 77, .14); }
.layer .num { position: fixed; cursor: pointer; }
.layer .num:hover { font-size: 0; }
.layer .num:hover::after { content: "×"; font-size: 17px; line-height: 1; }
.layer .hide { position: fixed; padding: 0; border: 0; border-radius: 0; background: #8e8e93; }
.hl { position: fixed; pointer-events: none; border: 2px solid #e5484d; border-radius: 4px; background: rgba(229, 72, 77, .1);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, .8); transition: left .06s, top .06s, width .06s, height .06s; }
.hl-label { position: absolute; left: -2px; bottom: 100%; margin-bottom: 4px; max-width: 60vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  padding: 2px 6px; border-radius: 4px; background: #e5484d; color: #fff; font: 600 11px/16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.hl.low .hl-label { bottom: auto; top: 100%; margin: 4px 0 0; }
.pickbar { position: fixed; top: calc(12px + env(safe-area-inset-top, 0px)); left: 50%; transform: translateX(-50%); cursor: default;
  display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; width: max-content; max-width: calc(100vw - 24px); padding: 6px 6px 6px 16px; border-radius: 22px;
  background: var(--fab); color: var(--fab-fg); box-shadow: var(--shadow); font: 500 14px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  transition: opacity .15s; }
.pickbar span { flex: 1 1 auto; min-width: 0; }
.pickbar button { flex: none; height: 32px; border: 0; border-radius: 16px; padding: 0 14px; background: color-mix(in srgb, currentColor 16%, transparent); color: inherit; font-weight: 600; }
.pickbar button:disabled { opacity: .4; cursor: default; }
.pickbar .seg { flex: none; display: flex; gap: 2px; padding: 2px; border-radius: 16px; background: color-mix(in srgb, currentColor 16%, transparent); }
.pickbar .seg button { height: 28px; padding: 0 12px; background: transparent; }
.pickbar .go, .pickbar .seg [aria-pressed="true"] { background: var(--fab-fg); color: var(--fab); }
.pickbar.faint { opacity: .2; }
@media (prefers-reduced-motion: reduce) { .hl, .pickbar { transition: none; } }
.err { color: var(--danger); font-size: 13px; }
.err.note { margin-top: -6px; } /* under the note, closer than the gap between the fields */
.primary { width: 100%; height: 44px; border: 0; border-radius: 10px; background: var(--fg); color: var(--bg); font-size: 15px; font-weight: 600; }
.primary:hover:not(:disabled) { opacity: .9; }
.primary:disabled { opacity: .55; cursor: default; }
.done { display: grid; justify-items: center; gap: 10px; padding: 18px 0 8px; text-align: center; font-weight: 500; }
.done .mark { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: var(--ok); color: #fff; }
.done svg { width: 24px; height: 24px; stroke-width: 2.4; }
.done .ref { margin-top: -6px; color: var(--muted); font-weight: 400; font-variant-numeric: tabular-nums; user-select: text; -webkit-user-select: text; }
.panel.drag::after { content: attr(data-drop); position: absolute; inset: 8px; display: grid; place-items: center; padding: 16px; text-align: center;
  border: 2px dashed var(--focus); border-radius: 12px; background: var(--bg); font-weight: 600; pointer-events: none; }

@media (max-width: 520px) {
  .panel, .panel.left { inset: auto 0 0 0; width: 100%; max-width: none; max-height: 92dvh; border-width: 1px 0 0; border-radius: 16px 16px 0 0;
    padding-bottom: env(safe-area-inset-bottom, 0px); }
  .panel::backdrop { background: rgba(0,0,0,.32); }
}
/* iOS Safari zooms the page when a field under 16px gets focus, and the panel then runs off the screen. */
@media (pointer: coarse) { textarea, input, select { font-size: 16px; } }
@media (prefers-reduced-motion: reduce) { .fab, .shot img { transition: none; } .shot.wait { animation: none; } }
`;

// ---------- images ----------

function encode(canvas, quality) {
  return new Promise((res, rej) => {
    try { canvas.toBlob((b) => (b ? res(b) : rej(new Error("encode failed"))), "image/jpeg", quality); } catch (e) { rej(e); }
  });
}

/** Any image the browser can decode, as a JPEG at most `max` px on the long edge, on white (no black where it was transparent). */
async function toJpeg(blob, max, quality) {
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" }).catch(() => createImageBitmap(blob));
  const { w, h: hh } = resizeDims(bmp.width, bmp.height, max);
  const c = h("canvas", { width: w, height: hh });
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, hh);
  g.drawImage(bmp, 0, 0, w, hh);
  bmp.close?.();
  return encode(c, quality);
}

function pageBackground() {
  const a = getComputedStyle(document.documentElement).backgroundColor;
  const b = document.body ? getComputedStyle(document.body).backgroundColor : "";
  return !TRANSPARENT.test(a) ? a : b && !TRANSPARENT.test(b) ? b : "#ffffff";
}
/** Whether a CSS color is dark, read back through a 1 px canvas so any syntax (oklch, color()) works. */
function isDark(color) {
  const g = h("canvas", { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  if (!g) return false;
  g.fillStyle = "#fff";
  g.fillStyle = color;
  g.fillRect(0, 0, 1, 1);
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
  return 0.2126 * r + 0.7152 * gr + 0.0722 * b < 110;
}

/** Sticky boxes render at their place in the flow in a clone, so remember how far each one is pushed right now. */
function markSticky(skip) {
  const marked = [];
  const walk = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n === skip ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  // ponytail: one getComputedStyle per element; cap or index by selector if a huge page makes opening slow.
  for (let n = walk.nextNode(); n && marked.length < 50; n = walk.nextNode()) {
    const pos = getComputedStyle(n).position;
    if (pos !== "sticky" && pos !== "-webkit-sticky") continue;
    const now = n.getBoundingClientRect();
    // Measured static in the same task, restored through the CSSOM: nothing paints, and no style attribute is parsed (strict CSP).
    const hadStyle = n.hasAttribute("style");
    const prev = n.style.getPropertyValue("position"), prio = n.style.getPropertyPriority("position");
    n.style.setProperty("position", "static", "important");
    const flow = n.getBoundingClientRect();
    if (prev) n.style.setProperty("position", prev, prio); else n.style.removeProperty("position");
    if (!hadStyle && !n.style.length) n.removeAttribute("style");
    const dx = now.left - flow.left, dy = now.top - flow.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    n.setAttribute(SHIFT, `${dx} ${dy}`);
    marked.push(n);
  }
  return marked;
}

let snapModule = null;
let dataImages = null;
/** The page draws through a data: image; when its CSP blocks those the result would be blank, so it counts as a failed capture. */
const dataImagesAllowed = () => (dataImages ??= new Promise((res) => {
  const img = new Image();
  img.onload = () => res(true);
  img.onerror = () => res(false);
  img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
}));

/** The visible part of the page without the widget, secrets covered; `k` is canvas px per viewport px. */
async function capture(host) {
  const de = document.documentElement;
  const W = de.clientWidth || innerWidth, H = de.clientHeight || innerHeight;
  const sx = scrollX, sy = scrollY;
  const covered = maskedElements(document, masks).map((e) => e.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < H && r.left < W);
  const marked = markSticky(host);
  const bodyTransform = document.body ? getComputedStyle(document.body).transform : "none";
  const bg = pageBackground();
  try {
    if (!(await dataImagesAllowed())) throw new Error("the page's img-src does not allow data: images");
    snapModule ??= import(new URL("snap.js", import.meta.url).href);
    const { domToCanvas } = await snapModule;
    const scale = Math.min(devicePixelRatio || 1, MAX_EDGE / Math.max(W, H));
    let timer;
    const canvas = await Promise.race([
      domToCanvas(de, {
        width: W, height: H, scale, backgroundColor: bg, timeout: 5000,
        // <head> would carry a <meta> CSP into the image (blocking every inline style there); <noscript> shows in an image, which runs no script.
        filter: (n) => n !== host && n.nodeName !== "HEAD" && n.nodeName !== "NOSCRIPT",
        // Inner scroll boxes (app shells) keep their scroll position.
        features: { restoreScrollPosition: true },
        // The root is shifted by the page scroll with relative positioning, which (unlike a transform) keeps fixed boxes on screen.
        style: { position: "relative", top: `${-sy}px`, left: `${-sx}px` },
        onCloneEachNode: (c) => { if (c.tagName === "INPUT" && String(c.getAttribute("type")).toLowerCase() === "password") c.setAttribute("value", ""); },
        onCloneNode: (root) => {
          // restoreScrollPosition also translates <body> for the page scroll; the root shift already does that.
          const body = root.querySelector?.("body");
          if (body) body.style.setProperty("transform", bodyTransform);
          for (const el of root.querySelectorAll?.(`[${SHIFT}]`) ?? []) {
            const [dx, dy] = el.getAttribute(SHIFT).split(" ");
            el.removeAttribute(SHIFT);
            for (const [k, v] of [["position", "relative"], ["top", `${dy}px`], ["left", `${dx}px`], ["bottom", "auto"], ["right", "auto"]]) el.style.setProperty(k, v, "important");
          }
        },
      }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("capture timed out")), CAPTURE_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
    const out = h("canvas", { width: canvas.width, height: canvas.height });
    const g = out.getContext("2d");
    g.fillStyle = bg;
    g.fillRect(0, 0, out.width, out.height);
    g.drawImage(canvas, 0, 0);
    const k = canvas.width / W;
    g.fillStyle = GREY;
    // Glyphs (descenders, italics) can paint outside their element's box, so the cover reaches MASK_PAD px past it.
    for (const r of covered) {
      const x = Math.floor((r.left - MASK_PAD) * k), y = Math.floor((r.top - MASK_PAD) * k);
      g.fillRect(x, y, Math.ceil((r.right + MASK_PAD) * k) - x, Math.ceil((r.bottom + MASK_PAD) * k) - y);
    }
    return { canvas: out, k, w: W, h: H };
  } finally {
    for (const n of marked) n.removeAttribute(SHIFT);
  }
}

/** The screenshot with the hidden boxes filled in, then each mark's frame and number. */
function drawMarks(base, entries) {
  const { k } = base;
  const c = h("canvas", { width: base.canvas.width, height: base.canvas.height });
  const g = c.getContext("2d");
  g.drawImage(base.canvas, 0, 0);
  g.fillStyle = GREY;
  for (const { rect: r } of entries.filter((m) => m.type === "hide")) {
    const x = Math.floor(r.x * k), y = Math.floor(r.y * k); // rounded outwards: no edge pixel of a secret stays
    g.fillRect(x, y, Math.ceil((r.x + r.w) * k) - x, Math.ceil((r.y + r.h) * k) - y);
  }
  const marks = entries.filter((m) => m.type !== "hide");
  const badges = placeBadges(marks.map(frameOf), base.w, base.h);
  marks.forEach((m, n) => {
    const f = frameOf(m);
    g.strokeStyle = RED;
    g.lineWidth = Math.max(2, Math.round(3 * k));
    g.setLineDash(m.type === "area" ? [8 * k, 5 * k] : []);
    g.strokeRect(f.x * k, f.y * k, f.w * k, f.h * k);
    const b = badges[n];
    const r = (BADGE / 2) * k, cx = b.x * k + r, cy = b.y * k + r;
    g.setLineDash([]);
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fillStyle = RED;
    g.fill();
    g.lineWidth = 1.5 * k;
    g.strokeStyle = "#fff";
    g.stroke();
    g.fillStyle = "#fff";
    g.font = `600 ${Math.round(12 * k)}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(String(n + 1), cx, cy + 0.5 * k);
  });
  return c;
}

/** Inside a masked part, also across the shadow roots of the page's components. */
function inMask(el) {
  for (let n = el; n; n = n.parentElement ?? n.getRootNode().host) if (matchesMask(n, masks)) return true;
  return false;
}

/** Visible text on one line; nothing for a form field or editable element, for anything inside a masked part or for an element holding one. */
function visibleText(el, max) {
  if (!policyKnown || holdsInput(el) || inMask(el) || holdsMask(el, masks)) return "";
  // A container's innerText includes its masked parts; textContent also has hidden and script text, so only SVG uses it.
  return (el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

// ---------- the page's recent errors and failed requests, and the tester's last steps ----------

/**
 * Records uncaught errors, unhandled rejections, console.error, resources that did not load and requests that failed
 * (fetch and XMLHttpRequest, status 400 and up or no answer) with how long they took and the id the server gave them, URLs cleaned like the page address.
 * Starts at load with the most a mailbox may keep; `apply(diagnostics)` then sets what the mailbox allows (a group that is off stops and drops what it holds, `max` keeps the newest).
 * Also the tester's last TRAIL_MAX steps: the page opened, page changes, clicks and changed fields, never a typed value or a key.
 * Started only where the button shows (tester mode, staging hosts), so ordinary visitors of a live site run none of it.
 * Requests to Postbox itself and anything during a screenshot (the library fetches images and fonts) are left out.
 */
function recorder(postbox, host) {
  const list = [];
  const trail = [];
  let quiet = 0;
  let diag = LOG_CEILING;
  const add = (e) => {
    if (quiet || !logEnabled(e.kind, diag)) return;
    list.push({ ...fitLog(e), at: Date.now() });
    trimLogs(list, diag);
  };
  const abs = (u) => { try { return cleanUrl(new URL(String(u), location.href).href) ?? undefined; } catch { return undefined; } };
  const mine = (u) => { try { return new URL(String(u), location.href).origin === postbox; } catch { return false; } };
  addEventListener("error", (e) => {
    if (e instanceof ErrorEvent) add({ kind: "error", message: e.message || errText(e.error), source: e.filename ? `${abs(e.filename)}:${e.lineno}:${e.colno}` : undefined });
    else if (e.target instanceof Element) {
      const u = e.target.currentSrc || e.target.src || e.target.href;
      if (u && !mine(u)) add({ kind: "resource", message: `<${e.target.tagName.toLowerCase()}> did not load`, url: abs(u) });
    }
  }, true);
  addEventListener("unhandledrejection", (e) => add({ kind: "rejection", message: errText(e.reason) }));
  const consoleError = console.error;
  console.error = function (...a) { add({ kind: "console", message: a.map(errText).join(" ") }); return consoleError.apply(this, a); };
  const f = globalThis.fetch;
  if (typeof f === "function") {
    globalThis.fetch = function (input, init) {
      const url = input instanceof Request ? input.url : String(input);
      const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
      const t0 = performance.now();
      const p = f.call(globalThis, input, init);
      if (mine(url)) return p;
      // The page gets the same answer or the same rejection; a rejection it leaves unhandled still reports as one.
      return p.then(
        (r) => { if (!r.ok) add(requestEntry(method, abs(r.url || url), r.status, r.statusText || "", performance.now() - t0, requestId((n) => r.headers.get(n)))); return r; },
        (err) => { if (err?.name !== "AbortError") add(requestEntry(method, abs(url), 0, errText(err), performance.now() - t0)); throw err; });
    };
  }
  const X = globalThis.XMLHttpRequest?.prototype;
  if (X) {
    const seen = new WeakMap();
    const open = X.open, send = X.send;
    // apply(arguments): passing an explicit undefined for `async` would make the request synchronous.
    X.open = function (method, url) { seen.set(this, { method: String(method).toUpperCase(), url: String(url) }); return open.apply(this, arguments); };
    X.send = function () {
      const m = seen.get(this);
      if (m && !mine(m.url)) {
        const t0 = performance.now();
        const ms = () => performance.now() - t0;
        this.addEventListener("load", () => { if (this.status >= 400) add(requestEntry(m.method, abs(this.responseURL || m.url), this.status, this.statusText || "", ms(), requestId((n) => this.getResponseHeader(n)))); });
        this.addEventListener("error", () => add(requestEntry(m.method, abs(m.url), 0, "network error", ms())));
        this.addEventListener("timeout", () => add(requestEntry(m.method, abs(m.url), 0, "timeout", ms())));
      }
      return send.apply(this, arguments);
    };
  }

  // Steps: these listeners only look, they never stop, cancel or change an event, and the history calls return what the page's own do.
  const step = (e) => pushLog(trail, { ...e, at: Date.now() }, TRAIL_MAX);
  let lastUrl = cleanUrl(location.href);
  if (lastUrl) step({ kind: "load", url: lastUrl });
  const moved = () => {
    const now = cleanUrl(location.href);
    if (now && now !== lastUrl) { lastUrl = now; step({ kind: "navigate", url: now }); }
  };
  for (const m of ["pushState", "replaceState"]) {
    const original = history[m];
    history[m] = function () { const r = original.apply(this, arguments); try { moved(); } catch { /* never the page's problem */ } return r; };
  }
  addEventListener("popstate", moved);
  addEventListener("hashchange", moved);
  let labelled = null; // the control a label click also clicks, so one press is one step
  addEventListener("click", (e) => {
    const path = e.composedPath();
    const first = path.find((n) => n instanceof Element);
    if (!first || path.includes(host)) return;
    const el = first.closest('a, button, [role="button"], input, select, textarea, label, summary') ?? first;
    if (labelled && el === labelled.el && Date.now() - labelled.at < 500) { labelled = null; return; }
    labelled = el instanceof HTMLLabelElement && el.control ? { el: el.control, at: Date.now() } : null;
    const text = visibleText(el, 60);
    step({ kind: "click", name: shortName(el.tagName, el.id, [...el.classList]), ...(text ? { text } : {}) });
  }, true);
  addEventListener("change", (e) => {
    const el = e.target;
    if (!(el instanceof Element) || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || e.composedPath().includes(host)) return;
    step({ kind: "change", name: fieldName(el.tagName, el.id, [...el.classList], el.getAttribute("name") ?? "") });
  }, true);
  return {
    list, trail,
    apply: (d) => { diag = d; trimLogs(list, diag); },
    quietly: async (task) => { quiet++; try { return await task(); } finally { quiet--; } },
  };
}

// ---------- widget ----------

export function start(script, queue = [], init = {}) {
  const d = { ...script.dataset, ...init }; // Postbox.init({ key, endpoint, button, position, ... }) replaces the data- attributes of the tag
  const key = d.key;
  const origin = serverOrigin(d.endpoint, script.src);
  let t = STRINGS.en; // set by applyLang
  const fetchInit = { credentials: "omit", referrerPolicy: "no-referrer" }; // the cleaned URL is sent in meta, never the raw one in Referer

  const saved = store.get(KEY.tester);
  const tester = testerFlag(location.search, saved === "1" ? true : saved === "0" ? false : null);
  if (tester !== null) store.set(KEY.tester, tester ? "1" : "0");
  // What the host page gave by field key, in memory only (never in localStorage); `typed` is what the reporter typed, for this page view.
  let who = {}; // Postbox.identify()
  let page = {}; // Postbox.setContext()
  const typed = {};
  let limits = null;
  const loadLimits = () => {
    limits ??= fetch(`${origin}/api/limits`, fetchInit).then((r) => (r.ok ? r.json() : null)).then(readLimits).catch(() => { limits = null; return { ...DEFAULT_LIMITS }; });
    return limits;
  };

  // The mailbox settings this part of the widget reads: the extra mask selectors, the notice, the image retention and the diagnostics caps.
  // Until they arrive, only the fixed masks apply. A call that fails is tried again at the next open or send, and meanwhile
  // the widget takes no screenshot (it cannot tell what the mailbox masks) and sends no element text; the recorder keeps 20 entries of each group.
  let cfg = NO_CONFIG; // the form, launcher and texts of GET /api/config, once it has answered
  let notice = null;
  let imageDays = 90;
  let config = null; // the call in flight, or null: not called yet, or the last one failed

  const host = h("div", { "data-postbox": "" });
  // The page's CSS still reaches the host element itself; keep it out of the layout whatever the page says about divs.
  host.style.setProperty("display", "contents", "important");
  const root = host.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(CSS);
  root.adoptedStyleSheets = [sheet];
  let dragged = false; // the click that ends a drag must not open the panel; a keyboard click (detail 0) always does
  const fabLabel = h("span", { class: "lbl", hidden: true });
  const fab = h("button", {
    class: "fab", type: "button",
    onclick: (/** @type {MouseEvent} */ e) => { if (e.detail === 0 || !dragged) open(); },
  }, icon("bubble"), fabLabel);
  const visible = showButton(d.button || "auto", location.hostname, tester);
  fab.hidden = true; // shown when the mailbox's settings have answered, so a hidden launcher never flashes
  const rec = visible ? recorder(origin, host) : null;
  const dlg = h("dialog", { class: "panel", "aria-labelledby": "pb-title" });
  root.append(fab, dlg);
  // Picked on every open (sites switch language without a reload); the host's lang reaches screen readers.
  const applyLang = () => {
    const lang = pickLang(d.lang, document.documentElement.lang, navigator.languages || [navigator.language]);
    t = withStrings(STRINGS[lang], cfg.strings);
    host.lang = lang;
    const name = cfg.launcher.label ?? t.button;
    fab.title = `${name} · ${t.move}`;
    fab.setAttribute("aria-label", name);
    dlg.setAttribute("data-drop", t.drop);
  };
  applyLang();
  // A press, focus move, key or scroll inside the widget never reaches the page: its open dialogs, sheets and popovers
  // would take it for one outside and close before the screenshot (Radix and most libraries listen on document in the
  // bubble phase), and its scroll lock would block scrolling in the panel. The widget's own listeners sit inside the
  // shadow root and run first; its document listeners only need the page's events.
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click", "focusin", "focusout", "keydown", "keyup", "wheel", "touchmove"]) {
    host.addEventListener(type, (e) => e.stopPropagation());
  }
  // Radix takes Esc in the capture phase, closes its top layer and cancels the key, so the panel stayed open: Esc from
  // inside the widget stops before any page listener. The dialog still closes (a default action), and the widget's only
  // keydown listener (Cmd or Ctrl+Enter in the note) never needs Esc. While marking, every key is the widget's.
  addEventListener("keydown", (e) => {
    if (marking && !host.isConnected) stopMarking(); // the page removed the widget: give it its keys back
    else if (marking) markKey(e);
    else if (e.key === "Escape" && e.composedPath().includes(host)) e.stopImmediatePropagation();
  }, true);
  // On <html>, not <body>: libraries that swap the body on navigation (Turbo, pjax) keep the widget.
  document.documentElement.append(host);

  // ---------- the floating button: docked to a side edge, dragged to any height, kept per site ----------
  let pos = initialFab(store.get(KEY.fab), d.position);
  const place = () => {
    for (const el of [fab, dlg]) el.classList.toggle("left", pos.side === "left"); // the panel opens on the button's side
    fab.style.setProperty("--pb-y", String(pos.y));
  };
  place();

  /** The mailbox's launcher and texts (widget.launcher, widget.strings). The tester's own drag still wins over the mailbox's position, which wins over data-position. */
  const applyConfig = () => {
    const L = cfg.launcher;
    fab.hidden = !visible || L.hidden;
    fab.classList.toggle("pill", !!L.label);
    fabLabel.hidden = !L.label;
    fabLabel.textContent = L.label ?? "";
    for (const [prop, v] of [["--fab", L.background], ["--fab-fg", L.text]]) { if (v) fab.style.setProperty(prop, v); else fab.style.removeProperty(prop); }
    pos = initialFab(store.get(KEY.fab), L.position ?? d.position);
    place();
    applyLang();
  };
  /** Resolves true when the settings were read, false when they could not be. Never rejects. When it fails the widget works as it did before: no reporter field, no override. */
  const loadConfig = () => (config ??= (() => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    return fetch(`${origin}/api/config`, { ...fetchInit, headers: { "X-Project-Key": key }, signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null)
      .finally(() => clearTimeout(timer))
      .then((j) => {
        if (!j || typeof j !== "object") { config = null; cfg = NO_CONFIG; if (!policyKnown) rec?.apply(readDiagnostics()); applyConfig(); return false; }
        cfg = readConfig(j);
        masks = maskList(j.privacy?.maskSelectors);
        notice = typeof j.privacy?.notice === "string" && j.privacy.notice.trim() ? j.privacy.notice : null;
        imageDays = Number.isInteger(j.privacy?.imageRetentionDays) && j.privacy.imageRetentionDays > 0 ? j.privacy.imageRetentionDays : 90;
        policyKnown = true;
        rec?.apply(readDiagnostics(j.diagnostics));
        applyConfig();
        if (dlg.open && S.step === "consent") render(readDraft().text || ""); // the first panel may open before the answer
        else if (dlg.open && S.step === "form") paintFields();
        return true;
      });
  })());
  setTimeout(applyConfig, CONFIG_TIMEOUT_MS); // a slow answer must not keep the button away; the answer applies when it comes
  if (visible) loadConfig(); // only where the button shows; a visitor of a live site costs no request until the panel opens (the panel then reads it)
  /** @type {{ id: number, x: number, y: number, moving: boolean } | null} */
  let drag = null;
  fab.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moving: false };
    dragged = false;
    fab.setPointerCapture(e.pointerId); // keeps the events coming over iframes and outside the window
  });
  fab.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moving && !isDrag(dx, dy)) return;
    drag.moving = true;
    fab.classList.add("dragging");
    fab.style.setProperty("translate", `${dx}px ${dy}px`);
  });
  const drop = (/** @type {PointerEvent} */ e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = drag.moving;
    drag = null;
    if (!moved) return;
    dragged = true;
    const centre = () => { const r = fab.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
    const from = centre();
    pos = snapFab(from.x, from.y, innerWidth, innerHeight);
    store.set(KEY.fab, JSON.stringify(pos));
    fab.classList.remove("dragging");
    fab.style.removeProperty("translate");
    place();
    // Glide from where it was let go to its place on the edge.
    const to = centre();
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      fab.animate([{ translate: `${from.x - to.x}px ${from.y - to.y}px` }, { translate: "0 0" }], { duration: 220, easing: "cubic-bezier(.2, .8, .2, 1)" });
    }
  };
  fab.addEventListener("pointerup", drop);
  fab.addEventListener("pointercancel", drop);

  // On a phone the keyboard owns the bottom of the screen while the tester types into the page: the button steps aside, as in the kit.
  const coarse = matchMedia("(pointer: coarse)");
  const KEYBOARD = /^(text|search|email|url|tel|number|password)$/;
  const typing = () => {
    let a = document.activeElement;
    if (a === host) return false; // our own panel
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    return a instanceof HTMLElement && (a.isContentEditable || a instanceof HTMLTextAreaElement || (a instanceof HTMLInputElement && KEYBOARD.test(a.type)));
  };
  const syncTyping = () => fab.classList.toggle("typing", coarse.matches && typing());
  document.addEventListener("focusin", syncTyping);
  document.addEventListener("focusout", () => setTimeout(syncTyping)); // activeElement settles after focusout

  const theme = () => host.setAttribute("data-postbox-theme", d.theme === "dark" || d.theme === "light" ? d.theme : isDark(pageBackground()) ? "dark" : "light");
  theme();

  // ---------- state ----------
  // shot: the JPEG as sent ("pending", "failed" or a Blob); base: the screenshot taken on open, which marks are drawn on.
  // pics: the images added by the tester ({ blob, url }); a new set for each opening, so a pick that ends after the panel was closed cannot reach the next one.
  const newPics = () => makePhotos(() => paintTiles());
  const S = { step: "form", kind: "bug", shot: null, shotTask: null, base: null, baseTask: null, include: true, pics: newPics(), marks: [], ctx: null, busy: false, run: 0 };
  let ui = {};
  const draftKey = KEY.draft + key;
  const readDraft = () => { try { return JSON.parse(store.get(draftKey) || "{}") || {}; } catch { return {}; } };
  const saveDraft = () => { const text = ui.text?.value ?? ""; if (text.trim()) store.set(draftKey, JSON.stringify({ kind: S.kind, text })); else store.del(draftKey); };
  const shotOk = () => S.shot instanceof Blob;
  const slots = async () => slotsLeft((await loadLimits()).max_attachments, S.include && S.shot !== "failed", S.pics.items.length + S.pics.busy);

  function context() {
    const { device, os } = describe(navigator.userAgent, { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, touch: navigator.maxTouchPoints });
    return {
      url: cleanUrl(location.href), screen: page.screen || normalizeScreen(location.pathname, location.hash),
      device, os, locale: navigator.language, build: d.build, app_version: page.appVersion || d.version, device_id: deviceId(),
    };
  }

  function open(kind) {
    if (marking || S.opening) return; // Postbox.open() from the page while the tester marks, or while the mailbox's settings load
    if (dlg.open) { if (KINDS.includes(kind)) setKind(kind); ui.text?.focus(); return; }
    theme();
    const run = ++S.run;
    S.ctx = context();
    const draft = readDraft();
    S.kind = KINDS.includes(kind) ? kind : KINDS.includes(draft.kind) ? draft.kind : "bug";
    S.include = true; S.pics = newPics(); S.busy = false; S.marks = [];
    S.at = { x: scrollX, y: scrollY }; // where the screenshot was taken; marking happens at the same place
    shoot(); // measured before the panel opens; the clone itself skips the widget
    loadLimits();
    loadConfig();
    S.step = store.get(KEY.consent) === "1" ? "form" : "consent";
    // The form depends on the mailbox's settings, which are read once (the screenshot is taken meanwhile); the panel opens at once when they are here.
    const show = () => {
      S.opening = false;
      if (run !== S.run) return;
      applyLang();
      render(draft.text || "");
      fab.classList.add("away"); // under the scrim anyway; still focusable, so closing can give it focus back
      dlg.showModal();
    };
    if (policyKnown) show();
    else { S.opening = true; Promise.race([loadConfig(), new Promise((r) => setTimeout(r, CONFIG_TIMEOUT_MS))]).then(show); }
  }

  /** Taken once on open; marks are drawn on it, so a toast gone by the time marking is done stays in the picture. */
  function shoot() {
    const run = S.run;
    S.base = null; S.shot = "pending";
    const task = () => (rec ? rec.quietly(() => capture(host)) : capture(host));
    // The mailbox's mask selectors must be known before anything is measured: a secret must not reach the picture.
    const ready = () => loadConfig().then((ok) => { if (!ok) throw new Error("the mailbox settings could not be read"); return task(); });
    S.baseTask = (policyKnown ? task() : ready()).then(
      (c) => { if (run === S.run) S.base = c; },
      (e) => console.warn("Postbox: screenshot failed.", e));
    redraw();
  }

  /** The JPEG as sent: the screenshot with the current marks. */
  function redraw() {
    const run = S.run;
    const marks = S.marks.map(({ type, rect }) => ({ type, rect }));
    const task = S.shotTask = S.baseTask
      .then(() => (S.base ? encode(drawMarks(S.base, marks), JPEG_QUALITY) : null))
      .catch((e) => { console.warn("Postbox: screenshot failed.", e); return null; })
      .then((b) => {
        if (run !== S.run || task !== S.shotTask) return;
        if (S.shotUrl) URL.revokeObjectURL(S.shotUrl);
        S.shot = b ?? "failed"; S.shotUrl = b ? URL.createObjectURL(b) : null;
        paintShot(); paintTiles();
      });
  }

  function close() { if (dlg.open) dlg.close(); }
  dlg.addEventListener("close", () => {
    if (S.marking) return; // closed only while the tester marks the page; everything stays
    fab.classList.remove("away");
    S.run++;
    clearTimeout(S.doneTimer);
    if (S.shotUrl) URL.revokeObjectURL(S.shotUrl);
    S.pics.items.forEach((i) => URL.revokeObjectURL(i.url));
    S.shot = S.shotUrl = S.base = null; S.pics = newPics(); S.marks = [];
    dlg.replaceChildren();
    ui = {};
  });
  // A click on the scrim closes, like a sheet, unless marks or images would be lost.
  dlg.addEventListener("click", (e) => {
    if (e.target !== dlg || S.marks.length || S.pics.items.length || S.pics.busy) return;
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
  });

  function setKind(k) { S.kind = k; for (const r of ui.kinds ?? []) r.checked = r.value === k; saveDraft(); }
  function setError(msg) { if (!ui.err) return; ui.err.textContent = msg || ""; ui.err.hidden = !msg; }
  /** "Write a few words first." sits right under the note and describes it; the shared line above Send is for everything else. */
  function setNoteError(msg) {
    if (!ui.noteErr) return;
    ui.noteErr.textContent = msg || "";
    ui.noteErr.hidden = !msg;
    if (msg) ui.text.setAttribute("aria-invalid", "true");
    else ui.text.removeAttribute("aria-invalid");
  }

  function render(text) {
    const head = h("div", { class: "head" }, h("h2", { id: "pb-title" }, t.title), h("button", { class: "x", type: "button", title: t.close, "aria-label": t.close, onclick: close }, icon("close")));
    let body;
    if (S.step === "consent") {
      body = h("div", { class: "body" }, h("p", {}, t.consent.replace("{days}", String(imageDays))), notice ? h("p", { class: "notice" }, notice) : null, h("button", {
        class: "primary", type: "button", autofocus: true,
        onclick: () => { store.set(KEY.consent, "1"); S.step = "form"; render(text); ui.text.focus(); },
      }, t.consentOk));
    } else if (S.step === "done") {
      body = h("div", { class: "body" }, h("div", { class: "done", role: "status" }, h("span", { class: "mark" }, icon("check")), t.sent,
        S.sentId ? h("span", { class: "ref" }, t.sentRef.replace("{id}", String(S.sentId))) : null));
    } else {
      body = form(text);
    }
    dlg.replaceChildren(head, body);
  }

  function form(text) {
    ui.kinds = KINDS.map((k) => h("input", { type: "radio", name: "kind", value: k, checked: S.kind === k, onchange: () => setKind(k) }));
    ui.text = h("textarea", {
      id: "pb-text", rows: 4, maxLength: DEFAULT_LIMITS.max_text, placeholder: t.placeholder, value: text, autofocus: true, "aria-describedby": "pb-text-err",
      oninput: () => { saveDraft(); setError(""); setNoteError(""); },
      onkeydown: (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } },
    });
    loadLimits().then((l) => { if (ui.text) ui.text.maxLength = l.max_text; });
    ui.noteErr = h("p", { class: "err note", id: "pb-text-err", hidden: true });
    ui.shot = h("div", { class: "shot" });
    ui.include = h("input", { type: "checkbox", checked: S.include, onchange: () => { S.include = ui.include.checked; paintShot(); paintTiles(); } });
    ui.includeRow = h("label", { class: "check" }, ui.include, t.include);
    ui.tiles = h("div", { class: "tiles" });
    ui.file = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true, onchange: () => { addFiles(ui.file.files); ui.file.value = ""; } });
    ui.marks = h("div", { class: "marking" });
    ui.fields = h("div", { class: "fields", hidden: true });
    ui.inputs = {};
    ui.err = h("p", { class: "err", role: "alert", hidden: true });
    ui.send = h("button", { class: "primary", type: "submit" }, t.send);
    const c = S.ctx;
    const f = h("form", { class: "body", novalidate: true, onsubmit: (e) => { e.preventDefault(); send(); } },
      h("fieldset", { class: "kinds" }, h("legend", { class: "sr" }, t.kindLabel), KINDS.map((k, i) => h("label", {}, ui.kinds[i], h("span", {}, t.kinds[k])))),
      h("label", { class: "sr", htmlFor: "pb-text" }, t.textLabel), ui.text, ui.noteErr,
      ui.shot, ui.includeRow, ui.marks, ui.tiles, ui.file, ui.fields,
      h("p", { class: "ctx" }, `${t.context}: ${[c.screen, c.device, rec?.list.length ? t.logs.replace("{n}", String(rec.list.length)) : null,
        rec?.trail.length ? t.steps.replace("{n}", String(rec.trail.length)) : null].filter(Boolean).join(" · ")}`),
      notice ? h("p", { class: "ctx notice" }, notice) : null,
      ui.err, ui.send);
    paintShot();
    paintTiles();
    paintMarkList();
    paintFields();
    return f;
  }

  // ---------- the fields of the mailbox's form ----------

  const AUTOCOMPLETE = { name: "name", email: "email", phone: "tel", organization: "organization", role: "organization-title" };
  const INPUT_TYPE = { text: "text", email: "email", phone: "tel" };
  /** What the page gave for each field key: identify() and setContext(), and the screen and the app version that the widget knows. */
  const hostValues = () => ({ ...page, ...who, screen: S.ctx?.screen, appVersion: S.ctx?.app_version });
  const fieldsPlan = () => planFields(cfg.fields, hostValues(), typed);

  function setFieldError(key, msg) {
    const f = ui.inputs?.[key];
    if (!f) return;
    f.err.textContent = msg || "";
    f.err.hidden = !msg;
    if (msg) f.control.setAttribute("aria-invalid", "true");
    else f.control.removeAttribute("aria-invalid");
  }

  /** The page's value shown read-only, or an input with its label, its required mark and a line for its error. */
  function fieldRow(p) {
    const label = fieldLabel(t, p);
    // The "Sent along" line under the form already shows the screen.
    if (p.auto) return p.value && p.key !== "screen" ? h("div", { class: "auto" }, h("span", { class: "k" }, label), h("span", { class: "v" }, p.value)) : null;
    const id = `pb-f-${p.key}`;
    const common = { id, class: "fld", "aria-describedby": `${id}-err`, oninput: () => { typed[p.key] = control.value; setFieldError(p.key, ""); } };
    let control;
    if (p.type === "select") {
      control = h("select", common, h("option", { value: "" }, t.choose), ...p.choices.map((c) => h("option", { value: c }, c)));
      control.value = p.value;
    } else if (p.type === "textarea") {
      control = h("textarea", { ...common, rows: 3, maxLength: FIELD_LIMITS.textarea, value: p.value });
    } else {
      control = h("input", { ...common, type: INPUT_TYPE[p.type] ?? "text", maxLength: FIELD_LIMITS[p.type], value: p.value, autocomplete: AUTOCOMPLETE[p.key] ?? "off", inputMode: p.type === "text" ? null : INPUT_TYPE[p.type] });
    }
    if (p.mode === "required") control.setAttribute("aria-required", "true");
    const err = h("p", { class: "err", id: `${id}-err`, hidden: true });
    ui.inputs[p.key] = { control, err, type: p.type };
    const mark = p.mode === "required" ? [h("span", { class: "req", "aria-hidden": "true" }, " *"), h("span", { class: "sr" }, ` (${t.required})`)] : [];
    return h("div", { class: "field" }, h("label", { htmlFor: id }, label, ...mark), control, err);
  }

  /** Draws the form's fields again; not while the reporter types in one (a late identify() or setContext() waits for the next opening). */
  function paintFields() {
    if (!ui.fields || ui.fields.contains(root.activeElement)) return;
    ui.inputs = {};
    ui.fields.replaceChildren(...fieldsPlan().map(fieldRow).filter(Boolean));
    ui.fields.hidden = !ui.fields.children.length;
  }

  /** Shows each problem at its field and focuses the first. A required field that only the page can fill goes to the line above Send. Returns whether it showed anything. */
  function showProblems(list) {
    let first = null, shared = "";
    for (const { key, problem } of list) {
      const f = ui.inputs?.[key];
      if (f) { setFieldError(key, t.errors[problemKey(f.type, problem)]); first ??= f.control; }
      else shared ||= t.errors.hostMissing.replace("{name}", fieldLabel(t, cfg.fields.find((x) => x.key === key) ?? { key }));
    }
    setError(shared);
    first?.focus();
    return !!(first || shared);
  }

  // ---------- mark the problem ----------

  // S.marks holds the numbered marks and the hidden boxes in the order they were made (Undo takes the last of either).
  const numbered = () => S.marks.filter((m) => m.type !== "hide");
  const hides = () => S.marks.filter((m) => m.type === "hide");
  /** A mark on a hidden part sends no text, so the panel shows none either. */
  const covered = (m) => hides().some((x) => overlaps(frameOf(m), x.rect));

  function paintMarkList(focusMark = false) {
    if (!ui.marks) return;
    const quote = (s) => ` "${s.length > 40 ? `${s.slice(0, 39)}…` : s}"`;
    const marks = numbered(), nHidden = hides().length;
    const rows = marks.map((m, n) => h("li", {},
      h("span", { class: "num", "aria-hidden": "true" }, String(n + 1)),
      h("span", { class: "what" }, m.type === "area" ? `${t.area} ` : "", h("b", {}, m.name), m.type === "element" && m.info.text && !covered(m) ? quote(m.info.text) : ""),
      h("button", {
        type: "button", class: "x", title: t.removeMark.replace("{n}", String(n + 1)), "aria-label": t.removeMark.replace("{n}", String(n + 1)),
        onclick: () => { S.marks.splice(S.marks.indexOf(m), 1); redraw(); paintMarkList(true); },
      }, icon("close"))));
    const more = h("button", { type: "button", class: "add", onclick: markPage }, icon("target"), marks.length ? t.markMore : t.mark);
    ui.marks.replaceChildren(...(rows.length ? [h("ol", { class: "marks" }, rows)] : []), ...(nHidden ? [h("p", { class: "muted" }, t.hidden.replace("{n}", String(nHidden)))] : []), more);
    if (focusMark) more.focus();
  }

  /** Selector, opening tag, visible text and look (elements only); never a field's value, nothing from a masked part. */
  function elementInfo(el, isElement) {
    const masked = inMask(el);
    const text = isElement ? visibleText(el, 120) : "";
    // A masked element's title, alt or aria-label can carry what the mask hides.
    const attrs = [...el.attributes].filter((a) => !masked || a.name === "id" || a.name === "class").map((a) => {
      if (a.name !== "href") return [a.name, a.value];
      try { return [a.name, cleanUrl(new URL(a.value, location.href).href) ?? ""]; } catch { return [a.name, ""]; }
    });
    const cs = getComputedStyle(el);
    const style = isElement ? styleSummary((p) => cs.getPropertyValue(p)) : "";
    return { selector: selectorOf(el), html: openingTag(el.tagName, attrs), ...(text ? { text } : {}), ...(style ? { style } : {}) };
  }
  /** What a mark on a hidden part may send: no text, and only id and class, since it may be the hidden part itself. */
  function plainInfo(m) {
    const attrs = [...m.el.attributes].filter((a) => a.name === "id" || a.name === "class").map((a) => [a.name, a.value]);
    return { ...m.info, html: openingTag(m.el.tagName, attrs), text: undefined };
  }
  /** The marks as sent: numbered ones only (hidden boxes never leave the browser), plain where a hidden box overlaps their frame. */
  function sentMarks() {
    return numbered().map((m) => ({ type: m.type, ...(covered(m) ? plainInfo(m) : m.info), rect: m.rect }));
  }
  function selectorOf(el) {
    const scope = el.getRootNode();
    const sel = cssPath(el, (s) => { try { return scope.querySelectorAll(s).length; } catch { return 0; } });
    return scope instanceof ShadowRoot ? `${selectorOf(scope.host)} >>> ${sel}` : sel; // >>> enters a shadow root
  }

  /** The page element at a point, beneath the marking layer and inside open shadow roots. */
  function under(x, y) {
    let el = document.elementsFromPoint(x, y).find((n) => n !== host && n !== document.documentElement && n !== document.body) ?? null;
    for (let r = el?.shadowRoot; r; r = el.shadowRoot) {
      const inner = r.elementsFromPoint(x, y).find((n) => n !== el && r.contains(n));
      if (!inner) break;
      el = inner;
    }
    return el;
  }
  /** An element's box rounded outwards, so hiding it leaves none of its edge pixels showing. */
  const coverOf = (el) => { const r = el.getBoundingClientRect(), x = Math.floor(r.left), y = Math.floor(r.top); return { x, y, w: Math.ceil(r.right) - x, h: Math.ceil(r.bottom) - y }; };
  /** The smallest element around a dragged box, which names the area for the agent. */
  function around(box) {
    for (let el = under(box.x + box.w / 2, box.y + box.h / 2); el; el = el.parentElement ?? el.getRootNode().host ?? null) {
      if (holds(el.getBoundingClientRect(), box)) return el;
    }
    return document.body ?? document.documentElement;
  }

  // The layer takes every press and holds the page still: marks are drawn on the screenshot taken at this scroll position.
  const hl = h("div", { class: "hl", hidden: true }, h("span", { class: "hl-label" }));
  const draft = h("div", { class: "mk area draft", hidden: true });
  const frames = h("div");
  const help = h("span", { role: "status" });
  const undoBtn = h("button", { type: "button", onclick: () => undo() });
  const doneBtn = h("button", { type: "button", class: "go", onclick: () => finish() });
  const markBtn = h("button", { type: "button", "aria-pressed": "true", onclick: () => setMode(false) });
  const hideBtn = h("button", { type: "button", "aria-pressed": "false", onclick: () => setMode(true) });
  const bar = h("div", { class: "pickbar" }, help, h("div", { class: "seg" }, markBtn, hideBtn), undoBtn, doneBtn);
  const layer = h("div", { class: "layer", hidden: true }, frames, hl, draft, bar);
  root.append(layer);
  /** @type {{ hide: boolean, press: { id: number, x: number, y: number, box: { x: number, y: number, w: number, h: number } | null } | null } | null} */
  let marking = null;
  let helpTimer = 0;

  const setBox = (el, b) => { for (const [k, v] of [["left", b.x], ["top", b.y], ["width", b.w], ["height", b.h]]) el.style.setProperty(k, `${v}px`); };
  function setHelp(msg = "") {
    clearTimeout(helpTimer);
    const touch = coarse.matches;
    help.textContent = msg || (marking.hide ? (touch ? t.hideHelpTouch : t.hideHelp) : (touch ? t.markHelpTouch : t.markHelp));
    if (msg) helpTimer = setTimeout(setHelp, 2500);
  }
  /** Hide: the same gestures cover a part of the screenshot instead of marking it. */
  function setMode(hide) {
    marking.hide = hide;
    markBtn.setAttribute("aria-pressed", String(!hide));
    hideBtn.setAttribute("aria-pressed", String(hide));
    setHelp();
  }
  function showHl(el) {
    hl.hidden = !el;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setBox(hl, { x: r.left, y: r.top, w: r.width, h: r.height });
    hl.classList.toggle("low", r.top < 28); // the label goes under a box at the top edge
    hl.firstChild.textContent = shortName(el.tagName, el.id, [...el.classList]);
  }
  function paintFrames() {
    const W = document.documentElement.clientWidth || innerWidth, H = document.documentElement.clientHeight || innerHeight;
    const marks = numbered();
    const badges = placeBadges(marks.map(frameOf), W, H);
    const drop = (m) => { S.marks.splice(S.marks.indexOf(m), 1); paintFrames(); };
    // Hidden boxes first, so the frames and numbers of marks stay on top of them.
    frames.replaceChildren(...hides().map((m) => {
      const box = h("button", { type: "button", class: "hide", title: t.unhide, "aria-label": t.unhide, tabIndex: -1, onclick: () => drop(m) });
      setBox(box, m.rect);
      return box;
    }), ...marks.flatMap((m, n) => {
      const f = frameOf(m), b = badges[n];
      const box = h("div", { class: m.type === "area" ? "mk area" : "mk" });
      setBox(box, f);
      const label = t.removeMark.replace("{n}", String(n + 1));
      const num = h("button", { type: "button", class: "num", title: label, "aria-label": label, tabIndex: -1, onclick: () => drop(m) }, String(n + 1));
      setBox(num, { x: b.x, y: b.y, w: BADGE, h: BADGE });
      return [box, num];
    }));
    undoBtn.disabled = !S.marks.length;
  }
  function addMark(type, el, rect) {
    if (numbered().length >= MAX_MARKS) { setHelp(t.markFull.replace("{n}", String(MAX_MARKS))); return; }
    S.marks.push({ type, el, rect, info: elementInfo(el, type === "element"), name: shortName(el.tagName, el.id, [...el.classList]) });
    paintFrames();
  }
  function addHide(rect) {
    if (hides().length >= MAX_HIDES) { setHelp(t.hideFull.replace("{n}", String(MAX_HIDES))); return; }
    S.marks.push({ type: "hide", rect });
    paintFrames();
  }
  function toggleElement(el) {
    const at = S.marks.findIndex((m) => m.type === "element" && m.el === el);
    if (at >= 0) { S.marks.splice(at, 1); paintFrames(); return; }
    const r = el.getBoundingClientRect();
    addMark("element", el, { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) });
  }
  function undo() {
    if (!S.marks.length) return;
    S.marks.pop();
    paintFrames();
    if (undoBtn.disabled) doneBtn.focus();
  }

  layer.addEventListener("pointerdown", (e) => {
    if (!marking || e.target !== layer || !e.isPrimary || e.button !== 0) return;
    marking.press = { id: e.pointerId, x: e.clientX, y: e.clientY, box: null };
    layer.setPointerCapture(e.pointerId);
  });
  layer.addEventListener("pointermove", (e) => {
    if (!marking) return;
    const p = marking.press;
    if (!p) { showHl(e.target === layer && e.pointerType !== "touch" ? under(e.clientX, e.clientY) : null); return; }
    if (e.pointerId !== p.id || (!p.box && !isDrag(e.clientX - p.x, e.clientY - p.y))) return;
    p.box = boxBetween(p.x, p.y, e.clientX, e.clientY);
    hl.hidden = true;
    bar.classList.add("faint"); // a box may go under the bar
    setBox(draft, p.box);
    draft.hidden = false;
  });
  const release = (/** @type {PointerEvent} */ e) => {
    const p = marking?.press;
    if (!p || e.pointerId !== p.id) return;
    marking.press = null;
    draft.hidden = true;
    bar.classList.remove("faint");
    if (e.type === "pointercancel") return; // two fingers: the browser zooms
    const el = p.box ? null : under(e.clientX, e.clientY);
    if (marking.hide) { if (p.box || el) addHide(p.box ?? coverOf(el)); }
    else if (p.box) addMark("area", around(p.box), p.box);
    else if (el) toggleElement(el);
  };
  layer.addEventListener("pointerup", release);
  layer.addEventListener("pointercancel", release);
  layer.addEventListener("pointerleave", () => { if (!marking?.press) hl.hidden = true; });
  layer.addEventListener("wheel", (e) => e.preventDefault(), { passive: false });

  const SCROLL_KEYS = /^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End)$/;
  function markKey(e) {
    e.stopImmediatePropagation(); // the page's shortcuts wait until marking is done
    const k = e.key;
    if (k === "Escape") { e.preventDefault(); finish(); }
    else if (((e.metaKey || e.ctrlKey) && k.toLowerCase() === "z") || k === "Backspace" || k === "Delete") { e.preventDefault(); undo(); }
    else if (k === "Tab") {
      e.preventDefault();
      const btns = [markBtn, hideBtn, undoBtn, doneBtn].filter((b) => !b.disabled);
      btns[(btns.indexOf(root.activeElement) + (e.shiftKey ? btns.length - 1 : 1)) % btns.length].focus();
    } else if (SCROLL_KEYS.test(k) || (k === " " && !(e.composedPath()[0] instanceof HTMLButtonElement))) e.preventDefault();
  }
  // Scrolling that still gets through (a scroll bar, a script) is undone.
  const hold = () => {
    if (marking && !host.isConnected) return stopMarking(); // the page removed the widget: give it its scroll back
    if (!marking || (scrollX === S.at.x && scrollY === S.at.y)) return;
    try { scrollTo({ left: S.at.x, top: S.at.y, behavior: "instant" }); } catch { scrollTo(S.at.x, S.at.y); }
  };

  function markPage() {
    if (S.busy || marking) return;
    saveDraft();
    S.marking = true; // the panel's close event keeps everything
    dlg.close();
    marking = { hide: false, press: null };
    hold(); // the page may have scrolled under the panel's scrim
    addEventListener("scroll", hold, true);
    markBtn.textContent = t.markMode;
    hideBtn.textContent = t.hideMode;
    undoBtn.textContent = t.undo;
    doneBtn.textContent = t.markDone;
    setMode(false); // Mark is selected each time marking starts
    paintFrames();
    layer.hidden = false;
    doneBtn.focus();
  }
  function stopMarking() {
    marking = null;
    removeEventListener("scroll", hold, true);
    clearTimeout(helpTimer);
    layer.hidden = hl.hidden = draft.hidden = true;
    frames.replaceChildren();
    S.marking = false;
  }
  function finish() {
    if (!marking) return;
    stopMarking();
    dlg.showModal();
    redraw();
    paintMarkList(true);
  }

  function paintShot() {
    if (!ui.shot) return;
    ui.shot.className = "shot" + (S.shot === "pending" ? " wait" : "") + (shotOk() && !S.include ? " off" : "");
    ui.shot.replaceChildren(
      S.shot === "pending" ? h("span", { class: "sr", role: "status" }, t.capturing)
      : S.shot === "failed" ? h("span", { class: "note" }, t.shotFailed)
      : shotOk() ? h("img", { src: S.shotUrl, alt: t.screenshot }) : "",
    );
    ui.includeRow.hidden = S.shot === "failed";
  }

  async function paintTiles() {
    if (!ui.tiles) return;
    const left = await slots();
    if (!ui.tiles) return;
    const tiles = S.pics.items.map((img, n) => h("div", { class: "tile" },
      h("img", { src: img.url, alt: `${t.image} ${n + 1}` }),
      h("button", { type: "button", title: t.remove, "aria-label": `${t.remove} ${n + 1}`, onclick: () => { URL.revokeObjectURL(img.url); S.pics.items.splice(n, 1); paintTiles(); } }, icon("close"))));
    const add = h("button", { class: "add", type: "button", disabled: left <= 0, title: left <= 0 ? t.full : null, onclick: () => ui.file.click() }, icon("plus"), t.addImage);
    ui.tiles.replaceChildren(...tiles, add, left > 0 ? h("span", { class: "hint" }, t.paste) : "");
  }

  async function addFiles(list) {
    const files = [...(list || [])].filter((f) => !f.type || f.type.startsWith("image/"));
    if (!files.length) return;
    const pics = S.pics;
    const l = await loadLimits();
    if (pics !== S.pics) return; // the panel was closed meanwhile
    // add() takes its places in this same tick, so a pick that starts while this one is still working sees them as taken.
    const { dropped, done } = pics.add(files, slotsLeft(l.max_attachments, S.include && S.shot !== "failed", 0), async (file) => {
      const blob = await toJpeg(file, MAX_EDGE, JPEG_QUALITY);
      if (blob.size > l.max_image_bytes) throw new Error("too large");
      return { blob, url: URL.createObjectURL(blob) };
    });
    setError(dropped ? t.full : "");
    const failed = await done;
    if (pics !== S.pics) { pics.items.forEach((i) => URL.revokeObjectURL(i.url)); return; } // closed while working: nobody will show these
    if (failed) setError(t.errors.badImage);
  }

  dlg.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length || !ui.tiles) return;
    if (!e.clipboardData.getData("text/plain")) e.preventDefault();
    addFiles(files);
  });
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  dlg.addEventListener("dragover", (e) => { if (!hasFiles(e) || !ui.tiles) return; e.preventDefault(); dlg.classList.add("drag"); });
  dlg.addEventListener("dragleave", (e) => { if (!dlg.contains(e.relatedTarget)) dlg.classList.remove("drag"); });
  dlg.addEventListener("drop", (e) => { if (!hasFiles(e)) return; e.preventDefault(); dlg.classList.remove("drag"); addFiles(e.dataTransfer.files); });

  function busy(on) {
    S.busy = on;
    if (!ui.send) return;
    ui.send.disabled = on;
    ui.send.textContent = on ? t.sending : t.send;
    ui.text.readOnly = on;
    for (const { control } of Object.values(ui.inputs ?? {})) control[control.tagName === "SELECT" ? "disabled" : "readOnly"] = on;
  }

  /** Shows why a send failed: the status and the error of the server's answer (status 0: it did not answer). */
  function refuse(status, err) {
    if (status === 401) console.warn(`Postbox: the server refused the project key (${err}).`);
    if (status === 403 && err === "origin not allowed") console.warn(`Postbox: ${location.origin} is not in this mailbox's allowed origins; add it with postbox project origins.`);
    const field = serverFieldProblem(status, err);
    if (!(field && showProblems([field]))) setError(t.errors[errorKey(status, err)]);
  }

  async function send() {
    if (S.busy || !ui.text) return;
    const text = ui.text.value.trim();
    if (!text) { setError(""); setNoteError(t.errors.empty); ui.text.focus(); return; }
    const plan = fieldsPlan();
    const problems = fieldProblems(plan);
    if (problems.length) { showProblems(problems); return; }
    const fields = fieldsToSend(plan);
    if (needsIdentity(cfg.allowAnonymous, fields)) { setError(t.errors.identify); return; }
    const run = S.run;
    setError("");
    busy(true);
    try {
      const l = await loadLimits();
      await loadConfig(); // the caps of the diagnostics apply to what goes with the letter
      await S.pics.idle(); // images still being prepared go with the letter
      // Wait for the screenshot with the current marks (removing one meanwhile starts a newer one).
      for (let task; S.include && task !== S.shotTask;) { task = S.shotTask; await task; }
      if (run !== S.run) return;
      const shot = S.include && shotOk() ? S.shot : null;
      const blobs = [...(shot ? [shot] : []), ...S.pics.items.map((i) => i.blob)];
      const bytes = blobs.reduce((n, b) => n + b.size, 0);
      if (blobs.length > l.max_attachments || bytes > l.max_total_bytes) { setError(t.errors.tooLarge); return; }
      const meta = buildMeta({ ...S.ctx, kind: S.kind, text, fields }, l.max_text);
      if (rec?.list.length) meta.logs = logsForSend(rec.list, Date.now());
      if (rec?.trail.length) meta.trail = logsForSend(rec.trail, Date.now());
      const marks = sentMarks();
      if (marks.length) meta.marks = marks;
      const th = blobs.length ? await toJpeg(blobs[0], THUMB_EDGE, THUMB_QUALITY).catch(() => null) : null;
      const thumb = thumbFits(th, l) ? th : null;
      const headers = { "X-Project-Key": key, "X-Device-Id": S.ctx.device_id };
      const direct = l.upload === "direct" && blobs.length > 0;
      let body;
      if (direct) {
        // The images go straight to the bucket; the letter then carries only their ids.
        const parts = [...(shot ? [{ kind: "screenshot", blob: shot }] : []), ...S.pics.items.map((i) => ({ kind: "photo", blob: i.blob })), ...(thumb ? [{ kind: "thumb", blob: thumb }] : [])];
        const up = await uploadParts(parts, { origin, key, deviceId: S.ctx.device_id, init: fetchInit });
        if (run !== S.run) return;
        if (!up.uploads) { refuse(up.status, up.error); return; }
        body = JSON.stringify({ ...meta, uploads: up.uploads });
        headers["Content-Type"] = "application/json";
      } else {
        body = new FormData();
        body.set("meta", JSON.stringify(meta));
        if (shot) body.append("screenshot", shot, "screenshot.jpg");
        S.pics.items.forEach((i, n) => body.append("photo", i.blob, `photo-${n + 1}.jpg`));
        if (thumb) body.append("thumb", thumb, "thumb.jpg");
      }
      let res;
      try {
        // ?uploads=1 tells the server that the uploads call counted this letter already (the rate limits count it once).
        res = await fetchWithin(sendTimeout(direct ? 0 : bytes), `${origin}/api/submit${direct ? "?uploads=1" : ""}`, { ...fetchInit, method: "POST", headers, body });
      } catch {
        if (run === S.run) setError(t.errors.offline);
        return;
      }
      if (run !== S.run) return;
      if (!res.ok) {
        refuse(res.status, await res.json().then((j) => j.error, () => ""));
        return;
      }
      store.del(draftKey);
      // The letter number lets the tester mention it ("I sent #254"); a little longer on screen so it can be read.
      S.sentId = await res.json().then((j) => (Number.isInteger(j?.id) ? j.id : null), () => null);
      S.step = "done";
      render("");
      S.doneTimer = setTimeout(close, S.sentId ? 3500 : 1800);
    } finally {
      if (run === S.run) busy(false);
    }
  }

  // Any element with data-postbox-open opens the panel (value: bug, idea or other), so sites need no inline script.
  document.addEventListener("click", (e) => {
    const el = e.target instanceof Element ? e.target.closest("[data-postbox-open]") : null;
    if (!el) return;
    e.preventDefault();
    open(el.getAttribute("data-postbox-open") || undefined);
  });

  // The host page API (docs/web-widget.md). Values stay in memory: reset() at sign-out drops them, and the unsent draft with them.
  const refresh = () => { if (ui.fields) paintFields(); };
  const setContext = (o) => { page = mergeContext(page, cleanContext(o)); refresh(); };
  const api = {
    init: () => console.warn("Postbox: the widget has started already."),
    open,
    setScreen: (name) => setContext({ screen: name }),
    identify: (o) => { who = cleanIdentity(o); refresh(); },
    setContext,
    reset: () => { who = {}; page = {}; for (const k of Object.keys(typed)) delete typed[k]; store.del(draftKey); refresh(); },
  };
  window.Postbox = api;
  // Calls made before the widget loaded, in order (an older loader queued `[name, arg]`, the current one `[name, args]`).
  for (const [m, args] of queue) {
    try { if (Object.hasOwn(api, m)) api[m](...(Array.isArray(args) ? args : [args])); } catch (e) { console.warn(`Postbox: ${m}() failed.`, e); }
  }
}
