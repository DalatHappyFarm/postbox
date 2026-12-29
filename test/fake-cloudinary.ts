import { createHash } from "node:crypto";

export const CLOUD = "demo-cloud";
export const API_KEY = "123456";
export const SECRET = "secret-key-value";

const sha1 = (text: string) => createHash("sha1").update(text).digest();

// A fake Cloudinary that keeps assets in a Map, under "<delivery type>/<public_id>". It checks every signature with node:crypto, a second
// implementation of the Web Crypto one in lib/blob.ts. The access rule (only `upload` assets are public) is Cloudinary's documented rule.
export function fakeCloudinary() {
  const assets = new Map<string, { bytes: Uint8Array; type: string }>();
  const state = { failPuts: false, failGets: false };
  const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

  const upload = async (form: FormData) => {
    if (state.failPuts) return answer(500);
    const signed = [...form.keys()].filter((n) => !["file", "api_key", "signature"].includes(n)).sort().map((n) => `${n}=${form.get(n)}`).join("&");
    if (form.get("api_key") !== API_KEY || form.get("signature") !== sha1(signed + SECRET).toString("hex")) return answer(401);
    const file = form.get("file") as Blob;
    assets.set(`${form.get("type") ?? "upload"}/${form.get("public_id")}`, { bytes: new Uint8Array(await file.arrayBuffer()), type: file.type });
    return answer(200);
  };

  const destroy = (u: URL, type: string, headers: Headers) => {
    if (headers.get("authorization") !== `Basic ${btoa(`${API_KEY}:${SECRET}`)}`) return answer(401);
    const ids = u.searchParams.getAll("public_ids[]");
    if (!ids.length || ids.length > 100) return answer(400);
    return answer(200, { deleted: Object.fromEntries(ids.map((id) => [id, assets.delete(`${type}/${id}`) ? "deleted" : "not_found"])) });
  };

  const deliver = (u: URL, headers: Headers) => {
    const m = new RegExp(`^/${CLOUD}/image/([a-z]+)/(?:s--([\\w-]{8})--/)?(?:v\\d+/)?(.+)$`).exec(u.pathname);
    if (!m) return answer(404);
    const [, type, signature, raw] = m;
    const path = decodeURIComponent(raw);
    if (type !== "upload" && signature !== sha1(path + SECRET).toString("base64url").slice(0, 8)) return answer(401);
    if (state.failGets) return answer(500);
    const asset = assets.get(`${type}/${path.replace(/\.[a-z0-9]+$/i, "")}`); // the last extension is the format
    if (!asset) return answer(404);
    const etag = `"${createHash("md5").update(asset.bytes).digest("hex")}"`;
    if (headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
    return new Response(asset.bytes as BodyInit, { headers: { etag, "content-type": asset.type } });
  };

  const f = (async (input: URL | string, init: RequestInit = {}) => {
    const u = new URL(String(input));
    const headers = new Headers(init.headers);
    const method = init.method ?? "GET";
    if (u.host === "res.cloudinary.com") return deliver(u, headers);
    if (u.host !== "api.cloudinary.com") return answer(404);
    if (method === "POST" && u.pathname === `/v1_1/${CLOUD}/image/upload`) return upload(init.body as FormData);
    const type = new RegExp(`^/v1_1/${CLOUD}/resources/image/([a-z]+)$`).exec(u.pathname)?.[1];
    return method === "DELETE" && type ? destroy(u, type, headers) : answer(404);
  }) as typeof fetch;
  return { f, assets, state };
}
