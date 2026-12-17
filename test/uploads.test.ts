import { beforeEach, describe, expect, it, vi } from "vitest";
import { handle, route, type Deps, type Env } from "../lib/api.ts";
import type { BlobStore } from "../lib/blob.ts";
import { DEFAULTS } from "../lib/limits.ts";
import { claimUploads } from "../lib/uploads.ts";
import { SECRET, fakeS3 } from "./fake-s3.ts";
import { TOKEN, exifSegment, jpeg, png, setup } from "./helpers.ts";

const HOST = "bkt.s3.eu-west-1.amazonaws.com";
const STAGING = /^uploads\/[0-9a-f]{32}\/\d\.(jpg|png)$/;
type Slot = { id: string; url: string; headers: Record<string, string> };

let t: Awaited<ReturnType<typeof setup>>;
let s3: ReturnType<typeof fakeS3>;
let env: Env;
let pending: Promise<unknown>[];
beforeEach(async () => {
  t = await setup();
  s3 = fakeS3();
  pending = [];
  env = { DATABASE_URL: "x", ADMIN_TOKEN: TOKEN, STORAGE: "s3", S3_BUCKET: "bkt", S3_REGION: "eu-west-1", S3_ACCESS_KEY_ID: "AKIDEXAMPLE", S3_SECRET_ACCESS_KEY: SECRET };
});

const deps = (): Deps => ({ wait: (p) => { pending.push(p); }, fetch: s3.f });
const call = (path: string, init: RequestInit = {}, e = env, d = deps()) => handle(new Request(`https://hub.test${path}`, init), e, t.dbStore, d);
const admin = (path: string, init: RequestInit = {}) => call(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...init.headers } });
const settle = () => Promise.all(pending.splice(0));
let device = 0; // a new device for each call, so the hourly limit of one device does not end a test
const post = (path: string, body: unknown, headers: Record<string, string> = {}, e = env, d = deps()) => {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return call(path, { method: "POST", body: raw, headers: { "x-project-key": t.key, "cf-connecting-ip": "1.1.1.1", "x-device-id": `d${device++}`, "content-length": String(Buffer.byteLength(raw)), "content-type": "application/json", ...headers } }, e, d);
};
const wanting = (...files: { kind: string; type: string; bytes: number }[]) => ({ files });
const file = (kind: string, bytes: number, type = "image/jpeg") => ({ kind, type, bytes });
const slots = async (res: Response) => ((await res.json()) as { uploads: Slot[] }).uploads;
const logged = async () => (await t.db.query("select cast(count(*) as int) as n from submit_log")).rows[0].n as number;
const letters = async () => (await t.db.query("select cast(count(*) as int) as n from feedback")).rows[0].n as number;

/** What the browser does: PUT the bytes to the URL with the headers of the answer. */
const put = (slot: Slot, bytes: Uint8Array, headers: Record<string, string> = slot.headers) => s3.f(slot.url, { method: "PUT", headers, body: bytes as BodyInit });

/** The whole direct upload of the given images, then the submit. Returns the submit answer. */
async function send(images: { kind: "screenshot" | "photo" | "thumb"; type: string; bytes: Uint8Array }[], extra: object = {}, e = env, headers: Record<string, string> = {}) {
  const asked = await post("/api/uploads", wanting(...images.map((i) => file(i.kind, i.bytes.length, i.type))), headers, e);
  if (asked.status !== 200) return { got: [], res: asked };
  const got = await slots(asked);
  for (const [n, slot] of got.entries()) expect((await put(slot, images[n].bytes)).status).toBe(200);
  // ?uploads=1 is what the widget sends: this letter was counted by the uploads call
  return { got, res: await post("/api/submit?uploads=1", { text: "a letter", kind: "bug", uploads: got.map((s, n) => ({ id: s.id, kind: images[n].kind })), ...extra }, headers, e) };
}
/** An object in the bucket as the browser would leave it, without the presign step. */
const stage = (name: string, bytes: Uint8Array, type = "image/jpeg") => {
  const id = `uploads/${"ab".repeat(16)}/${name}`;
  s3.objects.set(id, { bytes, type });
  return id;
};

