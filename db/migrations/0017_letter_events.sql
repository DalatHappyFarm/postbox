-- The thread of a letter: one row per write that changed the status, the decision (note) or the agent's note, or that set the
-- facts flag with the owner's Ready decision. A letter keeps its own columns as before; these rows are the history behind them.
create table feedback_events (
  id bigserial primary key,
  feedback_id bigint not null references feedback (id) on delete cascade,
  at timestamptz not null default now(),
  actor text not null check (actor in ('owner', 'agent')),
  status text,                                                  -- the new status, only when this write changed it
  note text check (char_length(note) <= 10000),                 -- the new decision, only when changed; '' when cleared
  agent_note text check (char_length(agent_note) <= 10000),     -- the same for the agent's note
  facts boolean                                                 -- the flag, only for an owner's write that leaves the letter Ready and sets it or moves it
);
create index feedback_events_letter_idx on feedback_events (feedback_id, id);

-- Existing letters: the decision as one owner event and the agent's note as one agent event after it, both at the last update.
insert into feedback_events (feedback_id, at, actor, status, note, facts)
select id, updated_at, 'owner', case when status in ('ready', 'doing', 'done', 'wont_fix') then status end, note, case when status in ('ready', 'doing') then facts_confirmed end
from feedback where note is not null and note <> '' order by id;
insert into feedback_events (feedback_id, at, actor, agent_note)
select id, updated_at, 'agent', agent_note from feedback where agent_note is not null and agent_note <> '' order by id;

-- A trigger writes the event inside the update: it sees the row as the update found it, also under concurrent writes, and a failed
-- update leaves no event. A write that wants an event sets event_actor; the trigger takes it and clears it, so it is null at rest.
alter table feedback add column event_actor text;
create function feedback_record_event() returns trigger language plpgsql as $$
declare
  s text := case when new.status is distinct from old.status then new.status end;
  n text := case when coalesce(new.note, '') <> coalesce(old.note, '') then coalesce(new.note, '') end;
  a text := case when coalesce(new.agent_note, '') <> coalesce(old.agent_note, '') then coalesce(new.agent_note, '') end;
  f boolean := case when new.event_actor = 'owner' and new.status = 'ready' and (old.status <> 'ready' or new.facts_confirmed <> old.facts_confirmed) then new.facts_confirmed end;
begin
  if s is not null or n is not null or a is not null or f is not null then
    insert into feedback_events (feedback_id, actor, status, note, agent_note, facts) values (new.id, new.event_actor, s, n, a, f);
  end if;
  new.event_actor := null;
  return new;
end $$;
create trigger feedback_record_event before update on feedback
  for each row when (new.event_actor is not null) execute function feedback_record_event();
