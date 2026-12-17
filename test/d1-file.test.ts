import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openD1 } from "../lib/d1-sqlite.ts";

// The Node entry keeps the D1 store in a SQLite file. These are the parts that a memory database does not show.
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "postbox-d1-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const REAL = new URL("../db/d1", import.meta.url).pathname;
const names = (sqlite: ReturnType<typeof openD1>["sqlite"]) => (sqlite.prepare("select name from schema_migrations order by name").all() as { name: string }[]).map((r) => r.name);

describe("a D1 store on a file", () => {
  it("applies every migration once, and a second open keeps the data and applies nothing", () => {
    const file = join(dir, "pb.db");
    const first = openD1(REAL, file);
    expect(names(first.sqlite)).toEqual(readdirSync(REAL).filter((f) => f.endsWith(".sql")).sort());
    first.sqlite.prepare("insert into projects (slug, name, public_key) values ('keep', 'Keep', 'pbk_' || hex(randomblob(10)))").run();
    first.sqlite.close();
    const second = openD1(REAL, file);
    expect(second.sqlite.prepare("select slug from projects").all().map((r) => r.slug)).toEqual(["keep"]);
    expect(names(second.sqlite)).toHaveLength(readdirSync(REAL).filter((f) => f.endsWith(".sql")).length);
    expect(second.sqlite.prepare("pragma journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(second.sqlite.prepare("pragma foreign_keys").get()).toEqual({ foreign_keys: 1 });
  });

  it("applies a migration that is new on the next start, in order", () => {
    const migrations = join(dir, "m");
    const file = join(dir, "pb.db");
    mkdirSync(migrations);
    writeFileSync(join(migrations, "0001_a.sql"), "create table a (id integer primary key);");
    openD1(migrations, file).sqlite.close();
    writeFileSync(join(migrations, "0002_b.sql"), "create table b (id integer primary key);");
    const { sqlite } = openD1(migrations, file);
    expect(names(sqlite)).toEqual(["0001_a.sql", "0002_b.sql"]);
    expect(sqlite.prepare("select name from sqlite_master where name in ('a', 'b') order by name").all().map((r) => r.name)).toEqual(["a", "b"]);
  });

  it("a migration that fails leaves nothing of itself behind, and the error reaches the caller", () => {
    const migrations = join(dir, "m");
    const file = join(dir, "pb.db");
    mkdirSync(migrations);
    writeFileSync(join(migrations, "0001_a.sql"), "create table a (id integer primary key);");
    writeFileSync(join(migrations, "0002_bad.sql"), "create table b (id integer primary key); insert into missing values (1);");
    expect(() => openD1(migrations, file)).toThrow(/missing/);
    writeFileSync(join(migrations, "0002_bad.sql"), "create table b (id integer primary key);");
    const { sqlite } = openD1(migrations, file);
    expect(names(sqlite)).toEqual(["0001_a.sql", "0002_bad.sql"]); // table b was rolled back, so the fixed file ran without "already exists"
  });
});
