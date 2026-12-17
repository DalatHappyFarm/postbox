import { sign } from "../lib/sigv4.ts";

export const SECRET = "secret-key-value";

// A fake S3 that keeps objects in a Map. Signed requests from the server only need an authorization header; a presigned PUT from the
// "browser" is verified for real: the signature is computed again with lib/sigv4.ts from the URL and the headers that the browser sends.
export function fakeS3() {
  const objects = new Map<string, { bytes: Uint8Array; type: string }>();
  // denyMissing: a missing key is a 403, as on a bucket whose role has no s3:ListBucket right. failGets: every GET is a 500.
  const state = { failPuts: false, denyMissing: false, failGets: false, now: () => Date.now() };
  const presigned = async (u: URL, init: RequestInit) => {
    const q = new URLSearchParams(u.search);
    const signature = q.get("X-Amz-Signature");
    q.delete("X-Amz-Signature");
    const date = q.get("X-Amz-Date")!;
    const at = Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +date.slice(9, 11), +date.slice(11, 13), +date.slice(13, 15));
    if (state.now() > at + Number(q.get("X-Amz-Expires")) * 1000) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    const sent = new Headers(init.headers);
    const body = init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : (init.body as Uint8Array); // the widget sends a Blob
    sent.set("content-length", String(body.length)); // a browser adds it from the body
    const headers = Object.fromEntries(q.get("X-Amz-SignedHeaders")!.split(";").map((n) => [n, n === "host" ? u.host : sent.get(n) ?? ""]));
    const want = await sign({ method: "PUT", path: u.pathname, query: [...q], headers, payloadHash: "UNSIGNED-PAYLOAD" }, SECRET, { region: "eu-west-1", service: "s3", date });
    if (want !== signature) return new Response("<Error><Code>SignatureDoesNotMatch</Code></Error>", { status: 403 });
    objects.set(u.pathname.slice(1), { bytes: body, type: sent.get("content-type")! });
    return new Response(null, { status: 200 });
  };
  const f = (async (input: URL | string, init: RequestInit = {}) => {
    const u = new URL(String(input));
    const method = init.method ?? "GET";
    const key = decodeURIComponent(u.pathname.slice(1));
    if (u.searchParams.has("X-Amz-Signature")) return presigned(u, init);
    if (!new Headers(init.headers).get("authorization")?.startsWith("AWS4-HMAC-SHA256 ")) return new Response("unsigned", { status: 403 });
    if (method === "PUT") {
      if (state.failPuts) return new Response("<Error><Code>InternalError</Code></Error>", { status: 500 });
      objects.set(key, { bytes: init.body as Uint8Array, type: new Headers(init.headers).get("content-type")! });
      return new Response(null, { status: 200 });
    }
    if (method === "DELETE") return new Response(null, { status: objects.delete(key) ? 204 : 404 });
    if (state.failGets) return new Response("<Error><Code>InternalError</Code></Error>", { status: 500 });
    const o = objects.get(key);
    if (o) return new Response(o.bytes as BodyInit, { headers: { "content-type": o.type } });
    return state.denyMissing ? new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }) : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
  }) as typeof fetch;
  const staging = () => [...objects.keys()].filter((k) => k.startsWith("uploads/"));
  return { f, objects, state, staging };
}
