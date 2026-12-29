// Where the images of a letter live. `r2Store` wraps the Cloudflare R2 binding. `s3Store` talks to any S3-compatible service
// (AWS S3, R2 through its S3 API, MinIO, Backblaze B2) with plain fetch and the signer in lib/sigv4.ts. `cloudinaryStore` talks to
// Cloudinary with plain fetch and Web Crypto. `blobStore` picks one from the environment.
import { hex } from "./secure.ts";
import { presignUrl, signHeaders, uriEncode, type Creds } from "./sigv4.ts";

export type R2 = {
  put(key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string, opts?: { onlyIf?: Headers }): Promise<{ body?: ReadableStream | null; httpEtag?: string } | null>;
  delete(keys: string | string[]): Promise<unknown>;
};

/** `notModified` is true when `ifNoneMatch` matched: there is no body then. */
export type BlobObject = { body: ReadableStream | null; etag: string | null; notModified: boolean };
export type BlobStore = {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** Null when the key does not exist. */
  get(key: string, ifNoneMatch?: string | null): Promise<BlobObject | null>;
  delete(keys: string[]): Promise<void>;
  /** A URL that accepts one PUT of exactly this type and size, until it expires. Only the S3 store has it. */
  presignPut?(key: string, contentType: string, bytes: number, expiresSeconds: number): Promise<string>;
};

export type BlobEnv = {
  SHOTS?: R2;
  STORAGE?: string;
  S3_ENDPOINT?: string;
  S3_REGION?: string;
  S3_BUCKET?: string;
  S3_PATH_STYLE?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  S3_SESSION_TOKEN?: string;
  AWS_ROLE_ARN?: string;
  CLOUDINARY_URL?: string;
  CLOUDINARY_CLOUD_NAME?: string;
  CLOUDINARY_API_KEY?: string;
  CLOUDINARY_API_SECRET?: string;
};
export type BlobIo = {
  fetch?: typeof fetch;
  /** The OIDC token of the host, for AWS web identity. */
  oidcToken?: () => string | null | Promise<string | null>;
  now?: () => number;
};

export const r2Store = (bucket: R2): BlobStore => ({
  async put(key, bytes, contentType) {
    await bucket.put(key, bytes, { httpMetadata: { contentType } });
  },
  async get(key, ifNoneMatch) {
    const o = await bucket.get(key, ifNoneMatch ? { onlyIf: new Headers({ "if-none-match": ifNoneMatch }) } : undefined);
    return o ? { body: o.body ?? null, etag: o.httpEtag ?? null, notModified: !o.body } : null;
  },
  async delete(keys) {
    for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000)); // R2 deletes at most 1000 keys per call
  },
});

export type S3Config = {
  bucket: string;
  region: string;
  /** Default: the AWS endpoint of the region. */
  endpoint?: string;
  /** Path style: <endpoint>/<bucket>/<key>. Virtual-hosted: <bucket>.<endpoint host>/<key>. */
  pathStyle: boolean;
  credentials: () => Promise<Creds>;
};

const DELETE_CONCURRENCY = 8;

function objectUrl(c: S3Config, key: string): URL {
  const path = key.split("/").map(uriEncode).join("/");
  const base = new URL(c.endpoint ?? `https://s3.${c.region}.amazonaws.com`);
  const prefix = base.pathname.replace(/\/$/, "");
  return new URL(c.pathStyle ? `${base.origin}${prefix}/${c.bucket}/${path}` : `${base.protocol}//${c.bucket}.${base.host}${prefix}/${path}`);
}

/** A failed call to the S3 service. The message has the status and the error code only, never a body or a key. */
export class S3Error extends Error {
  status: number;
  constructor(op: string, status: number, code?: string) {
    super(`s3 ${op} failed: ${status}${code ? ` ${code}` : ""}`);
    this.status = status; // no parameter property: the Node entry runs this file with type stripping only
  }
}

/** The error code that S3 puts in the XML body of a failure, such as AccessDenied. Never the whole body. */
async function failure(op: string, res: Response) {
  const code = /<Code>(\w+)<\/Code>/.exec(await res.text().catch(() => ""))?.[1];
  return new S3Error(op, res.status, code);
}

