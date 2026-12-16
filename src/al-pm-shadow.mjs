// RFC #943 stage A, PR-ALI1 (owner 2026-12-09 "setuju ALI-D1, lanjutkan tahap A"; AL-D2a): the Omega PM shadow.
//
// On each 5m bar close, for Omega's open positions, Algo Labs' own position-management rules (src/algo-labs-paper.mjs)
// run as a counterfactual and the result is stored in R only (D1 `al_pm_shadow`). Nothing here commands Omega: it
// writes no intent and calls neither Omega's planner nor its send path; omega_intents is only read (the entry's r_dist). `AL_INTEGRATION` pm_shadow: "off" (code default) reads and
// computes nothing; "record" (wrangler) records; "on" has no behaviour yet and records like "record" until the owner's
// flip after the gate (A-on, later PRs, through Omega's own intent path and its guards).
//
// Scale: the rules read 5m bars on the position's own scale, the executor broker's M1 corpus (readCorpusBars, the same
// source SLG1's profit-lock gate and the ladder read, the connected terminal's own server and symbol only) aggregated to
// 5m. Entry, stop and bars are on one scale, so no feed basis is involved. From Algo Labs' feed-based 5m context only
// scale-free inputs are taken at each bar close: `veto_side` and the slim `trend_5m` (signal_dir, overlay_alignment,
// climax_exit), stored per position and bar (`al_pm_shadow_ctx`). R is the position's own entry and its stop distance at
// entry (`r_dist` of its open / place_limit intent, as positionMeta reads it). Prices live in memory only: every stored
// field is an R value, a bar time, a ticket, a side or a label.
//
// Families (each applied on top of what Omega actually did; a family's exit is the earlier of its own trigger and
// Omega's actual exit; one without a trigger inside the 36-bar horizon gets the actual R):
//   veto        close at the 5m close where Algo Labs' veto_side is the position's side
//   be_1r       stop to entry at +1R
//   time_36     close at bar 36 (Algo Labs' max hold, ALGO_LABS_RULES.max_hold_bars_5m)
//   tp1_hybrid  at Omega's TP (= TP1) with momentum: SL+ lock (evaluateMicroLotTp1Action on 0.01 lot) and run to TP2
//               instead of the full close; TP2 is Algo Labs' fallback rule (alTp2R); may run past the actual close up to
//               its own exit or bar 36
//   trail       tp1_hybrid plus the structure trail and the 1.5 x ATR ratchet (Algo Labs trails only after TP1)
//   tp_extend   trail plus the TP2 -> TP3+ extension (evaluateTp2ExtendAction)
//   combined    all of them (Algo Labs' micro_lot_v1 management on this position); information only, not a gate family
// A position with no TP skips the TP families (`no_tp`); one with no r_dist skips entirely (`no_r`). Delegated or
// owner-modified positions are counted and flagged `owner_modified` on their outcome rows.

import { ALGO_LABS_RULES } from "./algo-labs-engine.mjs";
import { evaluateMicroLotTp1Action, computeCausalTrailStop, computeAtrRatchetStop, evaluateTp2ExtendAction } from "./algo-labs-paper.mjs";
import { alIntegrationMode } from "./al-integration.mjs";
import { readCorpusBars } from "./corpus-oracle.mjs";
import { isEntryIntentId } from "./reentry-1m.mjs";

export const AL_PM_SHADOW_VERSION = "cryptophys.al-pm-shadow.v1";
export const AL_PM_SHADOW_RETENTION_DAYS = 90;
export const AL_PM_SHADOW_HORIZON_BARS = ALGO_LABS_RULES.max_hold_bars_5m; // 36
export const AL_PM_SHADOW_STALE_MS = 10 * 60_000;
export const AL_PM_GATE_FAMILIES = Object.freeze(["veto", "be_1r", "time_36", "tp1_hybrid", "trail", "tp_extend"]);
export const AL_PM_FAMILIES = Object.freeze([...AL_PM_GATE_FAMILIES, "combined"]);
const TP_FAMILIES = new Set(["tp1_hybrid", "trail", "tp_extend"]);
const FAMILY_RULES = Object.freeze({
  veto: { veto: true },
  be_1r: { be: true },
  time_36: { time: true },
  tp1_hybrid: { hybrid: true },
  trail: { hybrid: true, trail: true },
  tp_extend: { hybrid: true, trail: true, extend: true },
  combined: { veto: true, be: true, time: true, hybrid: true, trail: true, extend: true },
});
const M1 = 60_000;
const M5 = 300_000;
const ATR_BARS = 14;

