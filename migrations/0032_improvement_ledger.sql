-- RSI-1 P1 (docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md §6 "Audit"): the append-only improvement ledger
-- (src/improvement-ledger.mjs). One row per change a self-improvement loop applies; a row is closed once, with its
-- realised effect or a rollback flag, and its before/after hashes, summary and validation are never rewritten. No raw
-- price and no actor identity. The same statements are the run-time schema of src/improvement-ledger.mjs (as 0031 for
-- mode_shadow_record), so this file records the schema and builds it on the preview database. New table only.
CREATE TABLE IF NOT EXISTS improvement_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    change_key TEXT NOT NULL UNIQUE,
    loop TEXT NOT NULL, level TEXT NOT NULL, subsystem TEXT NOT NULL,
    before_hash TEXT, after_hash TEXT, summary TEXT NOT NULL, validation_json TEXT,
    applied_at TEXT NOT NULL, window_end TEXT,
    realised_json TEXT, rolled_back INTEGER NOT NULL DEFAULT 0, closed_at TEXT,
    ledger_version TEXT NOT NULL
  );
CREATE INDEX IF NOT EXISTS idx_improvement_ledger_loop ON improvement_ledger(loop, applied_at);
CREATE INDEX IF NOT EXISTS idx_improvement_ledger_applied ON improvement_ledger(applied_at);
CREATE INDEX IF NOT EXISTS idx_improvement_ledger_open ON improvement_ledger(closed_at, window_end);
