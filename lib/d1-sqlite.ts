// A stand-in for the D1 binding on Node's built-in SQLite, with the part of the D1 API that lib/store-d1.ts uses.
// The tests use it in memory, and the Node entry (server/node.ts) uses it on a file (SQLITE_PATH).
// It follows real D1 where it matters: all() gives { results }, run() gives { meta: { changes, last_row_id } }, a batch is one
// transaction that rolls back on the first error, foreign keys are on, a statement binds at most 100 values and bind() refuses
// undefined and booleans, and errors start with "D1_ERROR".
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

const MAX_PARAMS = 100;

/** Opens `file` (or a fresh memory database) and applies the migrations in `dir` that it has not seen, in order. */
export function openD1(dir = new URL("../db/d1", import.meta.url).pathname, file = ":memory:") {
  const sqlite = new DatabaseSync(file);
  sqlite.exec("pragma foreign_keys = on");
  if (file !== ":memory:") sqlite.exec("pragma journal_mode = wal");
  sqlite.exec("create table if not exists schema_migrations (name text primary key)");
  const done = new Set(sqlite.prepare("select name from schema_migrations").all().map((r) => r.name));
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    sqlite.exec("begin"); // a failed file leaves nothing behind
    try {
      sqlite.exec(readFileSync(join(dir, f), "utf8"));
      sqlite.prepare("insert into schema_migrations (name) values (?)").run(f);
      sqlite.exec("commit");
    } catch (e) {
      sqlite.exec("rollback");
      throw e;
    }
  }
  const counter = { statements: 0 };

  const wrap = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      throw new Error(`D1_ERROR: ${e instanceof Error ? e.message : String(e)}: SQLITE_ERROR`);
    }
  };
  const meta = () => {
    const m = sqlite.prepare("select changes() as changes, last_insert_rowid() as last_row_id").get() as { changes: number; last_row_id: number };
    return { changes: m.changes, last_row_id: m.last_row_id };
  };
  const exec = (sql: string, params: unknown[]) => {
    const slots = sql.replace(/'[^']*'/g, "").split("?").length - 1; // SQLite would read a missing value as NULL; D1 refuses
    if (slots !== params.length) throw new Error(`D1_ERROR: Wrong number of parameter bindings (${params.length} for ${slots})`);
    const rows = wrap(() => sqlite.prepare(sql).all(...(params as SQLInputValue[]))).map((r) => ({ ...r }));
    return { success: true, results: rows, meta: /^\s*select/i.test(sql) ? { changes: 0, last_row_id: 0 } : meta() };
  };

  class Statement {
    readonly sql: string;
    readonly params: unknown[];
    constructor(sql: string, params: unknown[] = []) { // no parameter properties: Node's type stripping (server/node.ts) refuses them
      this.sql = sql;
      this.params = params;
    }
    bind(...params: unknown[]) {
      if (params.length > MAX_PARAMS) throw new Error(`D1_ERROR: too many SQL variables (${params.length} > ${MAX_PARAMS})`);
      for (const p of params) if (p === undefined || typeof p === "boolean") throw new Error(`D1_TYPE_ERROR: Type '${typeof p}' not supported for value '${p}'`);
      return new Statement(this.sql, params);
    }
    async all() { return exec(this.sql, this.params); }
    async run() { return { ...exec(this.sql, this.params), results: [] }; }
    async first(col?: string) {
      const r = exec(this.sql, this.params).results[0] ?? null;
      return col === undefined || r === null ? r : r[col];
    }
  }

  const d1 = {
    prepare(sql: string) {
      counter.statements++;
      return new Statement(sql);
    },
    async batch(stmts: Statement[]) {
      sqlite.exec("begin");
      try {
        const out = stmts.map((s) => exec(s.sql, s.params));
        sqlite.exec("commit");
        return out;
      } catch (e) {
        sqlite.exec("rollback");
        throw e;
      }
    },
  };
  return { d1: d1 as unknown as D1Database, sqlite, counter };
}
