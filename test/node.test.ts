import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sign } from "../lib/sigv4.ts";
import { createNodeServer, nodeEnv, parseHeadersFile, type NodeEnv } from "../server/node.ts";
import { PG, png } from "./helpers.ts";

// The Node entry on a real port, with the SQLite file store and an S3 store that is a local HTTP server (a stand-in for MinIO).
// The suite runs the same on both database projects, so this file runs on one of them.
const ADMIN = "node-test-admin";
const S3_SECRET = "s3-test-secret";
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const root = new URL("..", import.meta.url).pathname;

const listen = (server: Server) => new Promise<string>((ok) => server.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const close = (server: Server) => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); });

/** An S3 server that checks the signature of every request, from the headers that came over the wire, and keeps the objects. */
function fakeS3() {
  const objects = new Map<string, Buffer>();
  const rejected: string[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const auth = /^AWS4-HMAC-SHA256 Credential=AKIDNODE\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(req.headers.authorization ?? "");
    const [path, query = ""] = (req.url ?? "").split("?");
    let valid = false;
    if (auth) {
      const names = auth[3].split(";");
      const headers = Object.fromEntries(names.map((n) => [n, String(req.headers[n])]));
      const payloadHash = String(req.headers["x-amz-content-sha256"]);
      const expected = await sign({ method: req.method!, path, query: [...new URLSearchParams(query)], headers, payloadHash }, S3_SECRET, { region: auth[2], service: "s3", date: String(req.headers["x-amz-date"]) });
      valid = expected === auth[4] && names.includes("host") && payloadHash === sha(body);
    }
    if (!valid) { rejected.push(`${req.method} ${req.url}`); return void res.writeHead(403).end("<Error><Code>SignatureDoesNotMatch</Code></Error>"); }
    if (req.method === "PUT") { objects.set(path, body); return void res.writeHead(200).end(); }
    if (req.method === "DELETE") { objects.delete(path); return void res.writeHead(204).end(); }
    const o = objects.get(path);
    if (!o) return void res.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>");
    const etag = `"${sha(o).slice(0, 8)}"`;
    if (req.headers["if-none-match"] === etag) return void res.writeHead(304, { etag }).end();
    res.writeHead(200, { etag }).end(o);
  });
  return { server, objects, rejected };
}

