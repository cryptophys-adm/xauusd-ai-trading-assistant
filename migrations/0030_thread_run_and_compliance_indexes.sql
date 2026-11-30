-- Audit #328 Workstream C (2026-11-29): eliminate D1 read amplification on agent_thread_messages.
-- 1. (thread_id, run_id, id): narrows `WHERE thread_id = ? AND run_id = ? ORDER BY id` directly to one run
--    without scanning every historical row of the thread or creating a temp B-tree sort.
-- 2. (status, bar_time, thread_id, agent): bounds the compliance fallback query (`readCompliance`) to the
--    requested bar_time window instead of scanning all historical `warroom:*` and `tf:*` rows.
-- Also created by the runtime schema in src/agent-threads.mjs (production applies no migration). Indexes only.
CREATE INDEX IF NOT EXISTS idx_agent_thread_messages_thread_run_id ON agent_thread_messages(thread_id, run_id, id);
CREATE INDEX IF NOT EXISTS idx_agent_thread_messages_status_bar ON agent_thread_messages(status, bar_time, thread_id, agent);
