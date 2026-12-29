import { afterEach, describe, expect, it, vi } from "vitest";
import { blobStore, r2Store, s3Store, webIdentityCredentials, type CredentialCache, type R2 } from "../lib/blob.ts";
import { API_KEY, CLOUD, fakeCloudinary, SECRET } from "./fake-cloudinary.ts";

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
/** A fetch that records each call and answers with `answer`. */
function fakeFetch(answer: (c: Call) => Response | Promise<Response> = () => new Response(null, { status: 200 })) {
  const calls: Call[] = [];
  const f = (async (input: URL | string, init: RequestInit = {}) => {
    const call = { url: String(input), method: init.method ?? "GET", headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;
  return { f, calls };
}
const s3Error = (status: number, code: string) => new Response(`<Error><Code>${code}</Code><Message>secret-looking text</Message></Error>`, { status });

afterEach(() => vi.useRealTimers());

describe("r2Store", () => {
  const fakeR2 = () => {
    const calls: unknown[][] = [];
    const bucket: R2 = {
      async put(...a) { calls.push(["put", ...a]); },
      async get(...a) { calls.push(["get", ...a]); return null; },
      async delete(keys) { calls.push(["delete", [keys].flat().length]); },
    };
    return { bucket, calls };
  };

  it("puts with the content type", async () => {
    const { bucket, calls } = fakeR2();
    const bytes = Uint8Array.of(1);
    await r2Store(bucket).put("a/1/0.png", bytes, "image/png");
    expect(calls).toEqual([["put", "a/1/0.png", bytes, { httpMetadata: { contentType: "image/png" } }]]);
  });

  it("gets: a missing key is null, an answer with no body is a 304, and the ETag comes through", async () => {
    const store = r2Store({ ...fakeR2().bucket, get: async (k, opts) => (k === "gone" ? null : opts?.onlyIf?.get("if-none-match") === '"e1"' ? { httpEtag: '"e1"' } : { body: new Response("x").body, httpEtag: '"e1"' }) });
    expect(await store.get("gone")).toBeNull();
    expect(await store.get("k", '"e1"')).toEqual({ body: null, etag: '"e1"', notModified: true });
    const full = await store.get("k");
    expect([full?.notModified, full?.etag, await new Response(full?.body).text()]).toEqual([false, '"e1"', "x"]);
  });

  it("deletes in calls of at most 1000 keys", async () => {
    const { bucket, calls } = fakeR2();
    await r2Store(bucket).delete(Array.from({ length: 2100 }, (_, i) => `k${i}`));
    expect(calls).toEqual([["delete", 1000], ["delete", 1000], ["delete", 100]]);
  });
});

describe("blobStore picks the store from the environment", () => {
  const shots = {} as R2;
  const s3 = { S3_BUCKET: "b", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "s" };
  const kind = (env: object) => { const s = blobStore(env); return s === null ? null : s.presignPut ? "s3" : "r2"; };

  it("uses r2 when the SHOTS binding exists, else s3 when a bucket is set", () => {
    expect(kind({ SHOTS: shots })).toBe("r2");
    expect(kind({ SHOTS: shots, ...s3 })).toBe("r2");
    expect(kind(s3)).toBe("s3");
    expect(kind({})).toBeNull();
  });

  it("STORAGE decides when it is set, in any case", () => {
    expect(kind({ SHOTS: shots, ...s3, STORAGE: "s3" })).toBe("s3");
    expect(kind({ SHOTS: shots, ...s3, STORAGE: " R2 " })).toBe("r2");
    expect(kind({ ...s3, STORAGE: "r2" })).toBeNull(); // r2 asked for, no binding
    expect(kind({ SHOTS: shots, STORAGE: "s3" })).toBeNull(); // s3 asked for, no bucket
    expect(kind({ SHOTS: shots, ...s3, STORAGE: "gcs" })).toBeNull();
  });

  it("s3 needs a bucket and credentials, and an endpoint that is an http(s) URL", () => {
    expect(kind({ S3_BUCKET: "b" })).toBeNull();
    expect(kind({ ...s3, S3_SECRET_ACCESS_KEY: "" })).toBeNull();
    expect(kind({ S3_BUCKET: "b", AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/r" })).toBe("s3");
    expect(kind({ ...s3, S3_ENDPOINT: "http://minio:9000" })).toBe("s3");
    expect(kind({ ...s3, S3_ENDPOINT: "not a url" })).toBeNull();
    expect(kind({ ...s3, S3_ENDPOINT: "ftp://minio" })).toBeNull();
  });

  it("addressing: virtual-hosted for AWS, path style with an endpoint, S3_PATH_STYLE overrides", async () => {
    const url = async (env: object) => {
      const { f, calls } = fakeFetch();
      await blobStore({ ...s3, S3_REGION: "eu-west-1", ...env }, { fetch: f })!.put("demo/1/0.png", Uint8Array.of(1), "image/png");
      return calls[0].url;
    };
    expect(await url({})).toBe("https://b.s3.eu-west-1.amazonaws.com/demo/1/0.png");
    expect(await url({ S3_PATH_STYLE: "true" })).toBe("https://s3.eu-west-1.amazonaws.com/b/demo/1/0.png");
    expect(await url({ S3_ENDPOINT: "http://minio.example.com:9000/" })).toBe("http://minio.example.com:9000/b/demo/1/0.png");
    expect(await url({ S3_ENDPOINT: "http://minio.example.com:9000", S3_PATH_STYLE: "false" })).toBe("http://b.minio.example.com:9000/demo/1/0.png");
    expect(await url({ S3_ENDPOINT: "https://abc.r2.cloudflarestorage.com", S3_REGION: "auto" })).toBe("https://abc.r2.cloudflarestorage.com/b/demo/1/0.png");
  });
});

describe("s3Store", () => {
  const creds = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "test-secret-access-key", sessionToken: "test-session-token" };
  const SIG_PUT = "a78e000a36f79b22c84733b77b10844ba626d2348f0a41342d5388d8bec5bdab";
  const store = (f: typeof fetch, over: Partial<Parameters<typeof s3Store>[0]> = {}) =>
    s3Store({ bucket: "demo-bucket", region: "eu-west-1", pathStyle: false, credentials: async () => creds, ...over }, { fetch: f });

  it("put sends the bytes with a signature (checked against a second implementation)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T10:20:30Z"));
    const { f, calls } = fakeFetch();
    const bytes = Uint8Array.of(1, 2, 3);
    await store(f).put("demo/1/0.png", bytes, "image/png");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "https://demo-bucket.s3.eu-west-1.amazonaws.com/demo/1/0.png", method: "PUT", body: bytes });
    expect(calls[0].headers).toMatchObject({ "content-type": "image/png", "x-amz-date": "20261217T102030Z", "x-amz-security-token": creds.sessionToken });
    expect(calls[0].headers.authorization).toBe(`AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261217/eu-west-1/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=${SIG_PUT}`);
  });

  it("put to a path-style endpoint with a port", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T10:20:30Z"));
    const { f, calls } = fakeFetch();
    await store(f, { endpoint: "http://minio.example.com:9000", bucket: "postbox", pathStyle: true, credentials: async () => ({ ...creds, sessionToken: undefined }) }).put("demo/1/0.png", Uint8Array.of(1, 2, 3), "image/png");
    expect(calls[0].url).toBe("http://minio.example.com:9000/postbox/demo/1/0.png");
    expect(calls[0].headers.authorization).toMatch(/Signature=aa1c00f9d1865b82d3886f55f6d96efaab59aa9629f3d7fc13eb686e9f755c98$/);
  });

  it("put fails with the status and the S3 error code, and nothing else", async () => {
    const { f } = fakeFetch(() => s3Error(403, "AccessDenied"));
    const err = await store(f).put("k", Uint8Array.of(1), "image/png").catch((e: Error) => e);
    expect((err as Error).message).toBe("s3 put failed: 403 AccessDenied");
    expect(String(err)).not.toContain("secret-looking text");
    const odd = await store(fakeFetch(() => new Response("<html>bad gateway</html>", { status: 502 })).f).put("k", Uint8Array.of(1), "image/png").catch((e: Error) => e);
    expect((odd as Error).message).toBe("s3 put failed: 502");
  });

  it("get: 200 gives the body and the ETag, and sends If-None-Match", async () => {
    const { f, calls } = fakeFetch(() => new Response("image bytes", { headers: { etag: '"abc"' } }));
    const o = await store(f).get("demo/1/0.png", '"old"');
    expect([o?.notModified, o?.etag, await new Response(o?.body).text()]).toEqual([false, '"abc"', "image bytes"]);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].headers["if-none-match"]).toBe('"old"');
    expect(calls[0].headers.authorization).toContain("if-none-match;"); // signed with the other headers, so the signature covers it
  });

  it("get: 304 is notModified with no body, 404 is null, another status throws", async () => {
    expect(await store(fakeFetch(() => new Response(null, { status: 304, headers: { etag: '"abc"' } })).f).get("k", '"abc"')).toEqual({ body: null, etag: '"abc"', notModified: true });
    expect(await store(fakeFetch(() => s3Error(404, "NoSuchKey")).f).get("k")).toBeNull();
    await expect(store(fakeFetch(() => s3Error(500, "InternalError")).f).get("k")).rejects.toThrow("s3 get failed: 500 InternalError");
  });

  it("delete: one call per key, at most 8 at once, a missing key is fine", async () => {
    let active = 0;
    let most = 0;
    let started = 0;
    let held: (() => void)[] = [];
    // A call waits until 8 are in flight (or every key has started), so the peak does not depend on timers.
    const { f, calls } = fakeFetch(async (c) => {
      most = Math.max(most, ++active);
      started++;
      const go = new Promise<void>((r) => held.push(r));
      if (active === 8 || started === 30) { held.forEach((r) => r()); held = []; }
      await go;
      active--;
      return new Response(null, { status: c.url.endsWith("/k3") ? 404 : 204 });
    });
    const keys = Array.from({ length: 30 }, (_, i) => `k${i}`);
    await store(f).delete(keys);
    expect(calls.map((c) => c.method)).toEqual(Array(30).fill("DELETE"));
    expect(calls.map((c) => c.url.split("/").pop()).sort()).toEqual([...keys].sort());
    expect(most).toBe(8);
    await store(f).delete([]); // nothing to do
  });

  it("delete: the first failure rejects and the rest of the queue is dropped", async () => {
    const { f, calls } = fakeFetch((c) => (c.url.endsWith("/k10") ? s3Error(403, "AccessDenied") : new Response(null, { status: 204 })));
    await expect(store(f).delete(Array.from({ length: 200 }, (_, i) => `k${i}`))).rejects.toThrow("s3 delete failed: 403 AccessDenied");
    expect(calls.length).toBeLessThan(200);
  });

  it("presignPut gives a URL for one PUT of this type and size", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T10:20:30Z"));
    const url = new URL(await store(fakeFetch().f).presignPut!("demo/1/0.png", "image/png", 3, 300));
    expect(`${url.origin}${url.pathname}`).toBe("https://demo-bucket.s3.eu-west-1.amazonaws.com/demo/1/0.png");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ "X-Amz-Expires": "300", "X-Amz-SignedHeaders": "content-length;content-type;host", "X-Amz-Signature": "103bc68344f0bf81cfd1c632ff528871922c79e9dae349daab9aa46bb5f0b8d0" });
  });
});

