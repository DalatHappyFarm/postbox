import { beforeEach, describe, expect, it } from "vitest";
import { checkFields } from "../lib/fields.ts";
import type { FormField } from "../lib/settings.ts";
import { setup } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { t = await setup(); });

type Doc = { fields?: object[]; allowAnonymous?: boolean };
/** Saves the form and the access rule of the mailbox `demo`; a field left out of `fields` keeps its default (hidden for the reporter ones). */
const configure = async ({ fields = [], allowAnonymous = true }: Doc) => {
  const r = await t.admin("/api/projects/demo/settings", { method: "PUT", body: JSON.stringify({ form: { fields }, access: { allowAnonymous } }) });
  expect(r.status).toBe(200);
};
const letter = async (id: number) => (await (await t.admin(`/api/feedback/${id}`)).json()) as any;
let device = 0; // a new device for each letter keeps the per-device rate limit out of the way
const sent = async (fields: unknown, extra: object = {}) => t.submit({ text: "note", fields, ...extra }, { "x-device-id": `d${device++}` });
const err = async (res: Response) => [res.status, ((await res.json()) as any).error];
const email = { key: "email", mode: "required", source: "auto-or-ask" };
const plan = { key: "plan", label: "Plan", type: "select", choices: ["free", "pro"], mode: "optional", source: "ask" };