/** A running Node entry: its own SQLite file, `s3` as the image store. */
async function start(dir: string, s3Url: string, extra: Record<string, string> = {}) {
  const env: NodeEnv = nodeEnv({
    ADMIN_TOKEN: ADMIN, SQLITE_PATH: join(dir, "postbox.db"), STORAGE: "s3", S3_ENDPOINT: s3Url, S3_BUCKET: "bkt", S3_REGION: "eu-west-1",
    S3_ACCESS_KEY_ID: "AKIDNODE", S3_SECRET_ACCESS_KEY: S3_SECRET, ...extra,
  });
  const server = createNodeServer(env);
  return { server, url: await listen(server), file: join(dir, "postbox.db") };
}
const get = (url: string, path: string, init: RequestInit = {}) => fetch(url + path, { redirect: "manual", ...init });
const admin = (url: string, path: string, init: RequestInit = {}) => get(url, path, { ...init, headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json", ...init.headers } });

describe.skipIf(!PG)("the Node entry", () => {
  let dir: string;
  let s3: ReturnType<typeof fakeS3>;
  let s3Url: string;
  let app: Awaited<ReturnType<typeof start>>;
  let key: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "postbox-node-"));
    s3 = fakeS3();
    s3Url = await listen(s3.server);
    app = await start(dir, s3Url);
    key = ((await (await admin(app.url, "/api/projects", { method: "POST", body: JSON.stringify({ slug: "demo", name: "Demo" }) })).json()) as { public_key: string }).public_key;
  });
  afterAll(async () => {
    await Promise.all([close(app.server), close(s3.server)]);
    rmSync(dir, { recursive: true, force: true });
  });

  describe("static files", () => {
    const csp = parseHeadersFile(readFileSync(join(root, "public/_headers"), "utf8"))[0].headers.find(([k]) => k === "Content-Security-Policy")![1];

    it("serves the dashboard with the headers of public/_headers, the CSP included", async () => {
      for (const path of ["/", "/index.html"]) {
        const res = await get(app.url, path);
        expect([res.status, res.headers.get("content-type"), res.headers.get("cache-control")], path).toEqual([200, "text/html; charset=utf-8", "no-store"]);
        expect(res.headers.get("content-security-policy")).toBe(csp);
        expect([res.headers.get("x-frame-options"), res.headers.get("referrer-policy"), res.headers.get("x-content-type-options")]).toEqual(["DENY", "no-referrer", "nosniff"]);
        expect(await res.text()).toBe(readFileSync(join(root, "public/index.html"), "utf8"));
      }
    });

    it("scripts and styles revalidate; the widget files are readable from other sites", async () => {
      const app_js = await get(app.url, "/app.js");
      expect([app_js.headers.get("content-type"), app_js.headers.get("cache-control"), app_js.headers.get("access-control-allow-origin")]).toEqual(["text/javascript; charset=utf-8", "no-cache", null]);
      expect((await get(app.url, "/app.css")).headers.get("cache-control")).toBe("no-cache");
      for (const path of ["/widget.js", "/widget/app.js"]) {
        const w = await get(app.url, path);
        expect([w.status, w.headers.get("access-control-allow-origin"), w.headers.get("cross-origin-resource-policy"), w.headers.get("cache-control")], path).toEqual([200, "*", "cross-origin", "no-cache"]);
      }
    });

    it("answers If-None-Match with 304, and HEAD with the headers only", async () => {
      const first = await get(app.url, "/widget.js");
      const etag = first.headers.get("etag")!;
      expect(etag).toBeTruthy();
      const again = await get(app.url, "/widget.js", { headers: { "if-none-match": etag } });
      expect([again.status, (await again.text()).length]).toEqual([304, 0]);
      const head = await get(app.url, "/widget.js", { method: "HEAD" });
      expect([head.status, head.headers.get("etag"), (await head.text()).length]).toEqual([200, etag, 0]);
    });

    it("serves images and fonts with their type", async () => {
      expect((await get(app.url, "/favicon.ico")).headers.get("content-type")).toBe("image/x-icon");
      expect((await get(app.url, "/apple-touch-icon.png")).headers.get("content-type")).toBe("image/png");
    });

    it("404 for a missing file, for _headers, and for a path that leaves public/", async () => {
      const raw = (path: string) => new Promise<number>((ok, fail) => httpRequest(app.url + path, (res) => { res.resume(); ok(res.statusCode!); }).on("error", fail).end());
      for (const path of ["/nope.html", "/_headers", "/widget", "/%2e%2e/package.json", "/..%2f..%2fpackage.json", "/%2e%2e%2fpackage.json", "/widget/..%2f..%2fpackage.json", "/%00"]) expect(await raw(path), path).toBe(404);
      expect(await raw("/%zz")).toBe(400);
      expect((await get(app.url, "/package.json")).status).toBe(404);
    });

    it("only GET and HEAD", async () => {
      const res = await get(app.url, "/", { method: "POST", body: "x" });
      expect([res.status, res.headers.get("allow")]).toEqual([405, "GET, HEAD"]);
    });
  });

  describe("the API", () => {
    it("GET /api/limits works, with the headers of the API and not those of the dashboard", async () => {
      const res = await get(app.url, "/api/limits");
      expect([res.status, res.headers.get("content-security-policy"), res.headers.get("access-control-allow-origin")]).toEqual([200, "default-src 'none'; frame-ancestors 'none'", "*"]);
      expect(await res.json()).toMatchObject({ max_attachments: 4 });
    });

    it("the SQLite file has the schema, and a second start on the same file keeps its data", async () => {
      const db = new DatabaseSync(app.file);
      const applied = (db.prepare("select name from schema_migrations order by name").all() as { name: string }[]).map((r) => r.name);
      db.close();
      expect(applied.length).toBeGreaterThanOrEqual(5);
      expect(applied[0]).toBe("0001_init.sql");
      const second = await start(dir, s3Url);
      expect(((await (await admin(second.url, "/api/projects")).json()) as { slug: string }[]).map((p) => p.slug)).toEqual(["demo"]);
      await close(second.server);
    });

    it("401 without the token", async () => {
      expect((await get(app.url, "/api/projects")).status).toBe(401);
    });

    const form = async (files: Uint8Array[]) => {
      const f = new FormData();
      f.set("meta", JSON.stringify({ text: "from node", kind: "bug" }));
      for (const bytes of files) f.append("photo", new File([bytes as BlobPart], "x.png", { type: "image/png" }));
      const req = new Request("http://x/", { method: "POST", body: f });
      return { body: Buffer.from(await req.arrayBuffer()), type: req.headers.get("content-type")! };
    };
    const submit = async (url: string, files: Uint8Array[], headers: Record<string, string> = {}) => {
      const { body, type } = await form(files);
      return get(url, "/api/submit", { method: "POST", body, headers: { "x-project-key": key, "content-type": type, ...headers } });
    };

    it("a letter with an image: stored in S3 with a valid signature, read back through the API, deleted with the letter", async () => {
      const shot = png(200);
      const res = await submit(app.url, [shot]);
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: number };
      expect(s3.rejected).toEqual([]);
      expect(s3.objects.get(`/bkt/demo/${id}/0.png`)).toEqual(Buffer.from(shot));
      const back = await admin(app.url, `/api/feedback/${id}/attachments/0`);
      expect([back.status, back.headers.get("content-type")]).toEqual([200, "image/png"]);
      expect(Buffer.from(await back.arrayBuffer())).toEqual(Buffer.from(shot));
      const etag = back.headers.get("etag")!;
      expect((await admin(app.url, `/api/feedback/${id}/attachments/0`, { headers: { "if-none-match": etag } })).status).toBe(304);
      expect((await admin(app.url, "/api/feedback/delete", { method: "POST", body: JSON.stringify({ ids: [id] }) })).status).toBe(200);
      expect(s3.objects.has(`/bkt/demo/${id}/0.png`)).toBe(false);
      expect(s3.rejected).toEqual([]);
    });

    const ipHashes = () => {
      const db = new DatabaseSync(app.file);
      const rows = (db.prepare("select ip_hash from submit_log order by id").all() as { ip_hash: string }[]).map((r) => r.ip_hash);
      db.close();
      return rows;
    };

    it("the caller is the socket address; a header that the client sends does not count", async () => {
      const before = ipHashes().length;
      await submit(app.url, [], { "x-forwarded-for": "9.9.9.9", "x-real-ip": "8.8.8.8", "cf-connecting-ip": "7.7.7.7" });
      expect(ipHashes().slice(before)).toEqual([sha("127.0.0.1")]);
    });

    it("behind a proxy, CLIENT_IP_HEADER=x-forwarded-for gives the right-most address", async () => {
      const proxied = await start(dir, s3Url, { CLIENT_IP_HEADER: "x-forwarded-for" });
      const before = ipHashes().length;
      await submit(proxied.url, [], { "x-forwarded-for": "9.9.9.9, 203.0.113.5" });
      expect(ipHashes().slice(before)).toEqual([sha("203.0.113.5")]);
      await close(proxied.server);
    });

    it("a body over the limit is refused: by Content-Length at once, and by a count while it streams", async () => {
      const small = await start(dir, s3Url, { MAX_TOTAL_BYTES: "1000", MAX_THUMB_BYTES: "1000" }); // the cap is these two plus 1 MiB
      const status = (head: string) => new Promise<string>((ok) => {
        const s = connect(Number(new URL(small.url).port), "127.0.0.1", () => s.write(head));
        s.once("data", (d) => { ok(d.toString().split("\r\n")[0]); s.destroy(); });
      });
      expect(await status("POST /api/submit HTTP/1.1\r\nhost: x\r\ncontent-length: 99999999999\r\n\r\n")).toBe("HTTP/1.1 413 Payload Too Large");
      // no Content-Length: chunks until the count passes the cap; the unauthenticated JSON route gives up on the stream
      const json = Buffer.from(`{"code":"${"a".repeat(2 * 1024 * 1024)}"}`); // valid JSON: without the cap the answer would be "invalid code"
      const res = await get(small.url, "/api/pair/claim", { method: "POST", headers: { "content-type": "application/json" }, body: new ReadableStream({ start(c) { c.enqueue(json.subarray(0, 1_500_000)); c.enqueue(json.subarray(1_500_000)); c.close(); } }), duplex: "half" } as RequestInit);
      expect([res.status, await res.json()]).toEqual([400, { error: "invalid json" }]);
      expect((await get(small.url, "/api/limits")).status).toBe(200); // the server is still up
      await close(small.server);
    });
  });

  it("a host with no storage settings answers 500 misconfigured for a letter with an image, and the page still loads", async () => {
    const bare = await start(dir, s3Url, { STORAGE: "", S3_BUCKET: "" });
    const f = new FormData();
    f.set("meta", JSON.stringify({ text: "x" }));
    f.append("photo", new File([png() as BlobPart], "x.png", { type: "image/png" }));
    const req = new Request("http://x/", { method: "POST", body: f });
    const res = await get(bare.url, "/api/submit", { method: "POST", body: Buffer.from(await req.arrayBuffer()), headers: { "x-project-key": key, "content-type": req.headers.get("content-type")! } });
    expect([res.status, await res.json()]).toEqual([500, { error: "misconfigured" }]);
    expect((await get(bare.url, "/")).status).toBe(200);
    await close(bare.server);
  });
});

