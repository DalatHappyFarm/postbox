import { beforeEach, describe, expect, it } from "vitest";
import { ipGroup } from "../lib/ip.ts";
import { hex, sha256 } from "../lib/secure.ts";
import { JPEG, PG, PNG, TOKEN, setup } from "./helpers.ts";

let t: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { t = await setup(); });

describe("submit", () => {
  it("stores feedback and the image", async () => {
    const res = await t.submit({ kind: "bug", text: " button broken ", screen: "Home", platform: "ios", build: "12", screenshot: JPEG });
    expect(res.status).toBe(201);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const { id } = (await res.json()) as { id: number };
    expect([...t.store.keys()]).toEqual([`demo/${id}/0.jpg`]);
    const item = await (await t.admin(`/api/feedback/${id}`)).json();
    expect(item).toMatchObject({ id, project: "demo", kind: "bug", text: "button broken", status: "new", screen: "Home", attachment_count: 1, has_thumb: false, attachments: [{ position: 0, kind: "screenshot", bytes: Buffer.from(JPEG, "base64").length, content_type: "image/jpeg" }] });
    expect(item).not.toHaveProperty("screenshot_key");
    const shot = await t.admin(`/api/feedback/${id}/screenshot`);
    expect(shot.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await shot.arrayBuffer()).toString("base64")).toBe(JPEG);
  });

  it("accepts png without image fields", async () => {
    const { id } = (await (await t.submit({ text: "idea", kind: "idea", screenshot: PNG })).json()) as { id: number };
    expect(t.store.has(`demo/${id}/0.png`)).toBe(true);
    expect((await t.submit({ text: "plain" })).status).toBe(201);
  });

  it("rejects missing and wrong keys", async () => {
    expect((await t.call("/api/submit", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await t.submit({ text: "x" }, { "x-project-key": "nope" })).status).toBe(401);
  });

  it("sends nosniff and a deny-all CSP with every JSON answer, refusals and admin data alike", async () => {
    for (const res of [await t.submit({ text: "x" }, { "x-project-key": "nope" }), await t.admin("/api/feedback"), await t.call("/api/limits")]) {
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
    }
  });

  it("rejects bad text, kind and oversize text", async () => {
    expect((await t.submit({ text: "x".repeat(4001) })).status).toBe(413);
    expect((await t.submit({ text: "  " })).status).toBe(400);
    expect((await t.submit({ text: "x", kind: "rant" })).status).toBe(400);
    expect((await t.submit({ text: "x", platform: "palm" })).status).toBe(400);
    expect((await t.call("/api/submit", { method: "POST", headers: { "x-project-key": t.key, "content-length": "8" }, body: "not json" })).status).toBe(400);
  });

  it("rejects oversize and non-image screenshots", async () => {
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(5 * 1024 * 1024)]).toString("base64");
    expect((await t.submit({ text: "x", screenshot: big })).status).toBe(413);
    expect((await t.submit({ text: "x", screenshot: Buffer.from("GIF89a....").toString("base64") })).status).toBe(415);
    expect((await t.submit({ text: "x", screenshot: "%%%not base64" })).status).toBe(400);
    expect((await t.db.query("select cast(count(*) as int) as n from feedback")).rows[0]).toEqual({ n: 0 });
  });

  it("rate limits per ip and device header", async () => {
    for (let i = 0; i < 20; i++) expect((await t.submit({ text: "x" }, { "x-device-id": "d1" })).status).toBe(201);
    expect((await t.submit({ text: "x" }, { "x-device-id": "d1" })).status).toBe(429);
    expect((await t.submit({ text: "x" }, { "x-device-id": "d2" })).status).toBe(201);
  });

  it("rate limits per ip whatever device id is sent", async () => {
    const ip = hex(await sha256("1.1.1.1"));
    await t.logSubmits(100, ip);
    expect((await t.submit({ text: "x" }, { "x-device-id": "fresh-device" })).status).toBe(429);
    expect((await t.submit({ text: "x" }, { "cf-connecting-ip": "2.2.2.2" })).status).toBe(201); // another address still sends
  });

  it("counts an IPv6 caller by its /64, and an IPv4-mapped address as the IPv4 address", async () => {
    await t.logSubmits(100, hex(await sha256(ipGroup("2001:db8::1"))));
    expect((await t.submit({ text: "x" }, { "cf-connecting-ip": "2001:db8::ffff:ffff:ffff:ffff" })).status).toBe(429); // same /64, other address
    expect((await t.submit({ text: "x" }, { "cf-connecting-ip": "2001:0db8:0:0:1:2:3:4", "x-device-id": "other" })).status).toBe(429);
    expect((await t.submit({ text: "x" }, { "cf-connecting-ip": "2001:db8:0:1::1" })).status).toBe(201); // next /64
    await t.logSubmits(100, hex(await sha256("1.1.1.1")));
    expect((await t.submit({ text: "x" }, { "cf-connecting-ip": "::ffff:1.1.1.1", "x-device-id": "mapped" })).status).toBe(429);
  });

  it("the device hash uses the grouped address too", async () => {
    await t.submit({ text: "a" }, { "cf-connecting-ip": "2001:db8::1", "x-device-id": "d1" });
    await t.submit({ text: "b" }, { "cf-connecting-ip": "2001:db8::2", "x-device-id": "d1" });
    const rows = (await t.db.query("select reporter_hash from feedback order by id")).rows as { reporter_hash: string }[];
    expect(rows[0].reporter_hash).toBe(rows[1].reporter_hash);
    expect(rows[0].reporter_hash).toBe(hex(await sha256(`${ipGroup("2001:db8::1")}|d1`)));
  });

  it("rate limits per project", async () => {
    await t.logSubmits(200);
    expect((await t.submit({ text: "x" })).status).toBe(429);
  });

  it("refuses a submit when the mailbox holds MAX_NEW_LETTERS unread letters, before it reads the body", async () => {
    const env = { ...t.env, MAX_NEW_LETTERS: "2" };
    const body = JSON.stringify({ text: "x" });
    const send = (e = env) => t.call("/api/submit", { method: "POST", headers: { "x-project-key": t.key, "content-length": String(body.length) }, body }, e);
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(201);
    const full = await send();
    expect(full.status).toBe(429);
    expect(await full.json()).toEqual({ error: "mailbox full" });
    expect(full.headers.get("access-control-allow-origin")).toBe("*");
    // a body that would be refused otherwise is never read
    expect((await t.call("/api/submit", { method: "POST", headers: { "x-project-key": t.key }, body: "x" }, env)).status).toBe(429);
    // letters that left "new" make room again; another mailbox is not affected
    await t.admin("/api/feedback/1", { method: "PATCH", body: JSON.stringify({ status: "doing" }) });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(429);
    expect((await send({ ...t.env, MAX_NEW_LETTERS: "bad" })).status).toBe(201); // invalid value: default 1000
  });

  it("does not cap the owner's own add-letter route", async () => {
    await t.submit({ text: "x" });
    const form = new FormData();
    form.set("meta", JSON.stringify({ project: "demo", text: "by hand" }));
    const req = new Request("https://hub.test/x", { method: "POST", body: form });
    const raw = new Uint8Array(await req.arrayBuffer());
    const res = await t.call("/api/feedback", { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": req.headers.get("content-type")!, "content-length": String(raw.length) }, body: raw }, { ...t.env, MAX_NEW_LETTERS: "1" });
    expect(res.status).toBe(201);
  });

  it("answers CORS preflight", async () => {
    const res = await t.call("/api/submit", { method: "OPTIONS" });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-headers")).toContain("x-project-key");
  });
});

