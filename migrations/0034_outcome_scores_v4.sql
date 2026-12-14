-- Outcome scoring v4 (src/outcome-scoring-v4.mjs; owner 2026-12-13 via the orchestrator). Record-only, beside v3:
-- v3 calls scored again in R (a fixed 1R/2R ladder and the plan geometry), with calibration. Price-free: no entry, stop
-- or target price, no actor identity. The same statements are the run-time schema of src/outcome-scoring-v4.mjs (test
-- SV4-7 pins them equal), so this file records the schema and builds it on the preview database. New tables only.
CREATE TABLE IF NOT EXISTS outcome_scores_v4 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  source TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  candle_key TEXT NOT NULL,
  statement_close TEXT NOT NULL,
  stance TEXT NOT NULL,
  confidence REAL,
  regime TEXT,
  session TEXT,
  result TEXT NOT NULL,
  outcome_1 TEXT,
  r_1 REAL,
  outcome_2 TEXT,
  r_2 REAL,
  plan_stop_atr REAL,
  plan_r REAL,
  outcome_plan TEXT,
  r_plan REAL,
  y INTEGER,
  brier REAL,
  price_source TEXT NOT NULL,
  scoring_version TEXT NOT NULL,
  scored_at TEXT NOT NULL,
  UNIQUE(subject, timeframe, candle_key)
);
CREATE INDEX IF NOT EXISTS idx_outcome_scores_v4_close ON outcome_scores_v4(statement_close);
CREATE INDEX IF NOT EXISTS idx_outcome_scores_v4_subject ON outcome_scores_v4(subject, statement_close);
CREATE TABLE IF NOT EXISTS scorecard_snapshots_v4 (
  days INTEGER NOT NULL,
  scoring_version TEXT NOT NULL,
  computed_at TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (days, scoring_version)
);
