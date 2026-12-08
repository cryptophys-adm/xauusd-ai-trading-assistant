// RSI-1 P2 (docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md §5, §8 P2): the L2 meta-evaluator in record, and the holdout
// score. It reads the improvement ledger's closed rows per L1 loop and computes, for each loop, its realised value, hit
// rate, regret and stability (oscillation, and overlap with other loops of the same subsystem inside one attribution
// window), then the L2 actions §5 lists: step size (shrink / grow), cadence and evidence window (lengthen), freeze /
// unfreeze, and the order of loops that share a subsystem. In record these actions are computed and stored only (KV
// rsi:meta:v1); no loop reads them, and nothing changes a loop, a decision or its timing. RSI_META_MODE "on" is P3.
//
// The holdout (§5): the latest week of closed Signal Ledger trades, which no L1 or L2 tuner reads; only this scorer and
// the weekly report do. Scored per trading mode: count, mean R at TP1, the worst run in cumulative R, and whether the
// count is under the trade floor (§6 anti-Goodhart).
//
// Realised value here is the closer's observational before/after delta (src/rsi-report.mjs), not the replayed
// counterfactual §5 asks for: the replay per loop needs each loop's own replay engine, which is noted as a gap in
// docs/RSI_LOOP_INVENTORY.md. The meta-bounds below are immutable core (§2.3): only an owner-approved PR changes them.
import { ensureImprovementLedgerSchema } from "./improvement-ledger.mjs";

export const RSI_META_VERSION = "cryptophys.rsi-meta.v1";
/** The KV key (SIGNAL_CACHE) the meta step writes and GET /api/rsi/report reads. */
export const RSI_META_KEY = "rsi:meta:v1";
export const RSI_META_TTL_S = 35 * 86_400;
/** The owner's switch (FS1). P2: "off" (code default) | "record" (wrangler). */
export const RSI_META_MODES = Object.freeze(["off", "record"]);

/**
 * Meta-bounds (immutable core). `k`: the last k closed rows a loop is judged on; `min_closed`: fewer and no action is
 * proposed; step factor bounds the L2 step multiplier relative to the loop's own step (never past its hard bounds);
 * `oscillation_rows_7d`: more applies than this in 7 days reads as oscillation; `thin_n`: a closed row whose window
 * held fewer trades than this is thin evidence; `unfreeze_last`: the last n closed rows that must all help to propose
 * an unfreeze. `holdout_days`, `trade_floor`: §5's holdout and §6's minimum trade count.
 */
export const RSI_META_BOUNDS = Object.freeze({
  k: 8, min_closed: 3, step_min: 0.25, step_max: 1.5, shrink: 0.5, grow: 1.25,
  grow_hit: 0.67, shrink_hit: 0.5, oscillation_rows_7d: 3, thin_n: 20, lengthen: 1.5, cadence_max: 4,
  unfreeze_last: 3, freeze_min: 4, holdout_days: 7, trade_floor: 20, window_days: 7
});

const DAY = 86_400_000;
const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 10_000) / 10_000 : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const t = (s) => { const v = Date.parse(s); return Number.isFinite(v) ? v : null; };

/** Pure: the evidence of one closed row: its delta, and the window's trade count, or null when it has no realised effect. */
function evidenceOf(row) {
  if (Number(row.rolled_back) === 1) return { rolled_back: true, delta: null, n: null };
  const x = parse(row.realised_json);
  if (!x) return null;
  return { rolled_back: false, delta: Number.isFinite(x.delta) ? x.delta : null, n: Number.isFinite(x.window?.n) ? x.window.n : null };
}

/**
 * Pure: one loop's metrics and its proposed L2 actions from its rows (newest first or any order). `prev` is the loop's
 * previous meta entry (for the frozen flag and the step factor), `now` the clock. Actions are proposals only.
 */
