// PR-AL2 (xauusd#903): isolated record-only EA paper trade ledger & 5m lifecycle closer.
//
// Strictly isolated from Decision Engine, guardrails, council, Omega, and live EA signal.
// Evaluates every closed 5m bar when ALGO_LABS_MODE != "off", simulates realistic Limit-First
// fills with TTL expiry, partial TP1 (50%), automatic Breakeven at +1.0R, Veto early exit,
// time-stop protection, MFE/MAE tracking, and live graduation gate telemetry.

import { algoLabsMode, ALGO_LABS_RULES } from "./algo-labs-engine.mjs";

export const ALGO_PAPER_SCHEMA = "cryptophys.algo-labs-paper.v1";
export const ALGO_PAPER_RETENTION_DAYS = 90;
export const ALGO_GRADUATION_GATES = Object.freeze({
  min_trades: 100,
  min_profit_factor: 1.3,
  min_expectancy_r: 0.15,
  max_drawdown_r: 8.0,
});

export const ALGO_PAPER_SCHEMA_SQL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS algo_labs_paper_trades (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_algo_paper_status ON algo_labs_paper_trades(status, bar_close_ms)`,
  `CREATE INDEX IF NOT EXISTS idx_algo_paper_opened ON algo_labs_paper_trades(bar_close_ms DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_algo_paper_closed ON algo_labs_paper_trades(closed_at)`,
]);

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (finite(v) ? Math.round(v * 1000) / 1000 : null);
const noTable = (e) => /no such table/i.test(String(e?.message ?? e));

let schemaReady = new WeakSet();
export function resetAlgoPaperSchemaForTests() {
  schemaReady = new WeakSet();
}

export async function ensureAlgoPaperSchema(db) {
  if (!db?.prepare || schemaReady.has(db)) return;
  for (const sql of ALGO_PAPER_SCHEMA_SQL) {
    await db.prepare(sql).run();
  }
  schemaReady.add(db);
}

/**
 * Pure EA State Machine: advances one paper trade over strictly closed 5m bars (`bar.close_ms > trade.bar_close_ms`).
 * Conservative intrabar rule: when SL and TP are both touched inside the same bar, SL executes first.
 */
export function stepPaperTradeOnBars(
  trade,
  closed5mBars = [],
  { vetoSide = null, costAtr = ALGO_LABS_RULES.estimated_cost_atr, beTriggerR = ALGO_LABS_RULES.be_trigger_r, partialPct = 0.5 } = {},
) {
  if (!trade || trade.status === "CLOSED" || trade.status === "EXPIRED") return { ...trade, changed: false };
  const dir = trade.side === "BUY" ? 1 : -1;
  const entry = Number(trade.entry_price);
  const initStop = Number(trade.stop_price);
  const tp1 = Number(trade.tp1_price);
  const tp2 = Number(trade.tp2_price);
  const risk = Math.abs(entry - initStop);
  if (!(risk > 0)) return { ...trade, changed: false };

  const atr = finite(trade.atr_5m) && trade.atr_5m > 0 ? trade.atr_5m : risk;
  const costR = (costAtr * atr) / risk;
  const tp1R = Math.abs(tp1 - entry) / risk;
  const tp2R = Math.abs(tp2 - entry) / risk;

  let status = trade.status;
  let currentStop = Number(trade.current_stop ?? initStop);
  let partialTaken = Number(trade.partial_taken) === 1;
  let beMoved = Number(trade.be_moved) === 1;
  let filledAt = trade.filled_at ?? null;
  let filledBarMs = finite(trade.filled_bar_ms) ? trade.filled_bar_ms : null;
  let closedAt = trade.closed_at ?? null;
  let exitReason = trade.exit_reason ?? null;
  let realisedR = finite(trade.realised_r) ? trade.realised_r : null;
  let mfeR = finite(trade.mfe_r) ? trade.mfe_r : 0;
  let maeR = finite(trade.mae_r) ? trade.mae_r : 0;
  let barsHeld = Number.isInteger(trade.bars_held) ? trade.bars_held : 0;

  const afterBars = (Array.isArray(closed5mBars) ? closed5mBars : [])
    .filter((b) => finite(b?.close_ms) && b.close_ms > trade.bar_close_ms && finite(b?.high) && finite(b?.low) && finite(b?.close))
    .sort((a, b) => a.close_ms - b.close_ms);

  if (!afterBars.length) return { ...trade, changed: false };

  const ttl = Number.isInteger(trade.ttl_bars_5m) && trade.ttl_bars_5m > 0 ? trade.ttl_bars_5m : 4;
  const maxHold = Number.isInteger(trade.max_hold_bars_5m) && trade.max_hold_bars_5m > 0 ? trade.max_hold_bars_5m : 36;

  // Replay deterministically from bar_close_ms so repeated cron ticks are 100% idempotent.
  status = trade.order_type === "LIMIT" ? "PENDING_LIMIT" : "OPEN";
  currentStop = initStop;
  partialTaken = false;
  beMoved = false;
  filledAt = trade.order_type === "MARKET" ? trade.opened_at : null;
  filledBarMs = trade.order_type === "MARKET" ? trade.bar_close_ms : null;
  closedAt = null;
  exitReason = null;
  realisedR = null;
  mfeR = 0;
  maeR = 0;
  barsHeld = 0;

  let waitBars = 0;
  for (let i = 0; i < afterBars.length; i += 1) {
    const b = afterBars[i];
    const barIso = new Date(b.close_ms).toISOString();

    if (status === "PENDING_LIMIT") {
      waitBars += 1;
      const touched = b.low <= entry && b.high >= entry;
      if (touched) {
        status = "OPEN";
        filledAt = barIso;
        filledBarMs = b.close_ms;
        // Same bar fill: check immediate adverse stop hit conservatively
        const slHitSameBar = dir === 1 ? b.low <= currentStop : b.high >= currentStop;
        if (slHitSameBar) {
          status = "CLOSED";
          exitReason = "SL_HIT";
          closedAt = barIso;
          realisedR = r3(-1 - costR);
          maeR = r3(Math.max(maeR, 1));
          break;
        }
        continue;
      }
      if (waitBars >= ttl) {
        status = "EXPIRED";
        exitReason = "EXPIRED";
        closedAt = barIso;
        realisedR = 0;
        break;
      }
      continue;
    }

    // OPEN or BE_PROTECTED
    barsHeld += 1;
    const favR = dir === 1 ? (b.high - entry) / risk : (entry - b.low) / risk;
    const advR = dir === 1 ? (entry - b.low) / risk : (b.high - entry) / risk;
    if (favR > mfeR) mfeR = r3(favR);
    if (advR > maeR) maeR = r3(advR);

    // 1. Conservative SL check first
    const slHit = dir === 1 ? b.low <= currentStop : b.high >= currentStop;
    if (slHit) {
      status = "CLOSED";
      closedAt = barIso;
      if (partialTaken) {
        exitReason = "TP1_BE";
        realisedR = r3(partialPct * tp1R - costR);
      } else if (beMoved) {
        exitReason = "BE_HIT";
        realisedR = r3(-costR);
      } else {
        exitReason = "SL_HIT";
        realisedR = r3(-1 - costR);
      }
      break;
    }

    // 2. Partial TP1 check (50% off + auto move SL to BE)
    const tp1Hit = dir === 1 ? b.high >= tp1 : b.low <= tp1;
    if (!partialTaken && tp1Hit) {
      partialTaken = true;
      beMoved = true;
      currentStop = entry;
      status = "BE_PROTECTED";
    }

    // 3. Full Runner TP2 check
    const tp2Hit = dir === 1 ? b.high >= tp2 : b.low <= tp2;
    if (tp2Hit) {
      status = "CLOSED";
      exitReason = "TP1_TP2";
      closedAt = barIso;
      realisedR = r3(partialPct * tp1R + (1 - partialPct) * tp2R - costR);
      break;
    }

    // 4. Auto-Breakeven trigger at +1.0R
    if (!beMoved && favR >= beTriggerR) {
      beMoved = true;
      currentStop = entry;
      status = "BE_PROTECTED";
    }

    // 5. Intraday Time Stop (36 bars = 3 hours)
    if (barsHeld >= maxHold) {
      const closeR = dir === 1 ? (b.close - entry) / risk : (entry - b.close) / risk;
      status = "CLOSED";
      exitReason = partialTaken ? "TP1_TIME" : "TIME_STOP";
      closedAt = barIso;
      realisedR = r3((partialTaken ? partialPct * tp1R + (1 - partialPct) * closeR : closeR) - costR);
      break;
    }

    // 6. Opposing OB Divergence Veto exit on the newest closed bar
    if (i === afterBars.length - 1 && vetoSide && vetoSide === trade.side) {
      const closeR = dir === 1 ? (b.close - entry) / risk : (entry - b.close) / risk;
      status = "CLOSED";
      exitReason = "VETO_EXIT";
      closedAt = barIso;
      realisedR = r3((partialTaken ? partialPct * tp1R + (1 - partialPct) * closeR : closeR) - costR);
      break;
    }
  }

  const next = {
    ...trade,
    status,
    current_stop: r2(currentStop),
    partial_taken: partialTaken ? 1 : 0,
    be_moved: beMoved ? 1 : 0,
    filled_at: filledAt,
    filled_bar_ms: filledBarMs,
    closed_at: closedAt,
    exit_reason: exitReason,
    realised_r: realisedR,
    bars_held: barsHeld,
    mfe_r: mfeR,
    mae_r: maeR,
  };
  const changed =
    next.status !== trade.status ||
    next.current_stop !== trade.current_stop ||
    next.partial_taken !== Number(trade.partial_taken) ||
    next.be_moved !== Number(trade.be_moved) ||
    next.exit_reason !== trade.exit_reason ||
    next.bars_held !== trade.bars_held ||
    next.mfe_r !== trade.mfe_r ||
    next.mae_r !== trade.mae_r;
  return { ...next, changed };
}

/** Pure: aggregates EA performance telemetry, risk state, cell breakdown, and graduation gate status. */
export function summarizePaperTrades(rows = [], { now = Date.now(), currentPrice = null } = {}) {
  const all = Array.isArray(rows) ? [...rows].sort((a, b) => (a.bar_close_ms ?? 0) - (b.bar_close_ms ?? 0)) : [];
  const todayUtc = new Date(now).toISOString().slice(0, 10);

  const openRows = all.filter((r) => r.status === "PENDING_LIMIT" || r.status === "OPEN" || r.status === "BE_PROTECTED");
  const activeRaw = openRows.at(-1) ?? null;
  let activeTrade = null;
  if (activeRaw) {
    const dir = activeRaw.side === "BUY" ? 1 : -1;
    const risk = Math.abs(Number(activeRaw.entry_price) - Number(activeRaw.stop_price));
    const unrealR =
      activeRaw.status !== "PENDING_LIMIT" && finite(currentPrice) && risk > 0
        ? r2((dir * (currentPrice - Number(activeRaw.entry_price))) / risk)
        : null;
    activeTrade = {
      trade_key: activeRaw.trade_key,
      opened_at: activeRaw.opened_at,
      side: activeRaw.side,
      order_type: activeRaw.order_type,
      pattern_cell: activeRaw.pattern_cell,
      session: activeRaw.session ?? null,
      sd_confirmed: Number(activeRaw.sd_confirmed) === 1,
      risk_pct: activeRaw.risk_pct,
      entry_price: r2(activeRaw.entry_price),
      stop_price: r2(activeRaw.stop_price),
      current_stop: r2(activeRaw.current_stop),
      tp1_price: r2(activeRaw.tp1_price),
      tp2_price: r2(activeRaw.tp2_price),
      status: activeRaw.status,
      partial_taken: Number(activeRaw.partial_taken) === 1,
      be_moved: Number(activeRaw.be_moved) === 1,
      bars_held: activeRaw.bars_held ?? 0,
      ttl_bars_5m: activeRaw.ttl_bars_5m ?? 4,
      max_hold_bars_5m: activeRaw.max_hold_bars_5m ?? 36,
      unrealized_r: unrealR,
      mfe_r: r2(activeRaw.mfe_r ?? 0),
      mae_r: r2(activeRaw.mae_r ?? 0),
    };
  }

  const closed = all.filter((r) => r.status === "CLOSED" && finite(r.realised_r));
  const expired = all.filter((r) => r.status === "EXPIRED");
  const filledCount = closed.length + openRows.filter((r) => r.status !== "PENDING_LIMIT").length;
  const totalSetups = all.length;

  let wins = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let cumR = 0;
  let peakR = 0;
  let maxDdR = 0;
  let sumMfe = 0;
  let sumMae = 0;
  let dailyR = 0;

  for (const t of closed) {
    const r = Number(t.realised_r);
    if (r > 0) {
      wins += 1;
      grossWinR += r;
    } else if (r < 0) {
      grossLossR += Math.abs(r);
    }
    cumR += r;
    if (cumR > peakR) peakR = cumR;
    const dd = peakR - cumR;
    if (dd > maxDdR) maxDdR = dd;
    sumMfe += Number(t.mfe_r ?? 0);
    sumMae += Number(t.mae_r ?? 0);
    if (String(t.closed_at ?? t.opened_at ?? "").slice(0, 10) === todayUtc) {
      dailyR += r;
    }
  }

  let consecutiveLosses = 0;
  let lastLossMs = null;
  for (let i = closed.length - 1; i >= 0; i -= 1) {
    if (Number(closed[i].realised_r) < 0) {
      consecutiveLosses += 1;
      if (lastLossMs == null) {
        const ts = Date.parse(String(closed[i].closed_at ?? ""));
        if (Number.isFinite(ts)) lastLossMs = ts;
      }
    } else {
      break;
    }
  }
  const barsSinceLastLoss = lastLossMs != null ? Math.max(0, Math.floor((now - lastLossMs) / 300_000)) : null;

  const n = closed.length;
  const fillRatePct = totalSetups > 0 ? r2((filledCount / totalSetups) * 100) : null;
  const winRatePct = n > 0 ? r2((wins / n) * 100) : null;
  const profitFactor = grossLossR > 0 ? r2(grossWinR / grossLossR) : grossWinR > 0 ? 99 : null;
  const expectancyR = n > 0 ? r3(cumR / n) : null;

  const cells = ["support_confluence", "resistance_confluence", "bearish_divergence", "bullish_divergence"];
  const byCell = Object.fromEntries(
    cells.map((cell) => {
      const sub = closed.filter((t) => t.pattern_cell === cell);
      const cw = sub.filter((t) => Number(t.realised_r) > 0).length;
      const net = sub.reduce((s, t) => s + Number(t.realised_r), 0);
      return [
        cell,
        {
          trades: sub.length,
          win_rate_pct: sub.length > 0 ? r2((cw / sub.length) * 100) : null,
          expectancy_r: sub.length > 0 ? r3(net / sub.length) : null,
          total_r: r2(net),
        },
      ];
    }),
  );

  const graduation = {
    min_trades: ALGO_GRADUATION_GATES.min_trades,
    trades: n,
    trades_ok: n >= ALGO_GRADUATION_GATES.min_trades,
    min_profit_factor: ALGO_GRADUATION_GATES.min_profit_factor,
    pf_ok: profitFactor != null && profitFactor >= ALGO_GRADUATION_GATES.min_profit_factor,
    min_expectancy_r: ALGO_GRADUATION_GATES.min_expectancy_r,
    expectancy_ok: expectancyR != null && expectancyR >= ALGO_GRADUATION_GATES.min_expectancy_r,
    max_drawdown_r: ALGO_GRADUATION_GATES.max_drawdown_r,
    dd_ok: maxDdR <= ALGO_GRADUATION_GATES.max_drawdown_r,
    ready:
      n >= ALGO_GRADUATION_GATES.min_trades &&
      profitFactor != null &&
      profitFactor >= ALGO_GRADUATION_GATES.min_profit_factor &&
      expectancyR != null &&
      expectancyR >= ALGO_GRADUATION_GATES.min_expectancy_r &&
      maxDdR <= ALGO_GRADUATION_GATES.max_drawdown_r,
  };

  const recentTrades = [...all]
    .reverse()
    .slice(0, 15)
    .map((t) => ({
      trade_key: t.trade_key,
      opened_at: t.opened_at,
      closed_at: t.closed_at ?? null,
      side: t.side,
      order_type: t.order_type,
      pattern_cell: t.pattern_cell,
      session: t.session ?? null,
      sd_confirmed: Number(t.sd_confirmed) === 1,
      entry_price: r2(t.entry_price),
      stop_price: r2(t.stop_price),
      tp1_price: r2(t.tp1_price),
      status: t.status,
      exit_reason: t.exit_reason ?? null,
      partial_taken: Number(t.partial_taken) === 1,
      be_moved: Number(t.be_moved) === 1,
      realised_r: finite(t.realised_r) ? r2(t.realised_r) : null,
      bars_held: t.bars_held ?? 0,
      mfe_r: r2(t.mfe_r ?? 0),
      mae_r: r2(t.mae_r ?? 0),
    }));

  return {
    schema: ALGO_PAPER_SCHEMA,
    active_trade: activeTrade,
    risk_state: {
      has_open_position: activeTrade != null,
      daily_r: r2(dailyR),
      consecutive_losses: consecutiveLosses,
      bars_since_last_loss: barsSinceLastLoss,
    },
    stats: {
      total_setups: totalSetups,
      filled_trades: filledCount,
      expired_count: expired.length,
      closed_trades: n,
      fill_rate_pct: fillRatePct,
      win_rate_pct: winRatePct,
      profit_factor: profitFactor,
      expectancy_r: expectancyR,
      total_r: r2(cumR),
      max_dd_r: r2(maxDdR),
      avg_mfe_r: n > 0 ? r2(sumMfe / n) : null,
      avg_mae_r: n > 0 ? r2(sumMae / n) : null,
      daily_r: r2(dailyR),
      consecutive_losses: consecutiveLosses,
    },
    by_cell: byCell,
    graduation,
    recent_trades: recentTrades,
  };
}

/** Read-only paper ledger summary for GET /api/algo-labs. Never throws. */
export async function readAlgoLabsPaperSummary(env, { now = Date.now(), currentPrice = null } = {}) {
  const db = env?.DB;
  if (!db?.prepare) return summarizePaperTrades([], { now, currentPrice });
  try {
    const rows =
      (
        await db
          .prepare("SELECT * FROM algo_labs_paper_trades ORDER BY bar_close_ms DESC LIMIT 400")
          .all()
      )?.results ?? [];
    return summarizePaperTrades(rows, { now, currentPrice });
  } catch (e) {
    if (noTable(e)) return summarizePaperTrades([], { now, currentPrice });
    return summarizePaperTrades([], { now, currentPrice });
  }
}

/**
 * Isolated 5m cron step: updates open/pending paper trades on closed 5m bars and records
 * any newly triggered 5m Algo Labs setup. Inert when ALGO_LABS_MODE === "off". Never throws.
 */
export async function algoLabsPaperStep(env, { now = Date.now(), evalBundle = null } = {}) {
  const mode = algoLabsMode(env);
  if (mode === "off") return { status: "off" };
  const db = env?.DB;
  if (!db?.prepare) return { status: "no_db" };
  try {
    await ensureAlgoPaperSchema(db);

    const existingRows =
      (await db.prepare("SELECT * FROM algo_labs_paper_trades ORDER BY bar_close_ms DESC LIMIT 400").all())?.results ?? [];
    const openRows = existingRows.filter((r) => r.status === "PENDING_LIMIT" || r.status === "OPEN" || r.status === "BE_PROTECTED");

    const bundle = evalBundle;
    if (!bundle || !bundle.closed5m?.length) return { status: "no_bars" };

    let updated = 0;
    const vetoSide = bundle.evalRes?.veto_side ?? null;
    for (const row of openRows) {
      const next = stepPaperTradeOnBars(row, bundle.closed5m, { vetoSide });
      if (!next.changed) continue;
      await db
        .prepare(
          `UPDATE algo_labs_paper_trades
           SET status = ?, current_stop = ?, partial_taken = ?, be_moved = ?,
               filled_at = ?, filled_bar_ms = ?, closed_at = ?, exit_reason = ?,
               realised_r = ?, bars_held = ?, mfe_r = ?, mae_r = ?
           WHERE trade_key = ?`,
        )
        .bind(
          next.status,
          next.current_stop,
          next.partial_taken,
          next.be_moved,
          next.filled_at,
          next.filled_bar_ms,
          next.closed_at,
          next.exit_reason,
          next.realised_r,
          next.bars_held,
          next.mfe_r,
          next.mae_r,
          row.trade_key,
        )
        .run();
      updated += 1;
    }

    // Re-check risk state after updating open trades
    const refreshedRows =
      updated > 0
        ? (await db.prepare("SELECT * FROM algo_labs_paper_trades ORDER BY bar_close_ms DESC LIMIT 400").all())?.results ?? []
        : existingRows;
    const summary = summarizePaperTrades(refreshedRows, { now });

    const ev = bundle.evalRes;
    const lastBar = bundle.closed5m.at(-1);
    let opened = null;
    if (
      ev &&
      (ev.action === "BUY" || ev.action === "SELL") &&
      ev.plan &&
      !summary.risk_state.has_open_position &&
      lastBar &&
      finite(lastBar.close_ms)
    ) {
      const tradeKey = `algo5m:${new Date(lastBar.close_ms).toISOString()}:${ev.action}`;
      const already = refreshedRows.some((r) => r.trade_key === tradeKey);
      if (!already) {
        const initStatus = ev.plan.order_type === "LIMIT" ? "PENDING_LIMIT" : "OPEN";
        const openedAt = new Date(lastBar.close_ms).toISOString();
        const meta = JSON.stringify({
          reason: ev.reason ?? null,
          boost_count: ev.boost_count ?? 0,
          sl_buffered: Boolean(ev.plan.sl_liquidity_buffered),
          tp1_sources: ev.plan.tp1_sources ?? [],
          has_pattern_target_confluence: Boolean(ev.plan.has_pattern_target_confluence),
        });
        await db
          .prepare(
            `INSERT OR IGNORE INTO algo_labs_paper_trades (
              trade_key, opened_at, bar_close_ms, side, order_type, pattern_cell, regime_tag, session,
              sd_confirmed, risk_multiplier, risk_pct, entry_price, stop_price, current_stop,
              tp1_price, tp2_price, atr_5m, ttl_bars_5m, max_hold_bars_5m, status,
              filled_at, filled_bar_ms, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            tradeKey,
            openedAt,
            lastBar.close_ms,
            ev.action,
            ev.plan.order_type,
            ev.candidate_pattern ?? "unknown",
            ev.mtf?.regime_tag ?? null,
            ev.plan.session ?? ev.ea_guard?.session?.label ?? null,
            ev.sd_confirmed ? 1 : 0,
            ev.risk_multiplier ?? 1,
            ev.plan.risk_pct ?? 0.5,
            ev.plan.entry,
            ev.plan.stop,
            ev.plan.stop,
            ev.plan.tp1,
            ev.plan.tp2,
            bundle.atr5m ?? null,
            ev.plan.ttl_bars_5m ?? 4,
            ev.plan.max_hold_bars_5m ?? 36,
            initStatus,
            initStatus === "OPEN" ? openedAt : null,
            initStatus === "OPEN" ? lastBar.close_ms : null,
            meta,
          )
          .run();
        opened = tradeKey;
      }
    }

    return { status: updated > 0 || opened ? "written" : "unchanged", updated, opened };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}

/** Retention cleanup: drops closed/expired paper rows older than 90 days; keeps open/pending rows. */
export async function pruneAlgoLabsPaperTrades(env, { now = Date.now() } = {}) {
  const db = env?.DB;
  if (!db?.prepare) return { status: "no_db", deleted: 0 };
  try {
    const cutoffIso = new Date(now - ALGO_PAPER_RETENTION_DAYS * 86_400_000).toISOString();
    const res = await db
      .prepare("DELETE FROM algo_labs_paper_trades WHERE status IN ('CLOSED', 'EXPIRED') AND closed_at IS NOT NULL AND closed_at < ?")
      .bind(cutoffIso)
      .run();
    return { status: "ok", deleted: res?.meta?.changes ?? 0 };
  } catch (e) {
    if (noTable(e)) return { status: "no_table", deleted: 0 };
    return { status: "failed", deleted: 0 };
  }
}
