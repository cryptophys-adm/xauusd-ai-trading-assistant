-- PR-AL2 (xauusd#903): isolated record-only paper EA trade ledger for Technical › Algo Labs.
-- Strictly isolated from Decision Engine, guardrails, council, Omega, and live EA signal.
-- Read only by its own 5m paper closer (src/algo-labs-paper.mjs) and Nexus GET /api/algo-labs
-- (src/algo-labs-view.mjs). Retention: closed/expired rows older than 90 days pruned hourly.
CREATE TABLE IF NOT EXISTS algo_labs_paper_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trade_key TEXT NOT NULL UNIQUE,
  opened_at TEXT NOT NULL,
  bar_close_ms INTEGER NOT NULL,
  side TEXT NOT NULL,
  order_type TEXT NOT NULL,
  pattern_cell TEXT NOT NULL,
  regime_tag TEXT,
  session TEXT,
  sd_confirmed INTEGER NOT NULL DEFAULT 0,
  risk_multiplier REAL NOT NULL DEFAULT 1.0,
  risk_pct REAL NOT NULL DEFAULT 0.5,
  entry_price REAL NOT NULL,
  stop_price REAL NOT NULL,
  current_stop REAL NOT NULL,
  tp1_price REAL NOT NULL,
  tp2_price REAL NOT NULL,
  atr_5m REAL,
  ttl_bars_5m INTEGER NOT NULL DEFAULT 4,
  max_hold_bars_5m INTEGER NOT NULL DEFAULT 36,
  status TEXT NOT NULL,
  exit_reason TEXT,
  filled_at TEXT,
  filled_bar_ms INTEGER,
  closed_at TEXT,
  partial_taken INTEGER NOT NULL DEFAULT 0,
  be_moved INTEGER NOT NULL DEFAULT 0,
  realised_r REAL,
  bars_held INTEGER NOT NULL DEFAULT 0,
  mfe_r REAL NOT NULL DEFAULT 0,
  mae_r REAL NOT NULL DEFAULT 0,
  meta_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_algo_paper_status ON algo_labs_paper_trades(status, bar_close_ms);
CREATE INDEX IF NOT EXISTS idx_algo_paper_opened ON algo_labs_paper_trades(bar_close_ms DESC);
CREATE INDEX IF NOT EXISTS idx_algo_paper_closed ON algo_labs_paper_trades(closed_at);