export function metaLoopOf(rows, { prev = null, now = Date.now(), bounds = RSI_META_BOUNDS } = {}) {
  const sorted = [...rows].sort((a, b) => (t(b.applied_at) ?? 0) - (t(a.applied_at) ?? 0));
  const closed = sorted.filter((r) => r.closed_at).slice(0, bounds.k);
  const ev = closed.map(evidenceOf).filter(Boolean);
  const deltas = ev.filter((e) => e.delta !== null).map((e) => e.delta);
  const helped = deltas.filter((d) => d > 0), hurt = deltas.filter((d) => d < 0);
  const rolledBack = ev.filter((e) => e.rolled_back).length;
  const applies7d = sorted.filter((r) => (t(r.applied_at) ?? 0) >= now - 7 * DAY).length;
  // Back-and-forth: a rollback counts as one; so does an apply whose after-hash returns to an earlier before-hash.
  const seenBefore = new Set(sorted.map((r) => r.before_hash).filter(Boolean));
  const returns = sorted.filter((r) => r.after_hash && seenBefore.has(r.after_hash)).length;
  const thin = ev.filter((e) => e.n !== null && e.n < bounds.thin_n).length;
  const metrics = {
    rows: sorted.length, closed: closed.length, with_effect: deltas.length, rolled_back: rolledBack,
    realised_value: r4(mean(deltas)), hit_rate: deltas.length ? r4(helped.length / deltas.length) : null,
    regret: hurt.length ? r4(hurt.reduce((a, b) => a + b, 0)) : 0,
    applies_7d: applies7d, returns, thin
  };
  const oscillating = applies7d > bounds.oscillation_rows_7d || returns + rolledBack >= 2;
  const frozenBefore = prev?.frozen === true;
  const stepBefore = Number.isFinite(prev?.step_factor) ? prev.step_factor : 1;
  const actions = [];
  let frozen = frozenBefore, step = stepBefore, cadence = Number.isFinite(prev?.cadence_factor) ? prev.cadence_factor : 1;
  if (closed.length >= bounds.min_closed) {
    // Freeze: negative realised value over at least freeze_min changes. Unfreeze: the last unfreeze_last all helped.
    const lastN = deltas.slice(0, bounds.unfreeze_last);
    if (!frozenBefore && deltas.length >= bounds.freeze_min && metrics.realised_value < 0) { frozen = true; actions.push({ action: "freeze", reason: `realised value ${metrics.realised_value} R over ${deltas.length} changes` }); }
    else if (frozenBefore && lastN.length === bounds.unfreeze_last && lastN.every((d) => d > 0)) { frozen = false; actions.push({ action: "unfreeze", reason: `the last ${bounds.unfreeze_last} changes helped` }); }
    // Step size: shrink when changes hurt or oscillate, grow slowly when they help consistently. Bounded.
    if (oscillating || (metrics.hit_rate !== null && metrics.hit_rate < bounds.shrink_hit)) {
      const next = Math.max(bounds.step_min, r4(step * bounds.shrink));
      if (next !== step) { actions.push({ action: "shrink_step", from: step, to: next, reason: oscillating ? "oscillation" : `hit rate ${metrics.hit_rate}` }); step = next; }
    } else if (metrics.hit_rate !== null && metrics.hit_rate >= bounds.grow_hit && metrics.realised_value > 0 && deltas.length >= bounds.min_closed) {
      const next = Math.min(bounds.step_max, r4(step * bounds.grow));
      if (next !== step) { actions.push({ action: "grow_step", from: step, to: next, reason: `hit rate ${metrics.hit_rate}, value ${metrics.realised_value} R` }); step = next; }
    }
    // Cadence and window: lengthen when most closed rows had thin evidence.
    if (thin * 2 > ev.length) {
      const next = Math.min(bounds.cadence_max, r4(cadence * bounds.lengthen));
      if (next !== cadence) { actions.push({ action: "lengthen_window", from: cadence, to: next, reason: `${thin} of ${ev.length} windows under ${bounds.thin_n} trades` }); cadence = next; }
    }
  }
  return { ...metrics, oscillating, frozen, step_factor: step, cadence_factor: cadence, actions };
}

/**
 * Pure: the order of loops that share a subsystem when their open attribution windows overlap (§5 "Order", §6
 * attribution hygiene): the overlapping loops ranked by realised value (unknown last), spaced one window apart.
 */
export function overlapOrderOf(openRows, loops, { bounds = RSI_META_BOUNDS } = {}) {
  const bySub = {};
  for (const r of openRows) (bySub[r.subsystem] ??= new Set()).add(r.loop);
  const out = {};
  for (const [sub, set] of Object.entries(bySub)) {
    if (set.size < 2) continue;
    const order = [...set].sort((a, b) => (loops[b]?.realised_value ?? -Infinity) - (loops[a]?.realised_value ?? -Infinity) || a.localeCompare(b));
    out[sub] = { overlapping: order.length, order, spacing_days: bounds.window_days };
  }
  return out;
}