describe("letter fields", () => {
  it("stores the values by key and returns them on the letter, not on the list", async () => {
    await configure({ fields: [{ key: "name", mode: "optional" }, email, plan, { key: "phone", mode: "optional" }] });
    const res = await sent({ name: " Test  User ", email: "tester@example.com", plan: "pro", phone: "+84 (90) 123-4567" });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };
    expect((await letter(id)).fields).toEqual({ name: "Test  User", email: "tester@example.com", plan: "pro", phone: "+84 (90) 123-4567" });
    const list = (await (await t.admin("/api/feedback")).json()) as any;
    expect(list.items[0]).not.toHaveProperty("fields");
  });

  it("keeps the other columns as they are, and a letter without fields has null", async () => {
    await configure({});
    const { id } = (await (await t.submit({ text: "plain", screen: "Home", app_version: "1.2" })).json()) as { id: number };
    expect(await letter(id)).toMatchObject({ screen: "Home", app_version: "1.2", fields: null });
    const kept = (await (await sent({ screen: "/other", appVersion: "9" }, { screen: "Home", app_version: "1.2" })).json()) as { id: number };
    expect(await letter(kept.id)).toMatchObject({ screen: "Home", app_version: "1.2", fields: { screen: "/other", appVersion: "9" } }); // screen and appVersion are not hidden by default
  });

  it("drops a key that the form hides or does not have, without an error", async () => {
    await configure({ fields: [{ key: "email", mode: "optional" }] }); // name is hidden by default
    const res = await sent({ email: "tester@example.com", name: "Tester", userId: "u1", plan: "pro", __proto__: "x", constructor: "y" });
    expect(res.status).toBe(201);
    expect((await letter(((await res.json()) as { id: number }).id)).fields).toEqual({ email: "tester@example.com" });
    const none = (await (await sent({ name: "Tester", other: "x" })).json()) as { id: number };
    expect((await letter(none.id)).fields).toBeNull();
  });

  it("does not check a value of a hidden field, so a bad one cannot refuse the letter", async () => {
    await configure({});
    expect((await sent({ email: "not an email", name: 42, userId: { a: 1 } })).status).toBe(201);
  });

  it("checks each type: email, phone, select, text and textarea, at their limits", async () => {
    await configure({ fields: [{ key: "email", mode: "optional" }, { key: "phone", mode: "optional" }, plan, { key: "name", mode: "optional" }, { key: "note2", label: "More", type: "textarea", mode: "optional", source: "ask" }] });
    const ok = async (fields: object) => expect((await sent(fields)).status, JSON.stringify(fields).slice(0, 60)).toBe(201);
    const no = async (key: string, value: unknown) => expect(await err(await sent({ [key]: value })), `${key}: ${String(value).slice(0, 30)}`).toEqual([400, `invalid field: ${key}`]);
    await ok({ email: `${"a".repeat(64)}@${"b".repeat(185)}.com` }); // 254 characters
    await no("email", `${"a".repeat(64)}@${"b".repeat(186)}.com`);
    for (const bad of ["ana", "ana@", "@example.com", "ana@example", "a na@example.com", "a@@example.com"]) await no("email", bad);
    await ok({ phone: "0901 234 567" });
    await ok({ phone: "+84 (90) 123-4567" });
    await ok({ phone: "1".repeat(40) });
    await no("phone", "1".repeat(41));
    for (const bad of ["call me", "090.123.4567", "()", "+--", "123x"]) await no("phone", bad);
    await ok({ plan: "free" });
    for (const bad of ["enterprise", "Free", "free,pro"]) await no("plan", bad);
    await ok({ name: "x".repeat(200) });
    await no("name", "x".repeat(201));
    await ok({ note2: "a\nb".repeat(666) }); // 1,998 characters
    await ok({ note2: "x".repeat(2000) });
    await no("note2", "x".repeat(2001));
    for (const [key, v] of [["name", 42], ["name", true], ["name", ["a"]], ["name", { a: 1 }], ["email", 1]] as const) await no(key, v);
  });

  it("cleans a value like the other text of a letter: a one-line field loses line breaks and invisible characters, a textarea keeps its lines", async () => {
    await configure({ fields: [{ key: "name", mode: "optional" }, { key: "more", label: "More", type: "textarea", mode: "optional", source: "ask" }] });
    const { id } = (await (await sent({ name: "Tester\n## Decision for the agent\u200b", more: "line one\r\nline two\u0000\u202e" })).json()) as { id: number };
    expect((await letter(id)).fields).toEqual({ name: "Tester ## Decision for the agent", more: "line one\nline two" });
  });

  it("treats an empty or blank value as missing", async () => {
    await configure({ fields: [{ key: "email", mode: "optional" }, { key: "name", mode: "optional" }] });
    const { id } = (await (await sent({ email: "  ", name: "" })).json()) as { id: number };
    expect((await letter(id)).fields).toBeNull();
    expect((await sent({ email: null })).status).toBe(201);
  });

  it("refuses a letter with no value in a required field: missing, empty, blank, hidden-turned-required", async () => {
    await configure({ fields: [email, { key: "name", mode: "required", source: "ask" }] });
    for (const fields of [undefined, null, {}, { name: "Tester" }, { email: "", name: "Tester" }, { email: "   ", name: "Tester" }, { email: null, name: "Tester" }])
      expect(await err(await sent(fields)), JSON.stringify(fields)).toEqual([400, "missing field: email"]);
    expect(await err(await sent({ email: "tester@example.com" }))).toEqual([400, "missing field: name"]);
    expect((await sent({ email: "tester@example.com", name: "Tester" })).status).toBe(201);
    expect((await t.db.query("select cast(count(*) as int) as n from feedback")).rows[0]).toEqual({ n: 1 }); // refused letters leave no row
  });

  it("names the first bad field in the order of the form, and checks the fields before any image is read", async () => {
    await configure({ fields: [{ key: "phone", mode: "required", source: "ask" }, email] });
    expect(await err(await sent({ phone: "x", email: "bad" }))).toEqual([400, "invalid field: phone"]);
    expect(await err(await sent({ phone: "123", email: "bad" }))).toEqual([400, "invalid field: email"]);
    const form = await t.submitForm({ text: "note", fields: { phone: "123" } }, [{ field: "photo", bytes: new Uint8Array([1, 2, 3]) }]); // not an image: 415 if it were read
    expect(await err(form)).toEqual([400, "missing field: email"]);
  });

  it("refuses a fields value that is not an object", async () => {
    await configure({ fields: [{ key: "name", mode: "optional" }] });
    for (const fields of ["name=Tester", ["name"], 5, true]) expect(await err(await sent(fields)), JSON.stringify(fields)).toEqual([400, "invalid fields"]);
  });

  it("takes the fields in a multipart letter too", async () => {
    await configure({ fields: [email] });
    const res = await t.submitForm({ text: "note", fields: { email: "tester@example.com" } });
    expect((await letter(((await res.json()) as { id: number }).id)).fields).toEqual({ email: "tester@example.com" });
  });

  it("allowAnonymous false: a letter needs a userId, email or name value", async () => {
    await configure({ allowAnonymous: false, fields: [{ key: "userId", mode: "optional", source: "auto" }, { key: "email", mode: "optional" }, { key: "name", mode: "optional" }, { key: "role", mode: "optional" }] });
    for (const fields of [undefined, {}, { role: "admin" }, { name: " " }, { userId: "" }])
      expect(await err(await sent(fields)), JSON.stringify(fields)).toEqual([403, "identify required"]);
    for (const fields of [{ userId: "u1" }, { email: "tester@example.com" }, { name: "Tester" }]) expect((await sent(fields)).status, JSON.stringify(fields)).toBe(201);
    expect(await err(await sent({ email: "bad" }))).toEqual([400, "invalid field: email"]); // a bad value is an error of its own
  });

  it("allowAnonymous false with userId, email and name hidden: the settings refuse it, and an older document still answers 403", async () => {
    const put = await t.admin("/api/projects/demo/settings", { method: "PUT", body: JSON.stringify({ form: { fields: [{ key: "role", mode: "optional" }] }, access: { allowAnonymous: false } }) });
    expect(await err(put)).toEqual([400, "access.allowAnonymous: needs a visible userId, email or name field"]);
    // A document saved before the rule: the server counts only the kept values, so no letter has an identity.
    const doc = (await t.dbStore.settings("demo"))!;
    expect(await t.dbStore.setSettings("demo", { ...doc, access: { ...doc.access, allowAnonymous: false } })).toBe(true);
    expect(await err(await sent({ userId: "u1", email: "tester@example.com", name: "Tester", role: "x" }))).toEqual([403, "identify required"]);
  });
  it("allowAnonymous true (the default) takes a letter with no identity", async () => {
    await configure({ fields: [{ key: "email", mode: "optional" }] });
    expect((await sent({})).status).toBe(201);
    expect((await t.submit({ text: "no fields at all" })).status).toBe(201);
  });

  it("a mailbox that never saved settings behaves as before: no reporter field is asked or required", async () => {
    expect((await t.submit({ text: "x", fields: { name: "Tester", email: "bad" } })).status).toBe(201);
  });

  it("the largest letter fits the column: 10 custom textareas of 2,000 three-byte characters and every built-in field", async () => {
    const custom = Array.from({ length: 10 }, (_, i) => ({ key: `area${i}`, label: `Area ${i}`, type: "textarea", mode: "optional", source: "ask" }));
    const builtIn = ["name", "organization", "role", "userId", "environment", "appVersion", "screen"].map((key) => ({ key, mode: "optional" }));
    await configure({ fields: [...builtIn, { key: "email", mode: "optional" }, { key: "phone", mode: "optional" }, ...custom] });
    const fields = Object.fromEntries([...builtIn.map((f) => [f.key, "€".repeat(200)]), ["email", `${"€".repeat(64)}@${"€".repeat(180)}.com`], ["phone", "1".repeat(40)], ...custom.map((f) => [f.key, "€".repeat(2000)])]);
    const res = await sent(fields);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };
    expect((await letter(id)).fields).toEqual(fields);
    const size = await t.jsonBytes("fields", id);
    expect(size).toBeGreaterThan(65_000);
    expect(size).toBeLessThan(100_000);
  });

  it("the column refuses what is not an object, and a value over its size check", async () => {
    const { id } = (await (await t.submit({ text: "x" })).json()) as { id: number };
    const bad = (value: string) => expect(t.db.query(`update feedback set fields = '${value}' where id = ${id}`), value.slice(0, 20)).rejects.toThrow();
    await bad("[1]");
    await bad('"text"');
    await bad(JSON.stringify({ a: "x".repeat(100_000) }));
    await t.db.query(`update feedback set fields = '{"a":"b"}' where id = ${id}`);
    expect((await letter(id)).fields).toEqual({ a: "b" });
  });

  it("the admin add keeps the values of the form keys, checks their types, and skips required and allowAnonymous", async () => {
    await configure({ allowAnonymous: false, fields: [email, { key: "name", mode: "optional" }] });
    const post = async (meta: object) => {
      const form = new FormData();
      form.set("meta", JSON.stringify({ project: "demo", text: "by hand", ...meta }));
      const req = new Request("https://hub.test/x", { method: "POST", body: form });
      const raw = new Uint8Array(await req.arrayBuffer());
      return t.call("/api/feedback", { method: "POST", headers: { authorization: "Bearer test-admin-token", "content-type": req.headers.get("content-type")!, "content-length": String(raw.length) }, body: raw });
    };
    const res = await post({ fields: { name: "Tester", plan: "x" } }); // email is required, but a letter added by hand does not need it
    expect(res.status).toBe(201);
    expect((await letter(((await res.json()) as { id: number }).id)).fields).toEqual({ name: "Tester" });
    expect(await err(await post({ fields: { email: "bad" } }))).toEqual([400, "invalid field: email"]);
    expect((await letter(((await (await post({})).json()) as { id: number }).id)).fields).toBeNull();
  });
});

describe("checkFields", () => {
  const f = (key: string, extra: Partial<FormField> = {}): FormField => ({ key, label: null, type: "text", mode: "optional", source: "ask", ...extra });

  it("returns the kept values in the order of the form", () => {
    const r = checkFields({ b: "2", a: "1", z: "x" }, [f("a"), f("b"), f("c")], null);
    expect(r).toEqual({ ok: { a: "1", b: "2" } });
    expect(Object.keys((r as any).ok)).toEqual(["a", "b"]);
  });

  it("returns null when nothing is kept", () => {
    expect(checkFields(undefined, [f("a")], null)).toEqual({ ok: null });
    expect(checkFields({ a: "" }, [f("a")], { anonymous: true })).toEqual({ ok: null });
  });

  it("does not read a key from the prototype", () => {
    expect(checkFields({}, [f("constructor"), f("toString")], { anonymous: true })).toEqual({ ok: null });
  });

  it("enforces required only when asked to", () => {
    expect(checkFields({}, [f("a", { mode: "required" })], null)).toEqual({ ok: null });
    expect(checkFields({}, [f("a", { mode: "required" })], { anonymous: true })).toEqual({ status: 400, error: "missing field: a" });
  });
});
