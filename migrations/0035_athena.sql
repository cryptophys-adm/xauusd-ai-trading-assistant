-- Athena (Nexus Local, RFC #1064; src/athena-record.mjs): record-only tables of the four-trend burst plan.
-- Read by no decision, guardrail, council, Omega, EA, mode-selector or AL_INTEGRATION path: only by the record step itself
-- and the owner's GET /api/athena/reading, /ledger and /compare (src/athena-report.mjs). Price-free: R, sides, times and
-- reasons only (the open positions' levels stay in the record step's KV state). Retention: 400 days, pruned hourly.
CREATE TABLE IF NOT EXISTS athena_decisions (
  bar_close_ms INTEGER PRIMARY KEY,
  history_ok INTEGER NOT NULL,
  hist_m15 INTEGER, hist_h1 INTEGER, hist_h4 INTEGER, hist_d1 INTEGER,
  d1 REAL, h4 REAL, h1 REAL, m15 REAL, key_levels REAL, regime REAL, trend_tf REAL,
  score REAL, long_share REAL, short_share REAL,
  side TEXT, entry_rule_holds INTEGER NOT NULL, stance TEXT NOT NULL, reason TEXT NOT NULL,
  cloud_d1 REAL, cloud_h4 REAL, cloud_h1 REAL, cloud_m15 REAL, cloud_at_ms INTEGER,
  at_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS athena_positions (
  arm TEXT NOT NULL,
  id TEXT NOT NULL,
  variant INTEGER NOT NULL,
  cost_multiple REAL NOT NULL,
  plan TEXT NOT NULL,
  side TEXT NOT NULL,
  opened_ms INTEGER NOT NULL,
  closed_ms INTEGER,
  status TEXT NOT NULL,
  r REAL,
  lock_stage INTEGER NOT NULL DEFAULT 0,
  exit_reason TEXT,
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY (arm, id)
);
CREATE INDEX IF NOT EXISTS idx_athena_positions_arm_closed ON athena_positions(arm, closed_ms);
