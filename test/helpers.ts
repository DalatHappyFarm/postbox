import { PGlite } from "@electric-sql/pglite";
import { applyMigrations } from "../lib/migrate.ts";
import { handle, type Deps, type Env, type R2 } from "../lib/api.ts";
import { d1Store } from "../lib/store-d1.ts";
import { pgStore, type Sql } from "../lib/store-pg.ts";
import type { Row, Store } from "../lib/store.ts";
import { openD1 } from "../lib/d1-sqlite.ts";

export const TOKEN = "test-admin-token";

/** The database under test: `POSTBOX_DB=d1` (set by the d1 project of vitest.config.ts) or Postgres. */
export const BACKEND: "pg" | "d1" = process.env.POSTBOX_DB === "d1" ? "d1" : "pg";
export const PG = BACKEND === "pg";

/** A letter written straight into the table; ids come out 1, 2, 3 ... in call order. */
export type Seed = { project?: number; kind?: string; text?: string; note?: string | null; screen?: string | null; build?: string | null; status?: string; priority?: number | null; labels?: string[]; source?: string };
type Db = { query<T = any>(text: string): Promise<{ rows: T[] }> };
/** What differs between the two databases: raw SQL for the tests, and the few statements that are not portable. */
type Backend = {
  db: Db;
  store: Store;
  statements: () => number;
  /** Sets `column` of the rows matching `where` to `ms` milliseconds ago. */
  age(table: string, column: string, ms: number, where?: string): Promise<unknown>;
  insertFeedback(r: Seed): Promise<unknown>;
  /** Size in bytes of a JSON column as the database counts it (the check constraints count the same). */
  jsonBytes(column: string, id: number): Promise<number>;
};

async function pgBackend(): Promise<Backend> {
  const pg = new PGlite();
  // PGlite's query() takes one statement; exec() takes many (like a pg simple query without params).
  const migrateDb = { query: async (text: string, params?: unknown[]) => (params ? pg.query(text, params) : { rows: (await pg.exec(text)).flatMap((r) => r.rows) }) };
  await applyMigrations(migrateDb, new URL("../db/migrations", import.meta.url).pathname);
  let statements = 0;
  const sql: Sql = async (s, ...v) => { statements++; return (await pg.query(s.reduce((a, x, i) => a + "$" + i + x), v)).rows as Row[]; };
  const db: Db = { query: async (text) => ({ rows: (await pg.query(text)).rows as any[] }) };
  return {
    db,
    store: pgStore(sql),
    statements: () => statements,
    age: (table, column, ms, where = "true") => pg.query(`update ${table} set ${column} = now() - make_interval(secs => ${ms / 1000}) where ${where}`),
    insertFeedback: (r) => pg.query(
      "insert into feedback (project_id, kind, text, note, screen, build, status, priority, labels, source) values ($1,$2,$3,$4,$5,$6,$7,$8,$9::text[],$10)",
      [r.project ?? 1, r.kind ?? "bug", r.text ?? "letter", r.note ?? null, r.screen ?? null, r.build ?? null, r.status ?? "new", r.priority ?? null, r.labels ?? [], r.source ?? "app"],
    ),
    jsonBytes: async (column, id) => (await db.query<{ size: number }>(`select octet_length(${column}::text)::int as size from feedback where id = ${id}`)).rows[0].size,
  };
}

async function d1Backend(): Promise<Backend> {
  const { d1, sqlite, counter } = openD1();
  const db: Db = { query: async (text) => ({ rows: sqlite.prepare(text).all().map((r) => ({ ...r })) as any[] }) };
  return {
    db,
    store: d1Store(d1),
    statements: () => counter.statements,
    age: async (table, column, ms, where = "true") => { sqlite.exec(`update ${table} set ${column} = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${ms / 1000} seconds') where ${where}`); },
    // The search copies are written by the code, so a direct insert has to fill them too.
    insertFeedback: async (r) => {
      sqlite.prepare("insert into feedback (project_id, kind, text, text_lc, note, note_lc, screen, build, status, priority, labels, source) values (?,?,?,?,?,?,?,?,?,?,?,?)").run(
        r.project ?? 1, r.kind ?? "bug", r.text ?? "letter", (r.text ?? "letter").toLowerCase(), r.note ?? null, r.note?.toLowerCase() ?? null, r.screen ?? null, r.build ?? null,
        r.status ?? "new", r.priority ?? null, JSON.stringify(r.labels ?? []), r.source ?? "app");
    },
    jsonBytes: async (column, id) => (await db.query<{ size: number }>(`select length(cast(${column} as blob)) as size from feedback where id = ${id}`)).rows[0].size,
  };
}

