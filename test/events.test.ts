import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../lib/migrate.ts";
import { DbInvalid } from "../lib/store.ts";
import { openD1 } from "../lib/d1-sqlite.ts";
import { PG, setup } from "./helpers.ts";

// The thread of a letter: `events` of GET /api/feedback/:id, one per write that changed the status, the note or the agent's note.
const AGENT = "test-agent-token";
const DAY = 86_400_000;
let t: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  t = await setup();
  for (const text of ["one", "two", "three"]) await t.submit({ text }); // 1, 2, 3, all new
});

const body = (v: object) => JSON.stringify(v);
const patch = (id: number, b: object) => t.admin(`/api/feedback/${id}`, { method: "PATCH", body: body(b) });
const bulk = (ids: number[], p: object) => t.admin("/api/feedback/bulk", { method: "POST", body: body({ ids, patch: p }) });
const agent = (path: string, init: RequestInit = {}) =>
  t.call(path, { ...init, headers: { authorization: `Bearer ${AGENT}`, "content-type": "application/json" } }, { ...t.env, AGENT_TOKEN: AGENT });
const letter = async (id: number) => (await (await t.admin(`/api/feedback/${id}`)).json()) as any;
/** The events of a letter without their id and time. */
const events = async (id: number) => (await letter(id)).events.map(({ id: _i, at: _a, ...e }: any) => e);
const ev = (actor: "owner" | "agent", e: { status?: string; note?: string; agent_note?: string; facts?: boolean }) =>
  ({ actor, status: null, note: null, agent_note: null, facts: null, ...e });
const count = async () => Number(((await t.db.query("select count(*) as n from feedback_events")).rows[0] as any).n);

