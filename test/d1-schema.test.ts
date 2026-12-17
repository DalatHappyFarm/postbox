import { beforeEach, describe, expect, it } from "vitest";
import { PG, setup } from "./helpers.ts";

// The D1 schema (db/d1/0001_init.sql) must refuse what the Postgres one refuses; the Postgres side is "migration 0003" in triage.test.ts.
let t: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  t = await setup();
  await t.admin("/api/projects", { method: "POST", body: JSON.stringify({ slug: "other", name: "Other" }) });
  await t.insertFeedback({ text: "one" }); // 1
  await t.insertFeedback({ text: "two" }); // 2
  await t.insertFeedback({ text: "elsewhere", project: 2 }); // 3
});
const q = (sql: string) => t.db.query(sql);
const bad = (sql: string) => expect(q(sql), sql.slice(0, 80)).rejects.toThrow();
const json = (v: unknown) => `'${JSON.stringify(v)}'`;
const insert = (cols: string) => `insert into feedback (project_id, kind, text, text_lc, ${cols.split("=")[0]}) values (1, 'bug', 'x', 'x', ${cols.split("=")[1]})`;

describe.skipIf(PG)("D1 schema", () => {
  it("takes the valid values the API writes", async () => {
    await q(`update feedback set status = 'ready', priority = 0, labels = '["a-1","b"]', duplicate_of = 2 where id = 1`);
    await q(`update feedback set labels = '[]', priority = null where id = 1`);
    await q(`update feedback set labels = '["a","b","c","d","e","f","g","h"]' where id = 1`);
    await q(`update feedback set labels = '["${"x".repeat(32)}"]' where id = 1`);
    await q("delete from feedback where id = 2"); // on delete set null
    expect((await q("select duplicate_of from feedback where id = 1")).rows[0]).toEqual({ duplicate_of: null });
  });

  it("refuses bad status, priority, source, kind, platform and lengths", async () => {
    await bad("update feedback set status = 'bogus' where id = 1");
    await bad("update feedback set priority = 4 where id = 1");
    await bad("update feedback set priority = -1 where id = 1");
    await bad("update feedback set source = 'sms' where id = 1");
    await bad("update feedback set kind = 'rant' where id = 1");
    await bad("update feedback set platform = 'palm' where id = 1");
    await bad("update feedback set text = '' where id = 1");
    await bad(`update feedback set text = '${"x".repeat(10001)}' where id = 1`);
    await bad(`update feedback set note = '${"x".repeat(10001)}' where id = 1`);
    await bad(`update feedback set agent_note = '${"x".repeat(10001)}' where id = 1`);
    await bad(`update feedback set screen = '${"x".repeat(201)}' where id = 1`);
    await bad(`update feedback set url = '${"x".repeat(2001)}' where id = 1`);
    await bad("insert into feedback (project_id, kind, text) values (1, 'bug', 'no search copy')");
  });

  it("refuses bad labels: format per label, at most 8, a JSON array of text", async () => {
    for (const labels of [["Upper"], ["has space"], ["x".repeat(33)], ["a", "b", "c", "d", "e", "f", "g", "h", "i"], [""], [1], ["a,b"], ["é"]])
      await bad(`update feedback set labels = ${json(labels)} where id = 1`);
    await bad(`update feedback set labels = '{"a":1}' where id = 1`);
    await bad(`update feedback set labels = 'not json' where id = 1`);
    await bad(`update feedback set labels = null where id = 1`);
    await bad(insert(`labels=${json(["Bad"])}`));
  });

  it("refuses a duplicate of itself and of a letter in another project, on update and on insert", async () => {
    await bad("update feedback set duplicate_of = 1 where id = 1");
    await bad("update feedback set duplicate_of = 3 where id = 1");
    await bad(insert("duplicate_of=3"));
    await bad(insert("duplicate_of=99")); // no such letter
    await q("update feedback set duplicate_of = 2 where id = 1");
    await q(insert("duplicate_of=2"));
  });

  it("keeps the JSON columns to their size and shape limits", async () => {
    const entry = { kind: "error", message: "m", seconds_before: 1 };
    await q(`update feedback set logs = ${json(Array(100).fill(entry))}, marks = ${json(Array(9).fill({ selector: "a" }))}, trail = ${json(Array(10).fill(entry))}, element = ${json({ selector: "a" })} where id = 1`);
    await bad(`update feedback set logs = ${json(Array(101).fill(entry))} where id = 1`);
    await bad(`update feedback set logs = ${json([{ message: "x".repeat(400_001) }])} where id = 1`);
    await bad(`update feedback set logs = '{"a":1}' where id = 1`);
    await bad(`update feedback set marks = ${json(Array(10).fill({ selector: "a" }))} where id = 1`);
    await bad(`update feedback set marks = ${json([{ selector: "x".repeat(60_001) }])} where id = 1`);
    await bad(`update feedback set trail = ${json(Array(11).fill(entry))} where id = 1`);
    await bad(`update feedback set trail = ${json([{ name: "x".repeat(30_001) }])} where id = 1`);
    await bad(`update feedback set element = '[1]' where id = 1`);
    await bad(`update feedback set element = ${json({ selector: "x".repeat(2001) })} where id = 1`);
    await bad(`update feedback set marks = 'not json' where id = 1`);
  });

  it("refuses bad mailboxes: slug, name, key, origins; slug and key are unique", async () => {
    const insertProject = (slug: string, name = "N", key = "k".repeat(20)) => `insert into projects (slug, name, public_key) values ('${slug}', '${name}', '${key}')`;
    await q(insertProject("good-1", "N", "a".repeat(20)));
    for (const slug of ["Bad", "-a", "", "a b", "a_b", "x".repeat(41), "é"]) await bad(insertProject(slug, "N", `${slug.length}`.repeat(20)));
    await q(insertProject("x".repeat(40), "N", "b".repeat(20)));
    await bad(insertProject("ok", "", "c".repeat(20)));
    await bad(insertProject("ok", "x".repeat(101), "c".repeat(20)));
    await bad(insertProject("ok", "N", "short"));
    await bad(insertProject("good-1", "N", "d".repeat(20))); // slug taken
    await bad(insertProject("fresh", "N", "a".repeat(20))); // key taken
    await bad(`update projects set allowed_origins = ${json(Array.from({ length: 21 }, (_, n) => `https://s${n}.com`))} where id = 1`);
    await bad(`update projects set allowed_origins = 'null' where id = 1`);
  });

  it("deletes the images with the letter, keeps foreign keys, and never reuses an id", async () => {
    await q(`insert into attachments (feedback_id, position, kind, r2_key, bytes, content_type) values (1, 0, 'photo', 'demo/1/0.png', 8, 'image/png'), (1, 1, 'photo', 'demo/1/1.png', null, 'image/jpeg')`);
    await bad(`insert into attachments (feedback_id, position, kind, r2_key, content_type) values (1, 1, 'photo', 'again', 'image/png')`); // same position
    await bad(`insert into attachments (feedback_id, position, kind, r2_key, content_type) values (1, 2, 'photo', 'k', 'image/gif')`);
    await bad(`insert into attachments (feedback_id, position, kind, r2_key, content_type) values (99, 0, 'photo', 'k', 'image/png')`); // no such letter
    await bad("insert into feedback (project_id, kind, text, text_lc) values (99, 'bug', 'x', 'x')"); // no such mailbox
    await q("delete from feedback where id = 1");
    expect((await q("select cast(count(*) as int) as n from attachments")).rows[0]).toEqual({ n: 0 });
    await q("delete from feedback where id = 3");
    await q("insert into feedback (project_id, kind, text, text_lc) values (1, 'bug', 'later', 'later')");
    expect((await q("select max(id) as id from feedback")).rows[0]).toEqual({ id: 4 });
  });

  it("stamps timestamps as ISO text with milliseconds, in UTC", async () => {
    const [row] = (await q("select created_at, updated_at from feedback where id = 1")).rows as { created_at: string; updated_at: string }[];
    for (const v of [row.created_at, row.updated_at]) {
      expect(v).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      expect(Math.abs(Date.parse(v) - Date.now())).toBeLessThan(10_000);
    }
  });
});
