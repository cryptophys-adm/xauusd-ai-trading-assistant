// PR-AL2 (xauusd#903): isolated record-only EA paper trade ledger & 5m lifecycle closer.
//
// Strictly isolated from Decision Engine, guardrails, council, Omega, and live EA signal.
// Evaluates every closed 5m bar when ALGO_LABS_MODE != "off", simulates realistic Limit-First
// fills with TTL expiry, partial TP1 (50%), automatic Breakeven at +1.0R, Veto early exit,
// time-stop protection, MFE/MAE tracking, and live graduation gate telemetry.
// Trades opened since the standalone-parity change carry meta_json.mgmt.model = "micro_lot_v1" and follow the local
// machine's 0.01-lot management instead (stepMicroLotPaperTrade); older rows keep the 50% partial replay.

import { algoEntrySnapshot } from "./algo-labs-entry-snapshot.mjs";
import { algoLabsMode, ALGO_LABS_RULES } from "./algo-labs-engine.mjs";

export const ALGO_PAPER_SCHEMA = "cryptophys.algo-labs-paper.v1";
export const ALGO_PAPER_RETENTION_DAYS = 90;
export const ALGO_GRADUATION_GATES = Object.freeze({
  min_trades: 100,
  min_profit_factor: 1.3,
  min_expectancy_r: 0.15,
  max_drawdown_r: 8.0,
});
export const ALGO_SELF_DEFENSE_RULES = Object.freeze({
  cell_rolling_min_trades: 20,
  session_rolling_min_trades: 20,
  global_rolling_min_trades: 30,
  global_demote_max_dd_r: 6.0,
  trail_swing_k: 2,
  trail_pad_atr: 0.15,
});
export const ALGO_SESSIONS = Object.freeze(["Asia", "London", "London/NY Overlap", "New York PM"]);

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
  { vetoSide = null, liveTick = null, costAtr = ALGO_LABS_RULES.estimated_cost_atr, beTriggerR = ALGO_LABS_RULES.be_trigger_r, partialPct = 0.5 } = {},
) {
  if (!trade || trade.status === "CLOSED" || trade.status === "EXPIRED") return { ...trade, changed: false };
  const dir = trade.side === "BUY" ? 1 : -1;
  const entry = Number(trade.entry_price);
  const initStop = Number(trade.stop_price);
  const tp1 = Number(trade.tp1_price);
  const rawTp2 = Number(trade.tp2_price);
  const risk = Math.abs(entry - initStop);
  if (!(risk > 0)) return { ...trade, changed: false };
  // Guard legacy rows: ensure runner TP2 is always strictly farther in profit than TP1.
  const tp2 = dir === 1 ? (rawTp2 > tp1 ? rawTp2 : r2(tp1 + risk)) : (rawTp2 < tp1 ? rawTp2 : r2(tp1 - risk));

  const atr = finite(trade.atr_5m) && trade.atr_5m > 0 ? trade.atr_5m : risk;
  const costR = (costAtr * atr) / risk;
  const tp1R = Math.abs(tp1 - entry) / risk;
  const tp2R = Math.abs(tp2 - entry) / risk;

  const afterBars = (Array.isArray(closed5mBars) ? closed5mBars : [])
    .filter((b) => finite(b?.close_ms) && b.close_ms > trade.bar_close_ms && finite(b?.high) && finite(b?.low) && finite(b?.close))
    .sort((a, b) => a.close_ms - b.close_ms);

  const hasLiveTick =
    liveTick &&
    finite(liveTick.bid) &&
    finite(liveTick.ask) &&
    liveTick.bid > 0 &&
    liveTick.ask >= liveTick.bid &&
    finite(liveTick.at_ms) &&
    liveTick.at_ms > trade.bar_close_ms;

  if (!afterBars.length && !hasLiveTick) return { ...trade, changed: false };

  const ttl = Number.isInteger(trade.ttl_bars_5m) && trade.ttl_bars_5m > 0 ? trade.ttl_bars_5m : 4;
  const maxHold = Number.isInteger(trade.max_hold_bars_5m) && trade.max_hold_bars_5m > 0 ? trade.max_hold_bars_5m : 36;

  // Replay deterministically over closed bars from bar_close_ms, then merge strictly monotonic prior
  // live-tick progress (so mid-bar fills, BE locks, or TP1 partials never regress before bar close).
  let status = trade.order_type === "LIMIT" ? "PENDING_LIMIT" : "OPEN";
  let currentStop = initStop;
  let partialTaken = false;
  let beMoved = false;
  let filledAt = trade.order_type === "MARKET" ? trade.opened_at : null;
  let filledBarMs = trade.order_type === "MARKET" ? trade.bar_close_ms : null;
  let closedAt = null;
  let exitReason = null;
  let realisedR = null;
  let mfeR = finite(trade.mfe_r) ? trade.mfe_r : 0;
  let maeR = finite(trade.mae_r) ? trade.mae_r : 0;
  let barsHeld = 0;

  let waitBars = 0;
  let openStartIdx = -1;
  let trailSwingRefExtreme = dir === 1 ? -Infinity : Infinity;
  let lastConfirmedSwingStop = null;
  const kSwing = ALGO_SELF_DEFENSE_RULES.trail_swing_k;
  const trailPad = ALGO_SELF_DEFENSE_RULES.trail_pad_atr * atr;
  const alreadyFilledBy =
    (trade.status === "OPEN" || trade.status === "BE_PROTECTED") && finite(trade.filled_bar_ms)
      ? trade.filled_bar_ms
      : null;

  for (let i = 0; i < afterBars.length; i += 1) {
    const b = afterBars[i];
    const barIso = new Date(b.close_ms).toISOString();

    if (status === "PENDING_LIMIT") {
      waitBars += 1;
      const filledPriorTick = alreadyFilledBy != null && b.close_ms >= alreadyFilledBy;
      const touched = (b.low <= entry && b.high >= entry) || filledPriorTick;
      if (touched) {
        status = "OPEN";
        filledAt = filledPriorTick && trade.filled_at ? trade.filled_at : barIso;
        filledBarMs = filledPriorTick ? alreadyFilledBy : b.close_ms;
        openStartIdx = i;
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

    if (openStartIdx < 0) openStartIdx = i;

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
        const runnerR = dir === 1 ? (currentStop - entry) / risk : (entry - currentStop) / risk;
        if (runnerR > 0.01) {
          exitReason = "TP1_TRAIL";
          realisedR = r3(partialPct * tp1R + (1 - partialPct) * runnerR - costR);
        } else {
          exitReason = "TP1_BE";
          realisedR = r3(partialPct * tp1R - costR);
        }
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
      trailSwingRefExtreme = dir === 1 ? b.high : b.low;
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

    // 4b. AL-EA-4 5m Structure Trail (strictly monotonic & profit-locking after TP1 partial + BE):
    // Checks causal 2-bar confirmed swing low/high at pivot = i - kSwing; when price breaks structure
    // past the prior extreme (BOS), advances runner SL behind that confirmed swing + 0.15 ATR pad.
    if (partialTaken && i - openStartIdx >= 2 * kSwing) {
      const pIdx = i - kSwing;
      if (pIdx >= openStartIdx + kSwing) {
        const pBar = afterBars[pIdx];
        let isSwing = true;
        for (let d = 1; d <= kSwing; d += 1) {
          if (dir === 1) {
            if (pBar.low > afterBars[pIdx - d].low || pBar.low > afterBars[pIdx + d].low) {
              isSwing = false;
              break;
            }
          } else {
            if (pBar.high < afterBars[pIdx - d].high || pBar.high < afterBars[pIdx + d].high) {
              isSwing = false;
              break;
            }
          }
        }
        if (isSwing) {
          lastConfirmedSwingStop = dir === 1 ? pBar.low - trailPad : pBar.high + trailPad;
        }
      }
      const bosNew = dir === 1 ? b.close > trailSwingRefExtreme : b.close < trailSwingRefExtreme;
      if (bosNew) {
        trailSwingRefExtreme = dir === 1 ? Math.max(trailSwingRefExtreme, b.high) : Math.min(trailSwingRefExtreme, b.low);
        if (finite(lastConfirmedSwingStop)) {
          const validTrail =
            dir === 1
              ? lastConfirmedSwingStop > currentStop && lastConfirmedSwingStop > entry && lastConfirmedSwingStop < b.close
              : lastConfirmedSwingStop < currentStop && lastConfirmedSwingStop < entry && lastConfirmedSwingStop > b.close;
          if (validTrail) {
            currentStop = r2(lastConfirmedSwingStop);
          }
        }
      } else {
        trailSwingRefExtreme = dir === 1 ? Math.max(trailSwingRefExtreme, b.high) : Math.min(trailSwingRefExtreme, b.low);
      }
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

  // Merge strictly monotonic prior live-tick progress (so mid-bar fills, BE, partial, or trail never regress).
  if (finite(trade.bars_held) && trade.bars_held > barsHeld) barsHeld = trade.bars_held;
  if (status === "PENDING_LIMIT" && (trade.status === "OPEN" || trade.status === "BE_PROTECTED")) {
    status = trade.status;
    filledAt = trade.filled_at ?? filledAt;
    filledBarMs = finite(trade.filled_bar_ms) ? trade.filled_bar_ms : filledBarMs;
  }
  if (status !== "CLOSED" && status !== "EXPIRED") {
    if (Number(trade.partial_taken) === 1 && !partialTaken) partialTaken = true;
    if (Number(trade.be_moved) === 1 && !beMoved) {
      beMoved = true;
      if (status === "OPEN") status = "BE_PROTECTED";
    }
    const prevStop = Number(trade.current_stop);
    if (finite(prevStop)) {
      if (dir === 1 && prevStop > currentStop) currentStop = prevStop;
      if (dir === -1 && prevStop < currentStop) currentStop = prevStop;
    }
  }

  // Real-time live-tick resting order evaluation (SL / BE / TP1 / TP2 / Limit fill) between closed 5m bars:
  // Entries are ALWAYS created on closed 5m bars; resting broker orders execute intrabar on live Bid/Ask.
  const lastClosedMs = afterBars.length ? afterBars[afterBars.length - 1].close_ms : trade.bar_close_ms;
  if (hasLiveTick && liveTick.at_ms > lastClosedMs && status !== "CLOSED" && status !== "EXPIRED") {
    const tickIso = new Date(liveTick.at_ms).toISOString();
    const fillPx = dir === 1 ? liveTick.ask : liveTick.bid;
    const exitPx = dir === 1 ? liveTick.bid : liveTick.ask;

    if (status === "PENDING_LIMIT") {
      const filledLive = dir === 1 ? fillPx <= entry : fillPx >= entry;
      if (filledLive) {
        status = "OPEN";
        filledAt = tickIso;
        filledBarMs = liveTick.at_ms;
      }
    }

    if (status === "OPEN" || status === "BE_PROTECTED") {
      const tickR = dir === 1 ? (exitPx - entry) / risk : (entry - exitPx) / risk;
      if (tickR > mfeR) mfeR = r3(tickR);
      if (-tickR > maeR) maeR = r3(-tickR);

      const slHitLive = dir === 1 ? exitPx <= currentStop : exitPx >= currentStop;
      if (slHitLive) {
        status = "CLOSED";
        closedAt = tickIso;
        // F7 (#931 review): the stop fills at the tick that touched it (a gap through the stop fills worse, never at it).
        if (partialTaken) {
          const runnerR = dir === 1 ? (currentStop - entry) / risk : (entry - currentStop) / risk;
          exitReason = runnerR > 0.01 ? "TP1_TRAIL" : "TP1_BE";
          realisedR = r3(partialPct * tp1R + (1 - partialPct) * tickR - costR);
        } else if (beMoved) {
          exitReason = "BE_HIT";
          realisedR = r3(tickR - costR);
        } else {
          exitReason = "SL_HIT";
          realisedR = r3(tickR - costR);
        }
      } else {
        const tp1HitLive = dir === 1 ? exitPx >= tp1 : exitPx <= tp1;
        if (!partialTaken && tp1HitLive) {
          partialTaken = true;
          beMoved = true;
          currentStop = dir === 1 ? Math.max(currentStop, entry) : Math.min(currentStop, entry);
          status = "BE_PROTECTED";
        }
        const tp2HitLive = dir === 1 ? exitPx >= tp2 : exitPx <= tp2;
        if (tp2HitLive) {
          status = "CLOSED";
          exitReason = "TP1_TP2";
          closedAt = tickIso;
          realisedR = r3(partialPct * tp1R + (1 - partialPct) * tp2R - costR);
        } else if (!beMoved && tickR >= beTriggerR) {
          beMoved = true;
          currentStop = dir === 1 ? Math.max(currentStop, entry) : Math.min(currentStop, entry);
          status = "BE_PROTECTED";
        }
      }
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

// ---------------------------------------------------------------------------------------------------------------
// Standalone parity (cryptophys-algo-labs-local): the local machine trades an unsplittable 0.01 lot on MT5 and
// manages it with the rules below. They live here, in the shared engine, so the local daemon (broker intents) and
// the paper ledger (stepMicroLotPaperTrade) run the same code.
// ---------------------------------------------------------------------------------------------------------------

/** Management model stamped into `meta_json.mgmt.model` of paper trades opened with the standalone rules. */
export const ALGO_MICRO_LOT_MODEL = "micro_lot_v1";

/** Equity throttle: halve the risk per trade while closed-trade equity sits more than dd_r below its peak. */
export const ALGO_EQUITY_THROTTLE = Object.freeze({ dd_r: 4.0, multiplier: 0.5 });

/** Current drawdown from the closed-trade equity peak (R) and the risk multiplier it implies. Row order does not matter. */
export function algoEquityThrottleState(rows = []) {
  const closed = (Array.isArray(rows) ? [...rows] : [])
    .filter((r) => r?.status === "CLOSED" && finite(Number(r.realised_r)))
    .sort((a, b) => (a.bar_close_ms ?? 0) - (b.bar_close_ms ?? 0));
  let cum = 0;
  let peak = 0;
  for (const t of closed) {
    cum += Number(t.realised_r);
    if (cum > peak) peak = cum;
  }
  const ddR = r2(peak - cum);
  const active = ddR > ALGO_EQUITY_THROTTLE.dd_r;
  return { dd_from_peak_r: ddR, threshold_r: ALGO_EQUITY_THROTTLE.dd_r, active, multiplier: active ? ALGO_EQUITY_THROTTLE.multiplier : 1 };
}

const parseMeta = (trade) => {
  try {
    const m = trade?.meta_json ? JSON.parse(trade.meta_json) : {};
    return m && typeof m === "object" ? m : {};
  } catch {
    return {};
  }
};

/** True when a paper trade was opened under the standalone micro-lot management model. */
export function isMicroLotPaperTrade(trade) {
  return parseMeta(trade)?.mgmt?.model === ALGO_MICRO_LOT_MODEL;
}

const trendAlignedFor = (ts, dir) =>
  ts?.available === true &&
  ts.signal_dir === dir &&
  Number(ts.overlay_alignment ?? 0) >= 3 &&
  !((dir === 1 && ts.climax_exit === "long_exit") || (dir === -1 && ts.climax_exit === "short_exit"));

/**
 * Causal 5m structure trail after TP1: the runner stop moves behind the last confirmed 2-bar swing (+0.15 ATR pad)
 * whenever a bar closes beyond the prior extreme. Returns the new stop, or null when it does not improve.
 */
export function computeCausalTrailStop(trade, closed5m = []) {
  if (!trade || Number(trade.partial_taken) !== 1 || !finite(trade.filled_bar_ms)) return null;
  const dir = trade.side === "BUY" ? 1 : -1;
  const entry = Number(trade.entry_price);
  const currentStop = Number(trade.current_stop ?? trade.stop_price);
  const risk = Math.abs(entry - Number(trade.stop_price));
  const atr = finite(trade.atr_5m) && trade.atr_5m > 0 ? trade.atr_5m : risk;
  const k = ALGO_SELF_DEFENSE_RULES.trail_swing_k;
  const pad = ALGO_SELF_DEFENSE_RULES.trail_pad_atr * atr;

  const bars = (Array.isArray(closed5m) ? closed5m : [])
    .filter((b) => finite(b?.close_ms) && b.close_ms >= trade.filled_bar_ms)
    .sort((a, b) => a.close_ms - b.close_ms);
  if (bars.length < 2 * k + 1) return null;

  let refExtreme = dir === 1 ? -Infinity : Infinity;
  let lastSwingStop = null;
  let bestStop = currentStop;

  for (let i = 0; i < bars.length; i += 1) {
    const b = bars[i];
    if (i >= 2 * k) {
      const pIdx = i - k;
      const pBar = bars[pIdx];
      let isSwing = true;
      for (let d = 1; d <= k; d += 1) {
        if (dir === 1) {
          if (pBar.low > bars[pIdx - d].low || pBar.low > bars[pIdx + d].low) { isSwing = false; break; }
        } else {
          if (pBar.high < bars[pIdx - d].high || pBar.high < bars[pIdx + d].high) { isSwing = false; break; }
        }
      }
      if (isSwing) lastSwingStop = dir === 1 ? pBar.low - pad : pBar.high + pad;
    }
    const bos = dir === 1 ? b.close > refExtreme : b.close < refExtreme;
    if (bos && finite(lastSwingStop)) {
      const valid =
        dir === 1
          ? lastSwingStop > bestStop + 0.05 && lastSwingStop > entry && lastSwingStop < b.close
          : lastSwingStop < bestStop - 0.05 && lastSwingStop < entry && lastSwingStop > b.close;
      if (valid) bestStop = r2(lastSwingStop);
    }
    refExtreme = dir === 1 ? Math.max(refExtreme, b.high) : Math.min(refExtreme, b.low);
  }
  return bestStop !== currentStop ? bestStop : null;
}

/**
 * Smart Hybrid TP1 decision for an unsplittable micro-lot (0.01 lot, where a 50% partial close is impossible):
 * - when 5m momentum still supports TP2 (trend aligned with >= 3 overlays, no RSI climax, no opposing veto, and
 *   TP2 room >= 0.8R), lock profit with SL+ at max(+1.0R, 75% of TP1) and let the runner chase TP2 and the trails;
 * - otherwise close 100% at TP1.
 */
export function evaluateMicroLotTp1Action({ trade, posVolume, minLot = 0.01, evalSnapshot = null, vetoSide = null }) {
  if (!trade || !finite(posVolume) || posVolume >= minLot * 2 - 1e-9) {
    return { isMicroLot: false, action: "PARTIAL_CLOSE" };
  }
  const dir = trade.side === "BUY" ? 1 : -1;
  const entry = Number(trade.entry_price);
  const stop = Number(trade.stop_price);
  const tp1 = Number(trade.tp1_price);
  const tp2 = Number(trade.tp2_price);
  const risk = Math.abs(entry - stop);
  const tp1Dist = Math.abs(tp1 - entry);
  const runnerRoom = Math.abs(tp2 - tp1);
  if (!(risk > 0) || !(tp1Dist > 0)) return { isMicroLot: true, action: "CLOSE_TP1", reason: "invalid_risk" };

  const trendAligned = trendAlignedFor(evalSnapshot?.mtf?.trend_5m ?? null, dir);
  const noVeto = !vetoSide || vetoSide !== trade.side;
  const hasRunnerRoom = runnerRoom >= 0.8 * risk;

  if (trendAligned && noVeto && hasRunnerRoom) {
    const rawLock = Math.max(risk * 1.0, tp1Dist * 0.75);
    const maxSafeLock = Math.max(risk * 0.5, tp1Dist - 0.35); // keep a small buffer inside TP1 for the broker stop level
    const lockDist = Math.min(rawLock, maxSafeLock);
    const slPlus = dir === 1 ? r2(entry + lockDist) : r2(entry - lockDist);
    const curStop = Number(trade.current_stop ?? stop);
    const improves = dir === 1 ? slPlus > curStop + 0.05 && slPlus > entry : slPlus < curStop - 0.05 && slPlus < entry;
    if (improves) {
      return { isMicroLot: true, action: "EXTEND_SL_PLUS", sl_plus: slPlus, reason: "momentum_aligned_extend_tp2" };
    }
  }

  return {
    isMicroLot: true,
    action: "CLOSE_TP1",
    reason: !trendAligned ? "no_momentum_for_tp2" : !noVeto ? "opposing_veto" : "limited_tp2_room",
  };
}

/**
 * Chandelier / ATR ratchet trail after TP1: SL+ follows `peak - 1.5 x ATR_5m` (BUY) / `trough + 1.5 x ATR_5m` (SELL),
 * monotonic, with a $0.50 step, so straight-line trends without a swing pullback are trailed too.
 */
export function computeAtrRatchetStop({ trade, exitPx = null, closed5m = [], atrMult = 1.5, minStep = 0.5 }) {
  if (!trade || Number(trade.partial_taken) !== 1) return null;
  const dir = trade.side === "BUY" ? 1 : -1;
  const entry = Number(trade.entry_price);
  const currentStop = Number(trade.current_stop ?? trade.stop_price);
  const risk = Math.abs(entry - Number(trade.stop_price));
  const atr = finite(trade.atr_5m) && trade.atr_5m > 0 ? trade.atr_5m : risk;
  if (!(atr > 0)) return null;

  const afterBars = (Array.isArray(closed5m) ? closed5m : []).filter(
    (b) => finite(b?.close_ms) && b.close_ms >= (trade.filled_bar_ms ?? trade.bar_close_ms),
  );
  let extreme = finite(exitPx) ? exitPx : entry;
  for (const b of afterBars) {
    if (dir === 1 && finite(b.high) && b.high > extreme) extreme = b.high;
    if (dir === -1 && finite(b.low) && b.low < extreme) extreme = b.low;
  }

  const candidate = dir === 1 ? r2(extreme - atrMult * atr) : r2(extreme + atrMult * atr);
  if (!finite(candidate)) return null;
  const safeFromSpot = !finite(exitPx) || (dir === 1 ? candidate <= exitPx - 0.35 : candidate >= exitPx + 0.35);
  const improves =
    dir === 1
      ? candidate >= currentStop + minStep && candidate > entry && safeFromSpot
      : candidate <= currentStop - minStep && candidate < entry && safeFromSpot;
  return improves ? candidate : null;
}

/**
 * Dynamic TP2 -> TP3 -> TP4+ extension: when price is within max(0.5 ATR, 0.35R) of the active target while 5m
 * momentum stays aligned (overlays >= 3, no RSI climax, no opposing veto, more than 8 bars before the time stop,
 * fewer than 4 extensions), lock SL+ at 85% of the target distance and move the hard TP out by +2.0R.
 */
export function evaluateTp2ExtendAction({ trade, exitPx, evalSnapshot = null, vetoSide = null, barsHeld = 0, maxExtensions = 4 }) {
  if (!trade || Number(trade.partial_taken) !== 1 || !finite(exitPx)) return { extend: false };
  const maxHold = Number(trade.max_hold_bars_5m ?? 36);
  if (barsHeld >= maxHold - 8) return { extend: false, reason: "near_time_stop" };

  const prevExt = Number(parseMeta(trade).tp_extensions ?? 0);
  if (prevExt >= maxExtensions) return { extend: false, reason: "max_extensions_reached" };

  const dir = trade.side === "BUY" ? 1 : -1;
  const entry = Number(trade.entry_price);
  const stop = Number(trade.stop_price);
  const currentStop = Number(trade.current_stop ?? stop);
  const tp2 = Number(trade.tp2_price);
  const risk = Math.abs(entry - stop);
  const atr = finite(trade.atr_5m) && trade.atr_5m > 0 ? trade.atr_5m : risk;
  if (!(risk > 0) || !(atr > 0)) return { extend: false };

  const distToTp = dir === 1 ? tp2 - exitPx : exitPx - tp2;
  const triggerBand = Math.max(0.5 * atr, 0.35 * risk);
  if (distToTp <= 0 || distToTp > triggerBand) return { extend: false };

  const trendAligned = trendAlignedFor(evalSnapshot?.mtf?.trend_5m ?? null, dir);
  const noVeto = !vetoSide || vetoSide !== trade.side;
  if (!trendAligned || !noVeto) return { extend: false, reason: "momentum_fading" };

  const tpDist = Math.abs(tp2 - entry);
  const lockDist = Math.min(tpDist * 0.85, Math.max(risk, tpDist - 0.5));
  const targetSl = dir === 1 ? r2(Math.max(currentStop, entry + lockDist)) : r2(Math.min(currentStop, entry - lockDist));
  const safeSl = dir === 1 ? Math.min(targetSl, r2(exitPx - 0.35)) : Math.max(targetSl, r2(exitPx + 0.35));
  const finalSl = dir === 1 ? r2(Math.max(currentStop, safeSl)) : r2(Math.min(currentStop, safeSl));
  const newTp = dir === 1 ? r2(tp2 + 2.0 * risk) : r2(tp2 - 2.0 * risk);

  return { extend: true, step: prevExt + 1, new_sl: finalSl, new_tp: newTp, reason: "TP2_EXTEND" };
}

/** Compact copy of a trend_signals reading: the only fields the micro-lot rules read. */
function slimTrend(ts) {
  if (!ts || ts.available !== true) return null;
  return { available: true, signal_dir: ts.signal_dir ?? 0, overlay_alignment: ts.overlay_alignment ?? 0, climax_exit: ts.climax_exit ?? null };
}

/**
 * Paper twin of the standalone machine's 0.01-lot broker management. Unlike stepPaperTradeOnBars (a replay), it is
 * incremental: it advances only the 5m bars after `meta_json.mgmt.last_bar_ms`, because the TP1 and TP-extension
 * decisions depend on the momentum reading at the time (`trend5m`, the 5m trend_signals reading of the newest bar;
 * the tick path reuses the copy stored with the trade). One full-size position, no partial close:
 *   SL first -> hard TP (the active target) -> TP1 Smart Hybrid (close 100% or SL+ lock) -> Auto-BE at +1R ->
 *   after TP1: TP extension, else max(structure trail, ATR ratchet) -> time stop -> veto exit (newest bar).
 * Live ticks after the newest closed bar may fill a limit, hit SL/TP, take the TP1 decision, move BE, extend or
 * ratchet (the structure trail runs on closed bars only).
 */
export function stepMicroLotPaperTrade(
  trade,
  closed5mBars = [],
  { vetoSide = null, liveTick = null, trend5m = undefined, costAtr = ALGO_LABS_RULES.estimated_cost_atr, beTriggerR = ALGO_LABS_RULES.be_trigger_r } = {},
) {
  if (!trade || trade.status === "CLOSED" || trade.status === "EXPIRED") return { ...trade, changed: false };
  const dir = trade.side === "BUY" ? 1 : -1;
  const entry = Number(trade.entry_price);
  const initStop = Number(trade.stop_price);
  const tp1 = Number(trade.tp1_price);
  const risk = Math.abs(entry - initStop);
  if (!(risk > 0)) return { ...trade, changed: false };
  const atr = finite(trade.atr_5m) && trade.atr_5m > 0 ? trade.atr_5m : risk;
  const costR = (costAtr * atr) / risk;
  const ttl = Number.isInteger(trade.ttl_bars_5m) && trade.ttl_bars_5m > 0 ? trade.ttl_bars_5m : 4;
  const maxHold = Number.isInteger(trade.max_hold_bars_5m) && trade.max_hold_bars_5m > 0 ? trade.max_hold_bars_5m : 36;

  const meta = parseMeta(trade);
  const mg = { ...(meta.mgmt ?? {}), model: ALGO_MICRO_LOT_MODEL };
  const fromBars = trend5m !== undefined; // the closed-bar path passes trend5m (null allowed); the tick path omits it
  if (fromBars) {
    mg.trend_5m = slimTrend(trend5m);
    mg.veto_side = vetoSide ?? null;
  }
  const snapshot = { mtf: { trend_5m: mg.trend_5m ?? null } };
  const decisionVeto = fromBars ? vetoSide : (mg.veto_side ?? null);

  const s = {
    status: trade.status,
    stop: finite(Number(trade.current_stop)) ? Number(trade.current_stop) : initStop,
    tp: Number(trade.tp2_price),
    partial: Number(trade.partial_taken) === 1,
    be: Number(trade.be_moved) === 1,
    filledAt: trade.filled_at ?? null,
    filledBarMs: finite(trade.filled_bar_ms) ? trade.filled_bar_ms : null,
    closedAt: null,
    exitReason: null,
    realisedR: null,
    mfe: finite(trade.mfe_r) ? trade.mfe_r : 0,
    mae: finite(trade.mae_r) ? trade.mae_r : 0,
    barsHeld: finite(trade.bars_held) ? trade.bars_held : 0,
    wait: Number(mg.wait_bars ?? 0),
    ext: Number(meta.tp_extensions ?? 0),
    microExt: Boolean(meta.micro_tp1_extended),
  };
  const open = () => s.status === "OPEN" || s.status === "BE_PROTECTED";
  const view = () => ({
    ...trade,
    current_stop: s.stop,
    tp2_price: s.tp,
    partial_taken: s.partial ? 1 : 0,
    be_moved: s.be ? 1 : 0,
    filled_bar_ms: s.filledBarMs,
    meta_json: JSON.stringify({ tp_extensions: s.ext }),
  });
  const close = (px, iso, reason) => {
    s.status = "CLOSED";
    s.closedAt = iso;
    s.exitReason = reason;
    s.realisedR = r3((dir === 1 ? (px - entry) / risk : (entry - px) / risk) - costR);
  };
  const stopReason = () => {
    const lockedR = dir === 1 ? (s.stop - entry) / risk : (entry - s.stop) / risk;
    if (s.partial) return lockedR > 0.01 ? "TP1_TRAIL" : "TP1_BE";
    if (s.be) return lockedR > 0.01 ? "TRAIL_STOP" : "BE_HIT";
    return "SL_HIT";
  };
  const track = (fav, adv) => {
    if (fav > s.mfe) s.mfe = r3(fav);
    if (adv > s.mae) s.mae = r3(adv);
  };
  const moveStop = (to) => {
    if (!finite(to)) return;
    s.stop = dir === 1 ? Math.max(s.stop, to) : Math.min(s.stop, to);
  };
  // TP1 Smart Hybrid; returns true when the trade closed
  const tp1Decision = (iso) => {
    const micro = evaluateMicroLotTp1Action({ trade: view(), posVolume: 0.01, evalSnapshot: snapshot, vetoSide: decisionVeto });
    if (micro.action === "EXTEND_SL_PLUS") {
      moveStop(micro.sl_plus);
      s.partial = true;
      s.be = true;
      s.microExt = true;
      s.status = "BE_PROTECTED";
      return false;
    }
    close(tp1, iso, "TP1_FULL");
    return true;
  };
  const postTp1 = (exitPx, bars, withStructure) => {
    const ext = evaluateTp2ExtendAction({ trade: view(), exitPx, evalSnapshot: snapshot, vetoSide: decisionVeto, barsHeld: s.barsHeld });
    if (ext.extend) {
      moveStop(ext.new_sl);
      s.tp = ext.new_tp;
      s.ext = ext.step;
      return;
    }
    const structTrail = withStructure ? computeCausalTrailStop(view(), bars) : null;
    const atrTrail = computeAtrRatchetStop({ trade: view(), exitPx, closed5m: bars });
    const cands = [structTrail, atrTrail].filter(finite);
    if (cands.length) moveStop(dir === 1 ? Math.max(...cands) : Math.min(...cands));
  };

  const allBars = (Array.isArray(closed5mBars) ? closed5mBars : [])
    .filter((b) => finite(b?.close_ms) && finite(b?.high) && finite(b?.low) && finite(b?.close))
    .sort((a, b) => a.close_ms - b.close_ms);
  const lastMs = finite(mg.last_bar_ms) ? mg.last_bar_ms : trade.bar_close_ms;
  const newBars = allBars.filter((b) => b.close_ms > lastMs);

  for (let i = 0; i < newBars.length && (s.status === "PENDING_LIMIT" || open()); i += 1) {
    const b = newBars[i];
    const iso = new Date(b.close_ms).toISOString();
    mg.last_bar_ms = b.close_ms;
    if (s.status === "PENDING_LIMIT") {
      s.wait += 1;
      if (b.low <= entry && b.high >= entry) {
        s.status = "OPEN";
        s.filledAt = iso;
        s.filledBarMs = b.close_ms;
        if (dir === 1 ? b.low <= s.stop : b.high >= s.stop) {
          track(0, 1);
          close(s.stop, iso, "SL_HIT");
        }
      } else if (s.wait >= ttl) {
        s.status = "EXPIRED";
        s.closedAt = iso;
        s.exitReason = "EXPIRED";
        s.realisedR = 0;
      }
      continue;
    }
    s.barsHeld += 1;
    track(dir === 1 ? (b.high - entry) / risk : (entry - b.low) / risk, dir === 1 ? (entry - b.low) / risk : (b.high - entry) / risk);
    if (dir === 1 ? b.low <= s.stop : b.high >= s.stop) { close(s.stop, iso, stopReason()); break; }
    if (dir === 1 ? b.high >= s.tp : b.low <= s.tp) { close(s.tp, iso, s.ext > 0 ? `TP${s.ext + 2}_HIT` : "TP2_HIT"); break; }
    let tp1Now = false;
    if (!s.partial && (dir === 1 ? b.high >= tp1 : b.low <= tp1)) {
      if (tp1Decision(iso)) break;
      tp1Now = true;
    }
    if (!s.be && (dir === 1 ? (b.high - entry) / risk : (entry - b.low) / risk) >= beTriggerR) {
      moveStop(entry);
      s.be = true;
      s.status = "BE_PROTECTED";
    }
    if (s.partial && !tp1Now) postTp1(b.close, allBars.filter((x) => x.close_ms <= b.close_ms), true);
    if (s.barsHeld >= maxHold) { close(b.close, iso, s.partial ? "TP1_TIME" : "TIME_STOP"); break; }
    if (fromBars && i === newBars.length - 1 && vetoSide && vetoSide === trade.side) { close(b.close, iso, "VETO_EXIT"); break; }
  }

  const hasLiveTick =
    liveTick && finite(liveTick.bid) && finite(liveTick.ask) && liveTick.bid > 0 && liveTick.ask >= liveTick.bid &&
    finite(liveTick.at_ms) && liveTick.at_ms > (finite(mg.last_bar_ms) ? mg.last_bar_ms : trade.bar_close_ms);
  if (hasLiveTick && (s.status === "PENDING_LIMIT" || open())) {
    const iso = new Date(liveTick.at_ms).toISOString();
    const fillPx = dir === 1 ? liveTick.ask : liveTick.bid;
    const exitPx = dir === 1 ? liveTick.bid : liveTick.ask;
    if (s.status === "PENDING_LIMIT" && (dir === 1 ? fillPx <= entry : fillPx >= entry)) {
      s.status = "OPEN";
      s.filledAt = iso;
      s.filledBarMs = liveTick.at_ms;
    }
    if (open()) {
      const tickR = dir === 1 ? (exitPx - entry) / risk : (entry - exitPx) / risk;
      track(tickR, -tickR);
      // F7 (#931 review): a stop is a market order once touched; a tick that gapped through it fills at the tick, not
      // at the stop (a target is a resting limit and keeps its price).
      if (dir === 1 ? exitPx <= s.stop : exitPx >= s.stop) close(exitPx, iso, stopReason());
      else if (dir === 1 ? exitPx >= s.tp : exitPx <= s.tp) close(s.tp, iso, s.ext > 0 ? `TP${s.ext + 2}_HIT` : "TP2_HIT");
      else if (!s.partial && (dir === 1 ? exitPx >= tp1 : exitPx <= tp1)) tp1Decision(iso);
      else if (!s.be && tickR >= beTriggerR) {
        moveStop(entry);
        s.be = true;
        s.status = "BE_PROTECTED";
      } else if (s.partial) postTp1(exitPx, allBars, false);
    }
  }

  mg.wait_bars = s.wait;
  const nextMeta = { ...meta, mgmt: mg };
  if (s.ext > 0) nextMeta.tp_extensions = s.ext;
  if (s.microExt) nextMeta.micro_tp1_extended = true;
  const next = {
    ...trade,
    status: s.status,
    current_stop: r2(s.stop),
    tp2_price: r2(s.tp),
    partial_taken: s.partial ? 1 : 0,
    be_moved: s.be ? 1 : 0,
    filled_at: s.filledAt,
    filled_bar_ms: s.filledBarMs,
    closed_at: s.closedAt,
    exit_reason: s.exitReason,
    realised_r: s.realisedR,
    bars_held: s.barsHeld,
    mfe_r: s.mfe,
    mae_r: s.mae,
    meta_json: JSON.stringify(nextMeta),
  };
  const changed =
    next.status !== trade.status ||
    next.current_stop !== trade.current_stop ||
    next.tp2_price !== trade.tp2_price ||
    next.partial_taken !== Number(trade.partial_taken) ||
    next.be_moved !== Number(trade.be_moved) ||
    next.exit_reason !== trade.exit_reason ||
    next.bars_held !== trade.bars_held ||
    next.mfe_r !== trade.mfe_r ||
    next.mae_r !== trade.mae_r ||
    next.meta_json !== trade.meta_json;
  return { ...next, changed };
}

// Record only (xauusd#903): the same paper trade with its target at +1R instead of TP1. A 180-day study (2026-12-09)
// found TP1 at a median 2.15R while 32% of stopped trades had first reached +1R, and a fixed 1R target was the only
// variant positive in and out of sample, too weakly to change the plan. So each closed paper trade also records what
// that arm would have returned, and nothing reads it to decide, gate or size (test/algo-labs-shadow-1r.test.mjs S1R-6).
// The arm keeps the trade's original stop and cost; its target is entry +1R. Closed 5m bars that open at or after the
// fill are scanned up to the trade's close (stop first when one bar touches both). When none decides it, the arm made
// +1R if the trade reached +1R (R or MFE); otherwise it shared the trade's own exit (veto, time stop, trail, a tick).
export const ALGO_SHADOW_1R_VERSION = "algo_shadow_1r_v1";

/** Pure: the record-only outcome of a closed paper trade with its target at +1R; null when it cannot be computed. */
export function shadow1rOutcome(trade, closed5m = [], { costAtr = ALGO_LABS_RULES.estimated_cost_atr } = {}) {
  const dir = trade?.side === "BUY" ? 1 : trade?.side === "SELL" ? -1 : 0;
  const entry = Number(trade?.entry_price);
  const stop = Number(trade?.stop_price);
  const filledMs = trade?.filled_bar_ms == null ? NaN : Number(trade.filled_bar_ms);
  const mainR = Number(trade?.realised_r);
  const risk = (entry - stop) * dir;
  if (!dir || !(risk > 0) || !finite(filledMs) || !finite(mainR)) return null;
  const atr = finite(trade.atr_5m) && trade.atr_5m > 0 ? trade.atr_5m : risk;
  const costR = (costAtr * atr) / risk;
  const target = entry + dir * risk;
  const closedMs = Date.parse(String(trade.closed_at ?? ""));
  const out = (r, exit, bars) => ({ schema: ALGO_SHADOW_1R_VERSION, applied: false, target_r: 1, r: r3(r), exit, bars });
  let bars = 0;
  for (const b of Array.isArray(closed5m) ? closed5m : []) {
    if (!finite(b?.close_ms) || b.close_ms - 300_000 < filledMs) continue;
    if (Number.isFinite(closedMs) && b.close_ms > closedMs) continue;
    bars += 1;
    if (dir === 1 ? b.low <= stop : b.high >= stop) return out(-1 - costR, "stop", bars);
    if (dir === 1 ? b.high >= target : b.low <= target) return out(1 - costR, "target", bars);
  }
  // Undecided by closed bars: the price reached +1R if the trade did (its R or its MFE, ticks included), and the stop
  // cannot have come first, since the trade itself was still open then.
  const reached = mainR >= 1 - costR || Number(trade.mfe_r) >= 1;
  return reached ? out(1 - costR, "target", bars) : out(mainR, "shared_exit", bars);
}

/** Pure: `next` with meta_json.shadow_1r added when this step closes a filled trade; otherwise `next` unchanged. */
export function withShadow1r(prev, next, closed5m = []) {
  if (next?.status !== "CLOSED" || prev?.status === "CLOSED") return next;
  const shadow = shadow1rOutcome(next, closed5m);
  if (!shadow) return next;
  let meta = {};
  try {
    meta = next.meta_json ? JSON.parse(next.meta_json) : {};
  } catch {
    meta = {};
  }
  return { ...next, meta_json: JSON.stringify({ ...meta, shadow_1r: shadow }) };
}

/** Pure: the 1R arm stored on a paper trade, or null. The one reader of the stored arm (record only, for the view). */
function shadow1rOf(row) {
  try {
    const s = row?.meta_json ? JSON.parse(row.meta_json)?.shadow_1r : null;
    return s && finite(s.r) ? s : null;
  } catch {
    return null;
  }
}

/** Order of closed trades for a curve: by close time, then by bar (rows come newest first from the ledger). */
const closedOrder = (a, b) =>
  (Date.parse(String(a?.closed_at ?? "")) || 0) - (Date.parse(String(b?.closed_at ?? "")) || 0) || (a?.bar_close_ms ?? 0) - (b?.bar_close_ms ?? 0);

/**
 * Pure (Algo Labs redesign): the equity of a sequence of closed-trade R values, R only: max drawdown from the running
 * peak (the peak starts at 0, as summarizePaperTrades' max_dd_r), profit factor (99 with wins and no loss, null with
 * neither, as summarizePaperTrades) and the cumulative R after each trade.
 */
export function rCurveStats(rs = []) {
  let cum = 0;
  let peak = 0;
  let dd = 0;
  let gw = 0;
  let gl = 0;
  const curve = [];
  for (const x of Array.isArray(rs) ? rs : []) {
    const r = Number(x);
    if (!finite(r)) continue;
    cum += r;
    if (cum > peak) peak = cum;
    if (peak - cum > dd) dd = peak - cum;
    if (r > 0) gw += r;
    else if (r < 0) gl += -r;
    curve.push(r3(cum));
  }
  return { max_dd_r: r2(dd), profit_factor: gl > 0 ? r2(gw / gl) : gw > 0 ? 99 : null, curve };
}

/** Pure: closed paper trades that carry the 1R arm, the trade's own R beside the arm's (record only, for the view). */
export function shadow1rSummary(rows = []) {
  const pairs = [];
  for (const row of [...(Array.isArray(rows) ? rows : [])].sort(closedOrder)) {
    if (row?.status !== "CLOSED" || !finite(Number(row.realised_r))) continue;
    const s = shadow1rOf(row);
    if (s) pairs.push([Number(row.realised_r), s.r]);
  }
  const n = pairs.length;
  const mean = (k) => (n ? r3(pairs.reduce((a, p) => a + p[k], 0) / n) : null);
  const wins = (k) => (n ? r2((100 * pairs.filter((p) => p[k] > 0).length) / n) : null);
  // The redesign's per-arm equity (max_dd_r, profit_factor, curve), in close order: additive, R only.
  const arm = (k) => ({ expectancy_r: mean(k), win_rate_pct: wins(k), total_r: n ? r3(pairs.reduce((a, p) => a + p[k], 0)) : 0, ...rCurveStats(pairs.map((p) => p[k])) });
  return {
    schema: ALGO_SHADOW_1R_VERSION,
    applied: false,
    trades: n,
    plan: arm(0),
    fixed_1r: arm(1),
  };
}

export const ALGO_PAPER_BY_NOISE_VERSION = "algo_paper_by_noise_v1";
/** The noise classes of src/algo-labs-noise.mjs, and the bucket for a trade without a reading on that timeframe. */
export const ALGO_PAPER_NOISE_BUCKETS = Object.freeze(["stable", "transition", "turbulent", "unknown"]);

/**
 * Pure (Algo Labs redesign, record only): the closed paper trades grouped by the noise reading stored at entry
 * (meta_json.noise, xauusd#903 / #942), per timeframe: trades, win rate, expectancy, total R and profit factor. A trade
 * without a reading for that timeframe counts as "unknown". For the view only: nothing decides on it.
 */
export function paperByNoise(rows = []) {
  const closed = [...(Array.isArray(rows) ? rows : [])].filter((t) => t?.status === "CLOSED" && finite(Number(t.realised_r))).sort(closedOrder);
  const stats = (sub) => {
    const rs = sub.map((t) => Number(t.realised_r));
    const net = rs.reduce((a, b) => a + b, 0);
    return {
      trades: rs.length,
      win_rate_pct: rs.length ? r2((100 * rs.filter((r) => r > 0).length) / rs.length) : null,
      expectancy_r: rs.length ? r3(net / rs.length) : null,
      total_r: r2(net),
      profit_factor: rCurveStats(rs).profit_factor,
    };
  };
  const tf = {};
  for (const name of ["5m", "15m", "1H"]) {
    const groups = Object.fromEntries(ALGO_PAPER_NOISE_BUCKETS.map((b) => [b, []]));
    for (const t of closed) {
      const reading = parseMeta(t).noise?.tf?.[name];
      const cls = reading?.available === true ? reading.class : null;
      groups[ALGO_PAPER_NOISE_BUCKETS.includes(cls) && cls !== "unknown" ? cls : "unknown"].push(t);
    }
    tf[name] = Object.fromEntries(ALGO_PAPER_NOISE_BUCKETS.map((b) => [b, stats(groups[b])]));
  }
  return { schema: ALGO_PAPER_BY_NOISE_VERSION, applied: false, closed_trades: closed.length, tf };
}

/**
 * Pure (Algo Labs redesign): a trade's or a plan's levels in R and ATR, so the page can show them without prices.
 * `dir` +1 BUY / -1 SELL; risk = (entry - stop) * dir. `entry_dist_atr` = (ref - entry) * dir / ATR: above 0 the
 * reference price is on the profit side of the entry (an open trade in profit, or a limit still waiting for price to
 * come back). Every field is null when its inputs are missing; the result carries no price.
 */
export function rFormOf({ dir, entry, stop, currentStop = null, tp1 = null, tp2 = null, atr = null, ref = null } = {}) {
  const d = dir === 1 || dir === -1 ? dir : 0;
  const e = Number(entry);
  const s = Number(stop);
  const risk = (e - s) * d;
  if (!d || !finite(e) || !finite(s) || !(risk > 0)) return null;
  const a = finite(Number(atr)) && Number(atr) > 0 ? Number(atr) : null;
  const inR = (p) => (p != null && finite(Number(p)) ? r2(((Number(p) - e) * d) / risk) : null);
  const inAtr = (p) => (a != null && p != null && finite(Number(p)) ? r2(((Number(p) - e) * d) / a) : null);
  return {
    side: d === 1 ? "BUY" : "SELL",
    stop_atr: a != null ? r2(risk / a) : null,
    stop_r: -1,
    current_stop_r: inR(currentStop),
    tp1_r: inR(tp1),
    tp2_r: inR(tp2),
    tp1_atr: inAtr(tp1),
    tp2_atr: inAtr(tp2),
    entry_dist_atr: inAtr(ref),
  };
}

/** Steps a paper trade with the model it was opened under (standalone micro-lot, or the original 50% partial replay). */
export function stepAlgoPaperTrade(trade, closed5mBars = [], opts = {}) {
  if (isMicroLotPaperTrade(trade)) return stepMicroLotPaperTrade(trade, closed5mBars, opts);
  const { vetoSide = null, liveTick = null } = opts ?? {};
  return stepPaperTradeOnBars(trade, closed5mBars, { vetoSide, liveTick });
}

/** Pure: aggregates EA performance telemetry, risk state, cell breakdown, and graduation gate status. */
export function summarizePaperTrades(rows = [], { now = Date.now(), currentPrice = null, selfDefenseEnforced = false } = {}) {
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
      mgmt_model: isMicroLotPaperTrade(activeRaw) ? ALGO_MICRO_LOT_MODEL : "partial_50",
      tp_extensions: Number(parseMeta(activeRaw).tp_extensions ?? 0),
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
      tp2_price: r2(
        dir === 1
          ? Number(activeRaw.tp2_price) > Number(activeRaw.tp1_price)
            ? Number(activeRaw.tp2_price)
            : Number(activeRaw.tp1_price) + risk
          : Number(activeRaw.tp2_price) < Number(activeRaw.tp1_price)
            ? Number(activeRaw.tp2_price)
            : Number(activeRaw.tp1_price) - risk,
      ),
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
    // Algo Labs redesign (additive): the same levels in R and ATR (the ATR stored at entry), against currentPrice.
    activeTrade.r_form = rFormOf({
      dir,
      entry: Number(activeRaw.entry_price),
      stop: Number(activeRaw.stop_price),
      currentStop: activeRaw.current_stop,
      tp1: activeRaw.tp1_price,
      tp2: activeTrade.tp2_price,
      atr: activeRaw.atr_5m,
      ref: finite(currentPrice) ? currentPrice : null,
    });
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

  const buildGroupStats = (sub, rollingMin) => {
    const cw = sub.filter((t) => Number(t.realised_r) > 0).length;
    const net = sub.reduce((s, t) => s + Number(t.realised_r), 0);
    const tail = sub.slice(-rollingMin);
    const rollingMean = tail.length > 0 ? r3(tail.reduce((s, t) => s + Number(t.realised_r), 0) / tail.length) : null;
    const autoMuted = sub.length >= rollingMin && rollingMean != null && rollingMean < 0;
    return {
      trades: sub.length,
      win_rate_pct: sub.length > 0 ? r2((cw / sub.length) * 100) : null,
      expectancy_r: sub.length > 0 ? r3(net / sub.length) : null,
      total_r: r2(net),
      rolling20_r: rollingMean,
      auto_muted: autoMuted,
    };
  };

  const cells = ["support_confluence", "resistance_confluence", "bearish_divergence", "bullish_divergence"];
  const byCell = Object.fromEntries(
    cells.map((cell) => [
      cell,
      buildGroupStats(closed.filter((t) => t.pattern_cell === cell), ALGO_SELF_DEFENSE_RULES.cell_rolling_min_trades),
    ]),
  );

  // AL-EA-5: Per-session empirical breakdown (Asia stays active at 0.5x so paper data proves its edge)
  const bySession = Object.fromEntries(
    ALGO_SESSIONS.map((sess) => [
      sess,
      buildGroupStats(closed.filter((t) => t.session === sess), ALGO_SELF_DEFENSE_RULES.session_rolling_min_trades),
    ]),
  );

  // AL-EA-6: Fail-Safe Auto-Mute (rolling 20 < 0R) & Global Auto-Demotion (rolling 30 < 0R or MaxDD > 6R)
  const mutedCells = cells.filter((c) => byCell[c].auto_muted);
  const mutedSessions = ALGO_SESSIONS.filter((s) => bySession[s].auto_muted);
  const roll30 = closed.slice(-ALGO_SELF_DEFENSE_RULES.global_rolling_min_trades);
  const roll30Mean = roll30.length > 0 ? r3(roll30.reduce((s, t) => s + Number(t.realised_r), 0) / roll30.length) : null;
  const globalDemoteTriggered =
    (closed.length >= ALGO_SELF_DEFENSE_RULES.global_rolling_min_trades && roll30Mean != null && roll30Mean < 0) ||
    maxDdR > ALGO_SELF_DEFENSE_RULES.global_demote_max_dd_r;
  const selfDefense = {
    status: globalDemoteTriggered ? "demote_triggered" : mutedCells.length || mutedSessions.length ? "cell_muted" : "healthy",
    muted_cells: mutedCells,
    muted_sessions: mutedSessions,
    rolling30_trades: roll30.length,
    rolling30_expectancy_r: roll30Mean,
    global_demote_triggered: globalDemoteTriggered,
    // F7 (#932) kept it telemetry only; the Algo Labs cockpit (owner 2026-12-10) puts it behind
    // ALGO_LABS_SELF_DEFENSE_ENFORCE (code default off): on, algoSelfDefenseBlock refuses a new paper entry in a muted
    // cell or session, or any while the global demotion holds. Paper ledger only.
    enforced: selfDefenseEnforced === true,
  };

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
    .map((t) => {
      const tDir = t.side === "BUY" ? 1 : -1;
      const tRisk = Math.abs(Number(t.entry_price) - Number(t.stop_price));
      const normTp2 =
        tDir === 1
          ? Number(t.tp2_price) > Number(t.tp1_price)
            ? Number(t.tp2_price)
            : Number(t.tp1_price) + tRisk
          : Number(t.tp2_price) < Number(t.tp1_price)
            ? Number(t.tp2_price)
            : Number(t.tp1_price) - tRisk;
      const rf = rFormOf({ dir: tDir, entry: Number(t.entry_price), stop: Number(t.stop_price), tp1: t.tp1_price, tp2: normTp2, atr: t.atr_5m });
      return {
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
        current_stop: r2(t.current_stop ?? t.stop_price),
        tp1_price: r2(t.tp1_price),
        tp2_price: r2(normTp2),
        status: t.status,
        exit_reason: t.exit_reason ?? null,
        mgmt_model: isMicroLotPaperTrade(t) ? ALGO_MICRO_LOT_MODEL : "partial_50",
        partial_taken: Number(t.partial_taken) === 1,
        be_moved: Number(t.be_moved) === 1,
        realised_r: finite(t.realised_r) ? r2(t.realised_r) : null,
        bars_held: t.bars_held ?? 0,
        mfe_r: r2(t.mfe_r ?? 0),
        mae_r: r2(t.mae_r ?? 0),
        // Algo Labs redesign (additive, record only): the trade's stop in ATR (at entry) and targets in R, the 1R arm
        // (#945) and the noise reading stored at entry (#942); null where the trade has none.
        stop_atr: rf?.stop_atr ?? null,
        tp1_r: rf?.tp1_r ?? null,
        tp2_r: rf?.tp2_r ?? null,
        shadow_1r: shadow1rOf(t),
        noise: parseMeta(t).noise ?? null,
      };
    });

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
    by_session: bySession,
    self_defense: selfDefense,
    equity_throttle: algoEquityThrottleState(all),
    graduation,
    recent_trades: recentTrades,
  };
}

const fmtPx = (v) => (finite(v) ? Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—");
const CELL_NAME = Object.freeze({
  support_confluence: "Support Confluence",
  resistance_confluence: "Resistance Confluence",
  bearish_divergence: "Bearish Divergence",
  bullish_divergence: "Bullish Divergence",
});

/**
 * Pure (AL-EA-7): formats concise English Telegram messages for real-time Algo Labs paper EA events.
 */
export function formatAlgoPaperTelegram(eventKind, trade, extra = {}) {
  // F7 (#932): every Algo Labs message says PAPER, whatever mode is passed: there is no order path, so a simulated
  // trade is never labelled DEMO or LIVE in the chat the real alerts use.
  const modeTag = "PAPER";
  const arrow = trade?.side === "BUY" ? "▲ BUY" : "▼ SELL";
  const cell = CELL_NAME[trade?.pattern_cell] ?? String(trade?.pattern_cell ?? "OB");
  const sdTag = Number(trade?.sd_confirmed) === 1 || trade?.sd_confirmed === true ? " (+S&D)" : "";
  const sess = trade?.session ? ` · ${trade.session}` : "";

  if (eventKind === "OPENED") {
    const ttlTxt = trade.order_type === "LIMIT" ? ` · TTL ${trade.ttl_bars_5m ?? 4}b` : "";
    const tp1Tag = trade.mgmt_model === ALGO_MICRO_LOT_MODEL ? " (0.01 hybrid)" : " (50%)";
    return `[Algo Labs 5m · ${modeTag}] NEW ${arrow} ${trade.order_type} · ${cell}${sdTag}${sess}\nEntry ${fmtPx(trade.entry_price)} | SL ${fmtPx(trade.stop_price)} | TP1 ${fmtPx(trade.tp1_price)}${tp1Tag} | TP2 ${fmtPx(trade.tp2_price)}\nRisk ${trade.risk_pct ?? 0.5}%${ttlTxt}`;
  }
  if (eventKind === "FILLED") {
    return `[Algo Labs 5m · ${modeTag}] FILLED ${arrow} @ ${fmtPx(trade.entry_price)} · ${cell}${sess}\nSL ${fmtPx(trade.current_stop)} | TP1 ${fmtPx(trade.tp1_price)} | TP2 ${fmtPx(trade.tp2_price)}`;
  }
  if (eventKind === "PROTECTED") {
    const partial = Number(trade.partial_taken) === 1;
    let tag;
    if (isMicroLotPaperTrade(trade)) {
      const ext = Number(parseMeta(trade).tp_extensions ?? 0);
      if (partial && Number(extra.prevPartial ?? 0) !== 1) tag = "TP1 EXTEND (0.01) + SL+ LOCK";
      else if (finite(Number(extra.prevTp)) && Number(extra.prevTp) !== Number(trade.tp2_price)) tag = `TP EXTEND → TP${ext + 2} + SL+ LOCK (85%)`;
      else if (partial) tag = "RUNNER TRAIL";
      else tag = "AUTO BE (+1R)";
      return `[Algo Labs 5m · ${modeTag}] ${tag} ${arrow}\nStop moved ${fmtPx(extra.prevStop)} → ${fmtPx(trade.current_stop)} | Target TP ${fmtPx(trade.tp2_price)}`;
    }
    const isTrail = partial && Math.abs(Number(trade.current_stop) - Number(trade.entry_price)) > 0.05;
    tag = isTrail ? "STRUCTURE TRAIL" : partial ? "TP1 50% + BE" : "AUTO BE (+1R)";
    return `[Algo Labs 5m · ${modeTag}] ${tag} ${arrow}\nStop moved ${fmtPx(extra.prevStop)} → ${fmtPx(trade.current_stop)} | Runner → TP2 ${fmtPx(trade.tp2_price)}`;
  }
  if (eventKind === "CANCELLED") {
    return `[Algo Labs 5m · ${modeTag}] CANCELLED ${arrow} ${trade.order_type ?? "LIMIT"} · ${cell}${sess}\nPending limit withdrawn: ${extra.why ?? "Omega kill switch"}`;
  }
  if (eventKind === "CLOSED") {
    const rVal = finite(trade.realised_r) ? `${trade.realised_r >= 0 ? "+" : ""}${Number(trade.realised_r).toFixed(2)}R` : "0.00R";
    const dayR = finite(extra.dailyR) ? ` | Day ${extra.dailyR >= 0 ? "+" : ""}${Number(extra.dailyR).toFixed(2)}R` : "";
    return `[Algo Labs 5m · ${modeTag}] CLOSED ${arrow} · ${trade.exit_reason ?? "CLOSED"} · ${rVal}\n${cell}${sdTag}${sess} | MFE +${r2(trade.mfe_r ?? 0)}R / MAE -${r2(trade.mae_r ?? 0)}R | Held ${trade.bars_held ?? 0}b${dayR}`;
  }
  return null;
}

/** ALGO_LABS_SELF_DEFENSE_ENFORCE: "on" enforces AL-EA-6's mute and demotion on the paper ledger; anything else is off (the code default). */
export function algoSelfDefenseEnforced(env) {
  return String(env?.ALGO_LABS_SELF_DEFENSE_ENFORCE ?? "").trim().toLowerCase() === "on";
}

/**
 * Pure (Algo Labs cockpit): why self-defense refuses a new paper entry, or null. Only while `selfDefense.enforced`
 * (ALGO_LABS_SELF_DEFENSE_ENFORCE on): the global demotion refuses every entry; a muted pattern cell or session refuses
 * an entry in it. Paper ledger only: nothing here reaches Omega, the EA or an order.
 */
export function algoSelfDefenseBlock(selfDefense, { cell = null, session = null } = {}) {
  if (!selfDefense || selfDefense.enforced !== true) return null;
  if (selfDefense.global_demote_triggered === true) {
    return { reason: "self_defense_demoted", detail: "Algo Labs self-defense: the paper record is demoted (rolling 30 below 0R or drawdown over 6R)" };
  }
  if (cell && (selfDefense.muted_cells ?? []).includes(cell)) return { reason: "self_defense_cell_muted", detail: `Algo Labs self-defense: the ${cell} cell is muted (rolling 20 below 0R)` };
  if (session && (selfDefense.muted_sessions ?? []).includes(session)) return { reason: "self_defense_session_muted", detail: `Algo Labs self-defense: the ${session} session is muted (rolling 20 below 0R)` };
  return null;
}

/**
 * Pure (F7, #932): why Algo Labs may not open a new paper trade now, or null. RFC #903 AL-D2: Algo Labs obeys Omega's
 * kill, pause and event blackout, so its paper numbers match what could really have traded. `omegaGates` is
 * readOmegaGates' { kill, kill_source, paused, blackout, blackout_reason }; unread gates refuse (fail closed). An
 * entry whose spread-to-stop ratio was not measured (no fresh live tick) is refused too: the EA guard cannot pass it.
 */
export function algoPaperEntryBlock({ omegaGates = null, evalRes = null } = {}) {
  if (!omegaGates || typeof omegaGates !== "object") return { reason: "omega_gates_unread", detail: "Omega's kill, pause and blackout could not be read" };
  if (omegaGates.kill === true) return { reason: "omega_killed", detail: omegaGates.kill_source === "env" ? "EA_SIGNALS_ENABLED is false" : "Omega's kill switch is on" };
  if (omegaGates.paused === true) return { reason: "omega_paused", detail: "Omega is paused" };
  if (omegaGates.blackout === true) return { reason: "omega_blackout", detail: `event blackout${omegaGates.blackout_reason ? `: ${String(omegaGates.blackout_reason).slice(0, 160)}` : ""}` };
  const ev = evalRes;
  if (ev && (ev.action === "BUY" || ev.action === "SELL") && !finite(ev.ea_guard?.spread_to_sl_ratio)) {
    return { reason: "spread_unmeasured", detail: "no fresh live tick, so the spread-to-stop guard could not be checked" };
  }
  return null;
}

/** F7: under Omega's kill switch a real EA's pending orders are withdrawn (disarmAll), so pending paper limits are too. */
async function cancelPendingOnKill(db, rows, { now, omegaGates }) {
  if (omegaGates?.kill !== true) return [];
  const iso = new Date(now).toISOString();
  const cancelled = [];
  for (const row of rows) {
    if (row.status !== "PENDING_LIMIT") continue;
    const res = await db
      .prepare("UPDATE algo_labs_paper_trades SET status = 'EXPIRED', closed_at = ?, exit_reason = 'OMEGA_KILLED', realised_r = 0 WHERE trade_key = ? AND status = 'PENDING_LIMIT'")
      .bind(iso, row.trade_key)
      .run();
    if ((res?.meta?.changes ?? 1) > 0) cancelled.push({ ...row, status: "EXPIRED", closed_at: iso, exit_reason: "OMEGA_KILLED", realised_r: 0 });
  }
  return cancelled;
}

/**
 * F7 (#931 review): the paper fills and exits are priced on the feed's ticks, the scale of the feed bars the entry,
 * stop and targets come from. A bridge tick is the executor broker's quote, offset from the feed by the broker basis,
 * so it is not used to fill or exit (it still serves the spread, where the offset cancels).
 */
export function paperPriceTick(liveTick) {
  if (!liveTick || liveTick.source === "bridge") return null;
  return liveTick;
}

/** Read-only paper ledger summary for GET /api/algo-labs. Never throws. */
export async function readAlgoLabsPaperSummary(env, { now = Date.now(), currentPrice = null } = {}) {
  const db = env?.DB;
  const selfDefenseEnforced = algoSelfDefenseEnforced(env);
  const empty = () => ({ ...summarizePaperTrades([], { now, currentPrice, selfDefenseEnforced }), shadow_1r: shadow1rSummary([]), by_noise: paperByNoise([]) });
  if (!db?.prepare) return empty();
  try {
    const rows =
      (
        await db
          .prepare("SELECT * FROM algo_labs_paper_trades ORDER BY bar_close_ms DESC LIMIT 400")
          .all()
      )?.results ?? [];
    // shadow_1r and by_noise: record only, shown by the view; the engine reads only risk_state from this summary.
    return { ...summarizePaperTrades(rows, { now, currentPrice, selfDefenseEnforced }), shadow_1r: shadow1rSummary(rows), by_noise: paperByNoise(rows) };
  } catch (e) {
    if (noTable(e)) return empty();
    return empty();
  }
}

/**
 * Isolated 5m cron step: updates open/pending paper trades on closed 5m bars and records
 * any newly triggered 5m Algo Labs setup. Inert when ALGO_LABS_MODE === "off". Never throws.
 */
export async function algoLabsPaperStep(env, { now = Date.now(), evalBundle = null, liveTick: tickIn = null, send = null, omegaGates = null } = {}) {
  const mode = algoLabsMode(env);
  if (mode === "off") return { status: "off", has_active_trade: false };
  const liveTick = paperPriceTick(tickIn);
  const db = env?.DB;
  if (!db?.prepare) return { status: "no_db", has_active_trade: false };
  const notify = async (text) => {
    if (typeof send !== "function" || !text) return;
    try {
      await send(text);
    } catch {
      /* Telegram delivery failure never interrupts paper ledger persistence */
    }
  };
  try {
    await ensureAlgoPaperSchema(db);

    const existingRows =
      (await db.prepare("SELECT * FROM algo_labs_paper_trades ORDER BY bar_close_ms DESC LIMIT 400").all())?.results ?? [];
    const cancelled = await cancelPendingOnKill(db, existingRows, { now, omegaGates });
    for (const c of cancelled) await notify(formatAlgoPaperTelegram("CANCELLED", c, { why: "Omega kill switch" }));
    const openRows = existingRows.filter((r) => (r.status === "PENDING_LIMIT" && !cancelled.some((c) => c.trade_key === r.trade_key)) || r.status === "OPEN" || r.status === "BE_PROTECTED");

    const bundle = evalBundle;
    if (!bundle || !bundle.closed5m?.length) return { status: "no_bars", has_active_trade: openRows.length > 0 };

    let updated = 0;
    const notifications = [];
    const vetoSide = bundle.evalRes?.veto_side ?? null;
    for (const row of openRows) {
      const next = withShadow1r(row, stepAlgoPaperTrade(row, bundle.closed5m, { vetoSide, liveTick, trend5m: bundle.trend5m ?? null }), bundle.closed5m);
      if (!next.changed) continue;
      const upd = await db
        .prepare(
          `UPDATE algo_labs_paper_trades
           SET status = ?, current_stop = ?, partial_taken = ?, be_moved = ?,
               filled_at = ?, filled_bar_ms = ?, closed_at = ?, exit_reason = ?,
               realised_r = ?, bars_held = ?, mfe_r = ?, mae_r = ?, tp2_price = ?, meta_json = ?
           WHERE trade_key = ? AND status = ? AND current_stop = ? AND partial_taken = ? AND be_moved = ?`,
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
          next.tp2_price,
          next.meta_json ?? null,
          row.trade_key,
          row.status,
          row.current_stop,
          Number(row.partial_taken ?? 0),
          Number(row.be_moved ?? 0),
        )
        .run();
      if ((upd?.meta?.changes ?? 1) === 0) continue;
      updated += 1;

      // Queue real-time Telegram transition alert (AL-EA-7: never spams WAIT/unchanged bars)
      if (next.status === "CLOSED" && row.status !== "CLOSED") {
        notifications.push({ kind: "CLOSED", trade: next });
      } else if (row.status === "PENDING_LIMIT" && (next.status === "OPEN" || next.status === "BE_PROTECTED")) {
        notifications.push({ kind: "FILLED", trade: next });
      } else if (
        next.status === "BE_PROTECTED" &&
        (row.status !== "BE_PROTECTED" ||
          next.current_stop !== row.current_stop ||
          next.tp2_price !== row.tp2_price ||
          next.partial_taken !== Number(row.partial_taken))
      ) {
        notifications.push({ kind: "PROTECTED", trade: next, prevStop: row.current_stop, prevPartial: Number(row.partial_taken ?? 0), prevTp: row.tp2_price });
      }
    }

    // Re-check risk state after updating open trades
    const refreshedRows =
      updated > 0
        ? (await db.prepare("SELECT * FROM algo_labs_paper_trades ORDER BY bar_close_ms DESC LIMIT 400").all())?.results ?? []
        : existingRows;
    const summary = summarizePaperTrades(refreshedRows, { now, selfDefenseEnforced: algoSelfDefenseEnforced(env) });

    for (const n of notifications) {
      await notify(formatAlgoPaperTelegram(n.kind, n.trade, { mode, prevStop: n.prevStop, prevPartial: n.prevPartial, prevTp: n.prevTp, dailyR: summary.stats.daily_r }));
    }

    const ev = bundle.evalRes;
    const lastBar = bundle.closed5m.at(-1);
    let opened = null;
    const wouldOpen = Boolean(ev && (ev.action === "BUY" || ev.action === "SELL") && ev.plan);
    // Algo Labs cockpit: AL-EA-6's self-defense, only while ALGO_LABS_SELF_DEFENSE_ENFORCE is on (off: null, as before).
    const entryBlock =
      algoPaperEntryBlock({ omegaGates, evalRes: ev }) ??
      (wouldOpen
        ? algoSelfDefenseBlock(summary.self_defense, { cell: ev.candidate_pattern ?? "unknown", session: ev.plan.session ?? ev.ea_guard?.session?.label ?? null })
        : null);
    if (
      !entryBlock &&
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
        const sessionLabel = ev.plan.session ?? ev.ea_guard?.session?.label ?? null;
        const meta = JSON.stringify({
          reason: ev.reason ?? null,
          boost_count: ev.boost_count ?? 0,
          sl_buffered: Boolean(ev.plan.sl_liquidity_buffered),
          tp1_sources: ev.plan.tp1_sources ?? [],
          has_pattern_target_confluence: Boolean(ev.plan.has_pattern_target_confluence),
          // the signal bar's momentum, so a TP1 reached on a tick before the next closed bar is decided like the local machine
          mgmt: { model: ALGO_MICRO_LOT_MODEL, trend_5m: slimTrend(bundle.trend5m), veto_side: ev.veto_side ?? null },
          // F6: the Trend Signals and LEI readings recorded (not fed) at entry, when their switch is "record".
          ...(bundle.contextRecord ? { context_record: bundle.contextRecord } : {}),
          // Record only (xauusd#903): the market's noise at entry (src/algo-labs-noise.mjs). Nothing reads it to decide.
          ...(bundle.noise ? { noise: bundle.noise } : {}),
          // Record only (2026-12-11): the evaluation at entry, stored once and never rewritten (src/algo-labs-entry-snapshot.mjs).
          entry_snapshot: algoEntrySnapshot(ev, bundle.entryContext ?? null),
        });
        const riskPct = r2((ev.plan.risk_pct ?? 0.5) * (summary.equity_throttle?.multiplier ?? 1));
        const ins = await db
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
            sessionLabel,
            ev.sd_confirmed ? 1 : 0,
            ev.risk_multiplier ?? 1,
            riskPct,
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
        if ((ins?.meta?.changes ?? 1) > 0) {
          opened = tradeKey;
          await notify(
            formatAlgoPaperTelegram(
              "OPENED",
              {
                side: ev.action,
                order_type: ev.plan.order_type,
                pattern_cell: ev.candidate_pattern,
                sd_confirmed: ev.sd_confirmed ? 1 : 0,
                session: sessionLabel,
                entry_price: ev.plan.entry,
                stop_price: ev.plan.stop,
                tp1_price: ev.plan.tp1,
                tp2_price: ev.plan.tp2,
                risk_pct: riskPct,
                mgmt_model: ALGO_MICRO_LOT_MODEL,
                ttl_bars_5m: ev.plan.ttl_bars_5m ?? 4,
              },
              { mode },
            ),
          );
        }
      }
    }

    return {
      status: updated > 0 || opened || cancelled.length ? "written" : wouldOpen && entryBlock && !summary.risk_state.has_open_position ? "blocked" : "unchanged",
      updated,
      opened,
      cancelled: cancelled.length,
      // F7: why no new paper trade may open now (null when one may), in the step's state.
      entry_block: entryBlock,
      has_active_trade: Boolean(opened) || summary.risk_state.has_open_position,
    };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Lightweight real-time live-tick checker for active paper trades (invoked from feedSync between 5m closes).
 * Zero KV or SMC/pattern rebuild overhead: queries only active rows in D1, evaluates resting orders
 * (Limit fill, SL, BE, TP1 50%, TP2) against live Bid/Ask, updates D1, and sends Telegram immediately.
 */
export async function stepActivePaperOnTick(env, { now = Date.now(), liveTick: tickIn = null, closed5m = null, send = null, omegaGates = null } = {}) {
  const mode = algoLabsMode(env);
  if (mode === "off") return { status: "off", has_active_trade: false };
  const db = env?.DB;
  if (!db?.prepare) return { status: "no_db", has_active_trade: false };
  const liveTick = paperPriceTick(tickIn);
  if (!liveTick || !finite(liveTick.bid) || !finite(liveTick.ask)) {
    return { status: "no_tick", has_active_trade: null };
  }
  const notify = async (text) => {
    if (typeof send !== "function" || !text) return;
    try {
      await send(text);
    } catch {
      /* Telegram delivery failure never interrupts paper ledger persistence */
    }
  };
  try {
    const openRows =
      (
        await db
          .prepare(
            "SELECT * FROM algo_labs_paper_trades WHERE status IN ('PENDING_LIMIT', 'OPEN', 'BE_PROTECTED') ORDER BY bar_close_ms DESC LIMIT 5",
          )
          .all()
      )?.results ?? [];
    if (!openRows.length) return { status: "idle", has_active_trade: false };
    const cancelled = await cancelPendingOnKill(db, openRows, { now, omegaGates });
    for (const c of cancelled) await notify(formatAlgoPaperTelegram("CANCELLED", c, { why: "Omega kill switch" }));
    const activeRows = openRows.filter((r) => !cancelled.some((c) => c.trade_key === r.trade_key));

    let updated = cancelled.length;
    let remainingOpen = 0;
    const notifications = [];
    const bars = Array.isArray(closed5m) ? closed5m : [];

    for (const row of activeRows) {
      const next = withShadow1r(row, stepAlgoPaperTrade(row, bars, { liveTick }), bars);
      const stillOpen = next.status === "PENDING_LIMIT" || next.status === "OPEN" || next.status === "BE_PROTECTED";
      if (stillOpen) remainingOpen += 1;
      if (!next.changed) continue;

      const lifecycleChanged =
        next.status !== row.status ||
        next.current_stop !== row.current_stop ||
        next.partial_taken !== Number(row.partial_taken) ||
        next.be_moved !== Number(row.be_moved) ||
        next.tp2_price !== row.tp2_price ||
        next.exit_reason !== row.exit_reason;
      const excursionMoved =
        Math.abs((next.mfe_r ?? 0) - (row.mfe_r ?? 0)) >= 0.25 ||
        Math.abs((next.mae_r ?? 0) - (row.mae_r ?? 0)) >= 0.25;
      if (!lifecycleChanged && !excursionMoved) continue;

      const upd = await db
        .prepare(
          `UPDATE algo_labs_paper_trades
           SET status = ?, current_stop = ?, partial_taken = ?, be_moved = ?,
               filled_at = ?, filled_bar_ms = ?, closed_at = ?, exit_reason = ?,
               realised_r = ?, bars_held = ?, mfe_r = ?, mae_r = ?, tp2_price = ?, meta_json = ?
           WHERE trade_key = ? AND status = ? AND current_stop = ? AND partial_taken = ? AND be_moved = ?`,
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
          next.tp2_price,
          next.meta_json ?? null,
          row.trade_key,
          row.status,
          row.current_stop,
          Number(row.partial_taken ?? 0),
          Number(row.be_moved ?? 0),
        )
        .run();
      if ((upd?.meta?.changes ?? 1) === 0) continue;
      updated += 1;

      if (next.status === "CLOSED" && row.status !== "CLOSED") {
        notifications.push({ kind: "CLOSED", trade: next });
      } else if (row.status === "PENDING_LIMIT" && (next.status === "OPEN" || next.status === "BE_PROTECTED")) {
        notifications.push({ kind: "FILLED", trade: next });
      } else if (
        next.status === "BE_PROTECTED" &&
        (row.status !== "BE_PROTECTED" ||
          next.current_stop !== row.current_stop ||
          next.tp2_price !== row.tp2_price ||
          next.partial_taken !== Number(row.partial_taken))
      ) {
        notifications.push({ kind: "PROTECTED", trade: next, prevStop: row.current_stop, prevPartial: Number(row.partial_taken ?? 0), prevTp: row.tp2_price });
      }
    }

    if (notifications.length) {
      let dailyR = null;
      if (notifications.some((n) => n.kind === "CLOSED")) {
        const todayUtc = new Date(now).toISOString().slice(0, 10);
        const rowDay = await db
          .prepare("SELECT COALESCE(SUM(realised_r), 0) AS daily_r FROM algo_labs_paper_trades WHERE status = 'CLOSED' AND closed_at LIKE ?")
          .bind(`${todayUtc}%`)
          .first();
        if (finite(Number(rowDay?.daily_r))) dailyR = r2(Number(rowDay.daily_r));
      }
      for (const n of notifications) {
        await notify(formatAlgoPaperTelegram(n.kind, n.trade, { mode, prevStop: n.prevStop, prevPartial: n.prevPartial, prevTp: n.prevTp, dailyR }));
      }
    }

    return {
      status: updated > 0 ? "written" : "unchanged",
      updated,
      has_active_trade: remainingOpen > 0,
    };
  } catch (e) {
    if (noTable(e)) return { status: "idle", has_active_trade: false };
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
