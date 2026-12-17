import { neon } from "@neondatabase/serverless";
import { MAX_PIXELS, stripJpeg } from "./jpeg.ts";
import { blobStore, type BlobEnv, type BlobStore, type R2 } from "./blob.ts";
import { clientIp, ipGroup } from "./ip.ts";
import { CLOUDFLARE, type Platform } from "./platform.ts";
import { readLimits, tooBig, type Limits } from "./limits.ts";
import { cleanLogs, cleanMarks, cleanTrail, noteText, oneLine, type LogCaps } from "./context.ts";
import { checkFields } from "./fields.ts";
import { sealSettings } from "./crypto-settings.ts";
import { notifyNewLetter } from "./notify.ts";
import { connectTelegram, telegramUpdate } from "./telegram.ts";
import { MAX_ORIGINS, normalizeOrigin, originAllowed } from "./origins.ts";
import { hex, sha256, tokenOk } from "./secure.ts";
import { DEFAULT_SETTINGS, MAX_SETTINGS_BYTES, effectiveSettings, publicConfig, redactSettings, validateSettings, type Effective } from "./settings.ts";
import { DbConflict, DbInvalid, type Project, type Row, type Store } from "./store.ts";
import { MAX_UPLOADS_BODY, claimUploads, parseWanted, presign as presignAll } from "./uploads.ts";
import { d1Store } from "./store-d1.ts";
import { pgStore, type Sql } from "./store-pg.ts";

export type { Row, Store, R2 };
export type Env = { DB?: D1Database; DATABASE_URL?: string; ADMIN_TOKEN?: string; AGENT_TOKEN?: string; SETTINGS_KEY?: string; TELEGRAM_BOT_TOKEN?: string; TELEGRAM_CHAT_ID?: string; CLIENT_IP_HEADER?: string; DIRECT_UPLOAD?: string } & BlobEnv & { [K in keyof Limits]?: string | number };
/** Work that may finish after the response (Pages: ctx.waitUntil), the fetch it uses, and the host (default Cloudflare); tests pass their own. */
export type Deps = { wait: (p: Promise<unknown>) => void; fetch: typeof fetch; platform?: Platform };
const DEFAULT_DEPS: Deps = { wait: () => {}, fetch: (...a) => fetch(...a) };

const KINDS = ["bug", "idea", "other"];
const STATUSES = ["new", "ready", "doing", "done", "wont_fix", "duplicate"];
const SOURCES = ["app", "web"];
const LABEL = /^[a-z0-9-]{1,32}$/;
const PLATFORMS = ["ios", "android", "web"];
const BODY_SLACK = 64 * 1024; // meta fields and multipart framing on top of the images
const MAX_META = 256 * 1024; // a full meta (note, 100 logs, 9 marks) is well under this; parsed only below it
const IMAGE_TYPES = ["image/jpeg", "image/png"];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PRUNE_LIMIT = 200; // letters per prune and kind of work, so one submit never does a big job
export type Role = "admin" | "agent";
const DEVICE_PREFIX = "pbd_";
const FORBIDDEN = "forbidden for the agent token";
// The agent token may read letters and images, claim a letter and PATCH one (patch() limits the fields and the status).
const AGENT_STATUSES = ["new", "ready", "doing", "done"];
const agentMay = (m: string, seg: string[]) =>
  seg[0] === "feedback" && (m === "GET" || (m === "PATCH" && seg.length === 2) || (m === "POST" && seg.length === 3 && seg[2] === "claim"));

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type, x-project-key, x-device-id",
  "access-control-max-age": "86400",
};

const CORS_GET = { ...CORS, "access-control-allow-methods": "GET, OPTIONS" };

