import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../lib/migrate.ts";
import { PG, setup } from "./helpers.ts";

// diagnostics.console and diagnostics.network of a mailbox (docs/settings.md): how many entries a letter keeps, and which kinds.
let t: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { t = await setup(); });

const diagnostics = async (d: object) => expect((await t.admin("/api/projects/demo/settings", { method: "PUT", body: JSON.stringify({ diagnostics: d }) })).status).toBe(200);
const entries = (kind: string, n: number, extra: object = {}) => Array.from({ length: n }, (_, i) => ({ kind, message: `${kind} ${i}`, seconds_before: n - i, ...extra }));
const send = async (logs: unknown) => {
  const r = await t.submitForm({ text: "with logs", platform: "web", logs });
  expect(r.status).toBe(201);
  return (await (await t.admin(`/api/feedback/${((await r.json()) as { id: number }).id}`)).json()) as { id: number; logs: any[] | null };
};
const messages = (l: { logs: any[] | null }, kind?: string) => (l.logs ?? []).filter((e) => !kind || e.kind === kind).map((e) => e.message);

describe("the server keeps what the mailbox allows", () => {
  it("keeps 20 console and 20 network entries by default, the newest of each, in order", async () => {
    const mixed = [...entries("console", 30), ...entries("request", 30, { method: "GET", url: "https://api.example.com/x", status: 500 })].sort((a, b) => b.seconds_before - a.seconds_before);
    const one = await send(mixed);
    expect(one.logs).toHaveLength(40);
    expect(messages(one, "console")).toEqual(Array.from({ length: 20 }, (_, i) => `console ${i + 10}`));
    expect(messages(one, "request")).toEqual(Array.from({ length: 20 }, (_, i) => `request ${i + 10}`));
    expect(one.logs!.map((e) => e.seconds_before)).toEqual([...one.logs!.map((e) => e.seconds_before)].sort((a, b) => b - a)); // the order the widget sent
  });

  it("keeps the `max` of the mailbox per group: errors, rejections and console are one group; requests and resources the other", async () => {
    await diagnostics({ console: { max: 3 }, network: { max: 2 } });
    const kinds = ["error", "rejection", "console", "resource", "request"];
    const one = await send(Array.from({ length: 50 }, (_, i) => ({ kind: kinds[i % 5], message: `m${i}`, seconds_before: 100 - i })));
    expect(messages(one)).toEqual(["m45", "m46", "m47", "m48", "m49"]); // console group: m45 error, m46 rejection, m47 console; network group: m48 resource, m49 request
  });

  it("drops a group that is off, also when the client sends it anyway", async () => {
    await diagnostics({ console: { enabled: false }, network: { max: 5 } });
    const one = await send([...entries("error", 3), ...entries("console", 3), ...entries("rejection", 3), ...entries("request", 8, { status: 502 }), ...entries("resource", 2)]);
    expect(one.logs!.every((e) => e.kind === "request" || e.kind === "resource")).toBe(true);
    expect(one.logs).toHaveLength(5);
    await diagnostics({ console: { max: 4 }, network: { enabled: false } });
    const two = await send([...entries("request", 3), ...entries("resource", 3), ...entries("error", 6)]);
    expect(messages(two)).toEqual(["error 2", "error 3", "error 4", "error 5"]);
  });

  it("stores no logs when both groups are off or have no room, and the letter still arrives", async () => {
    await diagnostics({ console: { enabled: false }, network: { enabled: false } });
    expect((await send([...entries("error", 3), ...entries("request", 3)])).logs).toBeNull();
    await diagnostics({ console: { max: 0 }, network: { max: 0 } });
    expect((await send([...entries("error", 3), ...entries("request", 3)])).logs).toBeNull();
  });

  it("applies the settings of each mailbox", async () => {
    const created = await t.admin("/api/projects", { method: "POST", body: JSON.stringify({ slug: "other", name: "Other" }) });
    const key = ((await created.json()) as { public_key: string }).public_key;
    await diagnostics({ console: { max: 1 } });
    await t.admin("/api/projects/other/settings", { method: "PUT", body: JSON.stringify({ diagnostics: { console: { max: 40 } } }) });
    const logs = entries("console", 45);
    const demo = await send(logs);
    const r = await t.submitForm({ text: "other", platform: "web", logs }, [], { "x-project-key": key });
    const other = (await (await t.admin(`/api/feedback/${((await r.json()) as { id: number }).id}`)).json()) as any;
    expect([demo.logs, other.logs.length]).toEqual([[expect.objectContaining({ message: "console 44" })], 40]);
  });

  it("the admin add, which has no mailbox settings yet, keeps up to 20 of each group", async () => {
    const body = JSON.stringify({ project: "demo", text: "from the admin", platform: "web", logs: [...entries("error", 30), ...entries("request", 30)] });
    const r = await t.admin("/api/feedback", { method: "POST", body, headers: { "content-length": String(Buffer.byteLength(body)) } });
    expect(r.status).toBe(201);
    const one = (await (await t.admin(`/api/feedback/${((await r.json()) as { id: number }).id}`)).json()) as any;
    expect(one.logs).toHaveLength(40);
  });
});