describe("GET /api/limits: upload", () => {
  const upload = async (e: Env) => ((await call("/api/limits", {}, e)).json() as Promise<{ upload: string }>).then((j) => j.upload);

  it("is direct when the store can presign (S3), else multipart", async () => {
    expect(await upload(env)).toBe("direct");
    expect(await upload(t.env)).toBe("multipart"); // the R2 binding
    expect(await upload({ ...env, S3_BUCKET: undefined })).toBe("multipart"); // no storage
  });

  it("is multipart with DIRECT_UPLOAD=off, on S3 too; any other value leaves direct upload on", async () => {
    for (const off of ["off", "OFF", " Off "]) expect(await upload({ ...env, DIRECT_UPLOAD: off }), off).toBe("multipart");
    for (const on of ["on", "", "true", "no"]) expect(await upload({ ...env, DIRECT_UPLOAD: on }), JSON.stringify(on)).toBe("direct");
  });

  it("keeps the other fields", async () => {
    expect(await (await call("/api/limits", {}, env)).json()).toEqual({
      max_attachments: 4, max_image_bytes: 5_242_880, max_total_bytes: 15_728_640, max_thumb_bytes: 65_536, max_text: 4000, image_types: ["image/jpeg", "image/png"], upload: "direct",
    });
  });
});

