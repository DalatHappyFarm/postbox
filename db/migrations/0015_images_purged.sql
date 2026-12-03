-- When the images of a letter were deleted from R2 (retention: 90 days after the letter came in, see prune in lib/store-pg.ts).
-- The rows stay, so a brief shows the images as gone; the partial index keeps the daily lookup small.
alter table feedback add column images_purged_at timestamptz;
create index feedback_unpurged_idx on feedback (created_at) where images_purged_at is null and attachment_count > 0;