describe("the duration and the request id of a request", () => {
  it("are stored and shown with the entry, cut and checked", async () => {
    const one = await send([
      { kind: "request", message: "Bad Gateway", method: "post", url: "https://api.example.com/cart", status: 502, seconds_before: 4, duration_ms: 1234, request_id: "8a1b2c3d4e5f6789-SIN" },
      { kind: "request", message: "", method: "GET", url: "https://api.example.com/x", status: 0, seconds_before: 3, duration_ms: 1e12, request_id: "bad id;<b>" },
      { kind: "request", message: "", status: 0, seconds_before: 2, duration_ms: -4, request_id: "x".repeat(150) },
    ]);
    expect(one.logs).toEqual([
      { kind: "request", message: "Bad Gateway", method: "POST", url: "https://api.example.com/cart", status: 502, seconds_before: 4, duration_ms: 1234, request_id: "8a1b2c3d4e5f6789-SIN" },
      { kind: "request", message: "", method: "GET", url: "https://api.example.com/x", status: 0, seconds_before: 3, duration_ms: 3_600_000 },
      { kind: "request", message: "", status: 0, seconds_before: 2, request_id: "x".repeat(100) },
    ]);
  });
});

describe("the database holds 50 console and 50 network entries at their longest", () => {
  it("stores 100 entries of 3-byte characters with every field at its cap, and reads them back", async () => {
    await diagnostics({ console: { max: 50 }, network: { max: 50 } });
    const long = (n: number) => "€".repeat(n);
    const logs = [
      ...Array.from({ length: 50 }, () => ({ kind: "rejection", message: long(300), source: long(300), url: long(500), method: "post", status: 500, seconds_before: 86_400 })),
      ...Array.from({ length: 50 }, () => ({ kind: "request", message: long(300), source: long(300), url: long(500), method: "delete", status: 599, seconds_before: 86_400, duration_ms: 3_600_000, request_id: "a".repeat(100) })),
    ];
    const one = await send(logs);
    expect(one.logs).toHaveLength(100);
    expect(one.logs![99]).toMatchObject({ duration_ms: 3_600_000, request_id: "a".repeat(100), url: long(500) });
    const size = await t.jsonBytes("logs", one.id);
    expect(size).toBeGreaterThan(340_000); // 354,600 bytes as compact text; Postgres adds a space after each colon and comma
    expect(size).toBeLessThanOrEqual(400_000);
  });

  it("refuses more than 100 entries or more than 400,000 bytes at the database, as a backstop", async () => {
    const entry = { kind: "error", message: "m", seconds_before: 1 };
    const cast = PG ? "::jsonb" : "";
    const write = (v: unknown) => t.db.query(`update feedback set logs = '${JSON.stringify(v)}'${cast} where id = 1`);
    await t.insertFeedback({ text: "one" });
    await write(Array(100).fill(entry));
    await expect(write(Array(101).fill(entry))).rejects.toThrow();
    await expect(write([{ message: "x".repeat(400_001) }])).rejects.toThrow();
    await expect(write({ a: 1 })).rejects.toThrow();
  });
});

