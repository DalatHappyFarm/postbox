// Cloudflare D1 (SQLite) backend of the Store; the schema is db/d1/*.sql. Only the D1 API is used: prepare().bind(), all(), batch().
// A batch runs in one transaction (SQLite has no data-modifying CTEs), and one statement binds at most 100 values,
// so a list of ids goes in as one JSON string read with json_each.
import { DbConflict, DbInvalid, collectImages, likeEscape, type Row, type Store } from "./store.ts";
import { parseStored } from "./settings.ts";

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
/** The time `ms` ago as the ISO text the columns hold; text order is time order. A negative `ms` is in the future. */
const iso = (ms: number) => new Date(Date.now() - ms).toISOString();
// SQLite lower() and LIKE fold only ASCII ("Đơn" would not meet "đơn"), so search runs on copies lowercased here.
const lc = (v: string | null | undefined) => (v == null ? null : v.toLowerCase());
const parse = (v: string | null) => (v === null ? null : JSON.parse(v));
const where = (conds: string[]) => (conds.length ? ` where ${conds.join(" and ")}` : "");

const LETTER_COLUMNS = `f.id, p.slug as project, f.kind, f.text, f.status, f.note, f.agent_note, f.facts_confirmed, f.priority, f.labels, f.duplicate_of, f.source, f.screen, f.app_version, f.build, f.platform, f.device, f.os, f.locale, f.url, f.attachment_count, (f.thumb_key is not null) as has_thumb, f.created_at, f.updated_at`;
const asLetter = (r: Row): Row => ({ ...r, labels: JSON.parse(r.labels), has_thumb: !!r.has_thumb, facts_confirmed: !!r.facts_confirmed });

function mapError(e: unknown) {
  const m = e instanceof Error ? e.message : String(e);
  if (/UNIQUE constraint failed/.test(m)) return new DbConflict(m);
  if (/CHECK constraint failed/.test(m)) return new DbInvalid(m); // column checks and the triggers of db/d1/0001_init.sql
  return e;
}

