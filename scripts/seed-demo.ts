// Fills a `demo` mailbox with 120 neutral letters through the admin API, so the dashboard can be judged at the scale it is built for.
// usage: node scripts/seed-demo.ts --yes [--url https://x.pages.dev] [--token ...]   (or POSTBOX_URL and POSTBOX_TOKEN)
// Deterministic (fixed seed). Never prints the token. Photos are generated here: PNG screenshots of made-up phone apps and web pages.
import { deflateSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const COUNT = 120;
const SLUG = "demo";

// ---- images made in code ----
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const be32 = (n: number) => Uint8Array.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };

/** RGB PNG; `px(x, y)` returns [r, g, b]. */
export function makePng(w: number, h: number, px: (x: number, y: number) => [number, number, number]): Uint8Array {
  const raw = new Uint8Array(h * (1 + w * 3));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(px(x, y), y * (1 + w * 3) + 1 + x * 3);
  const chunk = (type: string, data: Uint8Array) => { const t = new TextEncoder().encode(type); return cat(be32(data.length), t, data, be32(crc32(cat(t, data)))); };
  return cat(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", cat(be32(w), be32(h), Uint8Array.from([8, 2, 0, 0, 0]))), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array()));
}

// ---- screens drawn in code: rounded boxes on a pixel canvas, so the demo images look like real app and web screens ----
type RGB = [number, number, number];
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const mix = (a: RGB, b: RGB, t: number) => a.map((v, i) => Math.round(v + (b[i] - v) * t)) as RGB;
const WHITE: RGB = [255, 255, 255], INK = rgb("#2A2F3A"), MUTED = rgb("#B7BDC9"), LINE = rgb("#E3E6EC");
const ACCENTS = ["#3B82F6", "#14A38B", "#7C5CFA", "#F0782D", "#D9468F", "#2E9E5B", "#5468E8", "#0E9FD3"].map(rgb);
const PAGES = ["#F3F5F9", "#F7F5F2", "#F1F7F5"].map(rgb);
type Box = [x: number, y: number, w: number, h: number, r: number];

/** Coverage (0..1) of a rounded box at a pixel centre, from its signed distance, so edges are anti-aliased. */
function cover([x, y, w, h, r]: Box, px: number, py: number) {
  r = Math.min(r, w / 2, h / 2);
  const qx = Math.abs(px - x - w / 2) - (w / 2 - r), qy = Math.abs(py - y - h / 2) - (h / 2 - r);
  const sd = qx > 0 && qy > 0 ? Math.sqrt(qx * qx + qy * qy) - r : Math.max(qx, qy) - r; // the corner arc, or a straight edge or the inside
  return sd <= -0.5 ? 1 : sd >= 0.5 ? 0 : 0.5 - sd;
}

class Canvas {
  px: Uint8Array;
  clip: Box | null = null;
  w: number;
  h: number;
  constructor(w: number, h: number, bg: RGB) { this.w = w; this.h = h; this.px = new Uint8Array(w * h * 3); for (let i = 0; i < w * h; i++) this.px.set(bg, i * 3); }
  box(x: number, y: number, w: number, h: number, c: RGB, r = 0, a = 1) {
    const clip = this.clip, [cx, cy, cw, ch] = clip ?? [0, 0, this.w, this.h]; // visit only the part of the box inside the clip
    const rr = Math.min(r, w / 2, h / 2), hw = w / 2 - rr, hh = h / 2 - rr;
    for (let j = Math.max(0, Math.floor(Math.max(y, cy))); j < Math.min(this.h, Math.ceil(Math.min(y + h, cy + ch))); j++) {
      const qy = Math.abs(j + 0.5 - y - h / 2) - hh;
      for (let i = Math.max(0, Math.floor(Math.max(x, cx))); i < Math.min(this.w, Math.ceil(Math.min(x + w, cx + cw))); i++) {
        const qx = Math.abs(i + 0.5 - x - w / 2) - hw;
        const sd = qx > 0 && qy > 0 ? Math.sqrt(qx * qx + qy * qy) - rr : Math.max(qx, qy) - rr; // corner arc, straight edge or inside
        let k = sd <= -0.5 ? a : sd >= 0.5 ? 0 : (0.5 - sd) * a;
        if (k > 0 && clip) k *= cover(clip, i + 0.5, j + 0.5);
        if (k > 0) for (let q = 0; q < 3; q++) { const o = (j * this.w + i) * 3 + q; this.px[o] = Math.round(this.px[o] + (c[q] - this.px[o]) * k); }
      }
    }
  }
  bar(x: number, y: number, w: number, h: number, c: RGB, a = 1) { this.box(x, y, w, h, c, h / 2, a); }
  circle(cx: number, cy: number, r: number, c: RGB, a = 1) { this.box(cx - r, cy - r, 2 * r, 2 * r, c, r, a); }
  /** A white card with a 2 px border. */
  card(x: number, y: number, w: number, h: number, r: number) { this.box(x, y, w, h, LINE, r); this.box(x + 2, y + 2, w - 4, h - 4, WHITE, r - 2); }
}

/** One screen: a phone app (720 x 1560) or a web page (1280 x 800), in one soft accent colour with a random layout. */
function paintScreen(phone: boolean, r: () => number) {
  r(); r(); r(); // the first draws of nearby seeds look alike
  const acc = ACCENTS[Math.floor(r() * ACCENTS.length)];
  const tint = mix(acc, WHITE, 0.84), tint2 = mix(acc, WHITE, 0.62);
  const c = phone ? new Canvas(720, 1560, PAGES[Math.floor(r() * PAGES.length)]) : new Canvas(1280, 800, PAGES[Math.floor(r() * PAGES.length)]);
  const { w, h } = c;
  const wd = (lo: number, hi: number) => Math.round(lo + r() * (hi - lo));
  const chip = (x: number, y: number, cw: number, ch: number, bg: RGB) => { c.bar(x, y, cw, ch, bg); c.bar(x + ch / 2, y + ch / 2 - 4, cw - ch, 8, mix(bg, INK, 0.5)); };
  const button = (x: number, y: number, bw: number, bh: number) => { c.box(x, y, bw, bh, acc, bh / 3); c.bar(x + bw * 0.28, y + bh / 2 - 6, bw * 0.44, 12, WHITE); };
  const para = (x: number, y: number, pw: number, n: number, lh: number, bh: number) => { for (let k = 0; k < n; k++) c.bar(x, y + k * lh, k === n - 1 ? pw * 0.6 : pw, bh, MUTED); };
  /** A picture: sky, sun and two hills, cut to a rounded box. */
  const scene = (x: number, y: number, sw: number, sh: number, rad: number) => {
    c.clip = [x, y, sw, sh, rad];
    c.box(x, y, sw, sh, tint2);
    c.circle(x + sw * 0.74, y + sh * 0.3, sh * 0.13, WHITE, 0.85);
    c.circle(x + sw * 0.2, y + sh, sh * 0.62, mix(acc, WHITE, 0.4));
    c.circle(x + sw * 0.78, y + sh * 1.1, sh * 0.7, acc, 0.55);
    c.clip = null;
  };
  const bars = (x: number, y: number, bw: number, bh: number, n: number) => { // a bar chart, baseline at y + bh
    const gap = (bw - n * 52) / (n - 1), hi = Math.floor(r() * n);
    for (let k = 0; k < n; k++) { const v = wd(bh * 0.3, bh); c.box(x + k * (52 + gap), y + bh - v, 52, v, k === hi ? acc : tint2, 10); }
    c.box(x, y + bh, bw, 2, LINE);
  };
  /** Rows of avatar, title, subtitle and a chip or time, with dividers. */
  const rows = (x: number, y: number, rw: number, n: number, rh: number) => {
    for (let k = 0; k < n; k++) {
      const ry = y + k * rh;
      c.circle(x + 40, ry + rh / 2, 36, k % 3 === 0 ? tint2 : tint);
      c.bar(x + 100, ry + rh / 2 - 34, wd(200, 300), 26, INK, 0.85);
      c.bar(x + 100, ry + rh / 2 + 10, wd(140, 260), 18, MUTED);
      if (r() < 0.5) chip(x + rw - 140, ry + rh / 2 - 20, 108, 40, tint); else c.bar(x + rw - 96, ry + rh / 2 - 9, 64, 18, MUTED);
      if (k < n - 1) c.box(x + 100, ry + rh - 1, rw - 132, 2, LINE);
    }
  };
  if (phone) {
    const colored = r() < 0.6, fg = colored ? WHITE : INK, y0 = 168, y1 = h - 136;
    const layout = Math.floor(r() * 5);
    if (layout === 0) { // list
      const n = Math.ceil((y1 - y0 - 24) / 128); // the last row runs under the tab bar
      c.card(40, y0 + 24, w - 80, n * 128, 28); rows(72, y0 + 24, w - 144, n, 128);
    } else if (layout === 1) { // feed of cards with a picture
      for (let k = 0; k < 3; k++) {
        const y = y0 + 24 + k * 424;
        c.card(40, y, w - 80, 400, 28); scene(58, y + 18, w - 116, 210, 20);
        c.bar(72, y + 256, wd(260, 420), 26, INK, 0.88); c.bar(72, y + 298, wd(380, 540), 18, MUTED);
        chip(72, y + 336, 140, 40, tint); button(w - 72 - 176, y + 330, 176, 52);
      }
    } else if (layout === 2) { // form
      let y = y0 + 40;
      c.bar(48, y, wd(300, 420), 40, INK, 0.9); para(48, y + 72, 560, 2, 32, 20); y += 168;
      for (let k = 3 + Math.floor(r() * 2); k > 0; k--) {
        c.bar(48, y, wd(120, 220), 18, INK, 0.6); c.card(40, y + 34, w - 80, 88, 18); c.bar(72, y + 70, wd(180, 380), 18, MUTED); y += 158;
      }
      c.bar(48, y + 12, 300, 22, INK, 0.7); c.bar(w - 152, y, 104, 56, acc); c.circle(w - 74, y + 28, 24, WHITE);
      c.bar(48, y + 108, 260, 22, INK, 0.7); c.bar(w - 152, y + 96, 104, 56, LINE); c.circle(w - 126, y + 124, 24, WHITE); para(48, y + 180, w - 96, 2, 30, 16);
      button(40, y1 - 120, w - 80, 96);
    } else if (layout === 3) { // stats and a chart
      const tw = (w - 104) / 2;
      for (let k = 0; k < 4; k++) {
        const x = 40 + (k % 2) * (tw + 24), y = y0 + 24 + (k >> 1) * 244;
        c.card(x, y, tw, 220, 28); c.bar(x + 28, y + 32, wd(100, 180), 18, MUTED); c.bar(x + 28, y + 76, wd(120, 200), 48, k === 0 ? acc : INK, 0.9); chip(x + 28, y + 160, 112, 36, tint);
      }
      const y = y0 + 24 + 488 + 24;
      c.card(40, y, w - 80, 380, 28); c.bar(68, y + 32, 200, 22, INK, 0.85); bars(68, y + 84, w - 136, 240, 7);
      c.card(40, y + 404, w - 80, y1 - y - 404 - 24, 28); rows(72, y + 404 + 4, w - 144, 2, 120);
    } else { // detail
      scene(40, y0 + 24, w - 80, 600, 28);
      let y = y0 + 24 + 600 + 40;
      c.bar(48, y, wd(400, 560), 36, INK, 0.9); chip(48, y + 64, 120, 40, tint); chip(184, y + 64, 160, 40, tint); chip(360, y + 64, 100, 40, tint);
      para(48, y + 140, w - 96, 5, 38, 18); button(40, y1 - 120, w - 80, 96);
    }
    // header and tab bar come last, so a scrolled list or feed runs under them
    c.box(0, 0, w, y0, colored ? acc : WHITE);
    if (!colored) c.box(0, y0 - 2, w, 2, LINE);
    c.bar(48, 18, 84, 20, fg, 0.85); c.box(w - 112, 16, 56, 24, fg, 8, 0.85); c.box(w - 164, 22, 36, 14, fg, 5, 0.6);
    c.circle(68, 106, 28, fg, 0.22); c.bar(120, 92, wd(220, 360), 30, fg, 0.92); c.circle(w - 68, 106, 28, fg, 0.22);
    c.box(0, y1, w, 136, WHITE); c.box(0, y1, w, 2, LINE);
    const tabs = 4 + Math.floor(r() * 2), on = Math.floor(r() * tabs);
    for (let k = 0; k < tabs; k++) { const cx = ((k + 0.5) * w) / tabs; c.circle(cx, y1 + 52, 22, k === on ? acc : MUTED, k === on ? 1 : 0.8); c.bar(cx - 30, y1 + 92, 60, 14, k === on ? acc : MUTED, 0.8); }
  } else {
    const layout = Math.floor(r() * 3), side = layout !== 2 && r() < 0.6;
    c.box(0, 0, w, 72, WHITE); c.box(0, 70, w, 2, LINE);
    c.box(40, 20, 32, 32, acc, 10); c.bar(84, 28, wd(90, 130), 16, INK, 0.9);
    for (let k = 0; k < 4; k++) c.bar(260 + k * 120, 29, wd(56, 84), 14, k === 0 ? INK : MUTED, k === 0 ? 0.8 : 1);
    c.box(w - 300, 18, 180, 36, PAGES[0], 18); c.bar(w - 280, 32, 90, 8, MUTED); c.circle(w - 64, 36, 20, tint2);
    if (side) {
      c.box(0, 72, 248, h - 72, WHITE); c.box(248, 72, 2, h - 72, LINE);
      for (let k = 0; k < 7; k++) {
        const y = 100 + k * 52;
        if (k === 1) c.box(16, y, 216, 40, tint, 12);
        c.box(32, y + 9, 22, 22, k === 1 ? acc : MUTED, 6, k === 1 ? 1 : 0.8); c.bar(70, y + 13, wd(80, 130), 14, k === 1 ? acc : INK, k === 1 ? 1 : 0.55);
      }
    }
    const x0 = side ? 290 : 120, mw = w - x0 - (side ? 40 : 120);
    if (layout === 0) { // table
      c.bar(x0, 110, 220, 30, INK, 0.9); button(x0 + mw - 150, 103, 150, 44);
      c.card(x0, 176, mw, 584, 18); c.clip = [x0 + 2, 178, mw - 4, 580, 16]; c.box(x0, 178, mw, 56, PAGES[0]); c.clip = null;
      const cols = [x0 + 116, x0 + mw * 0.4, x0 + mw * 0.62, x0 + mw - 150];
      cols.forEach((x, k) => c.bar(x, 198, wd(50, 90), 14, INK, 0.55));
      for (let k = 0; k < 7; k++) {
        const y = 234 + k * 74;
        c.card(x0 + 24, y + 24, 24, 24, 7); c.circle(x0 + 84, y + 36, 18, k % 2 ? tint : tint2);
        c.bar(cols[0], y + 28, wd(110, 190), 16, INK, 0.8); c.bar(cols[1], y + 29, wd(80, 150), 14, MUTED); c.bar(cols[2], y + 29, wd(60, 120), 14, MUTED);
        chip(cols[3], y + 16, 104, 40, [tint, rgb("#DDF3E0"), rgb("#FFEBC2")][k % 3]);
        if (k < 6) c.box(x0 + 2, y + 73, mw - 4, 2, LINE);
      }
    } else if (layout === 1) { // dashboard: three cards and a chart
      c.bar(x0, 110, 240, 30, INK, 0.9); para(x0, 160, 420, 1, 0, 18);
      const cw = (mw - 48) / 3;
      for (let k = 0; k < 3; k++) { const x = x0 + k * (cw + 24); c.card(x, 204, cw, 190, 20); c.circle(x + 52, 262, 24, tint2); c.bar(x + 96, 250, wd(70, 120), 22, INK, 0.85); c.bar(x + 36, 322, wd(120, 200), 44, k === 0 ? acc : INK, 0.9); }
      c.card(x0, 418, mw, 342, 20); c.bar(x0 + 36, 450, 200, 22, INK, 0.85); bars(x0 + 36, 500, mw - 72, 200, 10);
    } else { // landing page: headline, buttons, picture, three features
      c.bar(x0, 150, wd(500, 580), 54, INK, 0.92); c.bar(x0, 224, wd(360, 460), 54, INK, 0.92); para(x0, 310, 520, 3, 34, 18);
      button(x0, 438, 200, 58); c.box(x0 + 224, 438, 160, 58, LINE, 20); c.box(x0 + 226, 440, 156, 54, WHITE, 18); c.bar(x0 + 262, 461, 84, 12, INK, 0.6);
      scene(x0 + mw - 420, 120, 420, 370, 28);
      for (let k = 0; k < 3; k++) { const cw = (mw - 48) / 3, x = x0 + k * (cw + 24); c.card(x, 540, cw, 210, 20); c.circle(x + 58, 596, 22, k === 1 ? acc : tint2); c.bar(x + 36, 646, wd(120, 180), 20, INK, 0.85); para(x + 36, 684, cw - 72, 2, 26, 14); }
    }
  }
  return c;
}

/** The i-th letter's n-th photo: phone and web screens alternate. */
export function photo(i: number, n: number): { bytes: Uint8Array; name: string; type: string } {
  const c = paintScreen((i + n) % 2 === 0, rng(Math.imul(i * 8 + n + 1, 0x9e3779b1)));
  return { bytes: makePng(c.w, c.h, (x, y) => { const o = (y * c.w + x) * 3; return [c.px[o], c.px[o + 1], c.px[o + 2]]; }), name: `s${i}-${n}.png`, type: "image/png" };
}

// ---- deterministic data ----
function rng(seed: number) { return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const SCREENS = ["Home", "Search", "Cart", "Checkout", "Profile", "Settings", "Onboarding", "Orders", "Notifications", "Help"];
const BUILDS = ["41", "42", "43"];
const LABELS = ["ui", "crash", "perf", "copy", "a11y", "login", "payments", "layout", "dark-mode"];
const BUGS = ["button does nothing when tapped", "text is cut off on small phones", "app freezes for a few seconds", "wrong date format shown", "keyboard hides the input field", "image does not load on slow network", "back gesture closes the app", "list jumps back to the top", "badge count is out of date", "spinner never stops"];
const IDEAS = ["add a way to undo the last action", "show a short tour the first time", "let me sort this list by date", "remember my last choice", "add a dark theme toggle here", "offer a share button", "show how much is left at a glance"];
const OTHER = ["this wording is confusing", "I could not find where to change this", "the colours feel too bright at night", "great flow, one small thing felt slow"];
const NOTES = ["Fix in the shared component, add a test, keep the layout unchanged.", "Reproduce on the smallest supported phone first; acceptance: nothing is clipped at 320 px.", "Root cause first; acceptance: no freeze above 200 ms in the profile.", "Copy change only; use the wording in the letter."];

type Plan = { kind: "bug" | "idea" | "other"; text: string; screen: string | null; build: string; platform: string; photos: number; priority: number | null; labels: string[]; status: string; note: string | null; dupOf: number | null };

export function plan(n = COUNT): Plan[] {
  const r = rng(20261017);
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const out: Plan[] = [];
  for (let i = 0; i < n; i++) {
    const x = r();
    const kind = x < 0.6 ? "bug" : x < 0.85 ? "idea" : "other";
    const screen = r() < 0.08 ? null : pick(SCREENS);
    const body = pick(kind === "bug" ? BUGS : kind === "idea" ? IDEAS : OTHER);
    const text = `${screen ? screen + ": " : ""}${body}${r() < 0.3 ? `.\nHappens ${pick(["every time", "after an update", "only on wifi", "now and then"])}.` : ""}`;
    const s = r();
    const status = s < 0.6 ? "new" : s < 0.75 ? "ready" : s < 0.83 ? "doing" : s < 0.93 ? "done" : "wont_fix";
    const labels = [...new Set(Array.from({ length: Math.floor(r() * 3) }, () => pick(LABELS)))];
    out.push({
      kind, text, screen, build: pick(BUILDS), platform: pick(["ios", "android"]), photos: r() < 0.5 ? 1 + Math.floor(r() * 3 * r()) : 0,
      priority: r() < 0.35 ? null : Math.floor(r() * r() * 4), labels, status,
      note: status === "ready" || status === "doing" || status === "done" ? pick(NOTES) : null, dupOf: null,
    });
  }
  // about 10 duplicates: copies of earlier letters (never of a duplicate), reworded a little, pointing at the original.
  for (let k = 0; k < Math.round(n / 12); k++) {
    const at = 20 + Math.floor((k * (n - 25)) / Math.round(n / 12));
    const orig = out.slice(0, at).map((p, i) => [p, i] as const).filter(([p]) => p.dupOf === null && p.kind === "bug" && p.status === "new");
    const [o, oi] = orig[Math.floor(r() * orig.length)];
    out[at] = { ...o, text: o.text.split("\n")[0] + " (same here, build " + pick(BUILDS) + ")", status: "duplicate", note: null, priority: null, labels: [], photos: r() < 0.5 ? 1 : 0, dupOf: oi };
  }
  return out;
}

// ---- run ----
export type SeedOpts = { url: string; token: string; fetch?: typeof fetch; log?: (s: string) => void; count?: number };

export async function seed({ url, token, fetch: f = fetch, log = () => {}, count = COUNT }: SeedOpts) {
  const base = url.replace(/\/+$/, "");
  const call = async (path: string, init: RequestInit = {}, okStatus: number[] = [200, 201]) => {
    const res = await f(base + path, { ...init, headers: { authorization: `Bearer ${token}`, ...(typeof init.body === "string" ? { "content-type": "application/json" } : {}) } });
    if (!okStatus.includes(res.status)) throw new Error(`${init.method ?? "GET"} ${path}: ${res.status} ${((await res.json().catch(() => ({}))) as { error?: string }).error ?? ""}`);
    return res;
  };
  await call("/api/projects", { method: "POST", body: JSON.stringify({ slug: SLUG, name: "Demo App" }) }, [201, 409]);
  const plans = plan(count);
  const ids: number[] = [];
  const created = new Date().toISOString();
  for (const [i, p] of plans.entries()) {
    const form = new FormData();
    form.set("meta", JSON.stringify({ project: SLUG, kind: p.kind, text: p.text, screen: p.screen, build: p.build, app_version: `1.${p.build}.0`, platform: p.platform, device: p.platform === "ios" ? "iPhone 15" : "Pixel 8", os: p.platform === "ios" ? "iOS 19" : "Android 16", locale: "en-US" }));
    for (let n = 0; n < p.photos; n++) { const ph = photo(i, n); form.append("photo", new File([ph.bytes as BlobPart], ph.name, { type: ph.type })); }
    ids.push(((await (await call("/api/feedback", { method: "POST", body: form })).json()) as { id: number }).id);
    if ((i + 1) % 20 === 0) log(`added ${i + 1}/${count}`);
  }
  // decisions, 6 at a time
  const jobs = plans.map((p, i) => async () => {
    const patch = p.dupOf !== null ? { duplicate_of: ids[p.dupOf] } : { status: p.status, priority: p.priority, labels: p.labels, ...(p.note ? { note: p.note } : {}) };
    await call(`/api/feedback/${ids[i]}`, { method: "PATCH", body: JSON.stringify(patch) });
  });
  for (let i = 0; i < jobs.length; i += 6) await Promise.all(jobs.slice(i, i + 6).map((j) => j()));
  log(`done at ${created}`);
  return { count: ids.length, ids, withPhotos: plans.filter((p) => p.photos).length, duplicates: plans.filter((p) => p.dupOf !== null).length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { url: { type: "string" }, token: { type: "string" }, yes: { type: "boolean" } } });
  const url = values.url ?? process.env.POSTBOX_URL;
  const token = values.token ?? process.env.POSTBOX_TOKEN;
  if (!url || !token) { console.error("set POSTBOX_URL and POSTBOX_TOKEN (or --url and --token)"); process.exit(1); }
  if (!values.yes) { console.error(`this adds ${COUNT} letters to the "${SLUG}" mailbox at ${new URL(url).origin}; run again with --yes to confirm`); process.exit(1); }
  const r = await seed({ url, token, log: (s) => console.log(s) });
  console.log(`seeded ${r.count} letters (${r.withPhotos} with photos, ${r.duplicates} duplicates) into "${SLUG}"`);
}