describe("web identity", () => {
  const ROLE = "arn:aws:iam::123456789012:role/postbox";
  const xml = (expiration: string, key = "ASIATEMP") =>
    `<AssumeRoleWithWebIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><AssumeRoleWithWebIdentityResult><Credentials><AccessKeyId>${key}</AccessKeyId>`
    + `<SecretAccessKey>tempsecret</SecretAccessKey><SessionToken>temptoken</SessionToken><Expiration>${expiration}</Expiration></Credentials></AssumeRoleWithWebIdentityResult></AssumeRoleWithWebIdentityResponse>`;
  const T0 = Date.parse("2026-12-17T10:00:00Z");
  const setup = (answer?: (c: Call) => Response | Promise<Response>) => {
    const net = fakeFetch(answer ?? (() => new Response(xml("2026-12-17T11:00:00Z"))));
    const cache: CredentialCache = new Map();
    let now = T0;
    const token = vi.fn(() => "jwt-token");
    const get = () => webIdentityCredentials({ roleArn: ROLE, region: "eu-west-1", token, fetch: net.f, now: () => now, cache });
    return { ...net, token, get, at: (iso: string) => { now = Date.parse(iso); } };
  };

  it("calls STS with the role and the token, and reads the XML answer", async () => {
    const s = setup();
    expect(await s.get()).toEqual({ accessKeyId: "ASIATEMP", secretAccessKey: "tempsecret", sessionToken: "temptoken" });
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]).toMatchObject({ url: "https://sts.eu-west-1.amazonaws.com/", method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(Object.fromEntries(new URLSearchParams(String(s.calls[0].body)))).toEqual({
      Action: "AssumeRoleWithWebIdentity", Version: "2011-06-15", RoleArn: ROLE, RoleSessionName: "postbox", WebIdentityToken: "jwt-token", DurationSeconds: "3600",
    });
  });

  it("keeps the credentials until 5 minutes before they expire, and needs no token while it keeps them", async () => {
    const s = setup();
    await s.get();
    s.at("2026-12-17T10:54:59Z");
    await s.get();
    expect([s.calls.length, s.token.mock.calls.length]).toEqual([1, 1]);
    s.at("2026-12-17T10:55:00Z");
    await s.get();
    expect(s.calls).toHaveLength(2);
  });

  it("two first requests at once make one STS call", async () => {
    const s = setup();
    const [a, b] = await Promise.all([s.get(), s.get()]);
    expect(a).toEqual(b);
    expect(s.calls).toHaveLength(1);
  });

  it("does not keep a failure, and the error has the STS code but not the message or the token", async () => {
    let fail = true;
    const s = setup(() => (fail ? new Response("<ErrorResponse><Error><Code>InvalidIdentityToken</Code><Message>token jwt-token is bad</Message></Error></ErrorResponse>", { status: 400 }) : new Response(xml("2026-12-17T11:00:00Z"))));
    const err = await s.get().catch((e: Error) => e);
    expect((err as Error).message).toBe("sts failed: 400 InvalidIdentityToken");
    fail = false;
    expect((await s.get()).accessKeyId).toBe("ASIATEMP");
    expect(s.calls).toHaveLength(2);
  });

  it("refuses an answer without credentials, and a host that gives no token", async () => {
    await expect(setup(() => new Response("<AssumeRoleWithWebIdentityResponse/>")).get()).rejects.toThrow("sts answer has no credentials");
    const s = setup();
    s.token.mockReturnValue(null as never);
    await expect(s.get()).rejects.toThrow("no OIDC token from the host");
    expect(s.calls).toHaveLength(0);
  });

  it("an answer with no valid expiry is used once", async () => {
    const s = setup(() => new Response(xml("soon")));
    await s.get();
    await s.get();
    expect(s.calls).toHaveLength(2);
  });

  it("blobStore: AWS_ROLE_ARN gives the S3 calls the temporary credentials, from one STS call", async () => {
    const env = { S3_BUCKET: "demo-bucket", S3_REGION: "eu-west-1", AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/blob-store", S3_ACCESS_KEY_ID: "STATIC", S3_SECRET_ACCESS_KEY: "static" };
    const { f, calls } = fakeFetch((c) => (c.url.includes("sts.") ? new Response(xml(new Date(Date.now() + 3_600_000).toISOString(), "ASIABLOB")) : new Response(null, { status: 200 })));
    const oidcToken = vi.fn(() => "jwt-token");
    const store = blobStore(env, { fetch: f, oidcToken })!;
    await store.put("a/1/0.png", Uint8Array.of(1), "image/png");
    await store.put("a/1/1.png", Uint8Array.of(1), "image/png");
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual(["sts.eu-west-1.amazonaws.com", "demo-bucket.s3.eu-west-1.amazonaws.com", "demo-bucket.s3.eu-west-1.amazonaws.com"]);
    expect(calls[1].headers["x-amz-security-token"]).toBe("temptoken");
    expect(calls[1].headers.authorization).toContain("Credential=ASIABLOB/"); // the static key is ignored
    expect(oidcToken).toHaveBeenCalledTimes(1);
  });

  it("blobStore: a request with no OIDC token fails, it does not fall back to a static key", async () => {
    const env = { S3_BUCKET: "b", AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/no-token", S3_ACCESS_KEY_ID: "STATIC", S3_SECRET_ACCESS_KEY: "static" };
    const { f, calls } = fakeFetch();
    await expect(blobStore(env, { fetch: f })!.put("k", Uint8Array.of(1), "image/png")).rejects.toThrow("no OIDC token from the host");
    expect(calls).toHaveLength(0);
  });
});

describe("cloudinaryStore", () => {
  const env = { STORAGE: "cloudinary", CLOUDINARY_CLOUD_NAME: CLOUD, CLOUDINARY_API_KEY: API_KEY, CLOUDINARY_API_SECRET: SECRET };
  const setup = () => {
    const fake = fakeCloudinary();
    return { ...fake, store: blobStore(env, { fetch: fake.f })! };
  };
  const text = async (o: { body: ReadableStream | null } | null) => new Response(o?.body).text();
  const bytes = new TextEncoder().encode("image bytes");

  it("put then get gives the same bytes back, and a key that differs only in its extension is another asset", async () => {
    const { store, assets } = setup();
    await store.put("demo/1/0.png", bytes, "image/png");
    await store.put("demo/1/0.jpg", Uint8Array.of(1), "image/jpeg");
    expect([...assets.keys()]).toEqual(["authenticated/demo/1/0.png", "authenticated/demo/1/0.jpg"]);
    const o = await store.get("demo/1/0.png");
    expect([o?.notModified, await text(o)]).toEqual([false, "image bytes"]);
    expect(o?.etag).toBeTruthy();
  });

  it("signs as the official Cloudinary SDK does (vectors from its Python package)", async () => {
    const { f, calls } = fakeFetch();
    const store = blobStore(env, { fetch: f, now: () => 1797502830_000 })!;
    await store.put("demo/1/0.png", bytes, "image/png");
    expect((calls[0].body as FormData).get("signature")).toBe("2d86e83ff0564ee3b8c96f0ab6c5adcf2bbbc5e2");
    await store.get("demo/1/0.png");
    expect(calls[1].url).toBe("https://res.cloudinary.com/demo-cloud/image/authenticated/s--_WtbysAQ--/v1/demo/1/0.png.png");
  });

  it("get with the ETag is a 304 with no body, and a missing key is null", async () => {
    const { store } = setup();
    await store.put("demo/1/0.png", bytes, "image/png");
    const etag = (await store.get("demo/1/0.png"))!.etag!;
    expect(await store.get("demo/1/0.png", etag)).toEqual({ body: null, etag, notModified: true });
    expect(await store.get("demo/1/9.png")).toBeNull();
  });

  it("a failed put or get throws with the status only", async () => {
    const { store, state } = setup();
    state.failPuts = state.failGets = true;
    await expect(store.put("k.png", bytes, "image/png")).rejects.toThrow("cloudinary put failed: 500");
    await expect(store.get("k.png")).rejects.toThrow("cloudinary get failed: 500");
  });

  // A signature covers the raw key, the URL carries it encoded. A key needing encoding would make the two
  // disagree and every read would 404 with no sign of why, so put and get refuse it instead.
  it("a key that signing cannot carry is refused, not silently broken", async () => {
    const { store, assets } = setup();
    for (const key of ["a b/0.png", "a?b/0.png", "a#b/0.png", "sl ug/1/0.png"]) {
      await expect(store.put(key, bytes, "image/png")).rejects.toThrow("signing cannot carry");
      await expect(store.get(key)).rejects.toThrow("signing cannot carry");
    }
    expect(assets.size).toBe(0); // it refused before it called Cloudinary
    await store.put("slug/1/0.png", bytes, "image/png");
    expect([...assets.keys()]).toEqual(["authenticated/slug/1/0.png"]);
  });

  it("delete removes several keys, in calls of at most 100 ids, and a missing key is fine", async () => {
    const { store, assets, f } = setup();
    const keys = Array.from({ length: 230 }, (_, i) => `demo/${i}/0.png`);
    for (const k of keys.slice(0, 3)) await store.put(k, bytes, "image/png");
    const spy = vi.fn(f);
    await blobStore(env, { fetch: spy })!.delete(keys); // the fake refuses more than 100 ids
    expect(spy).toHaveBeenCalledTimes(3);
    expect(assets.size).toBe(0);
    await store.delete(["demo/1/0.png"]); // already gone
    await store.delete([]);
  });

  it("delete throws when Cloudinary refuses the call", async () => {
    const { f } = fakeFetch(() => new Response("{}", { status: 420 }));
    await expect(blobStore(env, { fetch: f })!.delete(["k.png"])).rejects.toThrow("cloudinary delete failed: 420");
  });

  // This proves the upload asks for a private delivery type. That Cloudinary enforces the type is its documented rule, which the fake copies.
  it("privacy: no unsigned delivery URL returns the bytes of a stored key", async () => {
    const { store, f, assets } = setup();
    await store.put("demo/1/0.png", bytes, "image/png");
    const base = `https://res.cloudinary.com/${CLOUD}/image`;
    for (const type of ["upload", "authenticated"]) {
      for (const path of ["demo/1/0.png", "demo/1/0.png.png", "v1/demo/1/0.png.png", "s--AAAAAAAA--/v1/demo/1/0.png.png"]) {
        const res = await f(`${base}/${type}/${path}`);
        expect([401, 404]).toContain(res.status);
        expect(await res.text()).not.toContain("image bytes");
      }
    }
    // The control: the fake does serve a public asset to an unsigned URL, so the checks above can fail.
    assets.set("upload/demo/1/0.png", assets.get("authenticated/demo/1/0.png")!);
    expect(await (await f(`${base}/upload/demo/1/0.png.png`)).text()).toBe("image bytes");
  });

  it("has no presignPut, so the widget sends the images through the server", () => {
    expect(setup().store.presignPut).toBeUndefined();
  });

  it("reads CLOUDINARY_URL, and the three names override its parts", async () => {
    const CLOUDINARY_URL = `cloudinary://${API_KEY}:${SECRET}@${CLOUD}`;
    const fake = fakeCloudinary();
    const make = (more: object) => blobStore({ STORAGE: " Cloudinary ", CLOUDINARY_URL, ...more }, { fetch: fake.f })!;
    await make({}).put("a/1/0.png", bytes, "image/png");
    expect(await text(await make({}).get("a/1/0.png"))).toBe("image bytes");
    await expect(make({ CLOUDINARY_API_SECRET: "wrong" }).put("k.png", bytes, "image/png")).rejects.toThrow("401");
    await expect(make({ CLOUDINARY_API_KEY: "wrong" }).put("k.png", bytes, "image/png")).rejects.toThrow("401");
    await expect(make({ CLOUDINARY_CLOUD_NAME: "other" }).put("k.png", bytes, "image/png")).rejects.toThrow("404");
  });

  it("an incomplete configuration gives no store, and only STORAGE=cloudinary selects it", () => {
    for (const name of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]) expect(blobStore({ ...env, [name]: "" })).toBeNull();
    for (const CLOUDINARY_URL of ["not a url", "https://k:s@cloud", "cloudinary://key@cloud", "cloudinary://k:%@cloud"]) {
      expect(blobStore({ STORAGE: "cloudinary", CLOUDINARY_URL })).toBeNull();
    }
    expect(blobStore({ ...env, CLOUDINARY_CLOUD_NAME: "a/b" })).toBeNull();
    expect(blobStore({ ...env, STORAGE: "" })).toBeNull();
    expect(blobStore({ ...env, STORAGE: "s3" })).toBeNull();
  });
});