export function d1Store(db: D1Database): Store {
  const st = (sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p);
  const guard = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      throw mapError(e);
    }
  };
  const all = (sql: string, ...p: unknown[]): Promise<Row[]> => guard(async () => (await st(sql, ...p).all<Row>()).results);
  const one = async (sql: string, ...p: unknown[]): Promise<Row | null> => (await all(sql, ...p))[0] ?? null;
  const run = (sql: string, ...p: unknown[]) => guard(() => st(sql, ...p).run());
  const batch = (stmts: D1PreparedStatement[]) => guard(() => db.batch<Row>(stmts));

  return {
    async projectByKey(key) {
      const r = await one("select id, slug, name, allowed_origins, settings from projects where public_key = ?", key);
      return r && { id: r.id, slug: r.slug, name: r.name, settings: parseStored(r.settings, JSON.parse(r.allowed_origins)) };
    },
    async projectBySlug(slug) {
      return (await one("select id, slug from projects where slug = ?", slug)) as { id: number; slug: string } | null;
    },
    async rateCounts(reporter, ip, projectId, ageMs) {
      const r = await one(`select count(*) filter (where reporter_hash = ?) as device, count(*) filter (where ip_hash = ?) as ip, count(*) filter (where project_id = ?) as project
        from submit_log where created_at > ? and (reporter_hash = ? or ip_hash = ? or project_id = ?)`, reporter, ip, projectId, iso(ageMs), reporter, ip, projectId);
      return r as { device: number; ip: number; project: number };
    },
    async logSubmit(projectId, reporter, ip) {
      await run("insert into submit_log (project_id, reporter_hash, ip_hash) values (?, ?, ?)", projectId, reporter, ip);
    },
    async prune({ logAgeMs, closedAgeMs, imageAgeMs, limit }) {
      // The days come from the mailbox settings: a value that is not a number in range means the default (the bound seconds).
      // The time is bound too, so the cutoffs follow the same clock as the code. Parentheses: in SQLite || binds tighter than *.
      const before = (days: string, lo: number, hi: number) => `strftime('%Y-%m-%dT%H:%M:%fZ', ?, '-' || coalesce(case when json_type(p.settings, '$.privacy.${days}') in ('integer', 'real')
        and json_extract(p.settings, '$.privacy.${days}') between ${lo} and ${hi} then json_extract(p.settings, '$.privacy.${days}') * 86400 end, ?) || ' seconds')`;
      const now = new Date().toISOString();
      // One batch (one transaction): the keys are read before the delete (the attachment rows go with the letters).
      const old = `select f.id from feedback f join projects p on p.id = f.project_id where f.status in ('done', 'wont_fix', 'duplicate')
        and f.updated_at < ${before("closedLetterRetentionDays", 30, 730)} order by f.id limit ?`;
      const closed = [now, closedAgeMs / 1000, limit];
      const [, keys, , rows] = await batch([
        st("delete from submit_log where created_at < ?", iso(logAgeMs)),
        st(`select a.r2_key as k from attachments a join feedback f on f.id = a.feedback_id where f.id in (${old}) and f.images_purged_at is null
          union all select thumb_key from feedback where id in (${old}) and thumb_key is not null and images_purged_at is null`, ...closed, ...closed),
        st(`delete from feedback where id in (${old})`, ...closed),
        st(`select f.id, f.thumb_key, a.r2_key from feedback f left join attachments a on a.feedback_id = f.id
          where f.id in (select f2.id from feedback f2 join projects p on p.id = f2.project_id where f2.created_at < ${before("imageRetentionDays", 1, 365)}
            and f2.images_purged_at is null and f2.attachment_count > 0 order by f2.id limit ?)`, now, imageAgeMs / 1000, limit),
      ]);
      return collectImages(keys.results.map((r) => r.k), rows.results);
    },
    async markPurged(ids) {
      await run(`update feedback set images_purged_at = ${NOW} where id in (select value from json_each(?))`, JSON.stringify(ids));
    },
    async insertLetter(l) {
      const r = await one(`insert into feedback (project_id, kind, text, text_lc, screen, app_version, build, platform, device, os, locale, url, reporter_hash, source, logs, marks, trail, fields)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id`,
      l.project_id, l.kind, l.text, l.text.toLowerCase(), l.screen, l.app_version, l.build, l.platform, l.device, l.os, l.locale, l.url, l.reporter_hash, l.source,
      l.logs ? JSON.stringify(l.logs) : null, l.marks ? JSON.stringify(l.marks) : null, l.trail ? JSON.stringify(l.trail) : null, l.fields ? JSON.stringify(l.fields) : null);
      return r!.id;
    },
    async attachImages(id, images, thumbKey) {
      await batch([
        st(`insert into attachments (feedback_id, position, kind, r2_key, bytes, content_type)
          select ?, json_extract(value, '$.position'), json_extract(value, '$.kind'), json_extract(value, '$.r2_key'), json_extract(value, '$.bytes'), json_extract(value, '$.content_type')
          from json_each(?)`, id, JSON.stringify(images)),
        st("update feedback set thumb_key = ?, attachment_count = ? where id = ?", thumbKey, images.length, id),
      ]);
    },
    async deleteLetter(id) {
      await run("delete from feedback where id = ?", id); // the foreign key removes the attachment rows
    },
    async list(q, withCounts) {
      // The filters that also narrow the counts: same project, kind and search, not the other facets.
      const shared: string[] = [], sp: unknown[] = [];
      if (q.project !== null) { shared.push("p.slug = ?"); sp.push(q.project); }
      if (q.kind !== null) { shared.push("f.kind = ?"); sp.push(q.kind); }
      if (q.text !== null) {
        const like = `%${likeEscape(q.text.toLowerCase())}%`;
        shared.push("(f.text_lc like ? escape '\\' or f.note_lc like ? escape '\\' or f.agent_note_lc like ? escape '\\')");
        sp.push(like, like, like);
      }
      const w = [...shared], p = [...sp];
      if (q.statuses) { w.push("f.status in (select value from json_each(?))"); p.push(JSON.stringify(q.statuses)); }
      if (q.screen !== null) { w.push("f.screen = ?"); p.push(q.screen); }
      if (q.build !== null) { w.push("f.build = ?"); p.push(q.build); }
      if (q.priority === "none") w.push("f.priority is null");
      else if (q.priority !== null) { w.push("f.priority = ?"); p.push(Number(q.priority)); }
      if (q.label !== null) { w.push("exists (select 1 from json_each(f.labels) where value = ?)"); p.push(q.label); }
      if (q.source !== null) { w.push("f.source = ?"); p.push(q.source); }
      if (q.cursor) {
        if (q.sort === "new") w.push("f.id < ?");
        else if (q.sort === "old") w.push("f.id > ?");
        else { w.push("(coalesce(f.priority, 4), f.id) > (?, ?)"); p.push(q.cursor.priority); }
        p.push(q.cursor.id);
      }
      const order = q.sort === "new" ? "f.id desc" : q.sort === "old" ? "f.id asc" : "coalesce(f.priority, 4) asc, f.id asc";
      const from = "from feedback f join projects p on p.id = f.project_id";
      const rowsSql = `select ${LETTER_COLUMNS} ${from}${where(w)} order by ${order} limit ?`;
      if (!withCounts) return { rows: (await all(rowsSql, ...p, q.limit)).map(asLetter), counts: null };
      const [rows, status, screen] = await batch([
        st(rowsSql, ...p, q.limit),
        st(`select f.status, count(*) as n ${from}${where(shared)} group by f.status`, ...sp),
        st(`select f.screen, count(*) as n ${from}${where(["f.screen is not null", ...shared])} group by f.screen order by n desc, f.screen limit 20`, ...sp),
      ]);
      return { rows: rows.results.map(asLetter), counts: { status: status.results as any, screen: screen.results as any } };
    },
    async letter(id) {
      const [a, atts, dups, events] = await batch([
        st(`select ${LETTER_COLUMNS}, f.logs, f.trail, f.marks, f.element, f.fields from feedback f join projects p on p.id = f.project_id where f.id = ?`, id),
        st("select position, kind, bytes, content_type from attachments where feedback_id = ? order by position", id),
        // the first line of the text, at most 200 characters
        st("select id, substr(substr(text, 1, instr(text || char(10), char(10)) - 1), 1, 200) as text, attachment_count from feedback where duplicate_of = ? order by id", id),
        st("select id, at, actor, status, note, agent_note, facts from (select * from feedback_events where feedback_id = ? order by id desc limit 200) order by id", id),
      ]);
      if (!a.results.length) return null;
      const { logs, trail, marks, element, fields, ...rest } = a.results[0];
      return {
        ...asLetter(rest), logs: parse(logs), trail: parse(trail), fields: parse(fields),
        marks: parse(marks) ?? (element ? [{ ...JSON.parse(element), type: "element" }] : null),
        attachments: atts.results, duplicates: dups.results,
        events: events.results.map((e) => ({ ...e, facts: e.facts === null ? null : !!e.facts })),
      };
    },
    async duplicateCheck(id, target) {
      const rows = await all(`select id, project_id, status, exists (select 1 from feedback d where d.duplicate_of = ?) as has_dups
        from feedback where id in (?, ?)`, id, id, target);
      const me = rows.find((r) => r.id === id) ?? null;
      return { me, target: rows.find((r) => r.id === target) ?? null, meHasDups: !!me?.has_dups };
    },
    async patch(id, p) {
      const sets: string[] = [], v: unknown[] = [];
      const set = (c: string, ...x: unknown[]) => { sets.push(c); v.push(...x); };
      if (p.status !== null) set("status = ?", p.status);
      else if (p.dup === null) set("status = case when status = 'duplicate' then 'new' else status end");
      if (p.note !== undefined) set("note = ?, note_lc = ?", p.note, lc(p.note));
      if (p.agent_note !== undefined) set("agent_note = ?, agent_note_lc = ?", p.agent_note, lc(p.agent_note));
      // facts_confirmed holds only for this decision: another status or another decision text drops it
      if (p.facts !== undefined) set("facts_confirmed = ?", p.facts ? 1 : 0);
      else if (p.status !== null && p.status !== "ready" && p.status !== "doing") set("facts_confirmed = 0");
      else if (p.note !== undefined) set("facts_confirmed = case when note is ? then facts_confirmed else 0 end", p.note);
      if (p.priority !== undefined) set("priority = ?", p.priority);
      if (p.labels !== undefined) set("labels = ?", JSON.stringify(p.labels));
      // leaving the duplicate status, or clearing the pointer, drops the pointer
      if (typeof p.dup === "number") set("duplicate_of = ?", p.dup);
      else if (p.dup === null || (p.status !== null && p.status !== "duplicate")) set("duplicate_of = null");
      set("event_actor = ?", p.actor); // the trigger of db/d1/0005 adds the event for this actor when the status or a note changed, and clears the column
      set(`updated_at = ${NOW}`);
      const from = p.from === undefined ? [] : [p.from];
      return (await all(`update feedback set ${sets.join(", ")} where id = ?${from.length ? " and status = ?" : ""} returning id`, ...v, id, ...from)).length > 0;
    },
    async claim(id) {
      const rows = await all(`update feedback set status = 'doing', event_actor = 'agent', updated_at = ${NOW} where id = ? and status = 'ready' returning id`, id);
      if (rows.length) return { claimed: true, status: "doing" };
      const cur = await one("select status from feedback where id = ?", id);
      return { claimed: false, status: cur?.status ?? null };
    },
    async bulk(ids, p) {
      const sets: string[] = [], v: unknown[] = [];
      if (p.status !== undefined) { sets.push("status = ?", "duplicate_of = null"); v.push(p.status); if (p.status !== "doing") sets.push("facts_confirmed = 0"); }
      if (p.priority !== undefined) { sets.push("priority = ?"); v.push(p.priority); }
      // Existing labels plus the added ones, minus the removed ones, each once, in order.
      sets.push("event_actor = 'owner'", `labels = (select json_group_array(l) from (
        select distinct value as l from (select value from json_each(feedback.labels) union all select value from json_each(?))
        where value not in (select value from json_each(?)) order by l))`, `updated_at = ${NOW}`);
      v.push(JSON.stringify(p.add), JSON.stringify(p.remove));
      // One statement: nothing is updated unless every id exists.
      const rows = await all(`with want as (select value as id from json_each(?)) update feedback set ${sets.join(", ")}
        where id in (select id from want) and (select count(*) from feedback where id in (select id from want)) = ? returning id`, JSON.stringify(ids), ...v, ids.length);
      return rows.length;
    },
    async deleteLetters(ids) {
      // Three statements in one transaction, each guarded by "every id exists", so a missing id changes nothing. Letters that
      // pointed at a deleted letter as its duplicate go back to Unread (the foreign key clears the pointer itself).
      const j = JSON.stringify(ids);
      const want = "select value from json_each(?)";
      const ok = `(select count(*) from feedback where id in (${want})) = ?`;
      const [keys, freed, gone] = await batch([
        st(`select r2_key as k from attachments where feedback_id in (${want}) and ${ok}
          union all select thumb_key from feedback where id in (${want}) and thumb_key is not null and ${ok}`, j, j, ids.length, j, j, ids.length),
        st(`update feedback set status = 'new', updated_at = ${NOW}
          where duplicate_of in (${want}) and id not in (${want}) and status = 'duplicate' and ${ok} returning id`, j, j, j, ids.length),
        st(`delete from feedback where id in (${want}) and ${ok} returning id`, j, j, ids.length),
      ]);
      return { n: gone.results.length, freed: freed.results.length, keys: keys.results.map((r) => r.k) };
    },
    async projects() {
      const rows = await all(`select p.slug, p.name, p.public_key, p.allowed_origins, p.created_at,
          (select json_group_object(status, n) from (select status, count(*) as n from feedback where project_id = p.id group by status)) as counts
        from projects p order by p.id`);
      return rows.map((r) => ({ ...r, allowed_origins: JSON.parse(r.allowed_origins), counts: parse(r.counts) }));
    },
    async attachmentKey(id, position) {
      return (await one("select r2_key, content_type from attachments where feedback_id = ? and position = ?", id, position)) as { r2_key: string; content_type: string } | null;
    },
    async thumbKey(id) {
      return (await one("select thumb_key from feedback where id = ?", id))?.thumb_key ?? null;
    },
    async prunePairs() {
      await run("delete from pair_codes where expires_at < ?", iso(0));
    },
    async newPair(codeHash, ttlMs) {
      const expires = iso(-ttlMs);
      await run("insert into pair_codes (code_hash, expires_at) values (?, ?)", codeHash, expires);
      return expires;
    },
    async claimPair(codeHash) {
      const r = await one("delete from pair_codes where code_hash = ? returning expires_at", codeHash);
      return !!r && r.expires_at > iso(0);
    },
    async newDevice(tokenHash, label) {
      await run("insert into devices (token_hash, label) values (?, ?)", tokenHash, label);
    },
    async deviceSeen(tokenHash, touchAfterMs) {
      const r = await one("select id, last_used_at from devices where token_hash = ?", tokenHash);
      if (r && r.last_used_at < iso(touchAfterMs)) await run(`update devices set last_used_at = ${NOW} where id = ?`, r.id);
      return r?.id ?? null;
    },
    async devices() {
      return all("select id, label, created_at, last_used_at from devices order by id");
    },
    async deleteDevice(id) {
      return (await all("delete from devices where id = ? returning id", id)).length > 0;
    },
    async setOrigins(slug, origins) {
      const list = JSON.stringify(origins);
      const r = await one(`update projects set allowed_origins = ?,
          settings = json_set(settings, '$.access', json_patch(coalesce(json_extract(settings, '$.access'), '{}'), json_object('allowedOrigins', json(?))))
        where slug = ? returning slug, name, public_key, allowed_origins, created_at`, list, list, slug);
      return r && { ...r, allowed_origins: JSON.parse(r.allowed_origins) };
    },
    async settings(slug) {
      const r = await one("select allowed_origins, settings from projects where slug = ?", slug);
      return r && parseStored(r.settings, JSON.parse(r.allowed_origins));
    },
    async setSettings(slug, doc) {
      return (await all("update projects set settings = ?, allowed_origins = ? where slug = ? returning id", JSON.stringify(doc), JSON.stringify(doc.access.allowedOrigins), slug)).length > 0;
    },
    async createProject(slug, name, publicKey) {
      await run("insert into projects (slug, name, public_key) values (?, ?, ?)", slug, name, publicKey);
    },
    async claimNotify(projectId, quietMs) {
      // Claim the slot in one statement, so two letters at the same moment send one message.
      const won = await all(`update projects set notified_at = ${NOW} where id = ? and (notified_at is null or notified_at < ?) returning id`, projectId, iso(quietMs));
      return won.length > 0;
    },
    async unreadCount(projectId) {
      return (await one("select count(*) as unread from feedback where project_id = ? and status = 'new'", projectId))!.unread;
    },
    async setStatus(id, status, note) {
      const sets = ["status = ?"], v: unknown[] = [status];
      if (note !== undefined) { sets.push("note = ?", "note_lc = ?"); v.push(note, lc(note)); }
      if (status !== "duplicate") sets.push("duplicate_of = null");
      if (note !== undefined || (status !== "ready" && status !== "doing")) sets.push("facts_confirmed = 0");
      sets.push("event_actor = 'owner'", `updated_at = ${NOW}`);
      // The select runs first inside the batch, so it sees the status before the update.
      const [prev] = await batch([st("select status from feedback where id = ?", id), st(`update feedback set ${sets.join(", ")} where id = ?`, ...v, id)]);
      return prev.results[0]?.status ?? null;
    },
    async nextUnread() {
      return one(`select f.id, p.name as project_name, f.kind, f.text, f.screen, f.platform,
          coalesce(json_array_length(f.marks), case when f.element is not null then 1 else 0 end) as marks,
          (select count(*) from feedback where status = 'new') as unread
        from feedback f join projects p on p.id = f.project_id where f.status = 'new' order by f.id limit 1`);
    },
  };
}
