import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle, type Env } from "../lib/api.ts";
import { DEFAULT_LIMITS, errorKey, fetchWithin, readLimits, sendTimeout, uploadParts } from "../public/widget/lib.js";
import { fakeS3 } from "./fake-s3.ts";
import { TOKEN, exifSegment, jpeg, setup } from "./helpers.ts";

const ORIGIN = "https://hub.test";
const ctx = { origin: ORIGIN, key: "pbk_test", deviceId: "device-1", init: { credentials: "omit", referrerPolicy: "no-referrer" } };
const blob = (bytes: Uint8Array, type = "image/jpeg") => new Blob([bytes as BlobPart], { type });
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
type Call = { url: string; init: RequestInit };

describe("the limits of the widget", () => {
  it("upload is direct only when the server says so", () => {
    expect(DEFAULT_LIMITS.upload).toBe("multipart");
    expect(readLimits({ upload: "direct" }).upload).toBe("direct");
    for (const v of [undefined, "multipart", "Direct", "other", 1, null, true]) expect(readLimits({ upload: v }).upload, String(v)).toBe("multipart");
    expect(readLimits({ max_attachments: 6 })).toEqual({ ...DEFAULT_LIMITS, max_attachments: 6 }); // a server from before the field
    expect(readLimits({ upload: "direct", max_text: 100 })).toEqual({ ...DEFAULT_LIMITS, upload: "direct", max_text: 100 });
  });
});