describe("POST /api/uploads", () => {
  it("answers an id, a presigned PUT url and the headers for each file, under one staging prefix", async () => {
    const res = await post("/api/uploads", wanting(file("screenshot", 1000), file("photo", 2000, "image/png"), file("thumb", 300)), { origin: "https://shop.example.com" });
    expect([res.status, res.headers.get("cache-control"), res.headers.get("access-control-allow-origin")]).toEqual([200, "no-store", "*"]);
    const text = JSON.stringify(await res.clone().json());
    expect(text).not.toContain(SECRET);
    const got = await slots(res);
    expect(got.map((s) => s.id.split("/")[2])).toEqual(["0.jpg", "1.png", "2.jpg"]);
    expect(new Set(got.map((s) => s.id.split("/")[1])).size).toBe(1);
    got.forEach((s, n) => {
      expect(s.id).toMatch(STAGING);
      expect(s.headers).toEqual({ "content-type": n === 1 ? "image/png" : "image/jpeg" });
      const u = new URL(s.url);
      expect([u.host, u.pathname]).toEqual([HOST, `/${s.id}`]);
      expect(Object.fromEntries(u.searchParams)).toMatchObject({ "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Expires": "300", "X-Amz-SignedHeaders": "content-length;content-type;host" });
      expect(u.searchParams.get("X-Amz-Credential")).toMatch(/^AKIDEXAMPLE\/\d{8}\/eu-west-1\/s3\/aws4_request$/);
      expect(u.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  it("a new call gets a new random prefix", async () => {
    const [a, b] = [await slots(await post("/api/uploads", wanting(file("photo", 10)))), await slots(await post("/api/uploads", wanting(file("photo", 10))))];
    expect(a[0].id.split("/")[1]).not.toBe(b[0].id.split("/")[1]);
  });

  it("the url takes the PUT of exactly that type and size, and no other (the signature is checked again)", async () => {
    const bytes = jpeg();
    const [slot] = await slots(await post("/api/uploads", wanting(file("photo", bytes.length))));
    expect((await put(slot, bytes)).status).toBe(200);
    expect(s3.objects.get(slot.id)).toEqual({ bytes, type: "image/jpeg" });
    expect((await put(slot, new Uint8Array(bytes.length + 1))).status).toBe(403); // another length
    expect((await put(slot, bytes, { "content-type": "image/png" })).status).toBe(403); // another type
    expect((await put({ ...slot, url: slot.url.replace("0.jpg", "1.jpg") }, bytes)).status).toBe(403); // another key
  });

  it("the url stops working after 5 minutes", async () => {
    const bytes = jpeg();
    const [slot] = await slots(await post("/api/uploads", wanting(file("photo", bytes.length))));
    s3.state.now = () => Date.now() + 299_000;
    expect((await put(slot, bytes)).status).toBe(200);
    s3.state.now = () => Date.now() + 301_000;
    expect((await put(slot, bytes)).status).toBe(403);
  });

  it("answers the preflight and the wrong method with CORS headers", async () => {
    const pre = await call("/api/uploads", { method: "OPTIONS" });
    expect([pre.status, pre.headers.get("access-control-allow-origin"), pre.headers.get("access-control-allow-methods"), pre.headers.get("access-control-allow-headers")]).toEqual([204, "*", "POST, OPTIONS", "content-type, x-project-key, x-device-id"]);
    const get = await call("/api/uploads", { headers: { "x-project-key": t.key } });
    expect([get.status, get.headers.get("access-control-allow-origin")]).toEqual([405, "*"]);
  });

  it("needs a project key, and the origin check and the rate limit apply as for a submit; each answer has CORS", async () => {
    const refuse = async (res: Response, status: number, error: string) => expect([res.status, await res.json(), res.headers.get("access-control-allow-origin")]).toEqual([status, { error }, "*"]);
    await refuse(await post("/api/uploads", wanting(file("photo", 10)), { "x-project-key": "" }), 401, "missing project key");
    await refuse(await post("/api/uploads", wanting(file("photo", 10)), { "x-project-key": "pbk_wrong" }), 401, "invalid project key");
    expect((await admin("/api/projects/demo", { method: "PATCH", body: JSON.stringify({ allowed_origins: ["https://shop.example.com"] }) })).status).toBe(200);
    expect(await logged()).toBe(0);
    await refuse(await post("/api/uploads", wanting(file("photo", 10)), { origin: "https://elsewhere.test" }), 403, "origin not allowed");
    expect(await logged()).toBe(0); // refused before the log, so another site cannot use up the allowance
    expect((await post("/api/uploads", wanting(file("photo", 10)), { origin: "https://shop.example.com" })).status).toBe(200);
    expect((await post("/api/uploads", wanting(file("photo", 10)))).status).toBe(200); // an app has no Origin
  });

  it("counts in the submit log, so it cannot be used to flood", async () => {
    const setLimit = await admin("/api/projects/demo/settings", { method: "PUT", body: JSON.stringify({ access: { rateLimits: { perDeviceHour: 2 } } }) });
    expect(setLimit.status).toBe(200);
    const again = (id: string) => post("/api/uploads", wanting(file("photo", 10)), { "x-device-id": id });
    expect([(await again("a")).status, (await again("a")).status, (await again("a")).status, (await again("b")).status]).toEqual([200, 200, 429, 200]);
    expect(await logged()).toBe(3);
    const limited = await again("a");
    expect([await limited.json(), limited.headers.get("access-control-allow-origin")]).toEqual([{ error: "rate limit exceeded" }, "*"]);
  });

  it("a full mailbox answers 429, as a submit does", async () => {
    const res = await post("/api/uploads", wanting(file("photo", 10)), {}, { ...env, MAX_NEW_LETTERS: "1" });
    expect(res.status).toBe(200);
    expect((await post("/api/submit", { text: "fills the mailbox" })).status).toBe(201);
    const full = await post("/api/uploads", wanting(file("photo", 10)), {}, { ...env, MAX_NEW_LETTERS: "1" });
    expect([full.status, await full.json()]).toEqual([429, { error: "mailbox full" }]);
  });

  it("holds the files to the limits of a multipart submit", async () => {
    const cases: [string, unknown, number, string][] = [
      ["no files", {}, 400, "files required"],
      ["empty list", { files: [] }, 400, "files required"],
      ["not a list", { files: "x" }, 400, "files required"],
      ["bad kind", wanting(file("avatar", 10)), 400, "invalid files"],
      ["zero bytes", wanting(file("photo", 0)), 400, "invalid files"],
      ["fractional bytes", wanting(file("photo", 1.5)), 400, "invalid files"],
      ["bytes as text", wanting(file("photo", "10" as unknown as number)), 400, "invalid files"],
      ["an entry that is not an object", { files: [7] }, 400, "invalid files"],
      ["two screenshots", wanting(file("screenshot", 10), file("screenshot", 10)), 400, "invalid files"],
      ["two thumbs", wanting(file("thumb", 10), file("thumb", 10)), 400, "invalid files"],
      ["a gif", wanting(file("photo", 10, "image/gif")), 415, "images must be jpeg or png"],
      ["no type", { files: [{ kind: "photo", bytes: 10 }] }, 415, "images must be jpeg or png"],
      ["a png thumb", wanting(file("thumb", 10, "image/png")), 415, "thumb must be jpeg"],
      ["5 images", wanting(...Array.from({ length: 5 }, () => file("photo", 10))), 413, "too many images"],
      ["6 files", wanting(...Array.from({ length: 6 }, () => file("photo", 10))), 413, "too many images"],
      ["an image over the limit", wanting(file("photo", DEFAULTS.MAX_IMAGE_BYTES + 1)), 413, "image too large"],
      ["images over the total", wanting(...Array.from({ length: 4 }, () => file("photo", 4_000_000))), 413, "images too large together"],
      ["a thumb over the limit", wanting(file("thumb", DEFAULTS.MAX_THUMB_BYTES + 1)), 413, "thumb too large"],
    ];
    for (const [name, body, status, error] of cases) {
      const res = await post("/api/uploads", body);
      expect([res.status, await res.json()], name).toEqual([status, { error }]);
      expect(res.headers.get("access-control-allow-origin"), name).toBe("*");
    }
    expect((await post("/api/uploads", wanting(...Array.from({ length: 4 }, () => file("photo", 10)), file("thumb", 10)))).status).toBe(200); // 4 images and a thumb
    expect((await post("/api/uploads", wanting(file("photo", DEFAULTS.MAX_IMAGE_BYTES), file("thumb", DEFAULTS.MAX_THUMB_BYTES)))).status).toBe(200); // exactly the limits
    expect((await post("/api/uploads", wanting(file("photo", 600)), {}, { ...env, MAX_IMAGE_BYTES: "500" })).status).toBe(413); // limits from the environment
  });

  it("needs a JSON body with a content length, and a small one", async () => {
    expect((await post("/api/uploads", "{nope")).status).toBe(400);
    expect((await post("/api/uploads", "null")).status).toBe(400);
    const none = await call("/api/uploads", { method: "POST", body: "{}", headers: { "x-project-key": t.key } });
    expect([none.status, await none.json()]).toEqual([411, { error: "content-length required" }]);
    expect((await post("/api/uploads", "{}", { "content-length": String(16 * 1024 + 1) })).status).toBe(413);
  });

  it("is not available when the store cannot presign (R2, or no storage), or with DIRECT_UPLOAD=off", async () => {
    for (const e of [t.env, { ...env, S3_BUCKET: undefined }, { ...env, DIRECT_UPLOAD: "off" }]) {
      const res = await post("/api/uploads", wanting(file("photo", 10)), {}, e);
      expect([res.status, await res.json(), res.headers.get("access-control-allow-origin")]).toEqual([501, { error: "direct upload is not available" }, "*"]);
    }
    expect(await logged()).toBe(0);
  });

  it("route(): the preflight needs no database, and every answer carries CORS", async () => {
    const req = (init: RequestInit) => new Request("https://hub.test/api/uploads", init);
    const pre = await route(req({ method: "OPTIONS" }), { ADMIN_TOKEN: TOKEN });
    expect([pre.status, pre.headers.get("access-control-allow-origin")]).toEqual([204, "*"]);
    const noDb = await route(req({ method: "POST", headers: { "x-project-key": "pbk_x" }, body: "{}" }), { ADMIN_TOKEN: TOKEN });
    expect([noDb.status, await noDb.json(), noDb.headers.get("access-control-allow-origin")]).toEqual([500, { error: "misconfigured" }, "*"]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const down = { prepare: () => { throw new Error("d1 down"); } } as unknown as D1Database;
    const err = await route(req({ method: "POST", headers: { "x-project-key": "pbk_x" }, body: "{}" }), { ...env, DATABASE_URL: undefined, DB: down });
    expect([err.status, err.headers.get("access-control-allow-origin")]).toEqual([500, "*"]);
    vi.restoreAllMocks();
  });
});

describe("POST /api/submit with uploads", () => {
  it("stores the images under the letter, strips the EXIF of the JPEG, and deletes the staging objects", async () => {
    const shot = jpeg([exifSegment()]);
    const photo = png(100);
    const { got, res } = await send([{ kind: "screenshot", type: "image/jpeg", bytes: shot }, { kind: "photo", type: "image/png", bytes: photo }, { kind: "thumb", type: "image/jpeg", bytes: jpeg() }]);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };
    expect(s3.staging().length).toBe(3); // deleted after the answer
    await settle();
    expect(s3.staging()).toEqual([]);
    expect([...s3.objects.keys()].sort()).toEqual([`demo/${id}/0.jpg`, `demo/${id}/1.png`, `demo/${id}/thumb.jpg`]);
    const stored = s3.objects.get(`demo/${id}/0.jpg`)!;
    expect(stored.type).toBe("image/jpeg");
    expect(Buffer.from(stored.bytes).includes(Buffer.from("Exif"))).toBe(false);
    expect(stored.bytes).toEqual(jpeg()); // the same image without the EXIF segment
    expect(s3.objects.get(`demo/${id}/1.png`)).toEqual({ bytes: photo, type: "image/png" });
    expect(got.every((s) => !s.id.includes("demo"))).toBe(true);
    const letter = (await (await admin(`/api/feedback/${id}`)).json()) as { attachments: { position: number; kind: string; bytes: number; content_type: string }[]; text: string };
    expect(letter.text).toBe("a letter");
    expect(letter.attachments).toEqual([
      { position: 0, kind: "screenshot", bytes: stored.bytes.length, content_type: "image/jpeg" },
      { position: 1, kind: "photo", bytes: photo.length, content_type: "image/png" },
    ]);
    const shotRes = await admin(`/api/feedback/${id}/screenshot`);
    expect([shotRes.status, new Uint8Array(await shotRes.arrayBuffer())]).toEqual([200, jpeg()]);
    expect((await admin(`/api/feedback/${id}/thumb`)).status).toBe(200);
  });

  it("the other meta fields work as in a JSON submit, and a letter with no uploads still needs none", async () => {
    const { res } = await send([{ kind: "photo", type: "image/jpeg", bytes: jpeg() }], { screen: "Checkout", device_id: "d1", marks: [] });
    expect(res.status).toBe(201);
    const id = ((await res.json()) as { id: number }).id;
    expect(((await (await admin(`/api/feedback/${id}`)).json()) as { screen: string }).screen).toBe("Checkout");
    expect((await post("/api/submit", { text: "no images", uploads: [] })).status).toBe(201);
    expect((await post("/api/submit", { text: "no images either" })).status).toBe(201);
  });

  it("uses the type of the bytes, not the one in the id", async () => {
    const id = stage("0.png", jpeg()); // named .png, holds a JPEG
    const res = await post("/api/submit", { text: "x", uploads: [{ id, kind: "photo" }] });
    expect(res.status).toBe(201);
    expect([...s3.objects.keys()].filter((k) => k.startsWith("demo/"))).toEqual([`demo/${((await res.json()) as { id: number }).id}/0.jpg`]);
  });

  it("only a staging key can be claimed: any other key is refused and left alone", async () => {
    const mine = (await slots(await post("/api/uploads", wanting(file("photo", 10)))))[0].id;
    s3.objects.set("demo/7/0.png", { bytes: png(), type: "image/png" }); // the image of another letter
    const hex = "ab".repeat(16);
    const refused = [
      "demo/7/0.png", `uploads/${hex}/../../demo/7/0.png`, `uploads/${hex}/0.gif`, `uploads/${hex.slice(1)}/0.png`, `uploads/${hex.toUpperCase()}/0.png`,
      `uploads/${hex}/10.png`, `uploads/${hex}/0.png/x`, `uploads/${hex}`, `/uploads/${hex}/0.png`, `uploads/${hex}/0.png?x=1`, "", `${mine}\n`,
    ];
    for (const id of refused) {
      const res = await post("/api/submit", { text: "x", uploads: [{ id, kind: "photo" }] });
      expect([res.status, await res.json()], JSON.stringify(id)).toEqual([400, { error: "invalid uploads" }]);
    }
    for (const uploads of ["x", {}, [7], [{ kind: "photo" }], [{ id: mine, kind: "avatar" }], [{ id: 5, kind: "photo" }], [{ id: mine, kind: "photo" }, { id: mine, kind: "photo" }], [{ id: mine, kind: "thumb" }, { id: `uploads/${hex}/1.jpg`, kind: "thumb" }]]) {
      const res = await post("/api/submit", { text: "x", uploads });
      expect([res.status, await res.json()], JSON.stringify(uploads)).toEqual([400, { error: "invalid uploads" }]);
    }
    await settle();
    expect(s3.objects.has("demo/7/0.png")).toBe(true);
    expect(await letters()).toBe(0);
  });

  it("a key that does not exist is a 400, and so is a second claim of the same id", async () => {
    const { got, res } = await send([{ kind: "photo", type: "image/jpeg", bytes: jpeg() }]);
    expect(res.status).toBe(201);
    await settle();
    const again = await post("/api/submit", { text: "again", uploads: [{ id: got[0].id, kind: "photo" }] });
    expect([again.status, await again.json()]).toEqual([400, { error: "upload not found" }]);
    expect(await letters()).toBe(1);
  });

  it("an object over the image limit is 413, and the staging objects are deleted", async () => {
    const a = stage("0.jpg", jpeg());
    const b = stage("1.jpg", new Uint8Array(1500));
    const res = await post("/api/submit", { text: "x", uploads: [{ id: a, kind: "photo" }, { id: b, kind: "photo" }] }, {}, { ...env, MAX_IMAGE_BYTES: "1000" });
    expect([res.status, await res.json()]).toEqual([413, { error: "image too large" }]);
    await settle();
    expect(s3.staging()).toEqual([]);
    expect(await letters()).toBe(0);
  });

  it("images over the total, too many images, and a thumb over the limit are 413", async () => {
    const ids = [0, 1, 2].map((n) => stage(`${n}.jpg`, Uint8Array.from([...jpeg(), ...new Array(400).fill(0)])));
    const total = await post("/api/submit", { text: "x", uploads: ids.map((id) => ({ id, kind: "photo" })) }, {}, { ...env, MAX_TOTAL_BYTES: "1000" });
    expect([total.status, await total.json()]).toEqual([413, { error: "images too large together" }]);
    await settle();
    expect(s3.staging()).toEqual([]);

    const five = ["0.jpg", "1.jpg", "2.jpg", "3.jpg", "4.jpg"].map((n) => stage(n, jpeg()));
    const many = await post("/api/submit", { text: "x", uploads: five.map((id) => ({ id, kind: "photo" })) });
    expect([many.status, await many.json()]).toEqual([413, { error: "too many images" }]);
    await settle();
    expect(s3.staging()).toEqual([]);

    const big = stage("0.jpg", new Uint8Array(3000));
    const thumb = await post("/api/submit", { text: "x", uploads: [{ id: big, kind: "thumb" }] }, {}, { ...env, MAX_THUMB_BYTES: "2000" });
    expect([thumb.status, await thumb.json()]).toEqual([413, { error: "thumb too large" }]);
    await settle();
    expect(s3.staging()).toEqual([]);
  });

  it("an object that is not a JPEG or PNG is 415, and the staging objects are deleted", async () => {
    const good = stage("0.jpg", jpeg());
    const text = stage("1.jpg", new TextEncoder().encode("<html>not an image</html>"));
    const res = await post("/api/submit", { text: "x", uploads: [{ id: good, kind: "photo" }, { id: text, kind: "photo" }] });
    expect([res.status, await res.json()]).toEqual([415, { error: "images must be jpeg or png" }]);
    await settle();
    expect(s3.staging()).toEqual([]);
    expect(s3.objects.size).toBe(0);
    expect(await letters()).toBe(0);
  });

  it("a thumb must be a JPEG, and a broken JPEG is refused", async () => {
    const thumb = await post("/api/submit", { text: "x", uploads: [{ id: stage("0.png", png(), "image/png"), kind: "thumb" }] });
    expect([thumb.status, await thumb.json()]).toEqual([415, { error: "thumb must be jpeg" }]);
    const broken = await post("/api/submit", { text: "x", uploads: [{ id: stage("1.jpg", Uint8Array.of(0xff, 0xd8, 0xff, 0xe1)), kind: "photo" }] });
    expect([broken.status, await broken.json()]).toEqual([415, { error: "invalid jpeg" }]);
    await settle();
    expect(s3.staging()).toEqual([]);
  });

  it("a PNG over 40 million pixels is 415", async () => {
    const id = stage("0.png", png(16, 10_000, 5_000), "image/png");
    const res = await post("/api/submit", { text: "x", uploads: [{ id, kind: "photo" }] });
    expect([res.status, await res.json()]).toEqual([415, { error: "image has too many pixels" }]);
    await settle();
    expect(s3.staging()).toEqual([]);
    expect((await post("/api/submit", { text: "x", uploads: [{ id: stage("1.png", png(16, 8_000, 5_000), "image/png"), kind: "photo" }] })).status).toBe(201); // exactly 40 million
  });

  it("checks the letter before it reads any object, and deletes nothing it did not claim", async () => {
    const id = stage("0.jpg", jpeg());
    const calls: string[] = [];
    const watch = { wait: (p: Promise<unknown>) => { pending.push(p); }, fetch: ((u: URL | string, init?: RequestInit) => { calls.push(`${init?.method ?? "GET"} ${u}`); return s3.f(u, init); }) as typeof fetch };
    const res = await post("/api/submit", { text: "", uploads: [{ id, kind: "photo" }] }, {}, env, watch);
    expect([res.status, await res.json()]).toEqual([400, { error: "text is required" }]);
    await settle();
    expect(calls).toEqual([]); // the object was neither read nor deleted
    expect(s3.objects.has(id)).toBe(true);
  });

  it("a failed write of the final images is a 500, with no row, and the staging objects are deleted", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = stage("0.jpg", jpeg());
    s3.state.failPuts = true;
    const res = await post("/api/submit", { text: "x", uploads: [{ id, kind: "photo" }] });
    expect([res.status, await res.json()]).toEqual([500, { error: "could not store images" }]);
    await settle();
    expect(s3.staging()).toEqual([]);
    expect(await letters()).toBe(0);
    expect(JSON.stringify(log.mock.calls)).not.toContain(SECRET);
    log.mockRestore();
  });

  it("a failed delete of the staging objects does not fail the letter", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = stage("0.jpg", jpeg());
    const flaky = { wait: (p: Promise<unknown>) => { pending.push(p); }, fetch: ((u: URL | string, init?: RequestInit) => (init?.method === "DELETE" ? Promise.resolve(new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 })) : s3.f(u, init))) as typeof fetch };
    const res = await post("/api/submit", { text: "x", uploads: [{ id, kind: "photo" }] }, {}, env, flaky);
    expect(res.status).toBe(201);
    await settle();
    expect(log.mock.calls).toContainEqual(["staging delete failed:", "s3 delete failed: 403 AccessDenied"]);
    log.mockRestore();
  });

  it("a mailbox with no storage answers 500 misconfigured", async () => {
    const res = await post("/api/submit", { text: "x", uploads: [{ id: `uploads/${"ab".repeat(16)}/0.jpg`, kind: "photo" }] }, {}, { ...env, S3_BUCKET: undefined });
    expect([res.status, await res.json()]).toEqual([500, { error: "misconfigured" }]);
  });

  it("the admin add of a letter does not take uploads", async () => {
    const id = stage("0.jpg", jpeg());
    const res = await admin("/api/feedback", { method: "POST", body: JSON.stringify({ project: "demo", text: "by hand", uploads: [{ id, kind: "photo" }] }), headers: { "content-length": "100" } });
    expect(res.status).toBe(201);
    expect(s3.objects.has(id)).toBe(true);
    expect([...s3.objects.keys()].filter((k) => k.startsWith("demo/"))).toEqual([]);
  });
});

describe("a letter with images counts once in the rate limits", () => {
  const phone = { "x-device-id": "phone" };
  const image = [{ kind: "photo" as const, type: "image/jpeg", bytes: jpeg() }];

  it("20 letters with images from one device pass with the default limits, and the 21st is refused", async () => {
    for (let n = 1; n <= 20; n++) {
      const { res } = await send(image, {}, env, phone);
      expect(res.status, `letter ${n}`).toBe(201);
      expect(await logged(), `after letter ${n}`).toBe(n); // one entry for each letter: the uploads call
    }
    const refused = await post("/api/uploads", wanting(file("photo", 10)), phone);
    expect([refused.status, await refused.json()]).toEqual([429, { error: "rate limit exceeded" }]);
    expect(await letters()).toBe(20);
    await settle();
    expect(s3.staging()).toEqual([]);
  });

  it("a letter without images still counts once, so 20 of them and the 21st is refused", async () => {
    for (let n = 1; n <= 20; n++) expect((await post("/api/submit", { text: "plain" }, phone)).status, `letter ${n}`).toBe(201);
    expect((await post("/api/submit", { text: "plain" }, phone)).status).toBe(429);
    expect(await logged()).toBe(20);
  });

  it("at the limit, a letter whose images came from its own uploads call is not refused by that call's entry", async () => {
    for (let n = 1; n <= 19; n++) expect((await post("/api/submit", { text: "plain" }, phone)).status).toBe(201);
    const { res } = await send(image, {}, env, phone); // the 20th entry is the uploads call
    expect(res.status).toBe(201);
    expect(await logged()).toBe(20);
  });

  it("at the limit, a submit without uploads is refused, and one that sends ?uploads=1 without images too", async () => {
    for (let n = 1; n <= 20; n++) await post("/api/submit", { text: "plain" }, phone);
    expect(await logged()).toBe(20);
    const plain = await post("/api/submit", { text: "one too many" }, phone);
    expect([plain.status, await plain.json()]).toEqual([429, { error: "rate limit exceeded" }]);
    expect(await logged()).toBe(20); // refused before the body is read: nothing is logged
    const flagged = await post("/api/submit?uploads=1", { text: "claims nothing", uploads: [] }, phone);
    expect([flagged.status, await flagged.json()]).toEqual([429, { error: "rate limit exceeded" }]);
    expect(await letters()).toBe(20);
  });

  it("at the limit, a claim of images that were not uploaded is refused and logged, and then the caller is over the limit", async () => {
    for (let n = 1; n <= 20; n++) await post("/api/submit", { text: "plain" }, phone);
    const fake = { text: "x", uploads: [{ id: `uploads/${"ab".repeat(16)}/0.jpg`, kind: "photo" }] };
    const first = await post("/api/submit?uploads=1", fake, phone);
    expect([first.status, await first.json()]).toEqual([400, { error: "upload not found" }]);
    expect(await logged()).toBe(21);
    const again = await post("/api/submit?uploads=1", fake, phone);
    expect([again.status, await again.json()]).toEqual([429, { error: "rate limit exceeded" }]);
    expect(await logged()).toBe(21);
    expect(await letters()).toBe(20);
  });

  it("a submit with uploads still checks the other limits: the device and the mailbox", async () => {
    const limit = await admin("/api/projects/demo/settings", { method: "PUT", body: JSON.stringify({ access: { rateLimits: { perMailboxHour: 2 } } }) });
    expect(limit.status).toBe(200);
    expect((await send(image, {}, env, { "x-device-id": "a" })).res.status).toBe(201);
    expect((await send(image, {}, env, { "x-device-id": "b" })).res.status).toBe(201);
    expect((await send(image, {}, env, { "x-device-id": "c" })).res.status).toBe(429); // the third uploads call
    expect(await logged()).toBe(2);
  });
});

describe("a staging key that the bucket does not give", () => {
  const key = (n: number) => `uploads/${"ab".repeat(16)}/${n}.jpg`;

  it("a 403 for a missing key (no s3:ListBucket) is 400 upload not found, and what was written is deleted", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    s3.state.denyMissing = true;
    const present = stage("0.jpg", jpeg());
    const res = await post("/api/submit?uploads=1", { text: "x", uploads: [{ id: present, kind: "photo" }, { id: key(1), kind: "photo" }] });
    expect([res.status, await res.json(), res.headers.get("access-control-allow-origin")]).toEqual([400, { error: "upload not found" }, "*"]);
    await settle();
    expect(s3.staging()).toEqual([]);
    expect(await letters()).toBe(0);
    expect(log.mock.calls).toEqual([["staging read failed:", "s3 get failed: 403 AccessDenied"]]); // the code only, never the key or a secret
    log.mockRestore();
  });

  it("a 404 is the same answer", async () => {
    const res = await post("/api/submit", { text: "x", uploads: [{ id: key(0), kind: "photo" }] });
    expect([res.status, await res.json()]).toEqual([400, { error: "upload not found" }]);
  });

  it("any other failure of the bucket is still an error of the server, and nothing is stored", async () => {
    s3.state.failGets = true;
    const id = stage("0.jpg", jpeg());
    await expect(post("/api/submit", { text: "x", uploads: [{ id, kind: "photo" }] })).rejects.toThrow(/^s3 get failed: 500 InternalError$/);
    expect(await letters()).toBe(0);
  });
});

