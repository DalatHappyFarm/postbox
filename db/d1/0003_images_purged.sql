-- Same as db/migrations/0015: when the images of a letter were deleted from R2 (ISO text). The rows stay, so a brief shows the images as gone.
alter table feedback add column images_purged_at text;
create index feedback_unpurged_idx on feedback (created_at) where images_purged_at is null and attachment_count > 0;
