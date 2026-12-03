-- MS3 the shadow modes' full record (src/mode-shadow-record.mjs, record only): one row per 15m decision and per trading
-- mode not in force, whether or not it would trade: its stance, reason and a compact record (per side the guardrail check
-- ids with pass or fail, the quorum's shares and score, the best R of the side's plan, the room measure, the agents'
-- stage). No price. The same statements are the run-time schema of src/mode-shadow-record.mjs (as 0026 for
-- mode_shadow_plans), so this file records the schema and builds it on the preview database. New table only.
CREATE TABLE IF NOT EXISTS mode_shadow_record (
    decision_key TEXT NOT NULL, bar_close TEXT NOT NULL, mode TEXT NOT NULL, stance TEXT NOT NULL, reason TEXT,
    record_json TEXT NOT NULL, rule_version TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY (decision_key, mode)
  );
CREATE INDEX IF NOT EXISTS idx_mode_shadow_record_close ON mode_shadow_record(bar_close);