export async function setup() {
  const { db, store: dbStore, statements, age, insertFeedback, jsonBytes } = await (PG ? pgBackend() : d1Backend());
  const store = new Map<string, Uint8Array>();
  const hooks = { failPut: (_key: string) => false, failDelete: () => false };
  const shots: R2 = {
    async put(k, v) {
      if (hooks.failPut(k)) throw new Error("r2 down");
      store.set(k, v);
    },
    async get(k, opts) {
      const v = store.get(k);
      if (!v) return null;
      const httpEtag = `"etag-${k}"`;
      if (opts?.onlyIf?.get("if-none-match") === httpEtag) return { httpEtag };
      return { body: new Response(v as BodyInit).body, httpEtag };
    },
    async delete(keys) {
      if (hooks.failDelete()) throw new Error("r2 down");
      for (const k of [keys].flat()) store.delete(k);
    },
  };
  const env: Env = { DATABASE_URL: "x", ADMIN_TOKEN: TOKEN, SHOTS: shots };
  /** Work handed to waitUntil (notifications); `settle()` waits for it. Outgoing fetches go to `sent` and answer `reply`. */
  const pending: Promise<unknown>[] = [];
  const sent: { url: string; body: any; init: RequestInit }[] = [];
  const net = { reply: (_url: string, _init: RequestInit): Response | Promise<Response> => Response.json({ ok: true }) };
  const deps: Deps = {
    wait: (p) => { pending.push(p); },
    fetch: (async (url: string, init: RequestInit) => { sent.push({ url, body: JSON.parse(String(init.body)), init }); return net.reply(url, init); }) as typeof fetch,
  };
  const settle = () => Promise.all(pending.splice(0));
  const call = (path: string, init: RequestInit = {}, e: Env = env) => handle(new Request("https://hub.test" + path, init), e, dbStore, deps);
  const admin = (path: string, init: RequestInit = {}) =>
    call(path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...init.headers } });
  const created = await admin("/api/projects", { method: "POST", body: JSON.stringify({ slug: "demo", name: "Demo" }) });
  const { public_key: key } = (await created.json()) as { public_key: string };
  // The fetch layer adds content-length for real clients; a bare Request does not, so the helpers set it.
  const post = (body: BodyInit | Uint8Array, headers: Record<string, string>, size: number) =>
    call("/api/submit", { method: "POST", headers: { "x-project-key": key, "cf-connecting-ip": "1.1.1.1", "content-length": String(size), ...headers }, body: body as BodyInit });
  const submit = (body: object, headers: Record<string, string> = {}) => {
    const raw = JSON.stringify(body);
    return post(raw, headers, Buffer.byteLength(raw));
  };
  /** Multipart submit; files are {field, bytes}. */
  const submitForm = async (meta: object, files: { field: string; bytes: Uint8Array }[] = [], headers: Record<string, string> = {}) => {
    const form = new FormData();
    form.set("meta", JSON.stringify(meta));
    for (const f of files) form.append(f.field, new File([f.bytes as BlobPart], "x.bin", { type: "image/png" })); // client type is ignored by the server
    const req = new Request("https://hub.test/x", { method: "POST", body: form });
    const raw = new Uint8Array(await req.arrayBuffer());
    return post(raw, { "content-type": req.headers.get("content-type")!, ...headers }, raw.length);
  };
  /** Insert `n` submit_log rows for mailbox 1, as if letters had come in this hour. */
  const logSubmits = (n: number, ipHash: string | null = null) => db.query(`insert into submit_log (project_id, reporter_hash, ip_hash) values ${Array.from({ length: n }, (_, i) => `(1, 'h${i}', ${ipHash ? `'${ipHash}'` : "null"})`).join(", ")}`);
  /** How many database statements `fn` ran. */
  const countStatements = async (fn: () => Promise<unknown>) => { const before = statements(); await fn(); return statements() - before; };
  return { kind: BACKEND, db, dbStore, store, env, call, admin, key, submit, submitForm, post, hooks, sent, net, settle, age, insertFeedback, jsonBytes, logSubmits, countStatements };
}

/** Tiny valid JPEG: SOI, JFIF, optional extra segments, SOF0, SOS + entropy data (with a stuffed FF00), EOI. */
export function jpeg(extra: Uint8Array[] = [], tail: number[] = []): Uint8Array {
  const seg = (m: number, body: number[]) => [0xff, m, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
  const parts = [
    [0xff, 0xd8],
    seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...extra.map((e) => [...e]),
    seg(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
    seg(0xda, [1, 1, 0, 0, 0x3f, 0]),
    [0x12, 0xff, 0x00, 0x34],
    [0xff, 0xd9],
    tail,
  ];
  return Uint8Array.from(parts.flat());
}
export const exifSegment = (): Uint8Array => Uint8Array.from([0xff, 0xe1, 0, 14, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x47, 0x50, 0x53, 1, 2, 3]); // "Exif" + fake GPS bytes
/** The signature and an IHDR chunk header with the size (`w` x `h`), then `n` filler bytes; no real image data. */
export const png = (n = 16, w = 1, h = 1): Uint8Array => {
  const u32 = (x: number) => [x >>> 24, (x >>> 16) & 255, (x >>> 8) & 255, x & 255];
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...u32(w), ...u32(h), ...new Array(n).fill(7)]);
};
export const PNG = Buffer.from(png(1)).toString("base64");
export const JPEG = Buffer.from(jpeg()).toString("base64");
