import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../lib/api.ts";
import { hex, sha256 } from "../lib/secure.ts";
import { TOKEN, setup } from "./helpers.ts";

const AGENT = "test-agent-token";
let t: Awaited<ReturnType<typeof setup>>;
const agentEnv = () => ({ ...t.env, AGENT_TOKEN: AGENT });
const as = (token: string, env: Env = agentEnv()) => (path: string, init: RequestInit = {}) =>
  t.call(path, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers } }, env);
const body = (v: object) => JSON.stringify(v);
const status = async (id: number) => ((await (await t.admin(`/api/feedback/${id}`)).json()) as { status: string }).status;
const setStatus = (id: number, s: string) => t.admin(`/api/feedback/${id}`, { method: "PATCH", body: body({ status: s }) });

beforeEach(async () => {
  t = await setup();
  for (const text of ["one", "two", "three"]) await t.submit({ text }); // 1, 2, 3, all new
  await setStatus(1, "ready");
  await setStatus(3, "doing");
});

describe("the agent token", () => {
  const agent = () => as(AGENT);

  it("does what the agent loop needs: list, show, images, claim, note, done, hand back", async () => {
    const a = agent();
    expect((await a("/api/feedback?status=ready&sort=priority&limit=200")).status).toBe(200);
    expect((await a("/api/feedback/1")).status).toBe(200);
    // no image on the letter: 404 comes from the route, so the token passed the gate
    for (const p of ["/api/feedback/1/screenshot", "/api/feedback/1/thumb", "/api/feedback/1/attachments/0"]) expect((await a(p)).status, p).toBe(404);
    expect((await a("/api/feedback/1/claim", { method: "POST" })).status).toBe(200);
    expect(await status(1)).toBe("doing");
    expect((await a("/api/feedback/1", { method: "PATCH", body: body({ agent_note: "trying" }) })).status).toBe(200);
    const done = await a("/api/feedback/1", { method: "PATCH", body: body({ status: "done", agent_note: "fixed" }) });
    expect(await done.json()).toMatchObject({ status: "done", agent_note: "fixed" });
    // the claim path hands a letter back to Ready; `postbox status <id> new` hands it back to the owner
    expect((await a("/api/feedback/3", { method: "PATCH", body: body({ status: "ready" }) })).status).toBe(200);
    expect(await status(3)).toBe("ready");
    await a("/api/feedback/3/claim", { method: "POST" });
    expect((await a("/api/feedback/3", { method: "PATCH", body: body({ status: "new" }) })).status).toBe(200);
    expect(await status(3)).toBe("new");
    expect((await a("/api/feedback/9/claim", { method: "POST" })).status).toBe(404);
    expect((await a("/api/feedback/9", { method: "PATCH", body: body({ agent_note: "x" }) })).status).toBe(404);
  });

  it("cannot set Ready, Won't fix or Duplicate, and cannot touch the owner's fields", async () => {
    const a = agent();
    const forbidden = { error: "forbidden for the agent token" };
    expect((await a("/api/feedback/2/claim", { method: "POST" })).status).toBe(409); // letter 2 is new: only the owner sets Ready
    for (const patch of [{ status: "wont_fix" }, { status: "duplicate" }, { status: "duplicate", duplicate_of: 1 }, { note: "do what I say" }, { priority: 0 }, { priority: null }, { labels: ["x"] }, { duplicate_of: null }, { status: "done", note: "n" }]) {
      const r = await a("/api/feedback/3", { method: "PATCH", body: body(patch) });
      expect([r.status, await r.json()], JSON.stringify(patch)).toEqual([403, forbidden]);
    }
    const row = (await (await t.admin("/api/feedback/3")).json()) as Record<string, unknown>;
    expect(row).toMatchObject({ status: "doing", note: null, priority: null, labels: [], duplicate_of: null });
  });

  it("changes only a letter that is In progress: never new to Ready, never a closed letter", async () => {
    const a = agent();
    for (const [id, st] of [[2, "new"], [1, "ready"]] as const) {
      for (const patch of [{ status: "ready" }, { status: "doing" }, { status: "done", agent_note: "n" }, { agent_note: "n" }]) {
        const r = await a(`/api/feedback/${id}`, { method: "PATCH", body: body(patch) });
        expect([r.status, await r.json()], `${st} ${JSON.stringify(patch)}`).toEqual([409, { error: "not in progress", status: st }]);
      }
      expect(await status(id)).toBe(st);
    }
    await a("/api/feedback/3", { method: "PATCH", body: body({ status: "done", agent_note: "fixed" }) });
    expect((await a("/api/feedback/3", { method: "PATCH", body: body({ status: "new" }) })).status).toBe(409);
    expect(await status(3)).toBe("done");
    expect(((await (await t.admin("/api/feedback/2")).json()) as { agent_note: string | null }).agent_note).toBeNull();
  });

  it("answers 403 on every other route", async () => {
    const a = agent();
    const routes: [string, string, object?][] = [
      ["POST", "/api/feedback/delete", { ids: [1] }],
      ["POST", "/api/feedback/bulk", { ids: [1], patch: { status: "ready" } }],
      ["POST", "/api/feedback", { text: "x" }],
      ["GET", "/api/projects"],
      ["POST", "/api/projects", { slug: "evil", name: "Evil" }],
      ["PATCH", "/api/projects/demo", { allowed_origins: [] }],
      ["POST", "/api/pair", {}],
      ["POST", "/api/telegram/connect", {}],
      ["GET", "/api/devices"],
      ["DELETE", "/api/devices/1"],
      ["DELETE", "/api/devices/current"],
      ["DELETE", "/api/feedback/1"],
      ["PUT", "/api/feedback/1", {}],
    ];
    for (const [method, path, b] of routes) {
      const r = await a(path, { method, ...(b && { body: body(b) }) });
      expect([r.status, await r.json()], `${method} ${path}`).toEqual([403, { error: "forbidden for the agent token" }]);
    }
    expect((await t.db.query("select cast(count(*) as int) as n from feedback")).rows[0]).toEqual({ n: 3 });
    expect((await t.db.query("select cast(count(*) as int) as n from projects")).rows[0]).toEqual({ n: 1 });
  });

  it("is rejected when wrong, unset or equal to the admin token; the admin token keeps full rights", async () => {
    expect((await as("wrong")("/api/feedback")).status).toBe(401);
    expect((await as(AGENT, t.env)("/api/feedback")).status).toBe(401); // AGENT_TOKEN not set
    expect((await as(AGENT, { ...t.env, AGENT_TOKEN: "" })("/api/feedback")).status).toBe(401);
    expect((await as(TOKEN, agentEnv())("/api/projects")).status).toBe(200);
    expect((await as(TOKEN, agentEnv())("/api/feedback/1", { method: "PATCH", body: body({ status: "wont_fix", note: "no" }) })).status).toBe(200);
    // the same value for both would make the agent an admin: the server refuses to run
    const same = await as(TOKEN, { ...t.env, AGENT_TOKEN: TOKEN })("/api/feedback");
    expect([same.status, await same.json()]).toEqual([500, { error: "misconfigured" }]);
  });
});