export function s3Store(c: S3Config, io: BlobIo = {}): BlobStore {
  const call = async (method: string, key: string, headers: Record<string, string> = {}, body?: Uint8Array) => {
    const url = objectUrl(c, key);
    const signed = await signHeaders({ method, url, headers, body, creds: await c.credentials(), region: c.region });
    return (io.fetch ?? fetch)(url, { method, headers: signed, body: body as BodyInit | undefined });
  };
  return {
    async put(key, bytes, contentType) {
      const res = await call("PUT", key, { "content-type": contentType }, bytes);
      if (!res.ok) throw await failure("put", res);
      await res.body?.cancel();
    },
    async get(key, ifNoneMatch) {
      const res = await call("GET", key, ifNoneMatch ? { "if-none-match": ifNoneMatch } : {});
      if (res.status === 404 || res.status === 304) await res.body?.cancel();
      if (res.status === 404) return null;
      if (res.status === 304) return { body: null, etag: res.headers.get("etag") ?? ifNoneMatch ?? null, notModified: true };
      if (!res.ok) throw await failure("get", res);
      return { body: res.body, etag: res.headers.get("etag"), notModified: false };
    },
    // ponytail: one DeleteObject call per key. DeleteObjects needs a Content-MD5 header and Web Crypto has no MD5; batch it if a purge gets slow.
    async delete(keys) {
      const queue = [...keys];
      let error: Error | null = null;
      const worker = async () => {
        for (let key = queue.shift(); key !== undefined && !error; key = queue.shift()) {
          const res = await call("DELETE", key);
          if (res.ok || res.status === 404) await res.body?.cancel();
          else error = await failure("delete", res);
        }
      };
      await Promise.all(Array.from({ length: Math.min(DELETE_CONCURRENCY, queue.length) }, worker));
      if (error) throw error;
    },
    async presignPut(key, contentType, bytes, expiresSeconds) {
      return presignUrl({
        method: "PUT", url: objectUrl(c, key), headers: { "content-type": contentType, "content-length": String(bytes) },
        creds: await c.credentials(), region: c.region, expires: expiresSeconds,
      });
    },
  };
}

// AssumeRoleWithWebIdentity: the host's OIDC token buys temporary credentials. They are kept until 5 minutes before they expire.
const REFRESH_MS = 5 * 60_000;
type Assumed = { creds: Creds; expires: number };
export type CredentialCache = Map<string, Promise<Assumed>>;
const CREDENTIAL_CACHE: CredentialCache = new Map();

type WebIdentity = { roleArn: string; region: string; token: () => string | null | Promise<string | null>; fetch?: typeof fetch; now?: () => number; cache?: CredentialCache };

