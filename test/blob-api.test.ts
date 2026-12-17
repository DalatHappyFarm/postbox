import { beforeEach, describe, expect, it, vi } from "vitest";
import { handle, type Deps, type Env } from "../lib/api.ts";
import type { Platform } from "../lib/platform.ts";
import { TOKEN, jpeg, png, setup } from "./helpers.ts";

// The whole API on an S3-compatible store: the images go through lib/blob.ts to a fake S3 that keeps objects in a Map.
function fakeS3() {
  const objects = new Map<string, { bytes: Uint8Array; type: string }>();
  const calls: { method: string; host: string; path: string }[] = [];
  const state = { failPuts: false };
  const etag = (path: string) => `"etag-${path}"`;
  const f = (async (input: URL | string, init: RequestInit = {}) => {
    const u = new URL(String(input));
    const method = init.method ?? "GET";
    calls.push({ method, host: u.host, path: u.pathname });
    if (!new Headers(init.headers).get("authorization")?.startsWith("AWS4-HMAC-SHA256 ")) return new Response("unsigned", { status: 403 });
    if (method === "PUT") {
      if (state.failPuts) return new Response("<Error><Code>InternalError</Code></Error>", { status: 500 });
      objects.set(u.pathname, { bytes: init.body as Uint8Array, type: new Headers(init.headers).get("content-type")! });
      return new Response(null, { status: 200 });
    }
    if (method === "DELETE") return objects.delete(u.pathname) ? new Response(null, { status: 204 }) : new Response(null, { status: 404 });
    const o = objects.get(u.pathname);
    if (!o) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
    if (new Headers(init.headers).get("if-none-match") === etag(u.pathname)) return new Response(null, { status: 304, headers: { etag: etag(u.pathname) } });
    return new Response(o.bytes as BodyInit, { headers: { etag: etag(u.pathname), "content-type": o.type } });
  }) as typeof fetch;
  return { f, objects, calls, state };
}

let t: Awaited<ReturnType<typeof setup>>;
let s3: ReturnType<typeof fakeS3>;
let env: Env;
let pending: Promise<unknown>[];
beforeEach(async () => {
  t = await setup();
  s3 = fakeS3();
  pending = [];
  env = { DATABASE_URL: "x", ADMIN_TOKEN: TOKEN, STORAGE: "s3", S3_BUCKET: "bkt", S3_REGION: "eu-west-1", S3_ACCESS_KEY_ID: "AKIDEXAMPLE", S3_SECRET_ACCESS_KEY: "secret-key-value" };
});

const deps = (platform?: Platform): Deps => ({ wait: (p) => { pending.push(p); }, fetch: s3.f, platform });
const call = (path: string, init: RequestInit = {}, e = env, platform?: Platform) => handle(new Request(`https://hub.test${path}`, init), e, t.dbStore, deps(platform));
const admin = (path: string, init: RequestInit = {}) => call(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...init.headers } });

/** A multipart submit, with the content-length that a real client sends. */
async function submitForm(files: { field: string; bytes: Uint8Array }[], headers: Record<string, string> = {}, e = env, platform?: Platform) {
  const form = new FormData();
  form.set("meta", JSON.stringify({ text: "photos", kind: "bug", device_id: "d1" }));
  for (const x of files) form.append(x.field, new File([x.bytes as BlobPart], "x.bin", { type: "image/png" }));
  const req = new Request("https://hub.test/x", { method: "POST", body: form });
  const raw = new Uint8Array(await req.arrayBuffer());
  return call("/api/submit", { method: "POST", body: raw as BodyInit, headers: { "x-project-key": t.key, "cf-connecting-ip": "1.1.1.1", "content-type": req.headers.get("content-type")!, "content-length": String(raw.length), ...headers } }, e, platform);
}
const idOf = async (res: Response) => ((await res.json()) as { id: number }).id;