describe("fetchWithin", () => {
  afterEach(() => vi.useRealTimers());
  const hang = ((_url: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch;

  it("passes the request on with an abort signal, and clears its timer", async () => {
    vi.useFakeTimers();
    const seen: RequestInit[] = [];
    const ok = (async (_url: string, init: RequestInit) => { seen.push(init); return new Response("fine"); }) as unknown as typeof fetch;
    const res = await fetchWithin(1000, "https://x.test/a", { method: "POST", body: "b" }, ok);
    expect([await res.text(), seen[0].method, seen[0].body, seen[0].signal instanceof AbortSignal, vi.getTimerCount()]).toEqual(["fine", "POST", "b", true, 0]);
  });

  it("aborts the request after the time, and not before", async () => {
    vi.useFakeTimers();
    const out = fetchWithin(1000, "https://x.test/a", {}, hang).then(() => "answered", (e) => e.name);
    await vi.advanceTimersByTimeAsync(999);
    let done = false;
    void out.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await out).toBe("AbortError");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timer when the request fails", async () => {
    vi.useFakeTimers();
    const down = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    await expect(fetchWithin(1000, "https://x.test/a", {}, down)).rejects.toThrow("Failed to fetch");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("uploadParts against the real server routes", () => {
  let t: Awaited<ReturnType<typeof setup>>;
  let s3: ReturnType<typeof fakeS3>;
  let env: Env;
  let pending: Promise<unknown>[];
  let calls: Call[];
  let page: string | null; // the Origin that the browser sends
  beforeEach(async () => {
    t = await setup();
    s3 = fakeS3();
    pending = [];
    calls = [];
    page = null;
    env = { DATABASE_URL: "x", ADMIN_TOKEN: TOKEN, STORAGE: "s3", S3_BUCKET: "bkt", S3_REGION: "eu-west-1", S3_ACCESS_KEY_ID: "AKIDEXAMPLE", S3_SECRET_ACCESS_KEY: "secret-key-value" };
  });

  /** The network of the browser: the server's own routes go to handle(), the presigned URLs go to the bucket. */
  const net = (async (input: string, init: RequestInit = {}) => {
    calls.push({ url: input, init });
    if (!input.startsWith(ORIGIN)) return s3.f(input, init);
    const headers = new Headers(init.headers);
    if (typeof init.body === "string") headers.set("content-length", String(Buffer.byteLength(init.body))); // a browser adds it
    headers.set("cf-connecting-ip", "1.1.1.1");
    if (page) headers.set("origin", page);
    return handle(new Request(input, { ...init, headers }), env, t.dbStore, { wait: (p) => { pending.push(p); }, fetch: s3.f });
  }) as unknown as typeof fetch;
  const withKey = () => ({ ...ctx, key: t.key });

  it("asks for the urls, PUTs each image, and returns the ids for the submit", async () => {
    const shot = jpeg([exifSegment()]);
    const photo = jpeg([Uint8Array.from([0xff, 0xfe, 0, 6, 1, 2, 3, 4])]); // a JPEG with a comment
    const parts = [{ kind: "screenshot", blob: blob(shot) }, { kind: "photo", blob: blob(photo) }, { kind: "thumb", blob: blob(jpeg()) }];
    const out = await uploadParts(parts, withKey(), net);
    expect(out).toEqual({ uploads: expect.any(Array) });
    const uploads = (out as { uploads: { id: string; kind: string }[] }).uploads;
    expect(uploads.map((u) => u.kind)).toEqual(["screenshot", "photo", "thumb"]);
    for (const u of uploads) expect(u.id).toMatch(/^uploads\/[0-9a-f]{32}\/\d\.jpg$/);
    expect(uploads.map((u) => s3.objects.get(u.id)?.type)).toEqual(["image/jpeg", "image/jpeg", "image/jpeg"]);
    expect(s3.objects.get(uploads[0].id)!.bytes).toEqual(shot);

    const [ask, ...puts] = calls;
    expect([ask.url, ask.init.method, ask.init.credentials, ask.init.referrerPolicy]).toEqual([`${ORIGIN}/api/uploads`, "POST", "omit", "no-referrer"]);
    expect(ask.init.headers).toEqual({ "X-Project-Key": t.key, "X-Device-Id": "device-1", "Content-Type": "application/json" });
    expect(JSON.parse(ask.init.body as string)).toEqual({ files: [{ kind: "screenshot", type: "image/jpeg", bytes: shot.length }, { kind: "photo", type: "image/jpeg", bytes: photo.length }, { kind: "thumb", type: "image/jpeg", bytes: jpeg().length }] });
    expect(puts.length).toBe(3);
    for (const p of puts) expect([p.init.method, p.init.headers, p.init.credentials, p.init.referrerPolicy]).toEqual(["PUT", { "content-type": "image/jpeg" }, "omit", "no-referrer"]);
  });

  it("then the submit with the ids makes the letter, without EXIF, and the staging objects go", async () => {
    const shot = jpeg([exifSegment()]);
    const out = await uploadParts([{ kind: "screenshot", blob: blob(shot) }, { kind: "thumb", blob: blob(jpeg()) }], withKey(), net);
    const body = JSON.stringify({ kind: "bug", text: "from the widget", platform: "web", uploads: (out as { uploads: unknown[] }).uploads });
    const res = await net(`${ORIGIN}/api/submit`, { method: "POST", headers: { "X-Project-Key": t.key, "Content-Type": "application/json" }, body });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };
    await Promise.all(pending);
    expect([...s3.objects.keys()].sort()).toEqual([`demo/${id}/0.jpg`, `demo/${id}/thumb.jpg`]);
    expect(s3.objects.get(`demo/${id}/0.jpg`)!.bytes).toEqual(jpeg());
  });

  it("returns the status and the error of a refused upload request, as the send error shows them", async () => {
    const big = { kind: "photo", blob: blob(new Uint8Array(6_000_000)) };
    expect(await uploadParts([big], withKey(), net)).toEqual({ status: 413, error: "image too large" });
    expect(errorKey(413, "image too large")).toBe("tooLarge");
    expect(await uploadParts([{ kind: "photo", blob: blob(jpeg(), "image/gif") }], withKey(), net)).toEqual({ status: 415, error: "images must be jpeg or png" });
    expect(await uploadParts([{ kind: "photo", blob: blob(jpeg()) }], { ...ctx, key: "pbk_wrong" }, net)).toEqual({ status: 401, error: "invalid project key" });
    await t.admin("/api/projects/demo", { method: "PATCH", body: JSON.stringify({ allowed_origins: ["https://shop.example.com"] }) });
    const one = [{ kind: "photo", blob: blob(jpeg()) }];
    page = "https://elsewhere.test";
    expect(await uploadParts(one, withKey(), net)).toEqual({ status: 403, error: "origin not allowed" });
    page = "https://shop.example.com";
    expect(await uploadParts(one, withKey(), net)).toEqual({ uploads: [expect.objectContaining({ kind: "photo" })] });
  });

  it("a PUT that fails is a failure of the whole upload, with the status of the bucket", async () => {
    const parts = [{ kind: "photo", blob: blob(jpeg()) }, { kind: "photo", blob: blob(jpeg()) }];
    const denied = (async (input: string, init: RequestInit = {}) => (input.startsWith(ORIGIN) ? net(input, init) : init.body === parts[1].blob ? new Response(null, { status: 403 }) : s3.f(input, init))) as unknown as typeof fetch;
    expect(await uploadParts(parts, withKey(), denied)).toEqual({ status: 403, error: "upload failed" });
    expect(errorKey(403, "upload failed")).toBe("setup");
  });

  it("a network failure or a timeout, of either step, is status 0 (the offline message)", async () => {
    const parts = [{ kind: "photo", blob: blob(jpeg()) }];
    const down = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    expect(await uploadParts(parts, withKey(), down)).toEqual({ status: 0, error: "" });
    const bucketDown = (async (input: string, init: RequestInit = {}) => { if (input.startsWith(ORIGIN)) return net(input, init); throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    expect(await uploadParts(parts, withKey(), bucketDown)).toEqual({ status: 0, error: "" });
    expect(errorKey(0, "")).toBe("offline");
  });

  describe("timeouts", () => {
    afterEach(() => vi.useRealTimers());
    const hang = (_url: string, init: RequestInit) => new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));

    it("the request for the urls waits as long as a submit of no bytes", async () => {
      vi.useFakeTimers();
      const out = uploadParts([{ kind: "photo", blob: blob(jpeg()) }], withKey(), hang as unknown as typeof fetch);
      await vi.advanceTimersByTimeAsync(sendTimeout(0) - 1);
      await vi.advanceTimersByTimeAsync(2);
      expect(await out).toEqual({ status: 0, error: "" });
    });

    it("each PUT waits as long as a send of that many bytes", async () => {
      vi.useFakeTimers();
      const img = blob(new Uint8Array(2 * 1024 * 1024 + 1)); // 3 MB rounded up: 50 s
      const slow = (async (input: string, init: RequestInit) => (input.startsWith(ORIGIN) ? answer(200, { uploads: [{ id: "uploads/x", url: "https://bkt.example.com/x", headers: { "content-type": "image/jpeg" } }] }) : hang(input, init))) as unknown as typeof fetch;
      const out = uploadParts([{ kind: "photo", blob: img }], withKey(), slow);
      await vi.advanceTimersByTimeAsync(sendTimeout(img.size) - 1);
      await vi.advanceTimersByTimeAsync(2);
      expect(sendTimeout(img.size)).toBe(50_000);
      expect(await out).toEqual({ status: 0, error: "" });
    });
  });

  it("an answer that is not what the server sends is a 500 and nothing is PUT", async () => {
    const parts = [{ kind: "photo", blob: blob(jpeg()) }];
    const bad: unknown[] = [{}, { uploads: [] }, { uploads: "x" }, { uploads: [null] }, { uploads: [{ id: "uploads/x" }] }, { uploads: [{ url: "https://bkt.example.com/x" }] }];
    for (const body of bad) {
      const fetchFn = (async () => answer(200, body)) as unknown as typeof fetch;
      expect(await uploadParts(parts, withKey(), fetchFn), JSON.stringify(body)).toEqual({ status: 500, error: "bad uploads answer" });
    }
    const html = (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    expect(await uploadParts(parts, withKey(), html)).toEqual({ status: 500, error: "bad uploads answer" });
    const proxy = (async () => new Response("<html>", { status: 502 })) as unknown as typeof fetch;
    expect(await uploadParts(parts, withKey(), proxy)).toEqual({ status: 502, error: "" });
  });
});