// public/_headers does not reach responses built here, so every JSON answer carries its own.
const JSON_HEADERS = { "content-type": "application/json", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; frame-ancestors 'none'" };
const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
const fail = (status: number, error: string, headers: HeadersInit = {}) => json({ error }, status, headers);


const segments = (pathname: string) => pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
/** The paths without a token: route() uses the same test to give its own errors their CORS headers. */
const isPublic = (pathname: string, name: "submit" | "config" | "uploads") => { const s = segments(pathname); return s.length === 1 && s[0] === name; };

export async function handle(req: Request, env: Env, store: Store, deps: Deps = DEFAULT_DEPS): Promise<Response> {
  const { pathname } = new URL(req.url);
  const seg = segments(pathname);
  const m = req.method;
  const L = readLimits(env);
  const blobs = blobStore(env, { fetch: deps.fetch, oidcToken: deps.platform?.oidcToken });
  // Direct upload needs a store that can presign, and DIRECT_UPLOAD=off turns it off (a bucket that has no CORS rule for the widget).
  const presign = env.DIRECT_UPLOAD?.trim().toLowerCase() === "off" ? undefined : blobs?.presignPut?.bind(blobs);

  if (seg[0] === "limits" && seg.length === 1 && m === "GET") {
    return json(
      { max_attachments: L.MAX_ATTACHMENTS, max_image_bytes: L.MAX_IMAGE_BYTES, max_total_bytes: L.MAX_TOTAL_BYTES, max_thumb_bytes: L.MAX_THUMB_BYTES, max_text: L.MAX_TEXT, image_types: IMAGE_TYPES, upload: presign ? "direct" : "multipart" },
      200,
      { "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" },
    );
  }
  if ((seg[0] === "submit" || seg[0] === "uploads") && seg.length === 1) {
    if (m === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (m !== "POST") return fail(405, "method not allowed", CORS);
    return seg[0] === "submit" ? submit(req, env, store, L, deps, blobs) : uploads(req, env, store, L, deps, presign);
  }
  if (seg[0] === "config" && seg.length === 1) {
    if (m === "OPTIONS") return new Response(null, { status: 204, headers: CORS_GET });
    if (m !== "GET") return fail(405, "method not allowed", CORS_GET);
    return config(req, store, L);
  }

  // An agent token equal to the admin token would grant the agent everything; refuse to serve.
  if (!env.ADMIN_TOKEN || env.AGENT_TOKEN === env.ADMIN_TOKEN) return fail(500, "misconfigured");
  // Telegram's webhook proves itself with a secret header, checked in telegramUpdate.
  if (seg[0] === "telegram" && seg.length === 1 && m === "POST") return telegramUpdate(req, env, store, L.MAX_TEXT, deps.fetch);
  // A phone trades a one-time code (shown as a QR code on the owner's computer) for a token of its own.
  if (seg[0] === "pair" && seg[1] === "claim" && seg.length === 2 && m === "POST") return claimPair(req, store);
  const bearer = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  let role: Role | null = null;
  let device: number | null = null; // the paired phone that sent this request
  if (bearer && (await tokenOk(bearer, env.ADMIN_TOKEN))) role = "admin";
  else if (bearer && env.AGENT_TOKEN && (await tokenOk(bearer, env.AGENT_TOKEN))) role = "agent";
  else if (bearer?.startsWith(DEVICE_PREFIX)) {
    device = await store.deviceSeen(hex(await sha256(bearer)), HOUR);
    if (device !== null) role = "admin"; // a paired phone is the owner's
  }
  if (!role) return fail(401, "unauthorized");
  if (role === "agent" && !agentMay(m, seg)) return fail(403, FORBIDDEN);

  if (seg[0] === "projects" && seg.length === 1) {
    if (m === "GET") return projects(store);
    if (m === "POST") return createProject(req, store);
  }
  if (seg[0] === "projects" && seg.length === 2 && m === "PATCH") return patchProject(seg[1], req, store);
  if (seg[0] === "projects" && seg[2] === "settings" && seg.length === 3) {
    if (m === "GET") return getSettings(seg[1], store);
    if (m === "PUT") return putSettings(seg[1], req, env, store);
  }
  if (seg[0] === "pair" && seg.length === 1 && m === "POST") return newPair(store);
  if (seg[0] === "devices" && seg.length === 1 && m === "GET") return json((await store.devices()).map((d) => ({ ...d, current: d.id === device })));
  if (seg[0] === "devices" && seg.length === 2 && m === "DELETE") return revokeDevice(seg[1], device, store);
  if (seg[0] === "telegram" && seg[1] === "connect" && seg.length === 2 && m === "POST") return connectTelegram(req, env, deps.fetch);
  if (seg[0] === "feedback") {
    if (seg.length === 1 && m === "GET") return list(new URL(req.url), store);
    if (seg.length === 1 && m === "POST") return addLetter(req, blobs, store, L);
    if (seg.length === 2 && seg[1] === "bulk" && m === "POST") return bulk(req, store);
    if (seg.length === 2 && seg[1] === "delete" && m === "POST") return remove(req, blobs, store);
    const id = /^\d{1,9}$/.test(seg[1] ?? "") ? Number(seg[1]) : null;
    if (seg.length >= 2 && id === null) return fail(404, "not found");
    if (seg.length === 2 && m === "GET") return one(id!, store);
    if (seg.length === 2 && m === "PATCH") return patch(id!, req, store, L, role);
    if (seg.length === 3 && seg[2] === "claim" && m === "POST") return claim(id!, store);
    if (m === "GET" && seg.length === 3 && seg[2] === "screenshot") return attachment(id!, 0, req, blobs, store);
    if (m === "GET" && seg.length === 3 && seg[2] === "thumb") return thumb(id!, req, blobs, store);
    if (m === "GET" && seg.length === 4 && seg[2] === "attachments" && /^\d{1,4}$/.test(seg[3])) return attachment(id!, Number(seg[3]), req, blobs, store);
  }
  return fail(404, "not found");
}

const clean = (v: string | null) => (v === null ? null : noteText(v));

const str = (v: unknown, max: number): string | null | undefined =>
  v === undefined || v === null ? null : typeof v === "string" && v.length <= max ? oneLine(v) : undefined;

const sniff = (b: Uint8Array): { ext: string; mime: string } | null =>
  b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? { ext: "jpg", mime: "image/jpeg" }
  : [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x) ? { ext: "png", mime: "image/png" }
  : null;

type Img = { kind: "screenshot" | "photo"; bytes: Uint8Array; ext: string; mime: string };

/** Type from magic bytes, then the pixel count from the header; JPEG metadata (EXIF, GPS, ...) is stripped. Returns a status and message on failure. */
function prepare(raw: Uint8Array, kind: Img["kind"]): Img | [number, string] {
  const t = sniff(raw);
  if (!t) return [415, "images must be jpeg or png"];
  if (t.mime === "image/png") {
    // The IHDR chunk comes first: 4 bytes length, "IHDR", then width and height as 32-bit numbers.
    const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    if (raw.length < 24 || v.getUint32(12) !== 0x49484452) return [415, "invalid png"];
    const px = v.getUint32(16) * v.getUint32(20);
    return px === 0 ? [415, "invalid png"] : px > MAX_PIXELS ? [415, "image has too many pixels"] : { kind, bytes: raw, ...t };
  }
  try {
    return { kind, bytes: stripJpeg(raw), ...t };
  } catch (e) {
    return [415, e instanceof Error ? e.message : "invalid jpeg"]; // stripJpeg throws only its own messages
  }
}

const META_FIELDS = [["screen", 200], ["app_version", 200], ["build", 200], ["device", 200], ["os", 200], ["locale", 200], ["url", 2000], ["device_id", 200]] as const;

/** The mailbox of the public key, with its settings as the server applies them; or the 401 or 403 answer. */
async function openMailbox(req: Request, store: Store, L: Limits, bad: (status: number, error: string) => Response): Promise<{ project: Project; settings: Effective } | Response> {
  const key = req.headers.get("x-project-key");
  if (!key) return bad(401, "missing project key");
  const project = await store.projectByKey(key);
  if (!project) return bad(401, "invalid project key");
  const settings = effectiveSettings(project.settings, L);
  if (!originAllowed(req.headers.get("origin"), settings.access.allowedOrigins)) return bad(403, "origin not allowed");
  return { project, settings };
}

/** What the widget needs of the mailbox's settings. Same key and origin checks as submit. */
async function config(req: Request, store: Store, L: Limits) {
  const box = await openMailbox(req, store, L, (status, error) => fail(status, error, CORS_GET));
  if (box instanceof Response) return box;
  return json(publicConfig(box.settings), 200, { ...CORS_GET, "cache-control": "no-store" });
}

type Admitted = { project: Project; settings: Effective; reporter: string; atLimit: boolean; log: () => Promise<void> };

/**
 * The checks that every public call which takes a letter or its images passes: key, origin, rate limits, a full mailbox.
 * The caller logs the call with `log()`, so that each call counts once.
 * `spare` is for a submit that says `?uploads=1`: its own uploads call has logged this letter already, so a counter that is exactly at its limit does not refuse yet.
 * `atLimit` tells the submit that this happened, and the submit then decides after it has read the body.
 * Without the flag, a counter at its limit refuses before any body is read.
 */
async function admit(req: Request, env: Env, store: Store, L: Limits, deps: Deps, bad: (status: number, error: string) => Response, spare = false): Promise<Admitted | Response> {
  // 1. key and rate limit first: a rejected caller costs no body read.
  // The origin check comes before the rate limit, so a page on another site cannot use up the mailbox's hourly allowance.
  const box = await openMailbox(req, store, L, bad);
  if (box instanceof Response) return box;
  const { project, settings: S } = box;

  // An IPv6 caller owns a whole /64, so the address is grouped; otherwise one caller could rotate through 2^64 addresses.
  const ip = ipGroup(clientIp(req.headers, deps.platform ?? CLOUDFLARE, env.CLIENT_IP_HEADER));
  // ponytail: plain sha-256 of ip + device id, no secret salt; the hash only groups submits, add a salt if it is ever shown to anyone.
  // The device id comes from a header so the check needs no body; without it the limit is per ip.
  const reporter = hex(await sha256(`${ip}|${(req.headers.get("x-device-id") ?? "").slice(0, 200)}`));
  const ipHash = hex(await sha256(ip));
  const n = await store.rateCounts(reporter, ipHash, project.id, HOUR);
  const rate = S.access.rateLimits;
  const room = spare ? 1 : 0;
  const counts: [number, number][] = [[n.device, rate.perDeviceHour], [n.ip, rate.perIpHour], [n.project, rate.perMailboxHour]];
  if (counts.some(([used, limit]) => used >= limit + room)) return bad(429, "rate limit exceeded");
  // Letters in status new never expire, so a flood would fill the database until the owner moves letters out of new.
  if ((await store.unreadCount(project.id)) >= L.MAX_NEW_LETTERS) return bad(429, "mailbox full");
  // ponytail: count-then-insert is not atomic, so a burst can overshoot the limit slightly; fine for a single-owner test tool.
  return { project, settings: S, reporter, atLimit: counts.some(([used, limit]) => used >= limit), log: () => store.logSubmit(project.id, reporter, ipHash) };
}

async function submit(req: Request, env: Env, store: Store, L: Limits, deps: Deps, blobs: BlobStore | null): Promise<Response> {
  const bad = (status: number, error: string) => fail(status, error, CORS);
  const a = await admit(req, env, store, L, deps, bad, new URL(req.url).searchParams.get("uploads") === "1");
  if (a instanceof Response) return a;
  const { project, settings: S, reporter } = a;

  // The staging objects of a direct upload are gone once the letter is stored, and also when the submit fails.
  const staged: string[] = [];
  const finish = (res: Response) => {
    if (staged.length && blobs) deps.wait(blobs.delete(staged).catch((e) => console.error("staging delete failed:", e instanceof Error ? e.message : "unknown")));
    return res;
  };
  // One letter counts once. A letter whose images came from an uploads call was counted there, so it logs nothing here.
  // Every other submit logs, whatever its result, so malformed floods count too; a failed claim of fake ids logs as well.
  let p: Letter | Response;
  try {
    p = await parseLetter(req, blobs, L, bad, S.diagnostics, S, staged);
  } catch (e) {
    await a.log();
    throw e;
  }
  const counted = !(p instanceof Response) && staged.length > 0;
  if (!counted) await a.log();
  if (p instanceof Response) return finish(p);
  if (a.atLimit && !counted) return bad(429, "rate limit exceeded");

  // Retention promised to users: each mailbox sets its days (settings.privacy); the ages here are for a mailbox that has no value.
  // ponytail: runs on submit, 200 letters per kind of work at most, so a mailbox with no new feedback keeps old data longer; move to a cron trigger if that matters.
  const { keys, purged } = await store.prune({ logAgeMs: DAY, closedAgeMs: DEFAULT_SETTINGS.privacy.closedLetterRetentionDays * DAY, imageAgeMs: DEFAULT_SETTINGS.privacy.imageRetentionDays * DAY, limit: PRUNE_LIMIT });
  // After the response. A failed delete leaves the letters unmarked, so the next submit tries again.
  if (keys.length && blobs) deps.wait(blobs.delete(keys).then(() => purged.length ? store.markPurged(purged) : undefined)
    .catch((e) => console.error("image purge failed:", e instanceof Error ? e.message : "unknown")));

  const id = await saveLetter(blobs, store, project, p, "app", reporter);
  if (id === null) return finish(bad(500, "could not store images"));
  const letter = { id, kind: p.kind, text: p.text, screen: p.f.screen, platform: p.b.platform ?? null, marks: p.f.marks?.length ?? 0 };
  deps.wait(notifyNewLetter(env, store, project, letter, new URL(req.url).origin, deps.fetch)
    .catch((e) => console.error("notify failed:", e instanceof Error ? e.message : "unknown")));
  return finish(json({ id }, 201, CORS));
}

/** Step one of a direct upload: a presigned PUT for each image the browser wants to send. Step two is the submit, with `uploads`. */
async function uploads(req: Request, env: Env, store: Store, L: Limits, deps: Deps, presign: NonNullable<BlobStore["presignPut"]> | undefined): Promise<Response> {
  const bad = (status: number, error: string) => fail(status, error, CORS);
  if (!presign) return bad(501, "direct upload is not available");
  const a = await admit(req, env, store, L, deps, bad);
  if (a instanceof Response) return a;
  await a.log(); // before the body is read, so malformed floods count too
  const cl = req.headers.get("content-length");
  if (cl === null || !/^\d{1,15}$/.test(cl)) return bad(411, "content-length required");
  if (Number(cl) > MAX_UPLOADS_BODY) return bad(413, "body too large");
  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return bad(400, "invalid json");
  }
  const want = parseWanted(body, L);
  if ("error" in want) return bad(want.status, want.error);
  return json({ uploads: await presignAll(presign, want.ok) }, 200, { ...CORS, "cache-control": "no-store" });
}

type Letter = { b: Row; text: string; kind: string; f: Row; imgs: Img[]; thumb: Img | null };

/**
 * Steps 2 to 5 shared by the public submit and the admin add: length guard, body, field checks, sizes, magic bytes, stripping.
 * `S` (the mailbox settings) is given by the public submit: it checks the reporter fields against the form before any image is read.
 * `staged` is given by the public submit too: it takes the `uploads` of a direct upload, and gets the keys of the staging objects to delete.
 */
async function parseLetter(req: Request, blobs: BlobStore | null, L: Limits, bad: (status: number, error: string) => Response, diagnostics: LogCaps, S?: Effective, staged?: string[]): Promise<Letter | Response> {
  // 2. Content-Length guard before parsing.
  const multipart = (req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
  const cl = req.headers.get("content-length");
  if (cl === null || !/^\d{1,15}$/.test(cl)) return bad(411, "content-length required");
  const maxBody = BODY_SLACK + (multipart ? L.MAX_TOTAL_BYTES + L.MAX_THUMB_BYTES : Math.ceil((L.MAX_IMAGE_BYTES * 4) / 3));
  if (Number(cl) > maxBody) return bad(413, "body too large");

  let b: Row;
  const files: { kind: Img["kind"]; blob: Blob }[] = [];
  let thumbBlob: Blob | null = null;
  let jsonShot: string | null = null;
  if (multipart) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return bad(400, "invalid multipart body");
    }
    const meta = form.get("meta");
    if (typeof meta !== "string") return bad(400, "meta is required");
    if (meta.length > MAX_META) return bad(413, "meta too large");
    try {
      b = JSON.parse(meta);
    } catch {
      return bad(400, "invalid json");
    }
    const shot = form.get("screenshot");
    const photos = form.getAll("photo");
    const th = form.get("thumb");
    if ([shot, th, ...photos].some((v) => typeof v === "string")) return bad(400, "image fields must be files");
    if (shot) files.push({ kind: "screenshot", blob: shot as Blob });
    for (const p of photos) files.push({ kind: "photo", blob: p as Blob });
    thumbBlob = (th as Blob | null) ?? null;
  } else {
    try {
      b = JSON.parse(await req.text());
    } catch {
      return bad(400, "invalid json");
    }
    if (b && typeof b === "object" && b.screenshot != null) {
      if (typeof b.screenshot !== "string") return bad(400, "invalid screenshot");
      jsonShot = b.screenshot;
    }
  }
  if (!b || typeof b !== "object" || Array.isArray(b)) return bad(400, "invalid json");

  const text = typeof b.text === "string" ? noteText(b.text).trim() : "";
  if (!text) return bad(400, "text is required");
  if (text.length > L.MAX_TEXT) return bad(413, "text too long");
  const kind = b.kind ?? "other";
  if (!KINDS.includes(kind)) return bad(400, "invalid kind");
  if (b.platform != null && !PLATFORMS.includes(b.platform)) return bad(400, "invalid platform");
  const f: Row = {};
  for (const [k, max] of META_FIELDS) {
    const v = str(b[k], max);
    if (v === undefined) return bad(400, `invalid ${k}`);
    f[k] = v;
  }
  f.fields = null;
  if (S) {
    const r = checkFields(b.fields, S.form.fields, { anonymous: S.access.allowAnonymous });
    if ("error" in r) return bad(r.status, r.error);
    f.fields = r.ok;
  }

  if (staged && b.uploads !== undefined) {
    const got = await claimUploads(blobs, b.uploads, L, staged);
    if ("error" in got) return bad(got.status, got.error);
    files.push(...got.files);
    thumbBlob = got.thumb ?? thumbBlob;
  }

  // 3. counts and sizes, from the declared sizes (for a direct upload, the real ones), before any image byte is decoded.
  const big = tooBig(files.length + (jsonShot !== null ? 1 : 0), files.map((x) => x.blob.size), thumbBlob?.size ?? 0, L);
  if (big) return bad(413, big);

  const raws: { kind: Img["kind"]; bytes: Uint8Array }[] = [];
  if (jsonShot !== null) {
    const padding = jsonShot.endsWith("==") ? 2 : jsonShot.endsWith("=") ? 1 : 0;
    if ((jsonShot.length * 3) / 4 - padding > L.MAX_IMAGE_BYTES) return bad(413, "screenshot too large");
    try {
      raws.push({ kind: "screenshot", bytes: Uint8Array.from(atob(jsonShot), (c) => c.charCodeAt(0)) });
    } catch {
      return bad(400, "invalid screenshot");
    }
    if (raws[0].bytes.length > L.MAX_IMAGE_BYTES) return bad(413, "screenshot too large");
  }
  const toRead = [...files.map((x) => x.blob), ...(thumbBlob ? [thumbBlob] : [])];
  const read = await Promise.all(toRead.map((x) => x.arrayBuffer()));
  files.forEach((x, i) => raws.push({ kind: x.kind, bytes: new Uint8Array(read[i]) }));
  // 4 + 5. magic bytes, then metadata stripping.
  const prepared = raws.map((r) => prepare(r.bytes, r.kind));
  for (const p of prepared) if (Array.isArray(p)) return bad(p[0], p[1]);
  const imgs = prepared as Img[];
  let thumb: Img | null = null;
  if (thumbBlob) {
    const t = prepare(new Uint8Array(read[files.length]), "photo");
    if (Array.isArray(t)) return bad(t[0], t[1]);
    if (t.mime !== "image/jpeg") return bad(415, "thumb must be jpeg");
    thumb = t;
  }
  if (imgs.length && !blobs) return bad(500, "misconfigured");
  f.logs = cleanLogs(b.logs, diagnostics);
  f.marks = cleanMarks(b.marks, b.element);
  f.trail = cleanTrail(b.trail);
  return { b, text, kind, f, imgs, thumb };
}

