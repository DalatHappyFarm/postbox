-- Same as db/migrations/0019: the reporter and context values of a letter by field key, as JSON text. Additive: the old columns stay.
alter table feedback add column fields text check (fields is null or (json_valid(fields) and json_type(fields) = 'object' and length(cast(fields as blob)) <= 100000));