async function assume(o: WebIdentity): Promise<Assumed> {
  const token = await o.token();
  if (!token) throw new Error("no OIDC token from the host");
  const form = new URLSearchParams({ Action: "AssumeRoleWithWebIdentity", Version: "2011-06-15", RoleArn: o.roleArn, RoleSessionName: "postbox", WebIdentityToken: token, DurationSeconds: "3600" });
  const res = await (o.fetch ?? fetch)(`https://sts.${o.region}.amazonaws.com/`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
  const xml = await res.text();
  const tag = (name: string) => new RegExp(`<${name}>([^<]+)</${name}>`).exec(xml)?.[1];
  if (!res.ok) throw new Error(`sts failed: ${res.status}${tag("Code") ? ` ${tag("Code")}` : ""}`);
  const [accessKeyId, secretAccessKey, sessionToken] = ["AccessKeyId", "SecretAccessKey", "SessionToken"].map(tag);
  if (!accessKeyId || !secretAccessKey || !sessionToken) throw new Error("sts answer has no credentials");
  const expires = Date.parse(tag("Expiration") ?? "");
  return { creds: { accessKeyId, secretAccessKey, sessionToken }, expires: Number.isNaN(expires) ? 0 : expires }; // no valid expiry: use once
}

export async function webIdentityCredentials(o: WebIdentity): Promise<Creds> {
  const [cache, now] = [o.cache ?? CREDENTIAL_CACHE, o.now ?? Date.now];
  const key = `${o.roleArn}|${o.region}`;
  const hit = cache.get(key); // no await before cache.set below, so two first requests share one call
  if (hit) {
    const kept = await hit.catch(() => null);
    if (kept && now() < kept.expires - REFRESH_MS) return kept.creds;
  }
  const next = assume(o);
  cache.set(key, next);
  next.catch(() => cache.get(key) === next && cache.delete(key)); // a failure is not kept; the caller below still sees it
  return (await next).creds;
}

function s3FromEnv(env: BlobEnv, io: BlobIo): BlobStore | null {
  if (!env.S3_BUCKET) return null;
  let endpoint: string | undefined;
  if (env.S3_ENDPOINT?.trim()) {
    try {
      const u = new URL(env.S3_ENDPOINT.trim());
      if (!/^https?:$/.test(u.protocol)) return null;
      endpoint = u.href.replace(/\/$/, "");
    } catch {
      return null;
    }
  }
  const region = env.S3_REGION?.trim() || "us-east-1";
  const style = env.S3_PATH_STYLE?.trim().toLowerCase();
  const pathStyle = style === "true" ? true : style === "false" ? false : !!endpoint;
  const { S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey, S3_SESSION_TOKEN: sessionToken } = env;
  const keys = accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey, ...(sessionToken && { sessionToken }) } : null;
  const roleArn = env.AWS_ROLE_ARN?.trim();
  if (!keys && !roleArn) return null;
  // A role means web identity, and the static keys are ignored. The cache answers first, so a request with no token works while the credentials are valid.
  const credentials = async () => (roleArn ? webIdentityCredentials({ roleArn, region, token: io.oidcToken ?? (() => null), fetch: io.fetch, now: io.now }) : keys!);
  return s3Store({ bucket: env.S3_BUCKET, region, endpoint, pathStyle, credentials }, io);
}

export type CloudinaryConfig = { cloudName: string; apiKey: string; apiSecret: string };

/** A failed call to Cloudinary. The message has the status only, never a body or a key. */
export class CloudinaryError extends Error {
  status: number;
  constructor(op: string, status: number) {
    super(`cloudinary ${op} failed: ${status}`);
    this.status = status;
  }
}

// Key mapping: the public_id is the whole key, extension included ("a/1/0.png"), so 0.png and 0.jpg stay two assets.
// Cloudinary reads the last extension of a delivery URL as the format, so a delivery names the key and then its extension again: "a/1/0.png.png".
const deliveryPath = (key: string) => key + (/\.[a-z0-9]+$/i.exec(key)?.[0] ?? "");

// A delivery signature covers the raw path, while the URL carries it encoded. The two agree only while every
// character survives encoding unchanged. Today's keys are `${slug}/${id}/${n}.${ext}` (lib/api.ts), which do.
// A key that needs encoding would give a signature that does not match its URL, and every read would 404 with
// no sign of why, so refuse it here instead.
const SAFE_KEY = /^[\w.\-/]+$/;

const sha1 = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text)));

