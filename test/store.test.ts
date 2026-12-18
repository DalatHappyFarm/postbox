import { describe, expect, it } from "vitest";
import { jpeg, png, setup } from "./helpers.ts";

// What the dashboard, the CLI and the agents read: the same JSON from either database.
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

describe("Store output", () => {
  it("serializes ids as numbers, flags as booleans, timestamps as ISO text with milliseconds, in the same key order", async () => {
    const t = await setup();
    const marks = [{ type: "element", selector: "#pay" }];
    const { id } = (await (await t.submitForm({ text: "with everything", platform: "web", screen: "/pay", marks, logs: [{ kind: "error", message: "boom", seconds_before: 2 }], trail: [{ kind: "load", url: "https://shop.test/", seconds_before: 4 }] },
      [{ field: "photo", bytes: png() }, { field: "thumb", bytes: jpeg() }])).json()) as { id: number };
    await t.admin(`/api/feedback/${id}`, { method: "PATCH", body: JSON.stringify({ labels: ["ui"], priority: 1 }) });
    const near = (v: string) => Math.abs(Date.parse(v) - Date.now()) < 10_000;

    const item = ((await (await t.admin("/api/feedback")).json()) as any).items[0];
    expect(Object.keys(item)).toEqual(["id", "project", "kind", "text", "status", "note", "agent_note", "facts_confirmed", "priority", "labels", "duplicate_of", "source", "screen", "app_version", "build", "platform", "device", "os", "locale", "url", "attachment_count", "has_thumb", "created_at", "updated_at"]);
    expect(item).toMatchObject({ id, priority: 1, labels: ["ui"], duplicate_of: null, attachment_count: 1, has_thumb: true });
    expect(typeof item.id).toBe("number");
    expect(item.created_at).toMatch(ISO);
    expect(item.updated_at).toMatch(ISO);
    expect(near(item.created_at) && near(item.updated_at)).toBe(true);

    const one = (await (await t.admin(`/api/feedback/${id}`)).json()) as any;
    expect(Object.keys(one)).toEqual([...Object.keys(item), "logs", "trail", "fields", "marks", "attachments", "duplicates", "events"]);
    expect(one.events).toEqual([]);
    expect(one.fields).toBeNull();
    expect(one.attachments).toEqual([{ position: 0, kind: "photo", bytes: png().length, content_type: "image/png" }]);
    expect(one.marks).toEqual(marks);
    expect(one.logs).toEqual([{ kind: "error", message: "boom", seconds_before: 2 }]);
    expect(one.trail).toEqual([{ kind: "load", url: "https://shop.test/", seconds_before: 4 }]);

    const [project] = (await (await t.admin("/api/projects")).json()) as any[];
    expect(Object.keys(project)).toEqual(["slug", "name", "public_key", "allowed_origins", "created_at", "counts"]);
    expect(project.created_at).toMatch(ISO);
    expect(project.allowed_origins).toEqual([]);

    const pair = (await (await t.admin("/api/pair", { method: "POST", body: "{}" })).json()) as { expires_at: string };
    expect(pair.expires_at).toMatch(ISO);
    const set = (await (await t.admin("/api/projects/demo", { method: "PATCH", body: JSON.stringify({ allowed_origins: ["https://shop.test"] }) })).json()) as any;
    expect(Object.keys(set)).toEqual(["slug", "name", "public_key", "allowed_origins", "created_at"]);
    expect(set.allowed_origins).toEqual(["https://shop.test"]);
  });

  it("a letter with a null note, priority and logs shows nulls, not empty values", async () => {
    const t = await setup();
    const { id } = (await (await t.submit({ text: "plain" })).json()) as { id: number };
    expect(await (await t.admin(`/api/feedback/${id}`)).json()).toMatchObject({ note: null, agent_note: null, priority: null, labels: [], logs: null, trail: null, marks: null, attachments: [], duplicates: [], has_thumb: false, attachment_count: 0 });
  });

  it("ids keep counting after a delete, so a deleted letter's number is never given again", async () => {
    const t = await setup();
    const first = (await (await t.submit({ text: "one" })).json()) as { id: number };
    const del = await t.admin("/api/feedback/delete", { method: "POST", body: JSON.stringify({ ids: [first.id] }) });
    expect(del.status).toBe(200);
    const second = (await (await t.submit({ text: "two" })).json()) as { id: number };
    expect(second.id).toBeGreaterThan(first.id);
  });
});