/** Insert the row, then write images in parallel; any failure removes what was written and the row. Returns the new id or null. */
async function saveLetter(blobs: BlobStore | null, store: Store, project: { id: number; slug: string }, p: Letter, source: "app" | "web", reporter: string | null): Promise<number | null> {
  const { b, text, kind, f, imgs, thumb } = p;
  const id = await store.insertLetter({
    project_id: project.id, kind, text, screen: f.screen, app_version: f.app_version, build: f.build, platform: b.platform ?? null, device: f.device, os: f.os,
    locale: f.locale, url: f.url, reporter_hash: reporter, source, logs: f.logs, marks: f.marks, trail: f.trail, fields: f.fields,
  });

  if (imgs.length) {
    // 6. keys <slug>/<id>/<n>.<ext>; parallel puts; any failure removes what was written and the row.
    const base = `${project.slug}/${id}`;
    const meta = imgs.map((x, n) => ({ position: n, kind: x.kind, r2_key: `${base}/${n}.${x.ext}`, bytes: x.bytes.length, content_type: x.mime }));
    const thumbKey = thumb ? `${base}/thumb.jpg` : null;
    const keys = [...meta.map((m) => m.r2_key), ...(thumbKey ? [thumbKey] : [])];
    try {
      await Promise.all([
        ...imgs.map((x, n) => blobs!.put(meta[n].r2_key, x.bytes, x.mime)),
        ...(thumb ? [blobs!.put(thumbKey!, thumb.bytes, "image/jpeg")] : []),
      ]);
      await store.attachImages(id, meta, thumbKey);
    } catch (e) {
      console.error("image write failed:", e instanceof Error ? e.message : "unknown"); // the S3 status and code only, so an operator can see AccessDenied
      await blobs!.delete(keys).catch(() => {});
      await store.deleteLetter(id);
      return null;
    }
  }
  return id;
}


