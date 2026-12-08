import { beforeEach, describe, expect, it } from "vitest";
import { setup } from "./helpers.ts";

// facts_confirmed: the owner's word, given with the Ready decision, that the facts in the letter (phone, address, price, hours, link) are right.
const AGENT = "test-agent-token";
let t: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  t = await setup();
  for (const text of ["one: show our address 12 X street", "two", "three"]) await t.submit({ text }); // 1, 2, 3, all new
});

const body = (v: object) => JSON.stringify(v);
const patch = (id: number, b: object) => t.admin(`/api/feedback/${id}`, { method: "PATCH", body: body(b) });
const agent = (path: string, init: RequestInit = {}) =>
  t.call(path, { ...init, headers: { authorization: `Bearer ${AGENT}`, "content-type": "application/json" } }, { ...t.env, AGENT_TOKEN: AGENT });
const letter = async (id: number) => (await (await t.admin(`/api/feedback/${id}`)).json()) as any;
const facts = async (id: number) => (await letter(id)).facts_confirmed;
/** The Ready decision with the owner's words and the flag. */
const ready = (id: number, confirmed: boolean, note = "Show the address") => patch(id, { status: "ready", note, ...(confirmed ? { facts_confirmed: true } : {}) });

describe("facts_confirmed", () => {
  it("is false on a new letter, in the list and in the detail", async () => {
    expect(await facts(1)).toBe(false);
    const { items } = (await (await t.admin("/api/feedback")).json()) as any;
    expect(items.map((i: any) => i.facts_confirmed)).toEqual([false, false, false]);
  });

  it("is set by the owner's Ready decision and returned as a boolean in the patch answer, the detail and the list", async () => {
    const r = await ready(1, true);
    expect(await r.json()).toMatchObject({ status: "ready", note: "Show the address", facts_confirmed: true });
    expect(await facts(1)).toBe(true);
    const { items } = (await (await t.admin("/api/feedback?status=ready")).json()) as any;
    expect(items.map((i: any) => [i.id, i.facts_confirmed])).toEqual([[1, true]]);
    expect(await facts(2)).toBe(false);
  });

  it("stays false when the owner readies without it, and every new Ready decision sets it again from the request", async () => {
    await ready(1, false);
    expect(await facts(1)).toBe(false);
    await ready(1, true);
    expect(await facts(1)).toBe(true);
    await patch(1, { status: "ready" }); // Ready again, no flag: the owner did not say the facts are right this time
    expect(await facts(1)).toBe(false);
    await ready(1, true);
    await patch(1, { status: "ready", facts_confirmed: false });
    expect(await facts(1)).toBe(false);
  });

  it("takes true only together with status ready, and only a boolean", async () => {
    for (const b of [{ facts_confirmed: true }, { status: "done", facts_confirmed: true }, { status: "new", facts_confirmed: true }, { status: "doing", facts_confirmed: true }, { note: "x", facts_confirmed: true }]) {
      const r = await patch(1, b);
      expect([r.status, ((await r.json()) as any).error], JSON.stringify(b)).toEqual([400, "facts_confirmed needs status ready"]);
    }
    for (const v of ["true", 1, null, "yes"]) expect((await patch(1, { status: "ready", facts_confirmed: v })).status, String(v)).toBe(400);
    expect(await facts(1)).toBe(false);
    expect((await patch(1, { facts_confirmed: false })).status).toBe(200); // taking it back needs no Ready
  });

  it("is cleared when the letter goes back to unread, or to any status but Ready and In progress", async () => {
    for (const status of ["new", "done", "wont_fix"]) {
      await ready(1, true);
      await patch(1, { status });
      expect(await facts(1), status).toBe(false);
    }
    await ready(1, true);
    await patch(2, { status: "ready" });
    expect((await patch(1, { status: "duplicate", duplicate_of: 2 })).status).toBe(200);
    expect(await facts(1)).toBe(false);
  });

  it("is cleared when the decision text changes, and kept when it does not", async () => {
    await ready(1, true, "Show the address");
    await patch(1, { note: "Show the address" });
    expect(await facts(1)).toBe(true);
    await patch(1, { priority: 1, labels: ["ui"] });
    expect(await facts(1)).toBe(true);
    await patch(1, { note: "Show the phone number as well" });
    expect(await facts(1)).toBe(false);
    await ready(1, true, "Show the address");
    await patch(1, { note: null });
    expect(await facts(1)).toBe(false);
  });

  it("goes with the letter through claim and the agent's notes, and is cleared when the agent hands the letter back to unread", async () => {
    await ready(1, true);
    expect((await agent("/api/feedback/1/claim", { method: "POST" })).status).toBe(200);
    expect(await facts(1)).toBe(true); // In progress: the agent reads the brief with the owner's word
    await agent("/api/feedback/1", { method: "PATCH", body: body({ agent_note: "working" }) });
    expect(await facts(1)).toBe(true);
    await agent("/api/feedback/1", { method: "PATCH", body: body({ status: "ready" }) }); // handed back to Ready: the decision did not change
    expect(await facts(1)).toBe(true);
    await agent("/api/feedback/1/claim", { method: "POST" });
    await agent("/api/feedback/1", { method: "PATCH", body: body({ status: "new" }) });
    expect(await facts(1)).toBe(false);
  });

  it("can never be set by the agent token: any request with the key answers 403 and changes nothing", async () => {
    await patch(1, { status: "ready" });
    await agent("/api/feedback/1/claim", { method: "POST" }); // 1 is In progress now, the only state the agent may write to
    for (const b of [{ facts_confirmed: true }, { status: "ready", facts_confirmed: true }, { status: "done", facts_confirmed: true }, { facts_confirmed: false }, { agent_note: "x", facts_confirmed: true }]) {
      const r = await agent("/api/feedback/1", { method: "PATCH", body: body(b) });
      expect([r.status, await r.json()], JSON.stringify(b)).toEqual([403, { error: "forbidden for the agent token" }]);
    }
    expect(await letter(1)).toMatchObject({ status: "doing", facts_confirmed: false, agent_note: null });
    // handing the letter back with Ready does not confirm anything
    expect((await agent("/api/feedback/1", { method: "PATCH", body: body({ status: "ready" }) })).status).toBe(200);
    expect(await facts(1)).toBe(false);
  });

  it("is cleared by a bulk status change (Send to agent queue is not a confirmation), and kept by a bulk priority", async () => {
    await ready(1, true);
    await ready(2, true);
    await ready(3, true);
    const bulk = (patch: object) => t.admin("/api/feedback/bulk", { method: "POST", body: body({ ids: [1, 2], patch }) });
    expect((await bulk({ priority: 1 })).status).toBe(200);
    expect([await facts(1), await facts(2)]).toEqual([true, true]);
    expect((await bulk({ status: "ready" })).status).toBe(200);
    expect([await facts(1), await facts(2), await facts(3)]).toEqual([false, false, true]);
  });

  it("the migration adds it to existing letters as false", async () => {
    const [row] = (await t.db.query("select facts_confirmed from feedback where id = 1")).rows as any[];
    expect(Boolean(row.facts_confirmed)).toBe(false);
  });
});
