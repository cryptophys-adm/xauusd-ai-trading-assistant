-- Athena (Nexus Local, RFC #1064; src/athena-record.mjs): the live tag each row was recorded under (the orchestrator
-- 2026-12-17), so a future live tag splits the record and the stage-1 gate can count per tag. Additive and nullable:
-- rows recorded before it keep null. The run-time schema (ensureAthenaTables, ATHENA_SOURCE_TAG_COLUMNS) adds the same
-- columns once per database, so production needs no migration; this file records them and builds the preview database.
ALTER TABLE athena_decisions ADD COLUMN source_tag TEXT;
ALTER TABLE athena_positions ADD COLUMN source_tag TEXT;
