-- The same as db/migrations/0017_letter_events.sql: the thread of a letter, one row per write that changed the status, the decision (note)
-- or the agent's note, or that set the facts flag with the owner's Ready decision.
create table feedback_events (
  id integer primary key autoincrement,
  feedback_id integer not null references feedback (id) on delete cascade,
  at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  actor text not null check (actor in ('owner', 'agent')),
  status text,                                                  -- the new status, only when this write changed it
  note text check (length(note) <= 10000),                      -- the new decision, only when changed; '' when cleared
  agent_note text check (length(agent_note) <= 10000),          -- the same for the agent's note
  facts integer check (facts in (0, 1))                         -- the flag, only for an owner's write that leaves the letter Ready and sets it or moves it
);
create index feedback_events_letter_idx on feedback_events (feedback_id, id);

-- Existing letters: the decision as one owner event and the agent's note as one agent event after it, both at the last update.
insert into feedback_events (feedback_id, at, actor, status, note, facts)
select id, updated_at, 'owner', case when status in ('ready', 'doing', 'done', 'wont_fix') then status end, note, case when status in ('ready', 'doing') then facts_confirmed end
from feedback where note is not null and note <> '' order by id;
insert into feedback_events (feedback_id, at, actor, agent_note)
select id, updated_at, 'agent', agent_note from feedback where agent_note is not null and agent_note <> '' order by id;

-- A trigger writes the event inside the update, so a failed update leaves no event. A write that wants an event sets event_actor;
-- the trigger takes it and clears it, so it is null at rest. (SQLite cannot change NEW in a before trigger, hence the second update.)
alter table feedback add column event_actor text;
create trigger feedback_record_event after update of event_actor on feedback
when new.event_actor is not null
begin
  insert into feedback_events (feedback_id, actor, status, note, agent_note, facts)
  select new.id, new.event_actor, s, n, a, f from (select
    case when new.status is not old.status then new.status end as s,
    case when coalesce(new.note, '') <> coalesce(old.note, '') then coalesce(new.note, '') end as n,
    case when coalesce(new.agent_note, '') <> coalesce(old.agent_note, '') then coalesce(new.agent_note, '') end as a,
    case when new.event_actor = 'owner' and new.status = 'ready' and (old.status <> 'ready' or new.facts_confirmed <> old.facts_confirmed) then new.facts_confirmed end as f)
  where s is not null or n is not null or a is not null or f is not null;
  update feedback set event_actor = null where id = new.id;
end;