describe("admin", () => {
  it("requires the bearer token", async () => {
    for (const path of ["/api/feedback", "/api/feedback/1", "/api/projects", "/api/feedback/1/screenshot"]) {
      expect((await t.call(path)).status).toBe(401);
      expect((await t.call(path, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
      expect((await t.call(path, { headers: { authorization: TOKEN } })).status).toBe(401);
    }
    expect((await t.call("/api/feedback/1", { method: "PATCH", body: "{}" })).status).toBe(401);
    expect((await t.call("/api/feedback", { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
  });

  it("answers 500 when the token is not configured", async () => {
    const res = await t.call("/api/feedback", { headers: { authorization: "Bearer " } }, { ...t.env, ADMIN_TOKEN: undefined });
    expect(res.status).toBe(500);
  });

  it("lists with filters, order and cursor", async () => {
    await t.admin("/api/projects", { method: "POST", body: JSON.stringify({ slug: "other", name: "Other" }) });
    const other = (await (await t.admin("/api/projects")).json()) as { slug: string; public_key: string }[];
    const k2 = other.find((p) => p.slug === "other")!.public_key;
    await t.submit({ text: "a", kind: "bug" });
    await t.submit({ text: "b", kind: "idea" });
    await t.submit({ text: "c", kind: "bug" }, { "x-project-key": k2 });
    await t.admin("/api/feedback/1", { method: "PATCH", body: JSON.stringify({ status: "done" }) });

    const get = async (q: string) => (await (await t.admin("/api/feedback" + q)).json()) as { items: { id: number }[]; next_cursor: string | null };
    expect((await get("")).items.map((i) => i.id)).toEqual([3, 2, 1]);
    expect((await get("?project=demo")).items.map((i) => i.id)).toEqual([2, 1]);
    expect((await get("?kind=bug")).items.map((i) => i.id)).toEqual([3, 1]);
    expect((await get("?status=done")).items.map((i) => i.id)).toEqual([1]);
    expect((await get("?project=demo&status=new&kind=idea")).items.map((i) => i.id)).toEqual([2]);
    const page = await get("?limit=2");
    expect(page.items.map((i) => i.id)).toEqual([3, 2]);
    expect(page.next_cursor).toBe("2");
    const next = await get("?limit=2&cursor=2");
    expect(next.items.map((i) => i.id)).toEqual([1]);
    expect(next.next_cursor).toBeNull();
    expect((await t.admin("/api/feedback?status=bogus")).status).toBe(400);
  });

  it("patches status and note independently", async () => {
    const { id } = (await (await t.submit({ text: "x" })).json()) as { id: number };
    const patch = (b: object) => t.admin(`/api/feedback/${id}`, { method: "PATCH", body: JSON.stringify(b) });
    expect(await (await patch({ status: "doing" })).json()).toMatchObject({ status: "doing", note: null });
    expect(await (await patch({ note: "looking" })).json()).toMatchObject({ status: "doing", note: "looking" });
    expect(await (await patch({ status: "done", note: null })).json()).toMatchObject({ status: "done", note: null });
    expect((await patch({ status: "bogus" })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    expect((await t.admin("/api/feedback/999", { method: "PATCH", body: JSON.stringify({ status: "done" }) })).status).toBe(404);
  });

  it("creates projects and rejects duplicates", async () => {
    const res = await t.admin("/api/projects", { method: "POST", body: JSON.stringify({ slug: "web-1", name: "Web" }) });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { public_key: string }).public_key).toMatch(/^pbk_[0-9a-f]{48}$/);
    expect((await t.admin("/api/projects", { method: "POST", body: JSON.stringify({ slug: "web-1", name: "Web" }) })).status).toBe(409);
    expect((await t.admin("/api/projects", { method: "POST", body: JSON.stringify({ slug: "Bad Slug", name: "x" }) })).status).toBe(400);
  });

  it("answers 404 when there is no screenshot", async () => {
    const { id } = (await (await t.submit({ text: "x" })).json()) as { id: number };
    expect((await t.admin(`/api/feedback/${id}/screenshot`)).status).toBe(404);
    expect((await t.admin(`/api/feedback/${id}/thumb`)).status).toBe(404);
    expect((await t.admin(`/api/feedback/${id}/attachments/0`)).status).toBe(404);
  });
});

it("sql constraints back up the code", async () => {
  // The D1 table also wants the lowercase copy of the text (db/d1/0001_init.sql); the first insert shows each of the others fails for its own value.
  const insert = (kind: string, text: string, status: string) =>
    t.db.query(`insert into feedback (project_id, kind, text, status${PG ? "" : ", text_lc"}) values (1, '${kind}', '${text}', '${status}'${PG ? "" : `, '${text}'`})`);
  await insert("bug", "x", "new");
  await expect(insert("bug", "", "new")).rejects.toThrow();
  await expect(insert("rant", "x", "new")).rejects.toThrow();
  await expect(insert("bug", "x", "open")).rejects.toThrow();
});

it("deletes handled feedback 180 days after it was closed, on the next submit", async () => {
  const ids = [];
  for (const text of ["old done", "old open", "recent done"]) ids.push(((await (await t.submit({ text })).json()) as { id: number }).id);
  await t.db.query(`update feedback set status = 'done' where id in (${ids[0]}, ${ids[2]})`);
  await t.age("feedback", "updated_at", 181 * 86_400_000, `id in (${ids[0]}, ${ids[1]})`);
  await t.submit({ text: "trigger" });
  const left = (await t.db.query<{ id: number }>("select cast(id as int) as id from feedback order by id")).rows.map((r) => r.id);
  expect(left).toEqual([ids[1], ids[2], ids[2] + 1]);
});
