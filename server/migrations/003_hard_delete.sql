-- Deletes are permanent (privacy decision, ADR-002 §6): purge anything the
-- soft-delete era left behind, then drop the column entirely.
delete from messages where deleted_at is not null;
alter table messages drop column deleted_at;
