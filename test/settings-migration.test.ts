import { PGlite } from "@electric-sql/pglite";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../lib/migrate.ts";
import { parseStored } from "../lib/settings.ts";
import { PG } from "./helpers.ts";

// Migration 0018 (Postgres) and 0006 (D1) move allowed_origins into the settings document, for the mailboxes that exist.
const MIGRATIONS = new URL("../db/migrations", import.meta.url).pathname;
const D1 = new URL("../db/d1", import.meta.url).pathname;
const temp = mkdtempSync(join(tmpdir(), "postbox-migration-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const origins = ["https://shop.example.com", "http://localhost:*"];
const key = (n: number) => `pbk_${String(n).repeat(24)}`;

describe.skipIf(!PG)("Postgres 0018_settings", () => {
  const before = async () => {
    const dir = join(temp, "pg");
    for (const f of readdirSync(MIGRATIONS).filter((x) => x < "0018")) cpSync(join(MIGRATIONS, f), join(dir, f));
    const db = new PGlite();
    const migrate = { query: async (text: string, params?: unknown[]) => (params ? db.query(text, params) : { rows: (await db.exec(text)).flatMap((r) => r.rows) }) };
    await applyMigrations(migrate, dir);
    return { db, migrate };
  };

  it("moves allowed_origins into settings.access.allowedOrigins, keeps the column, and gives every mailbox a version", async () => {
    const { db, migrate } = await before();
    await db.query("insert into projects (slug, name, public_key, allowed_origins) values ('a', 'A', $1, $2), ('b', 'B', $3, '{}')", [key(1), origins, key(2)]);
    expect(await applyMigrations(migrate, MIGRATIONS)).toContain("0018_settings.sql"); // later migrations run too
    const rows = (await db.query<any>("select slug, settings, allowed_origins from projects order by slug")).rows;
    expect(rows.map((r) => r.settings)).toEqual([{ version: 1, access: { allowedOrigins: origins } }, { version: 1, access: { allowedOrigins: [] } }]);
    expect(rows[0].allowed_origins).toEqual(origins);
    expect(parseStored(rows[0].settings, rows[0].allowed_origins).access.allowedOrigins).toEqual(origins);
  });

  it("a mailbox created afterwards starts with an empty document, and the column only takes an object under 512 KB", async () => {
    const { db, migrate } = await before();
    await applyMigrations(migrate, MIGRATIONS);
    await db.query("insert into projects (slug, name, public_key) values ('c', 'C', $1)", [key(3)]);
    expect((await db.query<any>("select settings from projects")).rows[0].settings).toEqual({});
    for (const value of ["'[]'", "'7'", "'null'", `'{"a":"${"x".repeat(524_288)}"}'`]) await expect(db.exec(`update projects set settings = ${value}::jsonb`), value.slice(0, 20)).rejects.toThrow();
    await db.exec(`update projects set settings = '{"a":"b"}'`);
  });
});

describe.skipIf(PG)("D1 0006_settings", () => {
  const before = () => {
    const db = new DatabaseSync(":memory:");
    for (const f of readdirSync(D1).filter((x) => x < "0006").sort()) db.exec(readFileSync(join(D1, f), "utf8"));
    return db;
  };
  const migrate = (db: DatabaseSync) => db.exec(readFileSync(join(D1, "0006_settings.sql"), "utf8"));

  it("moves allowed_origins into settings.access.allowedOrigins, keeps the column, and gives every mailbox a version", () => {
    const db = before();
    db.prepare("insert into projects (slug, name, public_key, allowed_origins) values ('a', 'A', ?, ?), ('b', 'B', ?, '[]')").run(key(1), JSON.stringify(origins), key(2));
    migrate(db);
    const rows = db.prepare("select slug, settings, allowed_origins from projects order by slug").all() as any[];
    expect(rows.map((r) => JSON.parse(r.settings))).toEqual([{ version: 1, access: { allowedOrigins: origins } }, { version: 1, access: { allowedOrigins: [] } }]);
    expect(JSON.parse(rows[0].allowed_origins)).toEqual(origins);
    expect(parseStored(rows[0].settings, JSON.parse(rows[0].allowed_origins)).access.allowedOrigins).toEqual(origins);
  });

  it("a mailbox created afterwards starts with an empty document, and the column only takes a JSON object under 512 KB", () => {
    const db = before();
    migrate(db);
    db.prepare("insert into projects (slug, name, public_key) values ('c', 'C', ?)").run(key(3));
    expect((db.prepare("select settings from projects").get() as any).settings).toBe("{}");
    for (const value of ["[]", "7", "null", "not json", JSON.stringify({ a: "x".repeat(524_288) })])
      expect(() => db.prepare("update projects set settings = ?").run(value), value.slice(0, 20)).toThrow();
    db.prepare("update projects set settings = ?").run('{"a":"b"}');
  });
});