// Migration 0020 (Postgres) and 0008 (D1) raise the limit of the `logs` column from 20 entries and 80,000 bytes.
const MIGRATIONS = new URL("../db/migrations", import.meta.url).pathname;
const D1 = new URL("../db/d1", import.meta.url).pathname;
const temp = mkdtempSync(join(tmpdir(), "postbox-logs-migration-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const entry = { kind: "error", message: "boom", seconds_before: 3 };

describe.skipIf(!PG)("Postgres 0020_logs_diagnostics", () => {
  it("keeps the logs of the letters that exist, and takes up to 100 entries after", async () => {
    const dir = join(temp, "pg");
    for (const f of readdirSync(MIGRATIONS).filter((x) => x < "0020")) cpSync(join(MIGRATIONS, f), join(dir, f));
    const db = new PGlite();
    const migrate = { query: async (text: string, params?: unknown[]) => (params ? db.query(text, params) : { rows: (await db.exec(text)).flatMap((r) => r.rows) }) };
    await applyMigrations(migrate, dir);
    await db.query("insert into projects (slug, name, public_key) values ('a', 'A', $1)", ["pbk_" + "1".repeat(24)]);
    await db.query("insert into feedback (project_id, kind, text, logs) values (1, 'bug', 'old', $1::jsonb)", [JSON.stringify(Array(20).fill(entry))]);
    await expect(db.query("update feedback set logs = $1::jsonb", [JSON.stringify(Array(21).fill(entry))])).rejects.toThrow(); // the old limit
    expect(await applyMigrations(migrate, MIGRATIONS)).toEqual(["0020_logs_diagnostics.sql"]);
    expect(((await db.query<any>("select logs from feedback")).rows[0].logs)).toHaveLength(20);
    await db.query("update feedback set logs = $1::jsonb", [JSON.stringify(Array(100).fill(entry))]);
    await expect(db.query("update feedback set logs = $1::jsonb", [JSON.stringify(Array(101).fill(entry))])).rejects.toThrow();
  });
});

describe.skipIf(PG)("D1 0008_logs_diagnostics", () => {
  it("keeps the logs and every other column of the letters that exist, and takes up to 100 entries after", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("pragma foreign_keys = on");
    for (const f of readdirSync(D1).filter((x) => x < "0008").sort()) db.exec(readFileSync(join(D1, f), "utf8"));
    db.prepare("insert into projects (slug, name, public_key) values ('a', 'A', ?)").run("pbk_" + "1".repeat(24));
    const insert = db.prepare("insert into feedback (project_id, kind, text, text_lc, logs, trail, labels, status, priority) values (1, 'bug', ?, ?, ?, ?, '[\"x\"]', 'ready', 2)");
    insert.run("old", "old", JSON.stringify(Array(20).fill(entry)), JSON.stringify([{ kind: "load" }]));
    insert.run("no logs", "no logs", null, null);
    db.prepare("insert into attachments (feedback_id, position, kind, r2_key, bytes, content_type) values (1, 0, 'screenshot', 'a/1/0.png', 5, 'image/png')").run();
    const before = db.prepare("select * from feedback order by id").all() as any[];
    expect(() => db.prepare("update feedback set logs = ?").run(JSON.stringify(Array(21).fill(entry)))).toThrow(); // the old limit
    db.exec(readFileSync(join(D1, "0008_logs_diagnostics.sql"), "utf8"));
    const after = db.prepare("select * from feedback order by id").all() as any[];
    expect(after.map(({ logs, ...rest }) => rest)).toEqual(before.map(({ logs, ...rest }) => rest)); // the other columns are the same
    expect(after.map((r) => r.logs)).toEqual(before.map((r) => r.logs)); // the logs are the same
    expect((db.prepare("select count(*) as n from attachments").get() as any).n).toBe(1); // the rebuild did not cascade
    db.prepare("update feedback set logs = ? where id = 1").run(JSON.stringify(Array(100).fill(entry)));
    expect(() => db.prepare("update feedback set logs = ? where id = 1").run(JSON.stringify(Array(101).fill(entry)))).toThrow();
    expect(() => db.prepare("update feedback set logs = ? where id = 1").run(JSON.stringify([{ message: "x".repeat(400_001) }]))).toThrow();
    expect(() => db.prepare("update feedback set status = 'bogus' where id = 1").run()).toThrow(); // the other checks stay
  });
});