const zeroCounts = (rows: Row[] = []) => {
  const o: Record<string, number> = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of rows) o[r.status] = r.n;
  return o;
};

// ponytail: ids are capped at 2.1 billion rows (and stay numbers on every driver); widen to text if that ever matters.
async function list(url: URL, store: Store) {
  const q = url.searchParams;
  const project = q.get("project");
  const kind = q.get("kind");
  if (kind && !KINDS.includes(kind)) return fail(400, "invalid kind");
  const statuses = q.get("status")?.split(",") ?? null;
  if (statuses && !statuses.every((s) => STATUSES.includes(s))) return fail(400, "invalid status");
  const prio = q.get("priority");
  if (prio !== null && !/^[0-3]$|^none$/.test(prio)) return fail(400, "invalid priority");
  const label = q.get("label");
  if (label !== null && !LABEL.test(label)) return fail(400, "invalid label");
  const source = q.get("source");
  if (source !== null && !SOURCES.includes(source)) return fail(400, "invalid source");
  const screen = q.get("screen");
  const build = q.get("build");
  if ((screen?.length ?? 0) > 200 || (build?.length ?? 0) > 200) return fail(400, "invalid filter");
  const text = q.get("q")?.trim() || null;
  if ((text?.length ?? 0) > 200) return fail(400, "invalid q");
  const sort = q.get("sort") ?? "new";
  if (!["new", "old", "priority"].includes(sort)) return fail(400, "invalid sort");
  // Cursor: the last id, or `<priority 0-4>.<id>` for sort=priority (4 stands for not set).
  const cursor = q.get("cursor");
  const cm = cursor ? (sort === "priority" ? /^([0-4])\.(\d{1,9})$/ : /^()(\d{1,9})$/).exec(cursor) : null;
  if (cursor && !cm) return fail(400, "invalid cursor");
  const limit = Math.min(Math.max(Number(q.get("limit") ?? 50) || 50, 1), 200);
  // Counts: same project, kind and search filters, not the other facets; first page only, so paging costs nothing extra.
  const { rows, counts } = await store.list({
    project, statuses, kind, screen, build, priority: prio, label, source, text, sort: sort as "new" | "old" | "priority",
    cursor: cm ? { priority: cm[1] ? Number(cm[1]) : null, id: Number(cm[2]) } : null, limit: limit + 1,
  }, !cursor);
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  const next = rows.length > limit ? (sort === "priority" ? `${last.priority ?? 4}.${last.id}` : String(last.id)) : null;
  return json({ items, next_cursor: next, ...(counts ? { counts: { status: zeroCounts(counts.status), screen: counts.screen } } : {}) });
}