describe("claimUploads reads an object up to its limit", () => {
  it("stops reading and cancels the stream when the object is bigger than the limit", async () => {
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(ctl) { pulled++; ctl.enqueue(new Uint8Array(100)); if (pulled === 1000) ctl.close(); },
      cancel() { cancelled = true; },
    });
    const blobs = { get: async () => ({ body, etag: null, notModified: false }) } as unknown as BlobStore;
    const staged: string[] = [];
    const id = `uploads/${"ab".repeat(16)}/0.jpg`;
    const got = await claimUploads(blobs, [{ id, kind: "photo" }], { ...DEFAULTS, MAX_IMAGE_BYTES: 1000 }, staged);
    expect(got).toEqual({ status: 413, error: "image too large" });
    expect(staged).toEqual([id]);
    expect([cancelled, pulled < 20]).toEqual([true, true]);
  });

  it("reads an object of exactly the limit", async () => {
    const blobs = { get: async () => ({ body: new Response(new Uint8Array(1000)).body, etag: null, notModified: false }) } as unknown as BlobStore;
    const got = await claimUploads(blobs, [{ id: `uploads/${"ab".repeat(16)}/0.jpg`, kind: "photo" }], { ...DEFAULTS, MAX_IMAGE_BYTES: 1000 }, []);
    expect("error" in got).toBe(false);
    expect((got as { files: { blob: Blob }[] }).files[0].blob.size).toBe(1000);
  });
});