describe.skipIf(!PG)("node server/node.ts, as the process that Docker runs", () => {
  it("starts with Node's type stripping, serves a file and the API, and stops on SIGTERM", async () => {
    const dir = mkdtempSync(join(tmpdir(), "postbox-proc-"));
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/node.ts"], {
      cwd: root, env: { PATH: process.env.PATH, PORT: "0", HOST: "127.0.0.1", ADMIN_TOKEN: ADMIN, SQLITE_PATH: join(dir, "p.db") },
    });
    try {
      const out: string[] = [];
      const err: string[] = [];
      child.stderr.on("data", (d) => err.push(String(d)));
      const url = await new Promise<string>((ok, fail) => {
        child.stdout.on("data", (d) => { out.push(String(d)); const m = /listens on (http:\/\/\S+)/.exec(out.join("")); if (m) ok(m[1]); });
        child.on("exit", (code) => fail(new Error(`exited with ${code}: ${err.join("")}`)));
      });
      expect((await fetch(url + "/widget.js")).status).toBe(200);
      expect(await (await fetch(url + "/api/limits")).json()).toMatchObject({ max_attachments: 4 });
      expect((await fetch(url + "/api/projects", { headers: { authorization: `Bearer ${ADMIN}` } })).status).toBe(200); // the database works
      const exit = new Promise<number | null>((ok) => child.on("exit", (code) => ok(code)));
      child.kill("SIGTERM");
      expect(await exit).toBe(0);
    } finally {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});

describe("parseHeadersFile", () => {
  it("reads paths, headers with a colon in the value, and skips comments and blank lines", () => {
    expect(parseHeadersFile("# c\n/a/*\n  X-One: 1\n  Content-Security-Policy: img-src 'self' blob:; x\n\n/b\n  # inner comment\n  X-Two:  two \n")).toEqual([
      { path: "/a/*", headers: [["X-One", "1"], ["Content-Security-Policy", "img-src 'self' blob:; x"]] },
      { path: "/b", headers: [["X-Two", "two"]] },
    ]);
  });
});

// Vercel does not read public/_headers. This keeps vercel.json in step with it.
describe("vercel.json", () => {
  const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
  const source = (path: string) => (path === "/*" ? "/((?!api/).*)" : path.endsWith("/*") ? `${path.slice(0, -1)}(.*)` : path.startsWith("/*.") ? `/(.*)\\.${path.slice(3)}` : path);

  it("has the headers of public/_headers, and the dashboard CSP stays off the API answers", () => {
    const rules = parseHeadersFile(readFileSync(join(root, "public/_headers"), "utf8"));
    expect(vercel.headers).toEqual(rules.map((r) => ({ source: source(r.path), headers: r.headers.map(([key, value]) => ({ key, value })) })));
    expect(vercel.headers[0].source).toBe("/((?!api/).*)");
  });

  it("serves public/ as it is and sends /api/* to the function in api/", () => {
    expect([vercel.framework, vercel.outputDirectory, vercel.buildCommand]).toEqual([null, "public", undefined]);
    expect(vercel.rewrites).toEqual([{ source: "/api/:path*", destination: "/api" }]);
  });
});
