-- Facts confirmation: the owner says, with the Ready decision, that the facts in the letter (phone, address, price, hours, link) are right.
-- False means the agent must not publish them. The code clears it when the letter leaves Ready or In progress, or when the decision text changes.
alter table feedback add column facts_confirmed boolean not null default false;