async function one(id: number, store: Store) {
  const row = await store.letter(id);
  return row ? json(row) : fail(404, "not found");
}

const validLabels = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length <= 8 && v.every((x) => typeof x === "string" && LABEL.test(x)) ? [...new Set(v as string[])] : null;
const isPrio = (v: unknown) => v === null || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 3);

async function patch(id: number, req: Request, store: Store, L: Limits, role: Role) {
  let b: Row;
  try {
    b = await req.json();
  } catch {
    return fail(400, "invalid json");
  }
  if (!b || typeof b !== "object" || Array.isArray(b)) return fail(400, "invalid json");
  const has = (k: string) => b[k] !== undefined;
  if (!["status", "note", "agent_note", "priority", "labels", "duplicate_of", "facts_confirmed"].some(has)) return fail(400, "status, note, agent_note, priority, labels, duplicate_of or facts_confirmed required");
  // The agent token only reports on a letter it holds: never the owner's fields (the facts flag included), never Won't fix or Duplicate.
  const agent = role === "agent";
  if (agent && (["note", "priority", "labels", "duplicate_of", "facts_confirmed"].some(has) || (has("status") && !AGENT_STATUSES.includes(b.status)))) return fail(403, FORBIDDEN);
  if (has("status") && !STATUSES.includes(b.status)) return fail(400, "invalid status");
  if (has("facts_confirmed") && typeof b.facts_confirmed !== "boolean") return fail(400, "invalid facts_confirmed");
  if (b.facts_confirmed === true && b.status !== "ready") return fail(400, "facts_confirmed needs status ready"); // only the owner's Ready decision confirms facts
  for (const k of ["note", "agent_note"]) if (has(k) && b[k] !== null && (typeof b[k] !== "string" || b[k].length > L.MAX_TEXT)) return fail(400, `invalid ${k}`);
  if (has("priority") && !isPrio(b.priority)) return fail(400, "invalid priority");
  const labels = has("labels") ? validLabels(b.labels) : null;
  if (has("labels") && !labels) return fail(400, "invalid labels");
  const dup = b.duplicate_of;
  if (has("duplicate_of") && dup !== null && !(Number.isInteger(dup) && dup > 0 && dup < 1e9)) return fail(400, "invalid duplicate_of");
  if (typeof dup === "number") {
    if (dup === id) return fail(400, "a letter cannot be a duplicate of itself");
    if (has("status") && b.status !== "duplicate") return fail(400, "duplicate_of needs status duplicate");
    const { me, target, meHasDups } = await store.duplicateCheck(id, dup);
    if (!me) return fail(404, "not found");
    if (!target) return fail(400, "duplicate_of does not exist");
    if (target.project_id !== me.project_id) return fail(400, "duplicate_of must be in the same project");
    if (target.status === "duplicate") return fail(400, "duplicate_of points at a duplicate; use the original");
    if (meHasDups) return fail(400, "other letters are duplicates of this one");
  } else if (b.status === "duplicate") return fail(400, "status duplicate needs duplicate_of");
  let found: boolean;
  try {
    found = await store.patch(id, {
      actor: agent ? "agent" : "owner",
      status: typeof dup === "number" ? "duplicate" : b.status ?? null,
      ...(has("note") && { note: clean(b.note) }), ...(has("agent_note") && { agent_note: clean(b.agent_note) }), ...(has("priority") && { priority: b.priority }),
      ...(labels && { labels }), ...(has("duplicate_of") && { dup }), ...(agent && { from: "doing" }),
      // An owner's Ready decision sets the flag (false when it does not say true); the agent handing a letter back leaves it alone.
      ...(!agent && (b.status === "ready" || has("facts_confirmed")) && { facts: b.facts_confirmed === true }),
    });
  } catch (e) {
    if (e instanceof DbInvalid) return fail(400, "invalid value");
    throw e;
  }
  if (!found) {
    const cur = agent ? await store.letter(id) : null;
    return cur ? json({ error: "not in progress", status: cur.status }, 409) : fail(404, "not found");
  }
  return json(await store.letter(id));
}

