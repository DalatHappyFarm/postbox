// AWS Signature Version 4 on Web Crypto, for S3-compatible services. test/sigv4.test.ts checks it against the AWS test vectors.
import { hex } from "./secure.ts";

export type Creds = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };
/** `date` is the x-amz-date form: yyyymmddThhmmssZ. */
export type Scope = { region: string; service: string; date: string };
export type Signable = { method: string; path: string; query?: [string, string][]; headers: Record<string, string>; payloadHash: string };

const ALGORITHM = "AWS4-HMAC-SHA256";
const text = new TextEncoder();

export const amzDate = (d = new Date()) => d.toISOString().replace(/[-:]|\.\d{3}/g, "");
/** RFC 3986 encoding of one path segment or query part. S3 encodes a path once. */
export const uriEncode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export const sha256Hex = async (data: string | Uint8Array) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", (typeof data === "string" ? text.encode(data) : data) as BufferSource)));

async function hmac(key: Uint8Array, data: string) {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, text.encode(data)));
}

/** Parts sorted by encoded name, then by encoded value. */
export const canonicalQuery = (q: [string, string][]) =>
  q.map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");

const names = (headers: Record<string, string>) => Object.keys(headers).map((k) => k.toLowerCase()).sort();

/** The hex signature of a request. `path` is the canonical path, already encoded. `headers` are the signed headers. */
export async function sign(r: Signable, secret: string, s: Scope): Promise<string> {
  const h = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")]));
  const signed = names(r.headers);
  const canonical = [r.method, r.path, canonicalQuery(r.query ?? []), signed.map((n) => `${n}:${h[n]}\n`).join(""), signed.join(";"), r.payloadHash].join("\n");
  const day = s.date.slice(0, 8);
  const toSign = [ALGORITHM, s.date, `${day}/${s.region}/${s.service}/aws4_request`, await sha256Hex(canonical)].join("\n");
  let key = text.encode(`AWS4${secret}`);
  for (const part of [day, s.region, s.service, "aws4_request"]) key = await hmac(key, part);
  return hex(await hmac(key, toSign));
}

type Call = { method: string; url: URL; creds: Creds; region: string; now?: Date };

/** Headers to send with an S3 request: the given ones, the x-amz ones and `authorization`. The body is hashed, so the signature covers it. */
export async function signHeaders(c: Call & { headers?: Record<string, string>; body?: Uint8Array }): Promise<Record<string, string>> {
  const date = amzDate(c.now);
  const payloadHash = await sha256Hex(c.body ?? new Uint8Array());
  const send: Record<string, string> = { ...c.headers, "x-amz-content-sha256": payloadHash, "x-amz-date": date, ...(c.creds.sessionToken ? { "x-amz-security-token": c.creds.sessionToken } : {}) };
  const signed = { ...send, host: c.url.host }; // fetch sets host itself, so it is signed but not sent
  const signature = await sign({ method: c.method, path: c.url.pathname, query: [...c.url.searchParams], headers: signed, payloadHash }, c.creds.secretAccessKey, { region: c.region, service: "s3", date });
  const credential = `${c.creds.accessKeyId}/${date.slice(0, 8)}/${c.region}/s3/aws4_request`;
  return { ...send, authorization: `${ALGORITHM} Credential=${credential}, SignedHeaders=${names(signed).join(";")}, Signature=${signature}` };
}

/** A URL that carries its own signature. The caller must send exactly the signed `headers` (for example content-type and content-length). */
export async function presignUrl(c: Call & { headers?: Record<string, string>; expires: number }): Promise<string> {
  if (!Number.isInteger(c.expires) || c.expires < 1 || c.expires > 604_800) throw new Error("expiry must be 1 to 604800 seconds");
  const date = amzDate(c.now);
  const signed = { ...c.headers, host: c.url.host };
  const query: [string, string][] = [
    ...c.url.searchParams,
    ["X-Amz-Algorithm", ALGORITHM],
    ["X-Amz-Credential", `${c.creds.accessKeyId}/${date.slice(0, 8)}/${c.region}/s3/aws4_request`],
    ["X-Amz-Date", date],
    ["X-Amz-Expires", String(c.expires)],
    ["X-Amz-SignedHeaders", names(signed).join(";")],
    ...(c.creds.sessionToken ? [["X-Amz-Security-Token", c.creds.sessionToken] as [string, string]] : []),
  ];
  const signature = await sign({ method: c.method, path: c.url.pathname, query, headers: signed, payloadHash: "UNSIGNED-PAYLOAD" }, c.creds.secretAccessKey, { region: c.region, service: "s3", date });
  return `${c.url.origin}${c.url.pathname}?${canonicalQuery(query)}&X-Amz-Signature=${signature}`;
}