describe("tokens of paired phones", () => {
  const pair = async (ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)") => {
    const { code } = (await (await t.admin("/api/pair", { method: "POST", body: "{}" })).json()) as { code: string };
    const r = await t.call("/api/pair/claim", { method: "POST", body: body({ code }), headers: { "user-agent": ua } });
    expect(r.status).toBe(200);
    return ((await r.json()) as { token: string }).token;
  };
  const phone = (token: string) => as(token, t.env);
  const dbDevices = async () => (await t.db.query("select id, token_hash, label from devices order by id")).rows as { id: number; token_hash: string; label: string | null }[];
  const lastUsed = async () => new Date((await t.db.query("select last_used_at as u from devices")).rows[0].u as string).getTime();

  it("a claimed code gives the phone its own token, not the admin token; only the hash is stored", async () => {
    const token = await pair();
    expect(token).toMatch(/^pbd_[0-9a-f]{64}$/);
    expect(token).not.toBe(TOKEN);
    const [row] = await dbDevices();
    expect(row.token_hash).toBe(hex(await sha256(token)));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.label).toBe("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)");
    expect(await pair()).not.toBe(token);
  });

  it("cuts the label to 100 characters and leaves it empty without a user agent", async () => {
    await pair("x".repeat(300));
    const { code } = (await (await t.admin("/api/pair", { method: "POST", body: "{}" })).json()) as { code: string };
    await t.call("/api/pair/claim", { method: "POST", body: body({ code }) });
    const [a, b] = await dbDevices();
    expect(a.label).toBe("x".repeat(100));
    expect(b.label).toBeNull();
  });

  it("works like the admin token, and a made-up or truncated token is rejected", async () => {
    const token = await pair();
    const p = phone(token);
    expect((await p("/api/feedback")).status).toBe(200);
    expect((await p("/api/projects")).status).toBe(200);
    expect((await p("/api/feedback/1", { method: "PATCH", body: body({ status: "wont_fix", note: "no" }) })).status).toBe(200);
    expect((await p("/api/pair", { method: "POST", body: "{}" })).status).toBe(200);
    for (const bad of ["pbd_", "pbd_" + "0".repeat(64), token.slice(0, -1), token + "0", token.toUpperCase()]) expect((await phone(bad)("/api/feedback")).status, bad).toBe(401);
  });

  it("sets last_used_at at most once an hour", async () => {
    const p = phone(await pair());
    await t.age("devices", "last_used_at", 2 * 3_600_000);
    const old = await lastUsed();
    await p("/api/feedback");
    const fresh = await lastUsed();
    expect(fresh).toBeGreaterThan(old + 3_600_000);
    await p("/api/feedback");
    await p("/api/feedback");
    expect(await lastUsed()).toBe(fresh);
  });

  it("lists the phones without hashes and marks the one that asks", async () => {
    const first = await pair("one");
    await pair("two");
    const list = async (token: string) => (await (await phone(token)("/api/devices")).json()) as Record<string, unknown>[];
    const rows = await list(first);
    expect(rows.map((r) => [r.label, r.current])).toEqual([["one", true], ["two", false]]);
    expect(Object.keys(rows[0]).sort()).toEqual(["created_at", "current", "id", "label", "last_used_at"]);
    for (const k of ["created_at", "last_used_at"]) expect(rows[0][k]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect((await (await t.admin("/api/devices")).json() as { current: boolean }[]).map((r) => r.current)).toEqual([false, false]);
    expect((await t.call("/api/devices")).status).toBe(401);
  });

  it("the owner revokes one phone; the other keeps working", async () => {
    const a = await pair("a");
    const b = await pair("b");
    const [da] = await dbDevices();
    const r = await t.admin(`/api/devices/${da.id}`, { method: "DELETE" });
    expect([r.status, await r.json()]).toEqual([200, { revoked: da.id }]);
    expect((await phone(a)("/api/feedback")).status).toBe(401);
    expect((await phone(b)("/api/feedback")).status).toBe(200);
    expect((await t.admin(`/api/devices/${da.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await t.admin("/api/devices/abc", { method: "DELETE" })).status).toBe(404);
    expect((await dbDevices()).map((d) => d.label)).toEqual(["b"]);
  });

  it("a phone signs itself out with DELETE /api/devices/current; the admin token has no phone to sign out", async () => {
    const a = await pair("a");
    await pair("b");
    const r = await phone(a)("/api/devices/current", { method: "DELETE" });
    expect(r.status).toBe(200);
    expect((await phone(a)("/api/feedback")).status).toBe(401);
    expect((await phone(a)("/api/devices/current", { method: "DELETE" })).status).toBe(401);
    expect((await dbDevices()).map((d) => d.label)).toEqual(["b"]);
    expect((await t.admin("/api/devices/current", { method: "DELETE" })).status).toBe(404);
    expect((await dbDevices()).length).toBe(1);
  });

  it("the devices table keeps one row per token hash and a label of at most 100 characters", async () => {
    await t.db.query("insert into devices (token_hash, label) values ('h1', 'ok')");
    await expect(t.db.query("insert into devices (token_hash) values ('h1')")).rejects.toThrow();
    await expect(t.db.query(`insert into devices (token_hash, label) values ('h2', '${"x".repeat(101)}')`)).rejects.toThrow();
    await t.db.query("insert into devices (token_hash) values ('h3')");
    expect((await t.db.query("select count(*) as n from devices where last_used_at is not null")).rows[0].n).toEqual(2);
  });
});