/** Ready -> In progress in one statement, so two agents cannot both take a letter; 409 when it is not Ready. */
async function claim(id: number, store: Store) {
  const r = await store.claim(id);
  if (r.claimed) return json(await store.letter(id));
  return r.status ? json({ error: "not ready", status: r.status }, 409) : fail(404, "not found");
}

const BULK_MAX = 200;

async function bulk(req: Request, store: Store) {
  let b: Row;
  try {
    b = await req.json();
  } catch {
    return fail(400, "invalid json");
  }
  const ids: unknown = b?.ids;
  if (!Array.isArray(ids) || !ids.length) return fail(400, "ids required");
  if (ids.length > BULK_MAX) return fail(413, `at most ${BULK_MAX} ids`);
  if (!ids.every((x) => Number.isInteger(x) && x > 0 && x < 1e9)) return fail(400, "invalid ids");
  const p = b.patch;
  if (!p || typeof p !== "object" || Array.isArray(p)) return fail(400, "patch required");
  if (!["status", "priority", "labels_add", "labels_remove"].some((k) => p[k] !== undefined)) return fail(400, "empty patch");
  if (p.status !== undefined && (!STATUSES.includes(p.status) || p.status === "duplicate")) return fail(400, p.status === "duplicate" ? "use duplicate_of on one letter" : "invalid status");
  if (p.priority !== undefined && !isPrio(p.priority)) return fail(400, "invalid priority");
  const add = p.labels_add === undefined ? [] : validLabels(p.labels_add);
  const remove = p.labels_remove === undefined ? [] : validLabels(p.labels_remove);
  if (!add || !remove) return fail(400, "invalid labels");
  const uniq = [...new Set(ids as number[])];
  let n: number;
  try {
    n = await store.bulk(uniq, { ...(p.status !== undefined && { status: p.status }), ...(p.priority !== undefined && { priority: p.priority }), add, remove });
  } catch (e) {
    if (e instanceof DbInvalid) return fail(400, "too many labels");
    throw e;
  }
  if (n !== uniq.length) return fail(404, "some ids do not exist");
  return json({ updated: n });
}