export const AL_PM_SHADOW_SCHEMA_SQL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS al_pm_shadow (
    kind TEXT NOT NULL, ticket INTEGER NOT NULL, family TEXT NOT NULL, bar_ms INTEGER NOT NULL DEFAULT 0, action TEXT NOT NULL DEFAULT '',
    side TEXT, would_stop_r REAL, bars_held INTEGER, actual_r REAL, cf_r REAL, delta_r REAL, actual_mae_r REAL, cf_mae_r REAL,
    added_dd_r REAL, owner_modified INTEGER NOT NULL DEFAULT 0, reason TEXT, at_ms INTEGER NOT NULL,
    PRIMARY KEY (kind, ticket, family, bar_ms, action))`,
  "CREATE INDEX IF NOT EXISTS al_pm_shadow_at ON al_pm_shadow (at_ms)",
  `CREATE TABLE IF NOT EXISTS al_pm_shadow_ctx (
    ticket INTEGER NOT NULL, bar_ms INTEGER NOT NULL, side TEXT NOT NULL, intent_id TEXT, opened_ms INTEGER, owner_modified INTEGER NOT NULL DEFAULT 0,
    veto_side TEXT, trend_dir INTEGER, overlays INTEGER, climax TEXT, at_ms INTEGER NOT NULL, PRIMARY KEY (ticket, bar_ms))`,
  // RFC #943 stage A widening, PR 1 (the owner 2026-12-16 via the orchestrator: "Perluas definisi posisi"): Algo Labs'
  // scale-free context at every 5m bar close, whether or not a live position is open, so the veto and TP families can be
  // replayed later on other closed positions (paper trades, the decision ledger) from the day this log starts. Labels and
  // signs only, never a price; kept AL_PM_BAR_CTX_RETENTION_DAYS (pruneAlPmShadow).
  `CREATE TABLE IF NOT EXISTS al_pm_bar_ctx (
    bar_ms INTEGER PRIMARY KEY, veto_side TEXT, trend_dir INTEGER, overlays INTEGER, climax TEXT, trend_available INTEGER NOT NULL DEFAULT 0,
    at_ms INTEGER NOT NULL)`,
]);
export const AL_PM_BAR_CTX_RETENTION_DAYS = 90;

// RFC #943 stage A widening, PR 2: every row carries its source. `live` is Omega's own positions (the stage A arm, the
// column's default, so every existing row and every live write stays as it was); `paper` (Algo Labs' paper trades) and
// `ledger` (the Decision Engine's decision ledger) are the added arms, written by later PRs against a plain baseline.
// The migration is additive: two columns and an index (ensureAlPmShadowSchema); the primary key is unchanged, so an
// added arm's rows take a ticket in their own negative range (sourceTicket) and never collide with a live ticket.
// The gate is judged per source; live is never pooled; paper and ledger pool only under AL_PM_POOL_RULE.
export const AL_PM_SOURCES = Object.freeze(["live", "paper", "ledger"]);
export const AL_PM_ADDED_SOURCES = Object.freeze(["paper", "ledger"]);
export const AL_PM_POOL_RULE = Object.freeze({ sources: AL_PM_ADDED_SOURCES, min_acted_each: 10, mann_whitney_p_gt: 0.2 });
const SOURCE_BASE = Object.freeze({ paper: 0, ledger: 1_000_000_000 });

/** Pure: an added arm's ticket: paper n -> -n (n < 1e9), ledger n -> -(1e9 + n); null for live or a bad n. */
export function sourceTicket(source, n) {
  const k = Number(n);
  if (!(source in SOURCE_BASE) || !Number.isInteger(k) || k < 1 || k >= 1_000_000_000) return null;
  return -(SOURCE_BASE[source] + k);
}

/** Pure: the source a ticket belongs to (live tickets are positive; 0 is the run row). */
export function sourceOfTicket(t) {
  const x = Number(t);
  if (!Number.isInteger(x) || x >= 0) return "live";
  return -x >= SOURCE_BASE.ledger ? "ledger" : "paper";
}

/** Pure: the standard normal CDF (Abramowitz-Stegun 7.1.26 erf, |error| < 1.5e-7). */
function normalCdf(z) {
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** Pure: the two-sided Mann-Whitney U test p (normal approximation, tie-corrected, continuity 0.5); null below 2 per side. */
export function mannWhitneyP(a = [], b = []) {
  const xs = a.filter(finite), ys = b.filter(finite);
  const n1 = xs.length, n2 = ys.length, n = n1 + n2;
  if (n1 < 2 || n2 < 2) return null;
  const all = [...xs.map((v) => ({ v, g: 0 })), ...ys.map((v) => ({ v, g: 1 }))].sort((p, q) => p.v - q.v);
  let r1 = 0, ties = 0;
  for (let i = 0; i < n;) {
    let j = i;
    while (j + 1 < n && all[j + 1].v === all[i].v) j += 1;
    const rank = (i + j + 2) / 2, t = j - i + 1;
    ties += t ** 3 - t;
    for (let k = i; k <= j; k += 1) if (all[k].g === 0) r1 += rank;
    i = j + 1;
  }
  const u = r1 - (n1 * (n1 + 1)) / 2, mu = (n1 * n2) / 2;
  const sigma = Math.sqrt(((n1 * n2) / 12) * ((n + 1) - ties / (n * (n - 1))));
  if (!(sigma > 0)) return 1;
  const z = (Math.abs(u - mu) - 0.5) / sigma;
  return r3(Math.min(1, 2 * (1 - normalCdf(Math.max(0, z)))));
}

/** Pure: an arm's rows that count for its gate (an added arm's rows overlapping a live position are kept but left out). */
const gateRows = (rows) => rows.filter((o) => !Number(o.overlaps_live));

/**
 * Pure: paper and ledger pooled per family, only where AL_PM_POOL_RULE holds: at least 10 acted rows in each arm and
 * the two arms' acted delta R not different (two-sided Mann-Whitney p > 0.2). Live is never pooled.
 */
export function pooledGate(bySource = {}) {
  const out = {};
  for (const f of AL_PM_GATE_FAMILIES) {
    const acted = (src) => gateRows(bySource[src] ?? []).filter((o) => o.family === f && o.reason === "acted" && !Number(o.owner_modified) && finite(Number(o.delta_r)));
    const [pa, le] = AL_PM_POOL_RULE.sources.map(acted);
    const p = mannWhitneyP(pa.map((o) => Number(o.delta_r)), le.map((o) => Number(o.delta_r)));
    const enough = pa.length >= AL_PM_POOL_RULE.min_acted_each && le.length >= AL_PM_POOL_RULE.min_acted_each;
    const eligible = enough && p != null && p > AL_PM_POOL_RULE.mann_whitney_p_gt;
    out[f] = {
      n_acted: { paper: pa.length, ledger: le.length }, mann_whitney_p: p, eligible,
      reason: eligible ? null : !enough ? "fewer_than_10_acted" : "arms_differ",
      gate: eligible ? shadowGate([...pa, ...le]).families[f] : null,
    };
  }
  return { rule: AL_PM_POOL_RULE, families: out };
}

/**
 * Pure: one source's block: the summary fields and the gate over its counted rows (an added arm's rows overlapping a live
 * position are kept but left out, outcomes and skips alike), and how many of its trades overlap a live position.
 */
export function sourceBlock(outcomes = [], skips = []) {
  const overlapping = new Set([...outcomes, ...skips].filter((o) => Number(o.overlaps_live)).map((o) => Number(o.ticket)));
  const counted = gateRows(outcomes);
  return { ...shadowSummary(counted, gateRows(skips)), gate: shadowGate(counted), overlaps_live: overlapping.size };
}

/** Pure: the per-bar context row from a run's context ({ veto_side, trend5m }): labels and signs only. */
export function barCtxRow(context) {
  const veto = context?.veto_side === "BUY" || context?.veto_side === "SELL" ? context.veto_side : null;
  const trend = slimTrend5m(context?.trend5m ?? null);
  const sign = (v) => (Number.isFinite(Number(v)) ? Math.sign(Number(v)) : null);
  const count = (v) => (Number.isInteger(Number(v)) && Math.abs(Number(v)) <= 20 ? Number(v) : null);
  const climax = typeof trend?.climax_exit === "string" && /^[a-z_]{1,24}$/.test(trend.climax_exit) ? trend.climax_exit : null;
  return { veto_side: veto, trend_dir: trend ? sign(trend.signal_dir) : null, overlays: trend ? count(trend.overlay_alignment) : null, climax, trend_available: trend ? 1 : 0 };
}

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r3 = (v) => (finite(v) ? Math.round(v * 1000) / 1000 : null);
let schemaReady = null;
export function resetAlPmShadowSchemaForTests() { schemaReady = null; }
/** The widening's additive columns on al_pm_shadow (PR 2): the row's source (default live) and the overlap flag. */
export const AL_PM_SOURCE_COLUMNS = Object.freeze([
  ["source", "ALTER TABLE al_pm_shadow ADD COLUMN source TEXT NOT NULL DEFAULT 'live'"],
  ["overlaps_live", "ALTER TABLE al_pm_shadow ADD COLUMN overlaps_live INTEGER NOT NULL DEFAULT 0"],
]);
async function ensureSourceColumns(db) {
  for (const [col, sql] of AL_PM_SOURCE_COLUMNS) {
    try { await db.prepare(sql).run(); } catch (e) {
      // already there (a second isolate or deploy): the column reads; anything else is a real failure
      await db.prepare(`SELECT ${col} FROM al_pm_shadow LIMIT 0`).all().catch(() => { throw e; });
    }
  }
  await db.prepare("CREATE INDEX IF NOT EXISTS al_pm_shadow_source ON al_pm_shadow (source, kind, at_ms)").run();
}
export async function ensureAlPmShadowSchema(db) {
  if (!schemaReady) schemaReady = (async () => { for (const sql of AL_PM_SHADOW_SCHEMA_SQL) await db.prepare(sql).run(); await ensureSourceColumns(db); })().catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

// AL-TP-MFE (2026-12-10): Algo Labs' own max_tp2_r moved 6.0 -> 2.0R for its 1.0R TP1. Omega's positions here carry their own
// TP1 (often 2R or more), where a 2.0R cap would put TP2 at or below TP1; the RFC #943 stage A shadow keeps the cap it was
// registered with, so its evidence stays one series.
export const AL_PM_SHADOW_TP2_CAP_R = 6;

/** Pure: Algo Labs' fallback TP2 in R for a TP1 at tp1R (buildExecutionPlan: min(max_tp2_r, max(2.5, tp1R + 1.5))), capped at AL_PM_SHADOW_TP2_CAP_R. */
export function alTp2R(tp1R, rules = { max_tp2_r: AL_PM_SHADOW_TP2_CAP_R }) {
  return Math.min(rules.max_tp2_r, Math.max(2.5, tp1R + 1.5));
}

/** Pure: closed 5m bars from M1 bars ({ t, o, h, l, c }), from `fromMs` (inclusive, minute) on: { close_ms, open, high, low, close }. */
export function aggregate5m(m1 = [], { fromMs = -Infinity, now = Date.now() } = {}) {
  const buckets = new Map();
  for (const b of Array.isArray(m1) ? m1 : []) {
    if (!finite(b?.t) || b.t < fromMs || ![b.o, b.h, b.l, b.c].every(finite)) continue;
    const close = Math.floor(b.t / M5) * M5 + M5;
    if (close > now) continue;
    const k = buckets.get(close);
    if (!k) buckets.set(close, { close_ms: close, open: b.o, high: b.h, low: b.l, close: b.c, last_t: b.t });
    else { k.high = Math.max(k.high, b.h); k.low = Math.min(k.low, b.l); if (b.t >= k.last_t) { k.close = b.c; k.last_t = b.t; } }
  }
  return [...buckets.values()].sort((a, b) => a.close_ms - b.close_ms).map(({ last_t, ...x }) => x);
}

/** Pure: a simple ATR over the last `n` bars ({ high, low, close }), or null. */
export function atrOf(bars = [], n = ATR_BARS) {
  const xs = bars.slice(-(n + 1));
  if (xs.length < 2) return null;
  let sum = 0, k = 0;
  for (let i = 1; i < xs.length; i += 1) {
    const p = xs[i - 1].close, b = xs[i];
    sum += Math.max(b.high - b.low, Math.abs(b.high - p), Math.abs(b.low - p)); k += 1;
  }
  return k ? sum / k : null;
}

/** Pure: the slim trend_5m the micro-lot rules read, from a trend_signals reading (or null). */
export function slimTrend5m(ts) {
  if (!ts || ts.available !== true) return null;
  return { available: true, signal_dir: Number(ts.signal_dir ?? 0), overlay_alignment: Number(ts.overlay_alignment ?? 0), climax_exit: ts.climax_exit ?? null };
}

/**
 * Pure: one family's counterfactual over a position's 5m bars (in memory, price space; the result is R only).
 * pos: { side, entry, r, tp (or null), atr, actual: { closed, close_ms } }; bars: the closed 5m bars from the open on;
 * ctx: { [bar close ms]: { veto_side, trend } }.
 * Returns { family, status: "exit" | "actual" | "pending" | "skipped", reason?, exit_r?, exit_bar_ms?, bars_held, mae_r,
 * decisions: [{ bar_ms, action, would_stop_r }] }.
 */
export function simulateFamily(family, pos, bars = [], ctx = {}) {
  const rules = FAMILY_RULES[family];
  if (!rules) return { family, status: "skipped", reason: "unknown_family", bars_held: 0, mae_r: 0, decisions: [] };
  const dir = pos.side === "BUY" ? 1 : -1;
  const entry = pos.entry, r = pos.r;
  const hasTp = finite(pos.tp) && pos.tp > 0 && dir * (pos.tp - entry) > 0;
  if (TP_FAMILIES.has(family) && !hasTp) return { family, status: "skipped", reason: "no_tp", bars_held: 0, mae_r: 0, decisions: [] };
  const toR = (px) => r3((dir * (px - entry)) / r);
  const initStop = entry - dir * r;
  const tp1 = hasTp ? pos.tp : null;
  const tp1R = hasTp ? (dir * (tp1 - entry)) / r : null;
  let tp2 = hasTp ? entry + dir * alTp2R(tp1R) * r : null;
  let stop = initStop, locked = false, be = false, ext = 0, mae = 0;
  const decisions = [];
  const horizon = AL_PM_SHADOW_HORIZON_BARS;
  const firstClose = bars[0]?.close_ms ?? null;
  const view = () => ({
    side: pos.side, entry_price: entry, stop_price: initStop, current_stop: stop, tp1_price: tp1, tp2_price: tp2, atr_5m: pos.atr ?? r,
    partial_taken: locked ? 1 : 0, filled_bar_ms: firstClose, bar_close_ms: firstClose, max_hold_bars_5m: horizon,
    meta_json: JSON.stringify({ tp_extensions: ext }),
  });
  const decide = (b, action) => decisions.push({ bar_ms: b.close_ms, action, would_stop_r: toR(stop) });
  const exit = (b, px, action, i) => { decisions.push({ bar_ms: b.close_ms, action, would_stop_r: toR(stop) }); return { family, status: "exit", exit_r: toR(px), exit_bar_ms: b.close_ms, bars_held: i + 1, mae_r: r3(mae), decisions }; };
  const moveStop = (to) => { if (!finite(to)) return false; const n = dir === 1 ? Math.max(stop, to) : Math.min(stop, to); if (n === stop) return false; stop = n; return true; };
  const actual = pos.actual ?? { closed: false };
  const n = Math.min(bars.length, horizon);
  for (let i = 0; i < n; i += 1) {
    const b = bars[i];
    // Omega exited before this bar closed: a family that has not acted by then has the actual outcome; only a runner
    // locked at TP1 (tp1_hybrid, trail, tp_extend, combined) outlives the actual close.
    // The bar holding the actual exit is read for one thing only: whether that exit was Omega's TP, which the hybrid
    // would have turned into a runner.
    const afterClose = actual.closed && finite(actual.close_ms) && b.close_ms - M5 >= actual.close_ms;
    const exitBar = actual.closed && finite(actual.close_ms) && !afterClose && b.close_ms > actual.close_ms;
    if (afterClose && !locked) return { family, status: "actual", bars_held: i, mae_r: r3(mae), decisions };
    const best = dir === 1 ? b.high : b.low, worst = dir === 1 ? b.low : b.high;
    mae = Math.max(mae, (dir * (entry - worst)) / r);
    const c = ctx?.[b.close_ms] ?? {};
    const snapshot = { mtf: { trend_5m: c.trend ?? null } };
    // 1. a stop the family moved (BE or the lock / trails), touched inside the bar: out at the stop
    if ((locked || (be && !exitBar)) && dir * (worst - stop) <= 0) return exit(b, stop, "stop_hit", i);
    // 2. the runner's target
    if (locked && dir * (best - tp2) >= 0) return exit(b, tp2, ext > 0 ? `tp${ext + 2}_hit` : "tp2_hit", i);
    // 3. TP1 (Omega's TP) touched: Smart Hybrid on 0.01 lot
    let lockedNow = false;
    if (rules.hybrid && !locked && dir * (best - tp1) >= 0) {
      const ev = evaluateMicroLotTp1Action({ trade: view(), posVolume: 0.01, evalSnapshot: snapshot, vetoSide: c.veto_side ?? null });
      if (ev.action === "EXTEND_SL_PLUS") { locked = true; lockedNow = true; moveStop(ev.sl_plus); decide(b, "lock_sl_plus"); }
      else { decisions.push({ bar_ms: b.close_ms, action: "close_tp1_same", would_stop_r: toR(stop) }); return { family, status: "actual", bars_held: i + 1, mae_r: r3(mae), decisions }; }
    }
    if (exitBar && !locked) return { family, status: "actual", bars_held: i + 1, mae_r: r3(mae), decisions };
    // 4. break-even at +1R
    if (rules.be && !be && (dir * (best - entry)) / r >= ALGO_LABS_RULES.be_trigger_r) { be = true; if (moveStop(entry)) decide(b, "stop_to_be"); }
    // 5. after the lock: the structure trail and the ATR ratchet, then the TP2 extension (Algo Labs' order)
    const upTo = bars.slice(0, i + 1);
    if (locked && rules.extend && !lockedNow) {
      const x = evaluateTp2ExtendAction({ trade: view(), exitPx: b.close, evalSnapshot: snapshot, vetoSide: c.veto_side ?? null, barsHeld: i + 1 });
      if (x.extend) { moveStop(x.new_sl); tp2 = x.new_tp; ext = x.step; decide(b, `extend_tp${ext + 2}`); }
    }
    if (locked && rules.trail && !lockedNow) {
      const cands = [computeCausalTrailStop(view(), upTo), computeAtrRatchetStop({ trade: view(), exitPx: b.close, closed5m: upTo })].filter(finite);
      if (cands.length && moveStop(dir === 1 ? Math.max(...cands) : Math.min(...cands))) decide(b, "trail_stop");
    }
    // 6. the veto exit at the bar's close
    if (rules.veto && c.veto_side && c.veto_side === pos.side) return exit(b, b.close, "close_veto", i);
    // 7. the 36-bar time stop (the time family; and any runner past TP1, which Algo Labs holds at most 36 bars)
    if (i + 1 >= horizon && (rules.time || locked)) return exit(b, b.close, "close_time", i);
  }
  if (n >= horizon || (actual.closed && !locked && (bars.at(-1)?.close_ms ?? -Infinity) >= actual.close_ms)) return { family, status: "actual", bars_held: n, mae_r: r3(mae), decisions };
  return { family, status: "pending", bars_held: n, mae_r: r3(mae), decisions };
}

/** Pure: the MAE in R of the actual position over its bars up to its close. */
export function actualMaeR(pos, bars = []) {
  const dir = pos.side === "BUY" ? 1 : -1;
  let mae = 0;
  for (const b of bars) {
    if (finite(pos.actual?.close_ms) && b.close_ms - M5 >= pos.actual.close_ms) break;
    mae = Math.max(mae, (dir * (pos.entry - (dir === 1 ? b.low : b.high))) / pos.r);
  }
  return r3(mae);
}

/** Pure: the actual R from a position's deals ({ side, volume, entry_price, exit_price }), as cd-gate's revert reads them. */
export function actualROf(deals = [], { side, r }) {
  const dir = side === "BUY" ? 1 : -1;
  const ds = (Array.isArray(deals) ? deals : []).filter((d) => Number(d.exit_price) > 0 && Number(d.entry_price) > 0 && Number(d.volume) > 0);
  const vol = ds.reduce((s, d) => s + Number(d.volume), 0);
  if (!(vol > 0) || !(r > 0)) return null;
  const pl = ds.reduce((s, d) => s + dir * (Number(d.exit_price) - Number(d.entry_price)) * Number(d.volume), 0);
  return r3(pl / (r * vol));
}

/** Pure: the one-sided sign test P(X >= k) for n fair trials (k positive deltas out of n non-zero). */
export function signTestP(k, n) {
  if (!(n > 0)) return null;
  let p = 0, c = 1;
  for (let i = 0; i <= n; i += 1) { if (i > 0) c = (c * (n - i + 1)) / i; if (i >= k) p += c; }
  return r3(p / 2 ** n);
}

/** Pure: the per-family gate fields over outcome rows (owner_modified rows counted apart, not in the gate). */
export function shadowSummary(outcomes = [], skips = []) {
  const families = {};
  for (const f of AL_PM_FAMILIES) {
    const rows = outcomes.filter((o) => o.family === f);
    const gate = rows.filter((o) => !Number(o.owner_modified) && finite(Number(o.delta_r)));
    const d = gate.map((o) => Number(o.delta_r));
    const pos = d.filter((x) => x > 1e-9).length, neg = d.filter((x) => x < -1e-9).length;
    const acted = gate.filter((o) => Math.abs(Number(o.delta_r)) > 1e-9 || o.reason === "acted").length;
    families[f] = {
      gate: f !== "combined",
      n: gate.length,
      n_acted: acted,
      owner_modified: rows.length - gate.length,
      mean_actual_r: gate.length ? r3(gate.reduce((s, o) => s + Number(o.actual_r), 0) / gate.length) : null,
      mean_cf_r: gate.length ? r3(gate.reduce((s, o) => s + Number(o.cf_r), 0) / gate.length) : null,
      mean_delta_r: d.length ? r3(d.reduce((s, x) => s + x, 0) / d.length) : null,
      better: pos, worse: neg,
      sign_p: pos + neg > 0 ? signTestP(pos, pos + neg) : null,
      worst_added_dd_r: gate.length ? r3(Math.max(...gate.map((o) => Number(o.added_dd_r) || 0))) : null,
    };
  }
  const skipped = {};
  for (const s of skips) skipped[s.reason] = (skipped[s.reason] ?? 0) + 1;
  return { version: AL_PM_SHADOW_VERSION, units: "R", families, skipped };
}

// ---------------------------------------------------------------- the runner (record)

const isEntryId = isEntryIntentId;
const omegaOwned = (p) => p && (p.delegated === true || p.source === "omega" || p.magic === 920200 || isEntryId(p.intent_id));

async function readExecutor(db) {
  try { const row = await db.prepare("SELECT state FROM omega_bridge WHERE id = 1").first(); return row?.state ? JSON.parse(row.state) : null; } catch { return null; }
}

/** The entry intents' stop distance and target (by intent id): { r_dist, tp } (prices in memory only). */
async function intentMeta(db, ids) {
  const list = [...new Set(ids.filter(isEntryId))].slice(0, 50);
  if (!list.length) return {};
  try {
    const rows = (await db.prepare(`SELECT id, payload FROM omega_intents WHERE kind IN ('open', 'place_limit') AND id IN (${list.map(() => "?").join(", ")})`).bind(...list).all()).results ?? [];
    const out = {};
    for (const row of rows) {
      let p = {}; try { p = JSON.parse(row.payload) ?? {}; } catch { p = {}; }
      const rd = Number(p.r_dist) > 0 ? Number(p.r_dist) : Number(p.entry) > 0 && Number(p.sl) > 0 ? Math.abs(Number(p.entry) - Number(p.sl)) : null;
      out[row.id] = { r_dist: rd, tp: Number(p.tp) > 0 ? Number(p.tp) : null };
    }
    return out;
  } catch { return {}; }
}

async function insertMany(db, stmts) {
  if (!stmts.length) return;
  if (typeof db.batch === "function") { await db.batch(stmts); return; }
  for (const s of stmts) await s.run();
}

/**
 * The stage-A runner: called after the Algo Labs paper step at each 5m bar close, with that run's context
 * ({ veto_side, trend5m }). Off: returns at once, reads nothing. Never throws. Returns a status for the log.
 */
export async function runAlPmShadow(env, { now = Date.now(), context = null, read = readCorpusBars } = {}) {
  const res = await runAlPmShadowCore(env, { now, context, read });
  // The last run's status for the view (one row, kind 'run'), written beside the shadow's rows; off and no DB write nothing.
  if (res.status !== "off" && res.status !== "no_db") {
    const run = lastRunOf(res);
    try {
      await env.DB.prepare("INSERT OR REPLACE INTO al_pm_shadow (kind, ticket, family, bar_ms, action, reason, at_ms) VALUES ('run', 0, '*', 0, '', ?, ?)").bind(JSON.stringify(run), now).run();
    } catch { /* the run's own result stands */ }
  }
  return res;
}

/** Pure: the view's last_run status from a runner result: recorded | idle | no_broker_bars | failed (no_broker_bars is a run status). */
export function lastRunOf(res) {
  const status = res?.status === "skipped" && res?.reason === "no_broker_bars" ? "no_broker_bars" : ["recorded", "idle", "failed"].includes(res?.status) ? res.status : String(res?.status ?? "unknown");
  const reason = status === "failed" ? "error" : res?.skipped ?? (status === "no_broker_bars" ? "broker corpus stale over 10 min or another broker's" : null);
  return { status, reason };
}

async function runAlPmShadowCore(env, { now = Date.now(), context = null, read = readCorpusBars } = {}) {
  const mode = alIntegrationMode(env, "pm_shadow");
  if (mode === "off") return { status: "off" };
  const db = env?.DB;
  if (!db?.prepare) return { status: "no_db" };
  const t0 = Date.now();
  try {
    await ensureAlPmShadowSchema(db);
    // the per-bar context log (PR 1 of the widening): every bar close, before the idle return; its failure never changes the run
    try {
      const c = barCtxRow(context);
      await db.prepare("INSERT OR IGNORE INTO al_pm_bar_ctx (bar_ms, veto_side, trend_dir, overlays, climax, trend_available, at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(Math.floor(now / M5) * M5, c.veto_side, c.trend_dir, c.overlays, c.climax, c.trend_available, now).run();
    } catch { /* the shadow's own run stands */ }
    const executor = await readExecutor(db);
    const open = (Array.isArray(executor?.positions) ? executor.positions : []).filter((p) => omegaOwned(p) && Number(p?.ticket) > 0 && (p.side === "BUY" || p.side === "SELL"));
    const pending = ((await db.prepare("SELECT DISTINCT ticket FROM al_pm_shadow_ctx WHERE ticket NOT IN (SELECT ticket FROM al_pm_shadow WHERE source = 'live' AND kind IN ('outcome', 'skip') AND family IN ('combined', '*'))").all()).results ?? []).map((x) => Number(x.ticket));
    if (!open.length && !pending.length) return { status: "idle", mode };
    const barMs = Math.floor(now / M5) * M5;
    const veto = context?.veto_side === "BUY" || context?.veto_side === "SELL" ? context.veto_side : null;
    const trend = slimTrend5m(context?.trend5m ?? null);
    const openTickets = new Set(open.map((p) => Number(p.ticket)));
    const writes = [];
    const meta = await intentMeta(db, open.map((p) => p.intent_id));
    // this bar's context for every open position (one row per position and bar)
    for (const p of open) {
      const m = meta[p.intent_id];
      if (!(m?.r_dist > 0)) {
        writes.push(db.prepare("INSERT OR IGNORE INTO al_pm_shadow (kind, ticket, family, side, owner_modified, reason, at_ms) VALUES ('skip', ?, '*', ?, ?, 'no_r', ?)").bind(Number(p.ticket), p.side, p.delegated === true ? 1 : 0, now));
        continue;
      }
      // The position's first al_pm_shadow row (once): its row id is the position's key in the view, not its ticket.
      writes.push(db.prepare("INSERT OR IGNORE INTO al_pm_shadow (kind, ticket, family, side, owner_modified, at_ms) VALUES ('pos', ?, '*', ?, ?, ?)").bind(Number(p.ticket), p.side, p.delegated === true ? 1 : 0, now));
      writes.push(db.prepare("INSERT OR IGNORE INTO al_pm_shadow_ctx (ticket, bar_ms, side, intent_id, opened_ms, owner_modified, veto_side, trend_dir, overlays, climax, at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(Number(p.ticket), barMs, p.side, p.intent_id ?? null, Number(p.opened_ms) || null, p.delegated === true ? 1 : 0, veto, trend ? trend.signal_dir : null, trend ? trend.overlay_alignment : null, trend?.climax_exit ?? null, now));
    }
    await insertMany(db, writes);
    // every tracked position: its context rows (the open ones and those closed with a family still running)
    const tracked = [...new Set([...open.filter((p) => meta[p.intent_id]?.r_dist > 0).map((p) => Number(p.ticket)), ...pending])].slice(0, 20);
    if (!tracked.length) return { status: "recorded", mode, positions: 0, ms: Date.now() - t0 };
    const ctxRows = (await db.prepare(`SELECT * FROM al_pm_shadow_ctx WHERE ticket IN (${tracked.map(() => "?").join(", ")}) ORDER BY bar_ms`).bind(...tracked).all()).results ?? [];
    const byTicket = new Map();
    for (const c of ctxRows) { const t = Number(c.ticket); if (!byTicket.has(t)) byTicket.set(t, []); byTicket.get(t).push(c); }
    const closedTickets = tracked.filter((t) => !openTickets.has(t));
    const deals = {};
    if (closedTickets.length) {
      const rows = (await db.prepare(`SELECT position_ticket, side, volume, entry_price, exit_price, closed_ms FROM ea_deals WHERE position_ticket IN (${closedTickets.map(() => "?").join(", ")}) ORDER BY closed_ms`).bind(...closedTickets).all().catch(() => ({ results: [] }))).results ?? [];
      for (const d of rows) { const t = Number(d.position_ticket); (deals[t] ??= []).push(d); }
    }
    const closedMeta = await intentMeta(db, closedTickets.map((t) => byTicket.get(t)?.[0]?.intent_id));
    const ownerEdited = new Set();
    try {
      const ev = (await db.prepare(`SELECT json_extract(detail, '$.ticket') AS ticket FROM omega_events WHERE action IN ('owner_modify_position', 'owner_close_position', 'owner_partial_close') AND json_extract(detail, '$.ticket') IN (${tracked.map(() => "?").join(", ")})`).bind(...tracked).all()).results ?? [];
      for (const e of ev) ownerEdited.add(Number(e.ticket));
    } catch { /* none */ }
    // the broker's M1 bars since the earliest open (75 minutes before, for the ATR at entry)
    const openedOf = (t) => Number(open.find((p) => Number(p.ticket) === t)?.opened_ms) || Number(byTicket.get(t)?.[0]?.opened_ms) || null;
    const earliest = Math.min(...tracked.map(openedOf).filter((x) => x > 0));
    if (!finite(earliest)) return { status: "recorded", mode, positions: tracked.length, skipped: "no_open_time", ms: Date.now() - t0 };
    let res = null;
    try { res = await read(env, { sinceMs: earliest - 75 * M1 - 1, limit: 1500 }); } catch { res = null; }
    const ident = (s, y) => `${String(s ?? "").trim().toLowerCase()}|${String(y ?? "").trim().toLowerCase()}`;
    const sameSource = res && executor && ident(res.server, res.symbol) === ident(executor.server, executor.symbol?.name ?? executor.symbol) && ident(res.server, res.symbol) !== "|";
    const m1 = sameSource ? res.bars ?? [] : [];
    if (!m1.length || now - m1.at(-1).t > AL_PM_SHADOW_STALE_MS) return { status: "skipped", reason: "no_broker_bars", mode, positions: tracked.length, ms: Date.now() - t0 };
    const out = [];
    let decisions = 0, outcomes = 0;
    for (const t of tracked) {
      const cs = byTicket.get(t) ?? [];
      const live = open.find((p) => Number(p.ticket) === t);
      const side = live?.side ?? cs[0]?.side;
      const intentId = live?.intent_id ?? cs[0]?.intent_id;
      const m = (live ? meta : closedMeta)[intentId] ?? {};
      const ds = deals[t] ?? [];
      const entry = Number(live?.open_price ?? live?.entry) || Number(ds[0]?.entry_price) || null;
      const opened = openedOf(t);
      if (!(m.r_dist > 0) || !(entry > 0) || !(opened > 0)) continue;
      const owner = Boolean(cs.some((c) => Number(c.owner_modified)) || live?.delegated === true || ownerEdited.has(t));
      const actualClosed = !live && ds.length > 0;
      const closeMs = actualClosed ? Math.max(...ds.map((d) => Number(d.closed_ms) || 0)) : null;
      const all5 = aggregate5m(m1, { now });
      const fromMs = Math.floor(opened / M1) * M1;
      const bars = aggregate5m(m1, { fromMs, now });
      const pre = all5.filter((b) => b.close_ms <= fromMs);
      const pos = { side, entry, r: m.r_dist, tp: Number(live?.tp) > 0 ? Number(live.tp) : m.tp, atr: atrOf(pre) ?? m.r_dist, actual: { closed: actualClosed, close_ms: closeMs } };
      const ctx = Object.fromEntries(cs.map((c) => [Number(c.bar_ms), { veto_side: c.veto_side ?? null, trend: c.trend_dir == null ? null : { available: true, signal_dir: Number(c.trend_dir), overlay_alignment: Number(c.overlays ?? 0), climax_exit: c.climax ?? null } }]));
      const sims = AL_PM_FAMILIES.map((f) => simulateFamily(f, pos, bars, ctx));
      for (const s of sims) for (const d of s.decisions) {
        out.push(db.prepare("INSERT OR IGNORE INTO al_pm_shadow (kind, ticket, family, bar_ms, action, side, would_stop_r, bars_held, owner_modified, at_ms) VALUES ('decision', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(t, s.family, d.bar_ms, d.action, side, d.would_stop_r, null, owner ? 1 : 0, now));
        decisions += 1;
      }
      // the outcome, once Omega's position is closed (its deals known) and no family is still running
      const resolved = sims.every((s) => s.status !== "pending");
      if (actualClosed && resolved) {
        const actualR = actualROf(ds, { side, r: m.r_dist });
        if (actualR == null) continue;
        const aMae = actualMaeR(pos, bars);
        for (const s of sims) {
          if (s.status === "skipped") {
            out.push(db.prepare("INSERT OR IGNORE INTO al_pm_shadow (kind, ticket, family, side, owner_modified, reason, at_ms) VALUES ('skip', ?, ?, ?, ?, ?, ?)").bind(t, s.family, side, owner ? 1 : 0, s.reason, now));
            continue;
          }
          const cf = s.status === "exit" ? s.exit_r : actualR;
          const cfMae = s.status === "exit" ? s.mae_r : aMae;
          out.push(db.prepare("INSERT OR IGNORE INTO al_pm_shadow (kind, ticket, family, bar_ms, action, side, bars_held, actual_r, cf_r, delta_r, actual_mae_r, cf_mae_r, added_dd_r, owner_modified, reason, at_ms) VALUES ('outcome', ?, ?, 0, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(t, s.family, side, s.bars_held, actualR, cf, r3(cf - actualR), aMae, cfMae, r3(cfMae - aMae), owner ? 1 : 0, s.status === "exit" ? "acted" : "actual", now));
          outcomes += 1;
        }
        out.push(db.prepare("DELETE FROM al_pm_shadow_ctx WHERE ticket = ?").bind(t));
      }
    }
    await insertMany(db, out);
    return { status: "recorded", mode, positions: tracked.length, decisions, outcomes, ms: Date.now() - t0 };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}

/** The RFC #943 stage-A gate per family (ALI-D3 proposed; the owner's decision is still open). */
export const AL_PM_GATE = Object.freeze({ min_acted: 30, mean_delta_r_gt: 0, sign_p_lt: 0.05, max_added_dd_r: 1, decided: false });
export const AL_PM_POSITIONS_MAX = 20;

/**
 * Pure: a position's key from its sequence number, the row id of its first al_pm_shadow row (the 'pos' row written
 * when the shadow first sees it). Not derived from the ticket: the same ticket gets another key in another table.
 */
export function positionKey(seq) {
  return Number.isInteger(Number(seq)) && Number(seq) > 0 ? `p${Number(seq)}` : null;
}

/**
 * Pure: the gate per family over the outcome rows where the family acted (owner-modified rows left out): n acted
 * against the 30 needed, and the ALI-D3 figures (mean delta R, one-sided sign-test p, worst added drawdown) once any
 * acted row exists, else null; `passes` stays null until n reaches 30.
 */
export function shadowGate(outcomes = []) {
  const out = {};
  for (const f of AL_PM_GATE_FAMILIES) {
    const acted = outcomes.filter((o) => o.family === f && o.reason === "acted" && !Number(o.owner_modified) && finite(Number(o.delta_r)));
    const d = acted.map((o) => Number(o.delta_r));
    const pos = d.filter((x) => x > 1e-9).length, neg = d.filter((x) => x < -1e-9).length;
    const mean = d.length ? r3(d.reduce((s, x) => s + x, 0) / d.length) : null;
    const p = pos + neg > 0 ? signTestP(pos, pos + neg) : null;
    const dd = acted.length ? r3(Math.max(...acted.map((o) => Number(o.added_dd_r) || 0))) : null;
    const enough = acted.length >= AL_PM_GATE.min_acted;
    out[f] = {
      n_acted: acted.length,
      n_required: AL_PM_GATE.min_acted,
      enough,
      mean_delta_r: mean,
      sign_p: p,
      worst_added_dd_r: dd,
      passes: enough ? mean > AL_PM_GATE.mean_delta_r_gt && p != null && p < AL_PM_GATE.sign_p_lt && dd <= AL_PM_GATE.max_added_dd_r : null,
    };
  }
  return { thresholds: AL_PM_GATE, families: out };
}

/**
 * Pure: the recent and open positions, R only, keyed by positionKey of `seqs[ticket]` (no ticket, no price). closed: outcome rows;
 * skips: skip rows; open: { ticket, side, owner_modified, bars, last_bar_ms } per tracked position; decisions: the open
 * positions' decision rows. Newest first, at most AL_PM_POSITIONS_MAX.
 */
export function shadowPositions({ closed = [], skips = [], open = [], decisions = [], seqs = {} } = {}, { max = AL_PM_POSITIONS_MAX } = {}) {
  const keyOf = (t) => positionKey(seqs?.[t] ?? seqs?.[String(t)]);
  const byTicket = new Map();
  const get = (t) => { if (!byTicket.has(t)) byTicket.set(t, { ticket: t, rows: [], skips: [], at: 0 }); return byTicket.get(t); };
  for (const r of closed) { const g = get(Number(r.ticket)); g.rows.push(r); g.at = Math.max(g.at, Number(r.at_ms) || 0); g.side = r.side; g.owner = g.owner || Number(r.owner_modified) === 1; }
  for (const r of skips) { const g = get(Number(r.ticket)); g.skips.push(r); g.at = Math.max(g.at, Number(r.at_ms) || 0); g.side = g.side ?? r.side; g.owner = g.owner || Number(r.owner_modified) === 1; }
  const iso = (ms) => (finite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toISOString() : null);
  const list = [];
  for (const o of open) {
    const t = Number(o.ticket);
    if (byTicket.has(t)) continue;
    const fam = {};
    for (const f of AL_PM_FAMILIES) {
      const ds = decisions.filter((d) => Number(d.ticket) === t && d.family === f).sort((a, b) => Number(a.bar_ms) - Number(b.bar_ms));
      const last = ds.at(-1);
      fam[f] = { status: "pending", last_action: last?.action ?? null, would_stop_r: last ? (finite(Number(last.would_stop_r)) ? Number(last.would_stop_r) : null) : null, bars_held: Number(o.bars) || 0, cf_r: null, delta_r: null, added_dd_r: null };
    }
    list.push({ key: keyOf(t), side: o.side ?? null, status: "open", owner_modified: Number(o.owner_modified) === 1, actual_r: null, at: iso(o.last_bar_ms), families: fam, _at: Number(o.last_bar_ms) || 0 });
  }
  for (const g of byTicket.values()) {
    const whole = g.skips.find((s) => s.family === "*");
    if (whole && !g.rows.length) {
      list.push({ key: keyOf(g.ticket), side: g.side ?? null, status: "skipped", reason: whole.reason ?? null, owner_modified: Boolean(g.owner), actual_r: null, at: iso(g.at), families: {}, _at: g.at });
      continue;
    }
    const fam = {};
    for (const f of AL_PM_FAMILIES) {
      const row = g.rows.find((r) => r.family === f);
      const skip = g.skips.find((s) => s.family === f);
      if (row) fam[f] = { status: row.reason === "acted" ? "acted" : "actual", bars_held: Number(row.bars_held) || 0, cf_r: Number(row.cf_r), delta_r: Number(row.delta_r), added_dd_r: Number(row.added_dd_r) };
      else if (skip) fam[f] = { status: "skipped", reason: skip.reason ?? null, bars_held: null, cf_r: null, delta_r: null, added_dd_r: null };
    }
    const actual = g.rows.find((r) => finite(Number(r.actual_r)));
    list.push({ key: keyOf(g.ticket), side: g.side ?? null, status: "closed", owner_modified: Boolean(g.owner), actual_r: actual ? Number(actual.actual_r) : null, at: iso(g.at), families: fam, _at: g.at });
  }
  return list.sort((a, b) => b._at - a._at).slice(0, max).map(({ _at, ...x }) => x);
}

/** The stage-A gate view (R only) for GET /api/algo-labs: per family n, mean delta R, sign-test p, worst added DD. Never throws. */
export async function readAlPmShadowSummary(env, { now = Date.now() } = {}) {
  const mode = alIntegrationMode(env, "pm_shadow");
  // PR-ALI1b (additive): positions (R only, opaque keys), last_run, window_days and the gate per family.
  const empty = () => ({
    mode, ...shadowSummary([], []), window_days: AL_PM_SHADOW_RETENTION_DAYS, positions: [], last_run: null, gate: shadowGate([]),
    by_source: Object.fromEntries(AL_PM_SOURCES.map((src) => [src, sourceBlock([], [])])), pooled: pooledGate({}),
  });
  if (mode === "off") return empty();
  const db = env?.DB;
  if (!db?.prepare) return empty();
  try {
    const since = now - AL_PM_SHADOW_RETENTION_DAYS * 86_400_000;
    const allOutcomes = (await db.prepare("SELECT source, ticket, side, family, bars_held, actual_r, cf_r, delta_r, added_dd_r, owner_modified, overlaps_live, reason, at_ms FROM al_pm_shadow WHERE kind = 'outcome' AND at_ms >= ?").bind(since).all()).results ?? [];
    const allSkips = (await db.prepare("SELECT source, ticket, side, family, reason, owner_modified, overlaps_live, at_ms FROM al_pm_shadow WHERE kind = 'skip' AND at_ms >= ?").bind(since).all()).results ?? [];
    // the live arm's rows, as before the widening (the row's source column dropped, so the live fields stay byte for byte)
    const liveOnly = (rows) => rows.filter((r) => (r.source ?? "live") === "live").map(({ source, overlaps_live, ...r }) => r);
    const outcomes = liveOnly(allOutcomes), skips = liveOnly(allSkips);
    const bySource = {};
    for (const src of AL_PM_SOURCES) bySource[src] = { outcomes: allOutcomes.filter((r) => (r.source ?? "live") === src), skips: allSkips.filter((r) => (r.source ?? "live") === src) };
    const pending = (await db.prepare("SELECT COUNT(DISTINCT ticket) AS n FROM al_pm_shadow_ctx").first())?.n ?? 0;
    const open = (await db.prepare("SELECT ticket, MAX(side) AS side, MAX(owner_modified) AS owner_modified, COUNT(*) AS bars, MAX(bar_ms) AS last_bar_ms FROM al_pm_shadow_ctx GROUP BY ticket ORDER BY last_bar_ms DESC LIMIT ?").bind(AL_PM_POSITIONS_MAX).all()).results ?? [];
    const decisions = open.length
      ? (await db.prepare(`SELECT ticket, family, action, would_stop_r, bar_ms FROM al_pm_shadow WHERE source = 'live' AND kind = 'decision' AND ticket IN (${open.map(() => "?").join(", ")})`).bind(...open.map((o) => o.ticket)).all()).results ?? []
      : [];
    const runRow = await db.prepare("SELECT reason, at_ms FROM al_pm_shadow WHERE source = 'live' AND kind = 'run' AND ticket = 0 AND family = '*'").first();
    let lastRun = null;
    if (runRow) { try { lastRun = { ...JSON.parse(runRow.reason), at: new Date(Number(runRow.at_ms)).toISOString() }; } catch { lastRun = null; } }
    // Each position's key: the row id of its first al_pm_shadow row (its 'pos' row, else its first row), not the ticket.
    const tickets = [...new Set([...outcomes, ...skips, ...open].map((r) => Number(r.ticket)))].slice(0, 500);
    const seqs = {};
    if (tickets.length) {
      const rows = (await db.prepare(`SELECT ticket, MIN(rowid) AS seq FROM al_pm_shadow WHERE source = 'live' AND ticket IN (${tickets.map(() => "?").join(", ")}) GROUP BY ticket`).bind(...tickets).all()).results ?? [];
      for (const r of rows) seqs[Number(r.ticket)] = Number(r.seq);
    }
    const positions = shadowPositions({ closed: outcomes, skips, open, decisions, seqs });
    return {
      mode, ...shadowSummary(outcomes, skips), tracking: Number(pending), window_days: AL_PM_SHADOW_RETENTION_DAYS, positions, last_run: lastRun, gate: shadowGate(outcomes),
      // PR 2 (additive): each source's block, judged on its own; paper and ledger pooled per family only under AL_PM_POOL_RULE
      by_source: Object.fromEntries(AL_PM_SOURCES.map((src) => [src, sourceBlock(bySource[src].outcomes, bySource[src].skips)])),
      pooled: pooledGate(Object.fromEntries(AL_PM_ADDED_SOURCES.map((src) => [src, bySource[src].outcomes]))),
    };
  } catch {
    return empty();
  }
}

/** Retention: rows older than 90 days (and context rows of positions untouched for 7 days; the per-bar log 90 days). */
export async function pruneAlPmShadow(env, { now = Date.now() } = {}) {
  const db = env?.DB;
  if (!db?.prepare || alIntegrationMode(env, "pm_shadow") === "off") return { status: "off" };
  try {
    await ensureAlPmShadowSchema(db);
    const a = await db.prepare("DELETE FROM al_pm_shadow WHERE at_ms < ?").bind(now - AL_PM_SHADOW_RETENTION_DAYS * 86_400_000).run();
    const b = await db.prepare("DELETE FROM al_pm_shadow_ctx WHERE at_ms < ?").bind(now - 7 * 86_400_000).run();
    const c = await db.prepare("DELETE FROM al_pm_bar_ctx WHERE bar_ms < ?").bind(now - AL_PM_BAR_CTX_RETENTION_DAYS * 86_400_000).run();
    return { status: "ok", deleted: (a?.meta?.changes ?? 0) + (b?.meta?.changes ?? 0) + (c?.meta?.changes ?? 0) };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}