describe("events of a letter", () => {
  it("a new letter has none; the detail carries the list, the list does not", async () => {
    expect((await letter(1)).events).toEqual([]);
    const { items } = (await (await t.admin("/api/feedback")).json()) as any;
    expect(items.every((i: any) => !("events" in i))).toBe(true);
  });

  it("an owner's Ready decision gives one owner event with the status, the note and the facts", async () => {
    await patch(1, { status: "ready", note: "Show the address", facts_confirmed: true });
    const [e] = (await letter(1)).events;
    expect(e).toEqual({ id: expect.any(Number), at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), actor: "owner", status: "ready", note: "Show the address", agent_note: null, facts: true });
    expect(Math.abs(Date.parse(e.at) - Date.now())).toBeLessThan(10_000);
    expect(await events(1)).toHaveLength(1);
    expect(await events(2)).toEqual([]);
  });

  it("the facts are reported when an owner's write leaves the letter Ready and sets the flag or moves it, and not otherwise", async () => {
    await patch(1, { status: "ready", note: "Show the address" }); // no flag: false
    await patch(1, { status: "ready", note: "Show the address", facts_confirmed: true });
    await patch(1, { status: "ready", note: "Show the address", facts_confirmed: true }); // nothing moved
    await patch(1, { note: "Show the phone" }); // a new decision text clears the flag
    await patch(1, { status: "done" }); // the flag was false already
    expect(await events(1)).toEqual([
      ev("owner", { status: "ready", note: "Show the address", facts: false }),
      ev("owner", { facts: true }),
      ev("owner", { note: "Show the phone", facts: false }),
      ev("owner", { status: "done" }),
    ]);
  });

  it("an agent claim, then a PATCH with the agent's note and Done, give agent events in order; handing back does not report the facts", async () => {
    await patch(1, { status: "ready", note: "Fix it", facts_confirmed: true });
    expect((await agent("/api/feedback/1/claim", { method: "POST" })).status).toBe(200);
    await agent("/api/feedback/1", { method: "PATCH", body: body({ agent_note: "working on it" }) });
    await agent("/api/feedback/1", { method: "PATCH", body: body({ status: "ready" }) });
    await agent("/api/feedback/1/claim", { method: "POST" });
    await agent("/api/feedback/1", { method: "PATCH", body: body({ agent_note: "Fixed the label", status: "done" }) });
    const l = await letter(1);
    expect(l.events.map(({ id: _i, at: _a, ...e }: any) => e)).toEqual([
      ev("owner", { status: "ready", note: "Fix it", facts: true }),
      ev("agent", { status: "doing" }),
      ev("agent", { agent_note: "working on it" }),
      ev("agent", { status: "ready" }),
      ev("agent", { status: "doing" }),
      ev("agent", { status: "done", agent_note: "Fixed the label" }),
    ]);
    const ids = l.events.map((e: any) => e.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    const at = l.events.map((e: any) => e.at);
    expect(at).toEqual([...at].sort());
    expect(l).toMatchObject({ status: "done", note: "Fix it", agent_note: "Fixed the label" });
  });

  it("a claim that is refused records nothing", async () => {
    expect((await agent("/api/feedback/1/claim", { method: "POST" })).status).toBe(409); // still new
    await patch(1, { status: "ready" });
    await agent("/api/feedback/1/claim", { method: "POST" });
    expect((await agent("/api/feedback/1/claim", { method: "POST" })).status).toBe(409); // already taken
    expect(await events(1)).toEqual([ev("owner", { status: "ready", facts: false }), ev("agent", { status: "doing" })]);
  });

  it("a PATCH that changes only labels or priority gives no event; a duplicate pointer is a status change", async () => {
    await patch(1, { priority: 1, labels: ["ui"] });
    await patch(1, { priority: null });
    await bulk([1, 2], { priority: 0, labels_add: ["a"] });
    expect(await count()).toBe(0);
    expect((await patch(2, { duplicate_of: 1 })).status).toBe(200);
    expect(await events(2)).toEqual([ev("owner", { status: "duplicate" })]);
    await patch(2, { duplicate_of: null }); // back to Unread
    expect(await events(2)).toEqual([ev("owner", { status: "duplicate" }), ev("owner", { status: "new" })]);
  });

  it("a PATCH with the same status and note as before gives no event; a cleared note gives an empty one, once", async () => {
    await patch(1, { status: "ready", note: "Decide" });
    await patch(1, { status: "ready", note: "Decide" });
    await patch(1, { note: "Decide", priority: 2 });
    await patch(1, { status: "ready" });
    expect(await events(1)).toHaveLength(1);
    await agent("/api/feedback/1/claim", { method: "POST" });
    await agent("/api/feedback/1", { method: "PATCH", body: body({ agent_note: "same" }) });
    await agent("/api/feedback/1", { method: "PATCH", body: body({ agent_note: "same", status: "doing" }) });
    expect(await events(1)).toHaveLength(3);
    await patch(1, { note: null });
    await patch(1, { note: null });
    await patch(1, { agent_note: null });
    expect((await events(1)).slice(3)).toEqual([ev("owner", { note: "" }), ev("owner", { agent_note: "" })]);
  });

  it("a bulk status change gives an owner event only for the letters whose status changed", async () => {
    await patch(2, { status: "ready" });
    await patch(3, { status: "done" });
    const before = await count();
    expect((await bulk([1, 2, 3], { status: "ready" })).status).toBe(200);
    expect(await count()).toBe(before + 2);
    expect(await events(1)).toEqual([ev("owner", { status: "ready", facts: false })]);
    expect(await events(2)).toEqual([ev("owner", { status: "ready", facts: false })]); // from the patch above; nothing new
    expect((await events(3)).at(-1)).toEqual(ev("owner", { status: "ready", facts: false }));
    // a bulk that fails (an id does not exist) changes nothing and records nothing
    expect((await bulk([1, 99], { status: "done" })).status).toBe(404);
    expect(await count()).toBe(before + 2);
  });

  it("setStatus (a Telegram decision) records an owner event", async () => {
    expect(await t.dbStore.setStatus(1, "ready", "Decided in Telegram")).toBe("new");
    expect(await t.dbStore.setStatus(1, "wont_fix")).toBe("ready");
    expect(await t.dbStore.setStatus(1, "wont_fix")).toBe("wont_fix"); // the same status again
    expect(await events(1)).toEqual([
      ev("owner", { status: "ready", note: "Decided in Telegram", facts: false }),
      ev("owner", { status: "wont_fix" }),
    ]);
    expect(await t.dbStore.setStatus(99, "ready")).toBeNull();
  });

  it("the Telegram button that confirms the facts is an owner event on a Ready letter", async () => {
    await patch(1, { status: "ready", note: "Decide" });
    expect(await t.dbStore.patch(1, { actor: "owner", status: null, facts: true, from: "ready" })).toBe(true);
    expect((await events(1)).at(-1)).toEqual(ev("owner", { facts: true }));
  });

  it("a failed write leaves no event and no change", async () => {
    await expect(t.dbStore.patch(1, { actor: "owner", status: "ready", note: "x", labels: ["BAD LABEL"] })).rejects.toBeInstanceOf(DbInvalid);
    expect(await events(1)).toEqual([]);
    expect(await letter(1)).toMatchObject({ status: "new", note: null });
  });

  it("deleting a letter, and pruning a closed one, remove its events", async () => {
    for (const id of [1, 2, 3]) await patch(id, { status: "ready", note: `n${id}` });
    expect(await count()).toBe(3);
    expect((await t.admin("/api/feedback/delete", { method: "POST", body: body({ ids: [1] }) })).status).toBe(200);
    expect(await count()).toBe(2);
    await patch(2, { status: "done" });
    await t.age("feedback", "updated_at", 181 * DAY, "id = 2");
    await t.dbStore.prune({ logAgeMs: DAY, closedAgeMs: 180 * DAY, imageAgeMs: 90 * DAY, limit: 200 });
    expect((await t.admin("/api/feedback/2")).status).toBe(404);
    expect(await count()).toBe(1);
    expect(await events(3)).toHaveLength(1);
  });

  it("returns the last 200 events, oldest first", async () => {
    for (let n = 0; n < 205; n++) await patch(1, { note: `n${n}` });
    expect(await count()).toBe(205);
    const l = await letter(1);
    expect(l.events).toHaveLength(200);
    expect(l.events.map((e: any) => e.note)).toEqual(Array.from({ length: 200 }, (_, n) => `n${n + 5}`));
  });

  it("the table refuses a bad actor and a note over the limit, and event_actor is empty at rest", async () => {
    const bad = (sql: string) => expect(t.db.query(sql), sql.slice(0, 80)).rejects.toThrow();
    await bad("insert into feedback_events (feedback_id, actor) values (1, 'robot')");
    await bad("insert into feedback_events (feedback_id, actor) values (99, 'owner')"); // no such letter
    await bad(`insert into feedback_events (feedback_id, actor, note) values (1, 'owner', '${"x".repeat(10001)}')`);
    await bad(`insert into feedback_events (feedback_id, actor, agent_note) values (1, 'agent', '${"x".repeat(10001)}')`);
    await bad("update feedback set event_actor = 'robot', note = 'x' where id = 1"); // the event would carry it
    await patch(1, { status: "ready", note: "Decide" });
    await bulk([1, 2], { status: "done" });
    await t.dbStore.setStatus(3, "ready");
    expect(Number(((await t.db.query("select count(*) as n from feedback where event_actor is not null")).rows[0] as any).n)).toBe(0);
  });
});