/** Delete letters for good, rows and images; all ids must exist or nothing is deleted (404). */
async function remove(req: Request, blobs: BlobStore | null, store: Store) {
  let b: Row;
  try {
    b = await req.json();
  } catch {
    return fail(400, "invalid json");
  }
  const ids: unknown = b?.ids;
  if (!Array.isArray(ids) || !ids.length) return fail(400, "ids required");
  if (ids.length > BULK_MAX) return fail(413, `at most ${BULK_MAX} ids`);
  if (!ids.every((x) => Number.isInteger(x) && x > 0 && x < 1e9)) return fail(400, "invalid ids");
  const uniq = [...new Set(ids as number[])];
  const r = await store.deleteLetters(uniq);
  if (r.n !== uniq.length) return fail(404, "some ids do not exist");
  // After the rows are gone: an image that fails to delete here still expires with the bucket rule (self-hosting.md, Image retention).
  if (r.keys.length && blobs) await blobs.delete(r.keys).catch((e: unknown) => console.error("image delete failed:", e instanceof Error ? e.message : "unknown"));
  return json({ deleted: r.n, back_to_unread: r.freed });
}

async function addLetter(req: Request, blobs: BlobStore | null, store: Store, L: Limits) {
  const p = await parseLetter(req, blobs, L, fail, DEFAULT_SETTINGS.diagnostics); // the mailbox is not known yet
  if (p instanceof Response) return p;
  const slug = p.b.project;
  if (typeof slug !== "string") return fail(400, "project is required");
  const project = await store.projectBySlug(slug);
  if (!project) return fail(404, "unknown project");
  if (p.b.fields != null) {
    // The owner adds the letter by hand: the types and the form keys count, `required` and `allowAnonymous` do not.
    const r = checkFields(p.b.fields, (await store.settings(slug))?.form.fields ?? [], null);
    if ("error" in r) return fail(r.status, r.error);
    p.f.fields = r.ok;
  }
  const id = await saveLetter(blobs, store, project, p, "web", null);
  return id === null ? fail(500, "could not store images") : json({ id }, 201);
}

async function projects(store: Store) {
  const rows = await store.projects();
  return json(rows.map((r) => ({ ...r, counts: { ...zeroCounts(), ...(r.counts ?? {}) } })));
}

// Content never changes under a key, so the answer is cacheable by the owner's browser (private) and revalidates by ETag.
async function stream(key: string, mime: string, req: Request, blobs: BlobStore | null) {
  if (!blobs) return fail(500, "misconfigured");
  const obj = await blobs.get(key, req.headers.get("if-none-match"));
  if (!obj) return fail(404, "not found");
  const h: Record<string, string> = { "content-type": mime, "cache-control": "private, max-age=86400, immutable", "x-content-type-options": "nosniff" };
  if (obj.etag) h.etag = obj.etag;
  return new Response(obj.notModified ? null : obj.body, { status: obj.notModified ? 304 : 200, headers: h });
}

async function attachment(id: number, position: number, req: Request, blobs: BlobStore | null, store: Store) {
  const row = await store.attachmentKey(id, position);
  return row ? stream(row.r2_key, row.content_type, req, blobs) : fail(404, "no such attachment");
}

async function thumb(id: number, req: Request, blobs: BlobStore | null, store: Store) {
  const key = await store.thumbKey(id);
  return key ? stream(key, "image/jpeg", req, blobs) : fail(404, "no thumb");
}

export const PAIR_MINUTES = 5;

/** A code for "sign in on your phone": 128 random bits, kept only as a hash, valid once for PAIR_MINUTES. */
async function newPair(store: Store) {
  await store.prunePairs();
  const code = hex(crypto.getRandomValues(new Uint8Array(16)));
  const expires_at = await store.newPair(hex(await sha256(code)), PAIR_MINUTES * 60_000);
  return json({ code, expires_at });
}

