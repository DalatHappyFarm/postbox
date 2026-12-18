// Direct upload (docs/api.md): the browser PUTs each image to a staging key of the bucket with a presigned URL, and the submit then claims the keys.
// The images do not pass through the function, so the body limit of the host (about 4.5 MB on Vercel) does not apply to them.
import { S3Error, type BlobStore } from "./blob.ts";
import { tooBig, type Limits } from "./limits.ts";
import { hex } from "./secure.ts";

export const UPLOAD_EXPIRES = 300; // seconds a presigned URL works
export const MAX_UPLOADS_BODY = 16 * 1024; // the body of POST /api/uploads: a few short entries

export type Kind = "screenshot" | "photo" | "thumb";
export type Fail = { status: number; error: string };
export type Want = { kind: Kind; type: string; bytes: number };
export type Slot = { id: string; url: string; headers: Record<string, string> };

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png" };
/** The only keys that a submit may claim: a staging key made by presign(). */
const STAGING = /^uploads\/[0-9a-f]{32}\/\d\.(?:jpg|png)$/;
const isKind = (v: unknown): v is Kind => v === "screenshot" || v === "photo" || v === "thumb";
const invalid = (what: string): Fail => ({ status: 400, error: `invalid ${what}` });
const count = (list: { kind: Kind }[], kind: Kind) => list.filter((x) => x.kind === kind).length;

/** The files of a POST /api/uploads body, held to the limits of a multipart submit. */
export function parseWanted(body: unknown, L: Limits): { ok: Want[] } | Fail {
  const list = (body as { files?: unknown } | null)?.files;
  if (!Array.isArray(list) || !list.length) return { status: 400, error: "files required" };
  if (list.length > L.MAX_ATTACHMENTS + 1) return { status: 413, error: "too many images" };
  const want: Want[] = [];
  for (const f of list) {
    const { kind, type, bytes } = (f && typeof f === "object" ? f : {}) as Record<string, unknown>;
    if (!isKind(kind) || typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 1) return invalid("files");
    if (typeof type !== "string" || !Object.hasOwn(EXT, type)) return { status: 415, error: "images must be jpeg or png" };
    want.push({ kind, type, bytes });
  }
  if (count(want, "screenshot") > 1 || count(want, "thumb") > 1) return invalid("files");
  if (want.some((w) => w.kind === "thumb" && w.type !== "image/jpeg")) return { status: 415, error: "thumb must be jpeg" };
  const images = want.filter((w) => w.kind !== "thumb");
  const big = tooBig(images.length, images.map((w) => w.bytes), want.find((w) => w.kind === "thumb")?.bytes ?? 0, L);
  return big ? { status: 413, error: big } : { ok: want };
}

/** One presigned PUT for each file, all under one new staging prefix. The id of a file is its key. The browser sends the `headers`; the length is signed too. */
export function presign(put: NonNullable<BlobStore["presignPut"]>, want: Want[]): Promise<Slot[]> {
  const dir = `uploads/${hex(crypto.getRandomValues(new Uint8Array(16)))}`;
  return Promise.all(want.map(async (w, n) => {
    const id = `${dir}/${n}.${EXT[w.type]}`;
    return { id, url: await put(id, w.type, w.bytes, UPLOAD_EXPIRES), headers: { "content-type": w.type } };
  }));
}

/** The whole body, or null when it holds more than `max` bytes: the reader stops there, so a lax store cannot make the function read a huge object. */
async function readUpTo(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body?.getReader();
  for (let r = await reader?.read(); r && !r.done; r = await reader!.read()) {
    size += r.value.length;
    if (size > max) {
      await reader!.cancel();
      return null;
    }
    chunks.push(r.value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

export type Claimed = { files: { kind: "screenshot" | "photo"; blob: Blob }[]; thumb: Blob | null };

/**
 * Reads the staged objects that a submit names as `uploads: [{id, kind}]`. Each id must be a staging key.
 * The ids go into `staged` before the first read, so the caller deletes them whatever happens next.
 */
export async function claimUploads(blobs: BlobStore | null, list: unknown, L: Limits, staged: string[]): Promise<Claimed | Fail> {
  if (!Array.isArray(list)) return invalid("uploads");
  if (list.length > L.MAX_ATTACHMENTS + 1) return { status: 413, error: "too many images" };
  const claims: { id: string; kind: Kind }[] = [];
  for (const u of list) {
    const { id, kind } = (u && typeof u === "object" ? u : {}) as Record<string, unknown>;
    if (typeof id !== "string" || !STAGING.test(id) || !isKind(kind) || claims.some((c) => c.id === id)) return invalid("uploads");
    claims.push({ id, kind });
  }
  if (count(claims, "screenshot") > 1 || count(claims, "thumb") > 1) return invalid("uploads");
  if (!claims.length) return { files: [], thumb: null };
  if (!blobs) return { status: 500, error: "misconfigured" };
  staged.push(...claims.map((c) => c.id));
  const gone: Fail = { status: 400, error: "upload not found" };
  const read = await Promise.all(claims.map(async (c): Promise<Uint8Array | Fail> => {
    // Postbox made this key and checked its form. A bucket without s3:ListBucket answers 403 for a missing key, so 403 and 404 both mean gone.
    const obj = await blobs.get(c.id).catch((e) => {
      if (!(e instanceof S3Error && e.status === 403)) throw e;
      console.error("staging read failed:", e.message);
      return null;
    });
    if (!obj) return gone;
    const bytes = await readUpTo(obj.body, c.kind === "thumb" ? L.MAX_THUMB_BYTES : L.MAX_IMAGE_BYTES);
    return bytes ?? { status: 413, error: c.kind === "thumb" ? "thumb too large" : "image too large" };
  }));
  const failed = read.find((r): r is Fail => "error" in r);
  if (failed) return failed;
  const out: Claimed = { files: [], thumb: null };
  claims.forEach((c, i) => {
    const blob = new Blob([read[i] as Uint8Array<ArrayBuffer>]);
    if (c.kind === "thumb") out.thumb = blob;
    else out.files.push({ kind: c.kind, blob });
  });
  return out;
}
