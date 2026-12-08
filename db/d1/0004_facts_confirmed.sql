-- Same as db/migrations/0016: the owner confirmed the facts in the letter with the Ready decision (1) or not (0).
alter table feedback add column facts_confirmed integer not null default 0 check (facts_confirmed in (0, 1));
