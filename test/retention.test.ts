import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JPEG, jpeg, png, setup } from "./helpers.ts";

const DAY = 86_400_000;
let t: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { t = await setup(); });
afterEach(() => vi.restoreAllMocks());

/** A letter with a screenshot, a photo and a thumb: three R2 objects (`demo/<id>/0.png`, `1.png`, `thumb.jpg`). */
const withImages = async (text: string) =>
  ((await (await t.submitForm({ text }, [{ field: "screenshot", bytes: png() }, { field: "photo", bytes: png(4) }, { field: "thumb", bytes: jpeg() }])).json()) as { id: number }).id;
const keysOf = (id: number) => [`demo/${id}/0.png`, `demo/${id}/1.png`, `demo/${id}/thumb.jpg`];
const left = () => [...t.store.keys()].sort();
/** Any submit runs the housekeeping; the purge itself finishes after the response, so wait for it. */
const trigger = async () => { await t.submit({ text: "trigger" }); await t.settle(); };
const purgedIds = async () => ((await t.db.query("select id from feedback where images_purged_at is not null order by id")).rows as { id: number }[]).map((r) => Number(r.id));
const prune = (limit = 200) => t.dbStore.prune({ logAgeMs: DAY, closedAgeMs: 180 * DAY, imageAgeMs: 90 * DAY, limit });

describe("images are deleted 90 days after the letter came in", () => {
  it("deletes the old images and keeps the recent ones; the letters stay and show their images as gone", async () => {
    const [old, open, recent] = [await withImages("old"), await withImages("old and still open"), await withImages("recent")];
    await t.db.query(`update feedback set status = 'ready' where id = ${open}`);
    await t.age("feedback", "created_at", 91 * DAY, `id in (${old}, ${open})`);
    await t.age("feedback", "created_at", 89 * DAY, `id = ${recent}`);
    await trigger();
    expect(left()).toEqual(keysOf(recent).sort());
    expect(await purgedIds()).toEqual([old, open]);
    // the rows and attachment rows stay; fetching an image answers 404, which the dashboard and the brief show as gone
    const letter = (await (await t.admin(`/api/feedback/${old}`)).json()) as any;
    expect(letter).toMatchObject({ id: old, attachment_count: 2, has_thumb: true });
    expect(letter.attachments).toHaveLength(2);
    for (const path of ["/attachments/0", "/attachments/1", "/thumb"]) expect((await t.admin(`/api/feedback/${old}${path}`)).status, path).toBe(404);
    for (const path of ["/attachments/0", "/attachments/1", "/thumb"]) expect((await t.admin(`/api/feedback/${recent}${path}`)).status, path).toBe(200);
  });

  it("does the work once: a letter that was purged is not selected again", async () => {
    const id = await withImages("old");
    await t.age("feedback", "created_at", 91 * DAY, `id = ${id}`);
    await trigger();
    expect(left()).toEqual([]);
    expect(await prune()).toEqual({ keys: [], purged: [] });
    // a letter without images is never selected
    const plain = ((await (await t.submit({ text: "plain" })).json()) as { id: number }).id;
    await t.age("feedback", "created_at", 91 * DAY, `id = ${plain}`);
    expect(await prune()).toEqual({ keys: [], purged: [] });
  });

  it("works on at most `limit` letters per call, oldest first", async () => {
    const ids = [await withImages("a"), await withImages("b"), await withImages("c")];
    await t.age("feedback", "created_at", 91 * DAY);
    const first = await prune(2);
    expect(first.purged).toEqual(ids.slice(0, 2));
    expect(first.keys.sort()).toEqual([...keysOf(ids[0]), ...keysOf(ids[1])].sort());
    await t.dbStore.markPurged(first.purged);
    const second = await prune(2);
    expect(second.purged).toEqual([ids[2]]);
    expect(second.keys.sort()).toEqual(keysOf(ids[2]).sort());
    await t.dbStore.markPurged(second.purged);
    expect(await prune(2)).toEqual({ keys: [], purged: [] });
    expect(await purgedIds()).toEqual(ids);
  });

  it("tries again on the next submit when the R2 delete fails", async () => {
    const id = await withImages("old");
    await t.age("feedback", "created_at", 91 * DAY, `id = ${id}`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    t.hooks.failDelete = () => true;
    await trigger();
    expect(left()).toEqual(keysOf(id).sort());
    expect(await purgedIds()).toEqual([]);
    expect(log).toHaveBeenCalledWith("image purge failed:", "r2 down");
    t.hooks.failDelete = () => false;
    await trigger();
    expect(left()).toEqual([]);
    expect(await purgedIds()).toEqual([id]);
  });

  it("sends the keys in calls of at most 1000", async () => {
    const id = await withImages("many images");
    const extra = Array.from({ length: 1100 }, (_, i) => i + 2);
    await t.db.query(`insert into attachments (feedback_id, position, kind, r2_key, bytes, content_type) values ${extra.map((p) => `(${id}, ${p}, 'photo', 'demo/${id}/${p}.png', 1, 'image/png')`).join(", ")}`);
    for (const p of extra) t.store.set(`demo/${id}/${p}.png`, new Uint8Array(1));
    await t.age("feedback", "created_at", 91 * DAY, `id = ${id}`);
    const sizes: number[] = [];
    const shots = t.env.SHOTS!;
    const del = shots.delete.bind(shots);
    shots.delete = async (keys) => { sizes.push([keys].flat().length); return del(keys); };
    await trigger();
    expect(sizes).toEqual([1000, 103]); // 2 images + 1100 extra + the thumb
    expect(left()).toEqual([]);
  });
});

describe("closed letters", () => {
  it("are deleted 180 days after they were closed, and their images with them", async () => {
    const [closed, recent] = [await withImages("closed long ago"), await withImages("closed lately")];
    await t.db.query(`update feedback set status = 'done' where id in (${closed}, ${recent})`);
    await t.age("feedback", "updated_at", 181 * DAY, `id = ${closed}`);
    await t.age("feedback", "created_at", 181 * DAY, `id = ${closed}`);
    await trigger();
    expect(left()).toEqual(keysOf(recent).sort());
    expect((await t.db.query("select id from feedback order by id")).rows.map((r: any) => Number(r.id))).toEqual([recent, recent + 1]);
    expect((await t.db.query("select cast(count(*) as int) as n from attachments where feedback_id = " + closed)).rows[0]).toEqual({ n: 0 });
  });

  it("are deleted at most `limit` per call; the keys of images that were purged already are not asked for again", async () => {
    const ids = [await withImages("a"), await withImages("b"), await withImages("c")];
    await t.db.query("update feedback set status = 'wont_fix'");
    await t.age("feedback", "updated_at", 181 * DAY);
    await t.age("feedback", "created_at", 181 * DAY);
    await t.dbStore.markPurged([ids[0]]);
    const first = await prune(2); // deletes a and b; a has no keys left to delete. c stays this call, and its images are old
    expect(first.keys.sort()).toEqual([...keysOf(ids[1]), ...keysOf(ids[2])].sort());
    expect(first.purged).toEqual([ids[2]]);
    await t.dbStore.markPurged(first.purged);
    expect(await prune(2)).toEqual({ keys: [], purged: [] }); // deletes c: its images are purged already
    expect((await t.db.query("select cast(count(*) as int) as n from feedback")).rows[0]).toEqual({ n: 0 });
  });
});

it("a letter sent as JSON with a recent date keeps its image", async () => {
  const id = ((await (await t.submit({ text: "json", screenshot: JPEG })).json()) as { id: number }).id;
  await trigger();
  expect(left()).toEqual([`demo/${id}/0.jpg`]);
});