// The backfill of the migration: a letter database from before it, with its data, then the migration.
const MIGRATION = PG ? "0017_letter_events.sql" : "0005_letter_events.sql";
describe("migration " + MIGRATION, () => {
  it("turns each decision and agent's note of an existing letter into an event, at the last update", async () => {
    const real = new URL(PG ? "../db/migrations" : "../db/d1", import.meta.url).pathname;
    const upTo = (inclusive: boolean) => {
      const dir = mkdtempSync(join(tmpdir(), "postbox-events-"));
      for (const f of readdirSync(real).filter((x) => x.endsWith(".sql") && (inclusive ? x <= MIGRATION : x < MIGRATION))) copyFileSync(join(real, f), join(dir, f));
      return dir;
    };
    const T = "2026-01-02T03:04:05.678Z";
    // [status, note, agent_note, facts_confirmed]
    const rows: [string, string | null, string | null, boolean][] = [
      ["ready", "Do it", null, true], // 1
      ["doing", "Go", "Working", true], // 2
      ["done", "Ok", "Done it", false], // 3
      ["new", "Hmm", null, false], // 4
      ["duplicate", "Same as 1", null, false], // 5
      ["wont_fix", "No", null, false], // 6
      ["new", null, null, false], // 7
      ["new", "", "", false], // 8
      ["ready", null, "A note only", false], // 9
    ];
    let query: (sql: string) => Promise<any[]>;
    let migrate: () => Promise<void>;
    if (PG) {
      const db = new PGlite();
      const mdb = { query: async (text: string, params?: unknown[]) => (params ? db.query(text, params) : { rows: (await db.exec(text)).flatMap((r) => r.rows) }) };
      await applyMigrations(mdb, upTo(false));
      await db.query("insert into projects (slug, name, public_key) values ('demo', 'Demo', $1)", ["pbk_" + "a".repeat(20)]);
      for (const [status, note, agentNote, facts] of rows)
        await db.query("insert into feedback (project_id, kind, text, status, note, agent_note, facts_confirmed, updated_at) values (1, 'bug', 'old', $1, $2, $3, $4, $5)", [status, note, agentNote, facts, T]);
      query = async (sql) => (await db.query(sql)).rows as any[];
      migrate = async () => { await applyMigrations(mdb, upTo(true)); };
    } else {
      const { sqlite } = openD1(upTo(false));
      sqlite.prepare("insert into projects (slug, name, public_key) values ('demo', 'Demo', ?)").run("pbk_" + "a".repeat(20));
      for (const [status, note, agentNote, facts] of rows)
        sqlite.prepare("insert into feedback (project_id, kind, text, text_lc, status, note, agent_note, facts_confirmed, updated_at) values (1, 'bug', 'old', 'old', ?, ?, ?, ?, ?)").run(status, note, agentNote, facts ? 1 : 0, T);
      query = async (sql) => sqlite.prepare(sql).all().map((r) => ({ ...r }));
      migrate = async () => { sqlite.exec(readFileSync(join(real, MIGRATION), "utf8")); };
    }
    await migrate();
    const out = (await query("select feedback_id, at, actor, status, note, agent_note, facts from feedback_events order by id")).map((e) => ({
      ...e, feedback_id: Number(e.feedback_id), at: new Date(e.at).toISOString(), facts: e.facts === null ? null : Boolean(e.facts),
    }));
    const e = (feedback_id: number, actor: string, x: object) => ({ feedback_id, at: T, actor, status: null, note: null, agent_note: null, facts: null, ...x });
    expect(out).toEqual([
      e(1, "owner", { status: "ready", note: "Do it", facts: true }),
      e(2, "owner", { status: "doing", note: "Go", facts: true }),
      e(3, "owner", { status: "done", note: "Ok" }),
      e(4, "owner", { note: "Hmm" }),
      e(5, "owner", { note: "Same as 1" }),
      e(6, "owner", { status: "wont_fix", note: "No" }),
      e(2, "agent", { agent_note: "Working" }),
      e(3, "agent", { agent_note: "Done it" }),
      e(9, "agent", { agent_note: "A note only" }),
    ]);
    // per letter, the agent's event comes after the owner's
    const ids = (await query("select id, feedback_id, actor from feedback_events where feedback_id in (2, 3) order by id")).map((r) => `${r.feedback_id}${r.actor}`);
    expect(ids.indexOf("2owner")).toBeLessThan(ids.indexOf("2agent"));
    expect(ids.indexOf("3owner")).toBeLessThan(ids.indexOf("3agent"));
    expect(Number((await query("select count(*) as n from feedback where event_actor is not null"))[0].n)).toBe(0);
    // the trigger works on the migrated data
    await query("update feedback set status = 'done', event_actor = 'agent' where id = 1");
    expect((await query("select actor, status from feedback_events where feedback_id = 1 order by id desc limit 1"))[0]).toEqual({ actor: "agent", status: "done" });
  });
});
