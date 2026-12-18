// The Node entry: serves public/ and the API with node:http, for Docker or a VPS. Run it with `node server/node.ts` (Node 22.18 or newer).
// Settings: DATABASE_URL (Neon) or SQLITE_PATH (a file), the S3_* storage settings, PORT, HOST and PUBLIC_URL. See docs/self-hosting.md.
import { createReadStream, mkdirSync, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { route, type Env } from "../lib/api.ts";
import { openD1 } from "../lib/d1-sqlite.ts";
import { readLimits } from "../lib/limits.ts";

export type NodeEnv = Env & { PUBLIC_URL?: string; SQLITE_PATH?: string };
export type HeaderRule = { path: string; headers: [string, string][] };

const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url));
const BODY_SLACK = 1024 * 1024; // on top of the images, for the fields and for the admin routes
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2",
};

/** The Cloudflare Pages `_headers` format: a line with a path, then indented `Name: value` lines. `#` starts a comment. */
export function parseHeadersFile(text: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const i = line.indexOf(":");
    if (!/^\s/.test(line)) rules.push({ path: line.trim(), headers: [] });
    else if (i > 0) rules.at(-1)?.headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
  }
  return rules;
}

// ponytail: only `*` (any text) is a pattern, as in the file of this repo. Add `:placeholder` if public/_headers ever needs it.
const matches = (path: string, pathname: string) => new RegExp(`^${path.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(pathname);

const plain = (res: ServerResponse, status: number, text: string, headers: Record<string, string> = {}) =>
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", ...headers }).end(text);

/** Stops the body when it grows past `max`: the platform caps bodies on Cloudflare and Vercel, and nothing else would here. */
const capped = (max: number) => {
  let seen = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      seen += chunk.length;
      if (seen > max) ctl.error(new Error("body too large"));
      else ctl.enqueue(chunk);
    },
  });
};

async function send(res: ServerResponse, r: Response, head: boolean) {
  res.writeHead(r.status, Object.fromEntries(r.headers));
  if (head || !r.body) return void res.end();
  await pipeline(Readable.fromWeb(r.body as never), res).catch(() => {}); // the client may close the connection
}

async function api(req: IncomingMessage, res: ServerResponse, env: NodeEnv) {
  const base = env.PUBLIC_URL?.trim().replace(/\/$/, "") || `http://${req.headers.host ?? "localhost"}`;
  const max = readLimits(env).MAX_TOTAL_BYTES + readLimits(env).MAX_THUMB_BYTES + BODY_SLACK;
  if (Number(req.headers["content-length"] ?? 0) > max) return plain(res, 413, "body too large");
  let request: Request;
  try {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) for (const x of [v ?? []].flat()) headers.append(k, x);
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const body = hasBody ? (Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>).pipeThrough(capped(max)) : undefined;
    request = new Request(base + req.url, { method: req.method, headers, body, duplex: "half" } as RequestInit);
  } catch {
    return plain(res, 400, "bad request"); // an invalid Host header or method
  }
  // The work after the response (a Telegram message, the purge of old images) runs on in this process, so there is nothing to wait for.
  await send(res, await route(request, env, { name: "node", wait: () => {}, remoteAddress: req.socket.remoteAddress ?? null }), req.method === "HEAD");
}

async function files(req: IncomingMessage, res: ServerResponse, pathname: string, root: string, rules: HeaderRule[]) {
  if (req.method !== "GET" && req.method !== "HEAD") return plain(res, 405, "method not allowed", { allow: "GET, HEAD" });
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return plain(res, 400, "bad request");
  }
  if (rel.endsWith("/")) rel += "index.html";
  const file = resolve(root, `.${rel}`);
  const inside = !rel.includes("\0") && file.startsWith(root + sep) && rel !== "/_headers"; // _headers is the config, as on Cloudflare Pages
  const info = inside ? await stat(file).catch(() => null) : null;
  if (!info?.isFile()) return plain(res, 404, "not found");
  const headers = new Headers({ "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", etag: `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"` });
  for (const rule of rules) if (matches(rule.path, pathname)) for (const [k, v] of rule.headers) headers.append(k, v); // all matching rules apply, as on Cloudflare Pages
  const notModified = req.headers["if-none-match"] === headers.get("etag");
  res.writeHead(notModified ? 304 : 200, Object.fromEntries(headers));
  if (notModified || req.method === "HEAD") return void res.end();
  await pipeline(createReadStream(file), res).catch(() => {});
}

export function createNodeServer(env: NodeEnv, publicDir = PUBLIC_DIR): Server {
  const root = resolve(publicDir);
  const rules = parseHeadersFile(readFileSync(join(root, "_headers"), "utf8"));
  return createServer((req, res) => {
    const target = req.url ?? "";
    const run = async () => {
      if (!target.startsWith("/")) return plain(res, 400, "bad request");
      const { pathname } = new URL(target, "http://localhost");
      return pathname === "/api" || pathname.startsWith("/api/") ? api(req, res, env) : files(req, res, pathname, root, rules);
    };
    run().catch((e) => {
      console.error("server error:", e instanceof Error ? e.message : "unknown"); // never the request
      if (res.headersSent) res.destroy();
      else plain(res, 500, "internal error");
    });
  });
}

/** The process environment, plus a `DB` binding when SQLITE_PATH is set: the D1 store runs on that file, and its migrations are applied now. */
export function nodeEnv(source: Record<string, string | undefined>): NodeEnv {
  const env = { ...source } as NodeEnv;
  if (source.SQLITE_PATH) {
    mkdirSync(dirname(resolve(source.SQLITE_PATH)), { recursive: true });
    env.DB = openD1(undefined, source.SQLITE_PATH).d1;
  }
  return env;
}

// Start only when run as `node server/node.ts`, not when a test imports this file.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = nodeEnv(process.env);
  const [port, host] = [Number(process.env.PORT ?? 8787), process.env.HOST ?? "0.0.0.0"];
  if (!env.DB && !env.DATABASE_URL) console.warn("Neither SQLITE_PATH nor DATABASE_URL is set: the API answers 500 misconfigured.");
  const server = createNodeServer(env);
  server.listen(port, host, () => console.log(`Postbox listens on http://${host}:${(server.address() as AddressInfo).port}`));
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => { server.close(() => process.exit(0)); server.closeAllConnections(); }); // docker stop sends SIGTERM
}