describe("images on an S3-compatible store", () => {
  it("a submit writes the screenshot and the thumb under <slug>/<id>/, virtual-hosted, with the content type", async () => {
    const shot = png(100);
    const id = await idOf(await submitForm([{ field: "screenshot", bytes: shot }, { field: "thumb", bytes: jpeg() }]));
    expect([...s3.objects.keys()].sort()).toEqual([`/demo/${id}/0.png`, `/demo/${id}/thumb.jpg`]);
    expect(s3.objects.get(`/demo/${id}/0.png`)).toEqual({ bytes: shot, type: "image/png" });
    expect(s3.objects.get(`/demo/${id}/thumb.jpg`)?.type).toBe("image/jpeg");
    expect(new Set(s3.calls.map((c) => c.host))).toEqual(new Set(["bkt.s3.eu-west-1.amazonaws.com"]));
  });

  it("the screenshot and the thumb come back with an ETag, and a repeat with If-None-Match is a 304", async () => {
    const shot = png(100);
    const id = await idOf(await submitForm([{ field: "screenshot", bytes: shot }, { field: "thumb", bytes: jpeg() }]));
    const res = await admin(`/api/feedback/${id}/screenshot`);
    expect([res.status, res.headers.get("content-type"), res.headers.get("etag"), res.headers.get("cache-control")]).toEqual([200, "image/png", `"etag-/demo/${id}/0.png"`, "private, max-age=86400, immutable"]);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(shot);
    const again = await admin(`/api/feedback/${id}/screenshot`, { headers: { "if-none-match": res.headers.get("etag")! } });
    expect([again.status, (await again.arrayBuffer()).byteLength]).toEqual([304, 0]);
    expect((await admin(`/api/feedback/${id}/thumb`)).headers.get("content-type")).toBe("image/jpeg");
    expect((await admin(`/api/feedback/${id}/attachments/0`)).status).toBe(200);
  });

  it("an object that is gone is a 404", async () => {
    const id = await idOf(await submitForm([{ field: "screenshot", bytes: png() }]));
    s3.objects.clear();
    expect((await admin(`/api/feedback/${id}/screenshot`)).status).toBe(404);
  });

  it("a failed put removes the row and every object that was written", async () => {
    s3.state.failPuts = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await submitForm([{ field: "photo", bytes: png() }, { field: "photo", bytes: png() }]);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "could not store images" });
    expect(log.mock.calls).toContainEqual(["image write failed:", "s3 put failed: 500 InternalError"]);
    log.mockRestore();
    expect(s3.objects.size).toBe(0);
    expect((await t.db.query("select cast(count(*) as int) as n from feedback")).rows[0]).toEqual({ n: 0 });
  });

  it("deleting letters deletes their images", async () => {
    const [a, b] = [await idOf(await submitForm([{ field: "screenshot", bytes: png() }])), await idOf(await submitForm([{ field: "screenshot", bytes: png() }]))];
    expect(s3.objects.size).toBe(2);
    expect((await admin("/api/feedback/delete", { method: "POST", body: JSON.stringify({ ids: [a] }) })).status).toBe(200);
    expect([...s3.objects.keys()]).toEqual([`/demo/${b}/0.png`]);
  });

  it("the purge of old images runs after the response, and then the letter is marked", async () => {
    const id = await idOf(await submitForm([{ field: "screenshot", bytes: png() }]));
    await t.age("feedback", "created_at", 91 * 86_400_000, `id = ${id}`);
    expect((await submitForm([])).status).toBe(201);
    await Promise.all(pending);
    expect(s3.objects.has(`/demo/${id}/0.png`)).toBe(false);
    expect((await t.db.query(`select images_purged_at from feedback where id = ${id}`)).rows[0].images_purged_at).not.toBeNull();
  });

  it("a mailbox with no storage answers 500 misconfigured, and no secret leaks into the answer", async () => {
    const noStorage = { ...env, S3_BUCKET: undefined };
    const res = await submitForm([{ field: "screenshot", bytes: png() }], {}, noStorage);
    expect([res.status, await res.json()]).toEqual([500, { error: "misconfigured" }]);
    expect((await call(`/api/feedback/1/screenshot`, { headers: { authorization: `Bearer ${TOKEN}` } }, noStorage)).status).toBe(404); // no such letter
  });

  it("an S3 failure while reading throws an error with the code only: route() logs it and answers 500", async () => {
    const id = await idOf(await submitForm([{ field: "screenshot", bytes: png() }]));
    const denied = (async () => new Response("<Error><Code>AccessDenied</Code><Message>key secret-key-value</Message></Error>", { status: 403 })) as typeof fetch;
    const res = handle(new Request(`https://hub.test/api/feedback/${id}/screenshot`, { headers: { authorization: `Bearer ${TOKEN}` } }), env, t.dbStore, { wait: () => {}, fetch: denied });
    await expect(res).rejects.toThrow(/^s3 get failed: 403 AccessDenied$/);
  });
});

describe("the caller's address on each platform", () => {
  const hashOf = async (ip: string) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip))).toString("hex");
  const logged = async () => (await t.db.query("select ip_hash from submit_log order by id")).rows.map((r: any) => r.ip_hash);
  const submit = (headers: Record<string, string>, platform: Platform, e: Env = env) => submitForm([], headers, e, platform);

  it("Cloudflare: cf-connecting-ip, and a spoofed x-forwarded-for is ignored", async () => {
    await submit({ "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "9.9.9.9" }, { name: "cloudflare" });
    expect(await logged()).toEqual([await hashOf("1.1.1.1")]);
  });

  it("Vercel: x-real-ip", async () => {
    await submit({ "cf-connecting-ip": "6.6.6.6", "x-real-ip": "2.2.2.2" }, { name: "vercel" });
    expect(await logged()).toEqual([await hashOf("2.2.2.2")]);
  });

  it("Node: the socket address, and a header that the client sends does not count", async () => {
    await submit({ "x-forwarded-for": "9.9.9.9", "x-real-ip": "8.8.8.8" }, { name: "node", remoteAddress: "198.51.100.7" });
    expect(await logged()).toEqual([await hashOf("198.51.100.7")]);
  });

  it("Node behind a proxy: CLIENT_IP_HEADER=x-forwarded-for takes the right-most address", async () => {
    await submit({ "x-forwarded-for": "9.9.9.9, 203.0.113.5" }, { name: "node", remoteAddress: "198.51.100.7" }, { ...env, CLIENT_IP_HEADER: "x-forwarded-for" });
    expect(await logged()).toEqual([await hashOf("203.0.113.5")]);
  });

  it("an IPv6 caller is grouped by /64 on every platform", async () => {
    await submit({ "x-real-ip": "2001:db8::1" }, { name: "vercel" });
    await submit({ "x-real-ip": "2001:db8::2" }, { name: "vercel" });
    expect(new Set(await logged())).toEqual(new Set([await hashOf("2001:db8:0:0::/64")]));
  });

  it("a missing header is 'unknown', as before", async () => {
    await submit({ "cf-connecting-ip": "" }, { name: "cloudflare" });
    expect(await logged()).toEqual([await hashOf("unknown")]);
  });
});