// Privacy: every asset has the delivery type `authenticated`, so Cloudinary serves it only to a signed URL. We chose it over
// `access_mode=authenticated` because the type is part of each URL and each call, so put, get and delete cannot disagree silently.
// The signed URL never leaves the server.
export function cloudinaryStore(c: CloudinaryConfig, io: BlobIo = {}): BlobStore {
  const send = (url: string, init: RequestInit) => (io.fetch ?? fetch)(url, init);
  const api = `https://api.cloudinary.com/v1_1/${c.cloudName}`;
  return {
    async put(key, bytes, contentType) {
      if (!SAFE_KEY.test(key)) throw new Error("cloudinary: the key has a character that signing cannot carry");
      // Cloudinary signs the parameters sorted by name. We sort here, so adding one later cannot break the
      // signature quietly. file and api_key are never signed.
      const signed = { public_id: key, timestamp: String(Math.floor((io.now ?? Date.now)() / 1000)), type: "authenticated" };
      const pairs = Object.entries(signed).sort(([a], [b]) => (a < b ? -1 : 1));
      const form = new FormData();
      for (const [name, value] of pairs) form.set(name, value);
      form.set("api_key", c.apiKey);
      form.set("signature", hex(await sha1(pairs.map((p) => p.join("=")).join("&") + c.apiSecret)));
      form.set("file", new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType }), "image");
      const res = await send(`${api}/image/upload`, { method: "POST", body: form });
      await res.body?.cancel();
      if (!res.ok) throw new CloudinaryError("put", res.status);
    },
    async get(key, ifNoneMatch) {
      if (!SAFE_KEY.test(key)) throw new Error("cloudinary: the key has a character that signing cannot carry");
      const path = deliveryPath(key);
      // A delivery signature is the first 8 characters of the URL-safe base64 SHA-1 of path + secret.
      // v1 is not signed. It stops Cloudinary reading a folder name as a transformation.
      const signature = btoa(String.fromCharCode(...(await sha1(path + c.apiSecret)).slice(0, 6))).replace(/\+/g, "-").replace(/\//g, "_");
      const url = `https://res.cloudinary.com/${c.cloudName}/image/authenticated/s--${signature}--/v1/${path.split("/").map(uriEncode).join("/")}`;
      const res = await send(url, { headers: ifNoneMatch ? { "if-none-match": ifNoneMatch } : {} });
      if (res.ok) return { body: res.body, etag: res.headers.get("etag"), notModified: false };
      await res.body?.cancel();
      if (res.status === 404) return null;
      if (res.status === 304) return { body: null, etag: res.headers.get("etag") ?? ifNoneMatch ?? null, notModified: true };
      throw new CloudinaryError("get", res.status);
    },
    // The Admin API takes at most 100 ids per call, and answers 200 for an id that does not exist. invalidate clears the CDN copies.
    async delete(keys) {
      const headers = { authorization: `Basic ${btoa(`${c.apiKey}:${c.apiSecret}`)}` };
      for (let i = 0; i < keys.length; i += 100) {
        const query = new URLSearchParams([...keys.slice(i, i + 100).map((k) => ["public_ids[]", k]), ["invalidate", "true"]]);
        const res = await send(`${api}/resources/image/authenticated?${query}`, { method: "DELETE", headers });
        await res.body?.cancel();
        if (!res.ok) throw new CloudinaryError("delete", res.status);
      }
    },
  };
}

/** Each CLOUDINARY_* name wins over that part of CLOUDINARY_URL (cloudinary://<api_key>:<api_secret>@<cloud_name>). */
function cloudinaryFromEnv(env: BlobEnv, io: BlobIo): BlobStore | null {
  let url = { cloudName: "", apiKey: "", apiSecret: "" };
  try {
    const u = new URL(env.CLOUDINARY_URL?.trim() ?? "");
    if (u.protocol === "cloudinary:") url = { cloudName: u.hostname, apiKey: decodeURIComponent(u.username), apiSecret: decodeURIComponent(u.password) };
  } catch {
    // no URL, or a malformed one: only the three names count
  }
  const cloudName = env.CLOUDINARY_CLOUD_NAME?.trim() || url.cloudName;
  const apiKey = env.CLOUDINARY_API_KEY?.trim() || url.apiKey;
  const apiSecret = env.CLOUDINARY_API_SECRET?.trim() || url.apiSecret;
  return /^[\w-]+$/.test(cloudName) && apiKey && apiSecret ? cloudinaryStore({ cloudName, apiKey, apiSecret }, io) : null;
}

/** The store that the environment asks for, or null when it is not set up. STORAGE=r2|s3|cloudinary; with no STORAGE, r2 when the SHOTS binding exists, else s3. */
export function blobStore(env: BlobEnv, io: BlobIo = {}): BlobStore | null {
  const mode = (env.STORAGE ?? "").trim().toLowerCase();
  if (mode === "r2" || (mode === "" && env.SHOTS)) return env.SHOTS ? r2Store(env.SHOTS) : null;
  if (mode === "cloudinary") return cloudinaryFromEnv(env, io);
  return mode === "s3" || mode === "" ? s3FromEnv(env, io) : null;
}
