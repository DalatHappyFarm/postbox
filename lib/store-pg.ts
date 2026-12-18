// Postgres backend of the Store (Neon over HTTP; PGlite in tests). `sql` is a tagged template with Postgres syntax.
import { DbConflict, DbInvalid, collectImages, likeEscape, type Row, type Store } from "./store.ts";
import { parseStored } from "./settings.ts";

export type Sql = (s: TemplateStringsArray, ...v: unknown[]) => Promise<Row[]>;

export function pgStore(raw: Sql): Store {
  // 23505 unique, 23514 check or trigger: the handlers know them as DbConflict and DbInvalid.
  const sql: Sql = async (s, ...v) => {
    try {
      return await raw(s, ...v);
    } catch (e: any) {
      if (e?.code === "23505") throw new DbConflict(e.message);
      if (e?.code === "23514") throw new DbInvalid(e.message);
      throw e;
    }
  };
  const secs = (ms: number) => ms / 1000;

  return {
    async projectByKey(key) {
      const [row] = await sql`select id::int as id, slug, name, allowed_origins, settings from projects where public_key = ${key}`;
      return row ? { id: row.id, slug: row.slug, name: row.name, settings: parseStored(row.settings, row.allowed_origins) } : null;
    },
    async projectBySlug(slug) {
      const [row] = await sql`select id::int as id, slug from projects where slug = ${slug}`;
      return (row as any) ?? null;
    },
    async rateCounts(reporter, ip, projectId, ageMs) {
      const [n] = await sql`select count(*) filter (where reporter_hash = ${reporter})::int as device, count(*) filter (where ip_hash = ${ip})::int as ip,
          count(*) filter (where project_id = ${projectId})::int as project
        from submit_log where created_at > now() - make_interval(secs => ${secs(ageMs)}::float8) and (reporter_hash = ${reporter} or ip_hash = ${ip} or project_id = ${projectId})`;
      return n as any;
    },
    async logSubmit(projectId, reporter, ip) {
      await sql`insert into submit_log (project_id, reporter_hash, ip_hash) values (${projectId}, ${reporter}, ${ip})`;
    },
    async prune({ logAgeMs, closedAgeMs, imageAgeMs, limit }) {
      await sql`delete from submit_log where created_at < now() - make_interval(secs => ${secs(logAgeMs)}::float8)`;
      // The days come from the mailbox settings: the strict, silent jsonpath filter yields a value only for a number in range (not for "30" or [30]), so a bad one means the default.
      // One statement: the keys are read from the same snapshot as the delete (the attachment rows go with the letters).
      const [closed] = await sql`with old as (
          select f.id, f.thumb_key from feedback f join projects p on p.id = f.project_id
          where f.status in ('done', 'wont_fix', 'duplicate')
            and f.updated_at < now() - make_interval(secs => coalesce(jsonb_path_query_first(p.settings, 'strict $.privacy.closedLetterRetentionDays ? (@ >= 30 && @ <= 730)', '{}', true)::float8 * 86400, ${secs(closedAgeMs)}::float8))
          order by f.id limit ${limit}),
        keys as (select a.r2_key as k from attachments a join feedback f on f.id = a.feedback_id where a.feedback_id in (select id from old) and f.images_purged_at is null
          union all select thumb_key from feedback where id in (select id from old) and thumb_key is not null and images_purged_at is null),
        gone as (delete from feedback where id in (select id from old) returning 1)
        select coalesce((select json_agg(k) from keys), '[]'::json) as keys`;
      const rows = await sql`select f.id::int as id, f.thumb_key, a.r2_key from feedback f left join attachments a on a.feedback_id = f.id
        where f.id in (select f2.id from feedback f2 join projects p on p.id = f2.project_id
          where f2.created_at < now() - make_interval(secs => coalesce(jsonb_path_query_first(p.settings, 'strict $.privacy.imageRetentionDays ? (@ >= 1 && @ <= 365)', '{}', true)::float8 * 86400, ${secs(imageAgeMs)}::float8))
            and f2.images_purged_at is null and f2.attachment_count > 0 order by f2.id limit ${limit})`;
      return collectImages(closed.keys, rows);
    },
    async markPurged(ids) {
      await sql`update feedback set images_purged_at = now() where id in (select x::bigint from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) x)`;
    },
    async insertLetter(l) {
      const [row] = await sql`
        insert into feedback (project_id, kind, text, screen, app_version, build, platform, device, os, locale, url, reporter_hash, source, logs, marks, trail, fields)
        values (${l.project_id}, ${l.kind}, ${l.text}, ${l.screen}, ${l.app_version}, ${l.build}, ${l.platform}, ${l.device}, ${l.os}, ${l.locale}, ${l.url}, ${l.reporter_hash}, ${l.source},
          ${l.logs ? JSON.stringify(l.logs) : null}::jsonb, ${l.marks ? JSON.stringify(l.marks) : null}::jsonb, ${l.trail ? JSON.stringify(l.trail) : null}::jsonb, ${l.fields ? JSON.stringify(l.fields) : null}::jsonb)
        returning id::int as id`;
      return row.id;
    },
    async attachImages(id, images, thumbKey) {
      await sql`
        with a as (
          insert into attachments (feedback_id, position, kind, r2_key, bytes, content_type)
          select ${id}::bigint, x.position, x.kind, x.r2_key, x.bytes, x.content_type
          from jsonb_to_recordset(${JSON.stringify(images)}::jsonb) as x(position smallint, kind text, r2_key text, bytes int, content_type text))
        update feedback set thumb_key = ${thumbKey}::text, attachment_count = ${images.length}::smallint where id = ${id}::bigint`;
    },
    async deleteLetter(id) {
      await sql`delete from feedback where id = ${id}`;
    },
    async list(q, withCounts) {
      const like = q.text && `%${likeEscape(q.text)}%`;
      const { project, kind, screen, build, priority: prio, label, source, sort } = q;
      const statusCsv = q.statuses?.join(",") ?? null;
      const cid = q.cursor?.id ?? null;
      const cp = q.cursor?.priority ?? null;
      // A tagged template cannot splice raw SQL, so a null parameter means "no filter".
      const rowsP = sql`select f.id::int as id, p.slug as project, f.kind, f.text, f.status, f.note, f.agent_note, f.facts_confirmed, f.priority::int as priority, f.labels, f.duplicate_of::int as duplicate_of, f.source, f.screen, f.app_version, f.build, f.platform, f.device, f.os, f.locale, f.url, f.attachment_count::int as attachment_count, (f.thumb_key is not null) as has_thumb, f.created_at, f.updated_at
        from feedback f join projects p on p.id = f.project_id
        where (${project}::text is null or p.slug = ${project}::text)
          and (${statusCsv}::text is null or f.status = any(string_to_array(${statusCsv}::text, ',')))
          and (${kind}::text is null or f.kind = ${kind}::text)
          and (${screen}::text is null or f.screen = ${screen}::text)
          and (${build}::text is null or f.build = ${build}::text)
          and (${prio}::text is null or f.priority::text = ${prio}::text or (${prio}::text = 'none' and f.priority is null))
          and (${label}::text is null or f.labels @> array[${label}::text])
          and (${source}::text is null or f.source = ${source}::text)
          and (${like}::text is null or f.text ilike ${like}::text or f.note ilike ${like}::text or f.agent_note ilike ${like}::text)
          and (${cid}::bigint is null
            or (${sort}::text = 'new' and f.id < ${cid}::bigint)
            or (${sort}::text = 'old' and f.id > ${cid}::bigint)
            or (${sort}::text = 'priority' and (coalesce(f.priority, 4), f.id) > (${cp}::int, ${cid}::bigint)))
        order by case when ${sort}::text = 'priority' then coalesce(f.priority, 4) end asc,
          case when ${sort}::text = 'new' then f.id end desc,
          case when ${sort}::text <> 'new' then f.id end asc
        limit ${q.limit}`;
      const countsP = withCounts ? Promise.all([
        sql`select f.status, count(*)::int as n from feedback f join projects p on p.id = f.project_id
          where (${project}::text is null or p.slug = ${project}::text) and (${kind}::text is null or f.kind = ${kind}::text)
            and (${like}::text is null or f.text ilike ${like}::text or f.note ilike ${like}::text or f.agent_note ilike ${like}::text)
          group by f.status`,
        sql`select f.screen, count(*)::int as n from feedback f join projects p on p.id = f.project_id
          where f.screen is not null and (${project}::text is null or p.slug = ${project}::text) and (${kind}::text is null or f.kind = ${kind}::text)
            and (${like}::text is null or f.text ilike ${like}::text or f.note ilike ${like}::text or f.agent_note ilike ${like}::text)
          group by f.screen order by n desc, f.screen limit 20`,
      ]) : null;
      const [rows, counts] = await Promise.all([rowsP, countsP]);
      return { rows, counts: counts && { status: counts[0] as any, screen: counts[1] as any } };
    },
    async letter(id) {
      const [row] = await sql`select f.id::int as id, p.slug as project, f.kind, f.text, f.status, f.note, f.agent_note, f.facts_confirmed, f.priority::int as priority, f.labels, f.duplicate_of::int as duplicate_of, f.source, f.screen, f.app_version, f.build, f.platform, f.device, f.os, f.locale, f.url, f.attachment_count::int as attachment_count, (f.thumb_key is not null) as has_thumb, f.created_at, f.updated_at, f.logs, f.trail, f.fields,
        coalesce(f.marks, case when f.element is not null then jsonb_build_array(f.element || '{"type": "element"}') end) as marks,
        coalesce((select json_agg(json_build_object('position', a.position, 'kind', a.kind, 'bytes', a.bytes, 'content_type', a.content_type) order by a.position) from attachments a where a.feedback_id = f.id), '[]'::json) as attachments,
        coalesce((select json_agg(json_build_object('id', d.id::int, 'text', left(split_part(d.text, E'\n', 1), 200), 'attachment_count', d.attachment_count::int) order by d.id) from feedback d where d.duplicate_of = f.id), '[]'::json) as duplicates,
        coalesce((select json_agg(json_build_object('id', e.id::int, 'at', to_char(e.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'actor', e.actor, 'status', e.status, 'note', e.note, 'agent_note', e.agent_note, 'facts', e.facts) order by e.id)
          from (select * from feedback_events where feedback_id = f.id order by id desc limit 200) e), '[]'::json) as events
        from feedback f join projects p on p.id = f.project_id where f.id = ${id}`;
      return row ?? null;
    },
    async duplicateCheck(id, target) {
      const rows = await sql`select f.id::int as id, f.project_id, f.status, f.duplicate_of is not null as is_dup,
          exists (select 1 from feedback d where d.duplicate_of = ${id}::bigint) as has_dups
        from feedback f where f.id in (${id}::bigint, ${target}::bigint)`;
      const me = rows.find((r) => r.id === id) ?? null;
      return { me, target: rows.find((r) => r.id === target) ?? null, meHasDups: !!me?.has_dups };
    },
    async patch(id, p) {
      const { status, dup } = p;
      const has = (v: unknown) => v !== undefined;
      const rows = await sql`update feedback set
        status = case when ${status}::text is not null then ${status}::text
                      when ${dup === null}::boolean and status = 'duplicate' then 'new' else status end,
        note = case when ${has(p.note)}::boolean then ${p.note ?? null}::text else note end,
        agent_note = case when ${has(p.agent_note)}::boolean then ${p.agent_note ?? null}::text else agent_note end,
        -- facts_confirmed holds only for this decision: another status or another decision text drops it
        facts_confirmed = case when ${has(p.facts)}::boolean then ${p.facts ?? false}::boolean
                               when ${status !== null && status !== "ready" && status !== "doing"}::boolean then false
                               when ${has(p.note)}::boolean and note is distinct from ${p.note ?? null}::text then false else facts_confirmed end,
        priority = case when ${has(p.priority)}::boolean then ${p.priority ?? null}::smallint else priority end,
        labels = case when ${has(p.labels)}::boolean then array(select jsonb_array_elements_text(${JSON.stringify(p.labels ?? [])}::jsonb)) else labels end,
        -- leaving the duplicate status, or clearing the pointer, drops the pointer
        duplicate_of = case when ${typeof dup === "number"}::boolean then ${typeof dup === "number" ? dup : null}::bigint
                            when ${dup === null || (status !== null && status !== "duplicate")}::boolean then null else duplicate_of end,
        -- the trigger of migration 0017 adds the event for this actor when the status or a note changed, and clears the column
        event_actor = ${p.actor}::text,
        updated_at = now()
      where id = ${id} and (${p.from ?? null}::text is null or status = ${p.from ?? null}::text) returning id`;
      return rows.length > 0;
    },
    async claim(id) {
      const rows = await sql`update feedback set status = 'doing', event_actor = 'agent', updated_at = now() where id = ${id} and status = 'ready' returning id`;
      if (rows.length) return { claimed: true, status: "doing" };
      const [cur] = await sql`select status from feedback where id = ${id}`;
      return { claimed: false, status: cur?.status ?? null };
    },
    async bulk(ids, p) {
      // One statement: nothing is updated unless every id exists.
      const rows = await sql`with want as (select x::bigint as id from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) x),
        u as (
          update feedback f set
            status = coalesce(${p.status ?? null}::text, f.status),
            priority = case when ${p.priority !== undefined}::boolean then ${p.priority ?? null}::smallint else f.priority end,
            labels = array(select distinct l from unnest(f.labels || array(select jsonb_array_elements_text(${JSON.stringify(p.add)}::jsonb))) l
                           where l <> all (array(select jsonb_array_elements_text(${JSON.stringify(p.remove)}::jsonb))) order by l),
            duplicate_of = case when ${p.status ?? null}::text is not null then null else f.duplicate_of end,
            facts_confirmed = case when ${p.status !== undefined && p.status !== "doing"}::boolean then false else f.facts_confirmed end,
            event_actor = 'owner',
            updated_at = now()
          where f.id in (select id from want) and (select count(*) from feedback where id in (select id from want)) = ${ids.length}
          returning 1)
        select count(*)::int as n from u`;
      return rows[0].n;
    },
    async deleteLetters(ids) {
      // One statement. The image keys are read from the same snapshot as the delete. Letters that pointed at a deleted
      // letter as its duplicate go back to Unread (the foreign key clears the pointer itself).
      const [r] = await sql`with want as (select x::bigint as id from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) x),
          ok as (select count(*) = ${ids.length} as ok from feedback where id in (select id from want)),
          keys as (
            select a.r2_key as k from attachments a where a.feedback_id in (select id from want)
            union all select f.thumb_key from feedback f where f.id in (select id from want) and f.thumb_key is not null),
          freed as (
            update feedback set status = 'new', updated_at = now()
            where duplicate_of in (select id from want) and id not in (select id from want) and status = 'duplicate' and (select ok from ok)
            returning 1),
          gone as (delete from feedback where id in (select id from want) and (select ok from ok) returning 1)
        select (select count(*)::int from gone) as n, (select count(*)::int from freed) as freed,
          case when (select ok from ok) then coalesce((select json_agg(k) from keys), '[]'::json) else '[]'::json end as keys`;
      return { n: r.n, freed: r.freed, keys: r.keys };
    },
    async projects() {
      return sql`with c as (
          select project_id, jsonb_object_agg(status, n) as counts from (select project_id, status, count(*)::int as n from feedback group by project_id, status) g group by project_id)
        select p.slug, p.name, p.public_key, p.allowed_origins, p.created_at, c.counts from projects p left join c on c.project_id = p.id order by p.id`;
    },
    async attachmentKey(id, position) {
      const [row] = await sql`select r2_key, content_type from attachments where feedback_id = ${id} and position = ${position}`;
      return (row as any) ?? null;
    },
    async thumbKey(id) {
      const [row] = await sql`select thumb_key from feedback where id = ${id}`;
      return row?.thumb_key ?? null;
    },
    async prunePairs() {
      await sql`delete from pair_codes where expires_at < now()`;
    },
    async newPair(codeHash, ttlMs) {
      const [row] = await sql`insert into pair_codes (code_hash, expires_at)
        values (${codeHash}, now() + make_interval(secs => ${secs(ttlMs)}::float8)) returning expires_at`;
      return new Date(row.expires_at).toISOString();
    },
    async claimPair(codeHash) {
      const rows = await sql`delete from pair_codes where code_hash = ${codeHash} returning expires_at > now() as fresh`;
      return rows.length > 0 && !!rows[0].fresh;
    },
    async newDevice(tokenHash, label) {
      await sql`insert into devices (token_hash, label) values (${tokenHash}, ${label})`;
    },
    async deviceSeen(tokenHash, touchAfterMs) {
      const [row] = await sql`with touch as (update devices set last_used_at = now()
          where token_hash = ${tokenHash} and last_used_at < now() - make_interval(secs => ${secs(touchAfterMs)}::float8) returning 1)
        select id::int as id from devices where token_hash = ${tokenHash}`;
      return row?.id ?? null;
    },
    async devices() {
      return sql`select id::int as id, label, created_at, last_used_at from devices order by id`;
    },
    async deleteDevice(id) {
      return (await sql`delete from devices where id = ${id} returning id`).length > 0;
    },
    async setOrigins(slug, origins) {
      const list = JSON.stringify(origins);
      const [row] = await sql`update projects set allowed_origins = array(select jsonb_array_elements_text(${list}::jsonb)),
          settings = jsonb_set(settings, '{access}', coalesce(settings -> 'access', '{}'::jsonb) || jsonb_build_object('allowedOrigins', ${list}::jsonb))
        where slug = ${slug} returning slug, name, public_key, allowed_origins, created_at`;
      return row ?? null;
    },
    async settings(slug) {
      const [row] = await sql`select allowed_origins, settings from projects where slug = ${slug}`;
      return row ? parseStored(row.settings, row.allowed_origins) : null;
    },
    async setSettings(slug, doc) {
      const rows = await sql`update projects set settings = ${JSON.stringify(doc)}::jsonb,
          allowed_origins = array(select jsonb_array_elements_text(${JSON.stringify(doc.access.allowedOrigins)}::jsonb))
        where slug = ${slug} returning id`;
      return rows.length > 0;
    },
    async createProject(slug, name, publicKey) {
      await sql`insert into projects (slug, name, public_key) values (${slug}, ${name}, ${publicKey})`;
    },
    async claimNotify(projectId, quietMs) {
      // Claim the slot in one statement, so two letters at the same moment send one message.
      const won = await sql`update projects set notified_at = now()
        where id = ${projectId} and (notified_at is null or notified_at < now() - make_interval(secs => ${secs(quietMs)}::float8)) returning id`;
      return won.length > 0;
    },
    async unreadCount(projectId) {
      const [{ unread }] = await sql`select count(*)::int as unread from feedback where project_id = ${projectId} and status = 'new'`;
      return unread;
    },
    async setStatus(id, status, note) {
      const rows = await sql`with old as (select id, status from feedback where id = ${id})
        update feedback f set status = ${status},
          note = case when ${note !== undefined}::boolean then ${note ?? null}::text else f.note end,
          duplicate_of = case when ${status}::text <> 'duplicate' then null else f.duplicate_of end,
          facts_confirmed = case when ${note !== undefined || (status !== "ready" && status !== "doing")}::boolean then false else f.facts_confirmed end,
          event_actor = 'owner',
          updated_at = now()
        from old where f.id = old.id returning old.status as prev`;
      return rows[0]?.prev ?? null;
    },
    async nextUnread() {
      const rows = await sql`select f.id::int as id, p.name as project_name, f.kind, f.text, f.screen, f.platform,
          coalesce(jsonb_array_length(f.marks), case when f.element is not null then 1 else 0 end)::int as marks,
          (select count(*)::int from feedback where status = 'new') as unread
        from feedback f join projects p on p.id = f.project_id where f.status = 'new' order by f.id limit 1`;
      return rows[0] ?? null;
    },
  };
}