/** Pure: the holdout score per trading mode from closed trades { mode, r, closed_at } of the holdout week. */
export function holdoutOf(trades, { bounds = RSI_META_BOUNDS } = {}) {
  const by = {};
  for (const x of trades) if (Number.isFinite(x.r)) (by[x.mode || "unknown"] ??= []).push(x);
  const score = (xs) => {
    const sorted = [...xs].sort((a, b) => (t(a.closed_at) ?? 0) - (t(b.closed_at) ?? 0));
    let cum = 0, peak = 0, worst = 0;
    for (const x of sorted) { cum += x.r; peak = Math.max(peak, cum); worst = Math.min(worst, cum - peak); }
    return { n: xs.length, mean_r: r4(mean(xs.map((x) => x.r))), total_r: r4(cum), max_drawdown_r: r4(worst), below_trade_floor: xs.length < bounds.trade_floor };
  };
  const all = Object.values(by).flat();
  return {
    days: bounds.holdout_days, trade_floor: bounds.trade_floor,
    all: score(all),
    by_mode: Object.fromEntries(Object.entries(by).sort(([a], [b]) => a.localeCompare(b)).map(([m, xs]) => [m, score(xs)]))
  };
}

/** Pure: the whole meta record from the ledger rows (closed and open) and the holdout trades. */
export function rsiMetaOf({ rows = [], trades = [], prev = null, now = Date.now(), bounds = RSI_META_BOUNDS }) {
  const byLoop = {};
  for (const r of rows) (byLoop[r.loop] ??= []).push(r);
  const loops = Object.fromEntries(Object.keys(byLoop).sort().map((name) => {
    const rs = byLoop[name];
    return [name, { level: rs[0].level, subsystem: rs[0].subsystem, ...metaLoopOf(rs, { prev: prev?.loops?.[name] ?? null, now, bounds }) }];
  }));
  const open = rows.filter((r) => !r.closed_at && (t(r.window_end) ?? 0) > now);
  return {
    version: RSI_META_VERSION, computed_at: new Date(now).toISOString(), mode: "record",
    basis: "observational before/after deltas (the replayed counterfactual per loop is a documented gap)",
    bounds,
    loops,
    frozen_loops: Object.entries(loops).filter(([, l]) => l.frozen).map(([n]) => n),
    order: overlapOrderOf(open, loops, { bounds }),
    holdout: holdoutOf(trades, { bounds })
  };
}

/** Pure: the one reader of RSI_META_MODE: "record" or "off". */
export function rsiMetaMode(env) {
  return String(env?.RSI_META_MODE ?? "off").trim().toLowerCase() === "record" ? "record" : "off";
}

/** Runs at most once per this many hours (from the 5-minute ledger step). */
export const RSI_META_EVERY_H = 6;

/**
 * The meta step (RSI_META_MODE "record" only): at most every RSI_META_EVERY_H hours, reads the ledger rows of the last
 * 120 days and the holdout week's closed trades, computes the meta record and stores it in KV. Never throws, never
 * writes D1, never changes a loop.
 */
export async function runRsiMetaStep(env, { now = Date.now(), force = false } = {}) {
  if (rsiMetaMode(env) !== "record") return { status: "off" };
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  if (!db?.prepare || !kv?.get || !kv?.put) return { status: "disabled" };
  try {
    const prev = parse(await kv.get(RSI_META_KEY));
    if (!force && prev?.version === RSI_META_VERSION && now - (t(prev.computed_at) ?? 0) < RSI_META_EVERY_H * 3_600_000) return { status: "fresh" };
    await ensureImprovementLedgerSchema(db);
    const since = new Date(now - 120 * DAY).toISOString();
    const rows = (await db.prepare("SELECT loop, level, subsystem, before_hash, after_hash, applied_at, window_end, realised_json, rolled_back, closed_at FROM improvement_ledger WHERE applied_at >= ? ORDER BY applied_at DESC LIMIT 5000").bind(since).all())?.results ?? [];
    const from = new Date(now - RSI_META_BOUNDS.holdout_days * DAY).toISOString();
    let trades = [];
    try {
      trades = ((await db.prepare("SELECT trading_mode AS mode, r_tp1 AS r, closed_at FROM signal_ledger WHERE status = 'closed' AND r_tp1 IS NOT NULL AND closed_at >= ? ORDER BY closed_at LIMIT 5000").bind(from).all())?.results ?? []).map((x) => ({ mode: x.mode, r: Number(x.r), closed_at: x.closed_at }));
    } catch { trades = []; }
    const meta = rsiMetaOf({ rows, trades, prev, now });
    await kv.put(RSI_META_KEY, JSON.stringify(meta), { expirationTtl: RSI_META_TTL_S });
    const actions = Object.values(meta.loops).reduce((a, l) => a + l.actions.length, 0);
    return { status: "written", loops: Object.keys(meta.loops).length, actions, frozen: meta.frozen_loops.length };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 120) };
  }
}

/** The stored meta record, or null. One KV read. */
export async function readRsiMeta(env) {
  try { const v = parse(await env?.SIGNAL_CACHE?.get?.(RSI_META_KEY)); return v?.version === RSI_META_VERSION ? v : null; } catch { return null; }
}