/** Trade a valid code for a token of this phone; the code is gone after this, used or not. */
async function claimPair(req: Request, store: Store) {
  let b: Row;
  try {
    b = await req.json();
  } catch {
    return fail(400, "invalid json");
  }
  if (typeof b?.code !== "string" || !/^[0-9a-f]{32}$/.test(b.code)) return fail(400, "invalid code");
  if (!(await store.claimPair(hex(await sha256(b.code))))) return fail(404, "this code has expired or was already used");
  const token = DEVICE_PREFIX + hex(crypto.getRandomValues(new Uint8Array(32)));
  await store.newDevice(hex(await sha256(token)), oneLine(req.headers.get("user-agent") ?? "").trim().slice(0, 100) || null);
  return json({ token }, 200, { "cache-control": "no-store" });
}

/** `current` is the phone that sent the request (sign out); a number is another phone (revoke). */
async function revokeDevice(which: string, current: number | null, store: Store) {
  const id = which === "current" ? current : /^\d{1,9}$/.test(which) ? Number(which) : null;
  if (id === null) return fail(404, which === "current" ? "this request does not use a paired phone token" : "not found");
  return (await store.deleteDevice(id)) ? json({ revoked: id }) : fail(404, "not found");
}

/** Set a mailbox's allowed origins (the whole list; [] allows any origin). */
async function patchProject(slug: string, req: Request, store: Store) {
  let b: Row;
  try {
    b = await req.json();
  } catch {
    return fail(400, "invalid json");
  }
  const list: unknown = b?.allowed_origins;
  if (!Array.isArray(list)) return fail(400, "allowed_origins required");
  if (list.length > MAX_ORIGINS) return fail(400, `at most ${MAX_ORIGINS} origins`);
  const origins: string[] = [];
  for (const x of list) {
    const o = typeof x === "string" ? normalizeOrigin(x) : null;
    if (!o) return fail(400, `invalid origin: ${String(x).slice(0, 100)}`);
    if (!origins.includes(o)) origins.push(o);
  }
  const row = await store.setOrigins(slug, origins);
  return row ? json(row) : fail(404, "unknown project");
}

const NO_STORE = { "cache-control": "no-store" };

async function getSettings(slug: string, store: Store) {
  const doc = await store.settings(slug);
  return doc ? json(redactSettings(doc), 200, NO_STORE) : fail(404, "unknown project");
}

/** Replaces the whole document. A secret takes a new value, `{"set": true}` (keep) or null (clear); see lib/settings.ts. */
async function putSettings(slug: string, req: Request, env: Env, store: Store) {
  const current = await store.settings(slug);
  if (!current) return fail(404, "unknown project");
  const cl = req.headers.get("content-length");
  if (cl !== null && Number(cl) > MAX_SETTINGS_BYTES) return fail(413, "body too large");
  const raw = await req.text();
  if (raw.length > MAX_SETTINGS_BYTES) return fail(413, "body too large");
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return fail(400, "invalid json");
  }
  const checked = validateSettings(input, current);
  if ("error" in checked) return fail(400, checked.error);
  const doc = await sealSettings(checked.ok, env.SETTINGS_KEY);
  if (!doc) return fail(400, "SETTINGS_KEY is not set");
  // ponytail: read, check, write is not atomic; two owners saving at once means the last save wins.
  await store.setSettings(slug, doc);
  return json(redactSettings(doc), 200, NO_STORE);
}

async function createProject(req: Request, store: Store) {
  let b: Row;
  try {
    b = await req.json();
  } catch {
    return fail(400, "invalid json");
  }
  if (typeof b?.slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(b.slug)) return fail(400, "invalid slug");
  if (typeof b.name !== "string" || b.name.length < 1 || b.name.length > 100) return fail(400, "invalid name");
  const publicKey = "pbk_" + hex(crypto.getRandomValues(new Uint8Array(24)));
  try {
    await store.createProject(b.slug, b.name, publicKey);
  } catch (e) {
    if (e instanceof DbConflict) return fail(409, "slug already exists");
    throw e;
  }
  return json({ slug: b.slug, name: b.name, public_key: publicKey }, 201);
}

/** The core entry. Each host builds its Platform: without `wait`, the work that may follow the response is finished before the answer goes out. */
export async function route(req: Request, env: Env, platform: Platform = CLOUDFLARE): Promise<Response> {
  const { pathname } = new URL(req.url);
  // A web page cannot read an answer that has no CORS headers (it sees "Failed to fetch"), so every answer of the submit and config routes carries them.
  const posting = isPublic(pathname, "submit") || isPublic(pathname, "uploads");
  const cors = posting ? CORS : isPublic(pathname, "config") ? CORS_GET : {};
  if (!env.DB && !env.DATABASE_URL) {
    // /api/limits and the preflights need no database, so clients can use them even before the secrets are set.
    const noDb = new Proxy({} as Store, { get: () => async () => { throw new Error("no database"); } });
    const open = (pathname === "/api/limits" && req.method === "GET") || ((posting || isPublic(pathname, "config")) && req.method === "OPTIONS");
    return open ? handle(req, env, noDb) : fail(500, "misconfigured", cors);
  }
  const later: Promise<unknown>[] = [];
  const wait = platform.wait ?? ((p: Promise<unknown>) => { later.push(p); });
  try {
    // A D1 binding wins over DATABASE_URL, so a deployment moves to D1 by adding the binding.
    const store = env.DB ? d1Store(env.DB) : pgStore(neon(env.DATABASE_URL!) as unknown as Sql);
    const res = await handle(req, env, store, { wait, fetch: (...a) => fetch(...a), platform });
    await Promise.allSettled(later); // every caller of wait() catches its own errors
    return res;
  } catch (e) {
    // Never log request bodies or keys; the message of a db error is enough.
    console.error("api error:", e instanceof Error ? e.message : "unknown");
    return fail(500, "internal error", cors);
  }
}
