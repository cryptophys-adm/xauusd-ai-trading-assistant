// Algo Labs zone ladder (owner 2026-12-11): a record-only arm of the Algo Labs paper measurement. It creates no order and
// never touches Omega, the EA or the executor; it is a counterfactual beside the single near-edge limit the paper trade
// takes, stored in R only (D1 `al_zone_ladder`). Switch: AL_INTEGRATION surface `zone_ladder` ("off", the code default,
// reads, computes and writes nothing; "record" records; "on" has no on-path and records like "record").
//
// The owner's ladder shape: zone to zone, with the size spread across the zone instead of one limit at its near edge.
// For each Algo Labs zone signal that opens a paper trade (algoLabsPaperStep's `opened`), from the same frame and the
// same closed 5m bars the paper run already has (no second frame build), the arm simulates:
//   single  one rung at the plan's entry with the plan's stop (the paper trade's own geometry, the baseline)
//   n3, n5  N equal rungs from the zone's near edge to its far edge
//   beyond  3 rungs at 1.0, 1.5 and 2.0 zone widths beyond the far edge (the owner's best fills were there)
// The R unit is the single trade's risk (|plan entry - plan stop|) throughout, so every variant reads in the same R as the
// paper trade; each rung is costed as one full-size fill (estimated_cost_atr) and the ladder's total is the sum of its
// rungs over N (the single trade's size split equally across the rungs; an unfilled rung adds 0).
// Stops (one stop for every rung of a variant):
//   single       the plan's stop
//   n3, n5       the plan's SL basis, the far edge + 0.15 ATR (sl_pad_atr), or the plan's stop when that is farther
//                (a liquidity-buffered or min-risk stop); never inside the ladder
//   beyond       the deepest rung + 0.15 ATR (the far edge's basis moved to the ladder's own far end)
//   exhaustion   the deepest rung + 0.15 ATR
// Targets: the plan's TP1 and TP2. Z is the next opposing Algo Labs zone (a supply zone above a BUY, a demand zone below a
// SELL, among the frame's order blocks and breakers) at its near edge; without one Z is TP1 and `zone_to_zone` is false.
// Exits, per rung and as the ladder's total:
//   tp1      100% at TP1
//   z_be     80% at Z, then a 20% runner with its stop at the rung's entry (to TP2 when TP2 lies beyond Z)
//   z_trail  80% at Z, then the runner on Algo Labs' trail (computeCausalTrailStop and computeAtrRatchetStop, the paper
//            engine's structure trail and 1.5 x ATR ratchet, from the rung's entry up)
//   basket   every filled rung closes when the ladder's average fill has made TP1's R (the plan's TP1 distance from the
//            average fill); rungs still pending are withdrawn
//   orb      out at the first held opening-range breakout in the trade's direction after the fill (src/opening-range.mjs:
//            a 15m close >= 0.1 x 1H ATR beyond the range's edge; held = the next 15m bar does not close back through the
//            range's mid; the exit is that next bar's close, so nothing is read before it closed)
// Every exit keeps the stop and the 36-bar time stop (max_hold_bars_5m, out at that bar's close).
// Rules: closed bars only and no lookahead. A rung fills only on a bar after the signal bar that trades through it (or
// gaps past it; filled at the rung's price) within the plan's limit TTL (4 bars). A MARKET plan's single rung fills at
// the signal bar's close. Within a bar the order is pessimistic: fills, then the stop, then a target, so a bar that
// touches both the stop and a target is a stop; the fill bar itself checks only the stop (as the paper trade does), and
// a basket target is not taken in a bar where a rung filled. Fill-bar SL: the share of fills whose own bar hit the stop
// (the evidence: 7 of 21 paper trades hit the stop in the fill bar), single against the ladders.
// Exhaustion ladder (`exhaustion`): entries from no zone, when the 15m dealing range's pd_pct is >= 90 (SELL) or <= 10
// (BUY). The session volume profile half of the trigger (price in the low-volume tail beyond VAH for a SELL, below VAL
// for a BUY, from the feed's 1m tick volume since the last high-impact USD release in the session, else the session open;
// the filter's profile, src/al-filter-snapshot.mjs) is stamped on each row, not used to create it: rows still open on
// P/E/D alone, so the P/E/D-only evidence stays comparable, and `vp.state` is "tail" (the owner's full trigger),
// "not_tail" or "unavailable" (with `why`: no 1m series or volume, no session, or not read). The summary splits the
// exhaustion arm by it (`by_vp`). Rows written before the reading carry the string "unavailable". Rungs: the signal close
// and 0.5 and 1.0 ATR beyond it; R unit: the first rung's risk; TP1 +1.0R (plus the cost allowance, as the plan's) and
// TP2 +2.0R from the first rung.
//
// Storage: one row per signal; while pending, its context in ATR offsets from the signal bar's close (no price; the close
// is re-read from the same closed 5m series at resolution); at resolution (the paper trade closed or expired and the
// ladder decided, or its horizon over) the context is cleared and the R-only result is written with the paper trade's own
// R beside it. Nothing reads the table to decide, gate or size: only its resolver, the summary for GET /api/algo-labs
// (paper.zone_ladder) and the retention line (90 days).

import { ALGO_LABS_RULES, selectPrimary5mSignal } from "./algo-labs-engine.mjs";
import { computeCausalTrailStop, computeAtrRatchetStop } from "./algo-labs-paper.mjs";
import { alIntegrationMode } from "./al-integration.mjs";
import { openingRanges, ORB_READING_BANDS } from "./opening-range.mjs";

export const AL_ZONE_LADDER_VERSION = "al_zone_ladder_v1";
export const AL_ZONE_LADDER_RETENTION_DAYS = 90;
export const AL_ZONE_LADDER_VARIANTS = Object.freeze(["single", "n3", "n5", "beyond"]);
export const AL_ZONE_LADDER_EXH_VARIANTS = Object.freeze(["single", "n3"]);
export const AL_ZONE_LADDER_EXITS = Object.freeze(["tp1", "z_be", "z_trail", "basket", "orb"]);
export const AL_ZONE_LADDER_RULES = Object.freeze({
  beyond_widths: Object.freeze([1.0, 1.5, 2.0]),
  sl_pad_atr: ALGO_LABS_RULES.sl_pad_atr, // 0.15
  z_share: 0.8,
  exh_pd_high: 90,
  exh_pd_low: 10,
  exh_step_atr: 0.5,
  exh_rungs: 3,
  ttl_bars_5m: ALGO_LABS_RULES.limit_ttl_bars_5m, // 4
  max_hold_bars_5m: ALGO_LABS_RULES.max_hold_bars_5m, // 36
  cost_atr: ALGO_LABS_RULES.estimated_cost_atr,
  force_after_ms: 24 * 3_600_000,
});

export const AL_ZONE_LADDER_SCHEMA_SQL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS al_zone_ladder (
    signal_key TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    trade_key TEXT,
    side TEXT NOT NULL,
    signal_ms INTEGER NOT NULL,
    status TEXT NOT NULL,
    ctx_json TEXT,
    result_json TEXT,
    paper_r REAL,
    at_ms INTEGER NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_al_zone_ladder_status ON al_zone_ladder(status, signal_ms)",
  "CREATE INDEX IF NOT EXISTS idx_al_zone_ladder_at ON al_zone_ladder(at_ms)",
]);

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 + 0 : null); // + 0: no -0
const r6 = (v) => (finite(v) ? Math.round(v * 1e6) / 1e6 : null);
const M5 = 300_000;

// The paper module's schema pattern (ensureAlgoPaperSchema): CREATE TABLE IF NOT EXISTS once per database binding.
let schemaReady = new WeakSet();
export function resetAlZoneLadderSchemaForTests() {
  schemaReady = new WeakSet();
}
export async function ensureAlZoneLadderSchema(db) {
  if (!db?.prepare || schemaReady.has(db)) return;
  for (const sql of AL_ZONE_LADDER_SCHEMA_SQL) await db.prepare(sql).run();
  schemaReady.add(db);
}

/** The surface's mode: "off" | "record" ("on" has no on-path and records like "record"). */
export function zoneLadderMode(env) {
  return alIntegrationMode(env, "zone_ladder") === "off" ? "off" : "record";
}

// ------------------------------------------------------------------------------------------------ geometry (pure)

/** Pure: N equal rungs from `near` to `far` (both included; one rung is the near edge). */
export function ladderRungs(near, far, n) {
  if (!finite(near) || !finite(far) || !Number.isInteger(n) || n < 1) return [];
  if (n === 1) return [near];
  return Array.from({ length: n }, (_, k) => near + ((far - near) * k) / (n - 1));
}

/** Pure: the beyond rungs, 1.0 / 1.5 / 2.0 zone widths past the far edge on the adverse side (dir +1 BUY, -1 SELL). */
export function beyondRungs(far, width, dir, widths = AL_ZONE_LADDER_RULES.beyond_widths) {
  if (!finite(far) || !(width > 0) || (dir !== 1 && dir !== -1)) return [];
  return widths.map((k) => far - dir * k * width);
}

/** Pure: the exhaustion trigger from the 15m dealing range's pd_pct: -1 (SELL) at >= 90, +1 (BUY) at <= 10, else 0. */
export function exhaustionDir(pdPct, rules = AL_ZONE_LADDER_RULES) {
  if (!finite(pdPct)) return 0;
  if (pdPct >= rules.exh_pd_high) return -1;
  if (pdPct <= rules.exh_pd_low) return 1;
  return 0;
}

const isSupply = (z) => z?.side === "supply" || z?.side === "supply_breaker";
const isDemand = (z) => z?.side === "demand" || z?.side === "demand_breaker";

/** Pure: the near edge of the next opposing Algo Labs zone beyond `from` in `dir` (a supply zone above a BUY), or null. */
export function nextOpposingZoneEdge(zones = [], dir, from) {
  if (!finite(from) || (dir !== 1 && dir !== -1)) return null;
  let best = null;
  for (const z of Array.isArray(zones) ? zones : []) {
    const lo = Math.min(Number(z?.low), Number(z?.high));
    const hi = Math.max(Number(z?.low), Number(z?.high));
    if (!finite(lo) || !finite(hi)) continue;
    if (dir === 1 && isSupply(z) && lo > from && (best == null || lo < best)) best = lo;
    if (dir === -1 && isDemand(z) && hi < from && (best == null || hi > best)) best = hi;
  }
  return best;
}

/**
 * Pure: the first held opening-range breakouts in `dir` among closed 15m bars ({ open_time, close_time, high, low,
 * close }). Breakout: a 15m close >= 0.1 x the 1H ATR beyond the formed range's edge (the first such close after the
 * range); held: the next 15m bar does not close back through the range's mid. Returns [{ breakout_ms, close_ms, price }]
 * (the breakout bar's close time, the confirming bar's close time and close), oldest first, one per session range.
 */
export function orbHeldBreakouts(bars15 = [], { dir, atrH1, bands = ORB_READING_BANDS } = {}) {
  const k = finite(atrH1) && atrH1 > 0 ? atrH1 : null;
  if (!k || (dir !== 1 && dir !== -1)) return [];
  const toMs = (v) => (typeof v === "number" ? v : Date.parse(v));
  const bars = (Array.isArray(bars15) ? bars15 : [])
    .filter((b) => b && [b.high, b.low, b.close].every(finite) && finite(toMs(b.open_time)) && finite(toMs(b.close_time)))
    .sort((a, b) => toMs(a.close_time) - toMs(b.close_time));
  const out = [];
  const seen = new Set();
  for (let i = 0; i < bars.length - 1; i += 1) {
    const b = bars[i];
    const bClose = toMs(b.close_time);
    const upTo = bars.slice(0, i + 1);
    for (const r of openingRanges(upTo, { now: bClose })) {
      if (r.status !== "ok" || seen.has(`${r.key}:${r.open_ms}`) || toMs(b.open_time) < r.range_end_ms) continue;
      const edge = dir === 1 ? r.high : r.low;
      if (dir * (b.close - edge) < bands.beyond_atr * k) continue;
      // The first close beyond the band in dir since the range formed (an earlier one would have been seen already).
      seen.add(`${r.key}:${r.open_ms}`);
      const next = bars[i + 1];
      if (toMs(next.open_time) !== bClose) continue; // not contiguous: no confirmation
      if (dir * (next.close - r.mid) < 0) continue; // closed back through the mid: not held
      out.push({ breakout_ms: bClose, close_ms: toMs(next.close_time), price: next.close });
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ simulator (pure)

const trailView = ({ dir, entry, stop, current, fillMs, atr }) => ({
  side: dir === 1 ? "BUY" : "SELL",
  entry_price: entry,
  stop_price: stop,
  current_stop: current,
  partial_taken: 1,
  filled_bar_ms: fillMs,
  atr_5m: atr,
});

/**
 * Pure: one ladder variant on closed 5m bars after the signal bar (oldest first). spec: { dir, rungs: [price], stop,
 * tp1, tp2, z, plan_entry, risk (the R unit), atr, ttl, max_hold, cost_atr, fill_at_signal (a MARKET single rung),
 * signal_close, orb: [{ breakout_ms, close_ms, price }] }. Returns per rung { filled, fill_idx, fill_bar_sl, r: { exit:
 * R } } and the ladder's total (sum over N) and avg (mean over filled rungs) per exit, with `decided` false while a fill
 * or an exit is still open at the last bar (open exits marked at the last close).
 */
export function simulateLadderVariant(spec, bars = []) {
  const { dir, rungs, stop, tp1, tp2, z, risk, atr } = spec;
  const ttl = spec.ttl ?? AL_ZONE_LADDER_RULES.ttl_bars_5m;
  const maxHold = spec.max_hold ?? AL_ZONE_LADDER_RULES.max_hold_bars_5m;
  const costR = ((spec.cost_atr ?? AL_ZONE_LADDER_RULES.cost_atr) * atr) / risk;
  const zShare = AL_ZONE_LADDER_RULES.z_share;
  const B = (Array.isArray(bars) ? bars : []).filter((b) => finite(b?.close_ms) && [b.high, b.low, b.close].every(finite));
  const rOf = (entry, px) => (dir * (px - entry)) / risk;
  const slHit = (b, s) => (dir === 1 ? b.low <= s : b.high >= s);
  const reached = (b, px) => (dir === 1 ? b.high >= px : b.low <= px);
  const target = finite(z) ? z : tp1;
  const runnerTp = finite(tp2) && dir * (tp2 - target) > 0 ? tp2 : null;
  const orb = Array.isArray(spec.orb) ? spec.orb : [];
  let decided = true;

  // Fills: the bar index (-1 = the signal bar for a MARKET single rung), or null (none within the TTL).
  const fills = rungs.map((p, i) => {
    if (spec.fill_at_signal && i === 0) return { idx: -1, fbs: false };
    for (let k = 0; k < Math.min(ttl, B.length); k += 1) {
      const b = B[k];
      if (dir === 1 ? b.low <= p : b.high >= p) return { idx: k, fbs: slHit(b, stop) };
    }
    if (B.length < ttl) decided = false;
    return null;
  });

  // One rung under one per-rung exit: walks the bars after its fill bar; returns R (net of cost).
  const walk = (p, fill, exit) => {
    if (fill.fbs) return rOf(p, stop) - costR;
    const fillMs = fill.idx >= 0 ? B[fill.idx].close_ms : spec.signal_ms ?? -Infinity;
    const orbEv = orb.find((e) => e.breakout_ms > fillMs) ?? null;
    let phase2 = false;
    let runStop = stop;
    let lastClose = null;
    for (let k = fill.idx + 1, held = 1; k < B.length && held <= maxHold; k += 1, held += 1) {
      const b = B[k];
      lastClose = b.close;
      if (exit === "tp1") {
        if (slHit(b, stop)) return rOf(p, stop) - costR;
        if (reached(b, tp1)) return rOf(p, tp1) - costR;
      } else if (exit === "orb") {
        if (slHit(b, stop)) return rOf(p, stop) - costR;
        if (orbEv && b.close_ms >= orbEv.close_ms) return rOf(p, orbEv.price) - costR;
      } else {
        // z_be / z_trail: 80% at Z, then the 20% runner
        if (!phase2) {
          if (slHit(b, stop)) return rOf(p, stop) - costR;
          if (reached(b, target)) {
            phase2 = true;
            runStop = p;
            if (runnerTp != null && reached(b, runnerTp)) return zShare * rOf(p, target) + (1 - zShare) * rOf(p, runnerTp) - costR;
            if (held >= maxHold) return zShare * rOf(p, target) + (1 - zShare) * rOf(p, b.close) - costR;
            continue;
          }
        } else {
          if (slHit(b, runStop)) return zShare * rOf(p, target) + (1 - zShare) * rOf(p, runStop) - costR;
          if (runnerTp != null && reached(b, runnerTp)) return zShare * rOf(p, target) + (1 - zShare) * rOf(p, runnerTp) - costR;
          if (exit === "z_trail") {
            const upTo = B.slice(0, k + 1);
            const view = trailView({ dir, entry: p, stop, current: runStop, fillMs: fill.idx >= 0 ? B[fill.idx].close_ms : B[0]?.close_ms, atr });
            const cands = [computeCausalTrailStop(view, upTo), computeAtrRatchetStop({ trade: view, exitPx: b.close, closed5m: upTo })].filter(finite);
            if (cands.length) runStop = dir === 1 ? Math.max(runStop, ...cands) : Math.min(runStop, ...cands);
          }
        }
      }
      if (held >= maxHold) {
        return phase2 ? zShare * rOf(p, target) + (1 - zShare) * rOf(p, b.close) - costR : rOf(p, b.close) - costR;
      }
    }
    // The bars ran out before an exit: open, marked at the last close.
    decided = false;
    const mark = lastClose ?? (fill.idx >= 0 ? B[fill.idx].close : spec.signal_close);
    if (!finite(mark)) return null;
    return phase2 ? zShare * rOf(p, target) + (1 - zShare) * rOf(p, mark) - costR : rOf(p, mark) - costR;
  };

  const perRung = rungs.map((p, i) => {
    const f = fills[i];
    if (!f) return { filled: false, fill_idx: null, fill_bar_sl: false, r: null };
    const r = {};
    for (const ex of ["tp1", "z_be", "z_trail", "orb"]) r[ex] = walk(p, f, ex);
    return { filled: true, fill_idx: f.idx, fill_bar_sl: f.fbs, r };
  });

  // Basket: the ladder as one position; every filled rung exits together.
  const basket = rungs.map(() => null);
  {
    const tp1Dist = dir * (tp1 - spec.plan_entry);
    const open = new Map(); // rung index -> fill price
    let done = false;
    let firstFillK = null;
    const closeAll = (px) => {
      for (const [i, p] of open) basket[i] = rOf(p, px) - costR;
      open.clear();
      done = true;
    };
    // A MARKET single rung is open from the signal close.
    perRung.forEach((x, i) => {
      if (x.filled && x.fill_idx === -1) {
        open.set(i, rungs[i]);
        firstFillK = -1;
      }
    });
    for (let k = 0; k < B.length && !done; k += 1) {
      const b = B[k];
      let filledNow = false;
      perRung.forEach((x, i) => {
        if (x.filled && x.fill_idx === k) {
          open.set(i, rungs[i]);
          filledNow = true;
          if (firstFillK == null) firstFillK = k;
        }
      });
      if (!open.size) {
        if (k >= ttl - 1 && perRung.every((x) => !x.filled || x.fill_idx <= k)) break;
        continue;
      }
      if (slHit(b, stop)) {
        closeAll(stop);
        break;
      }
      if (!filledNow) {
        const avg = [...open.values()].reduce((a, p) => a + p, 0) / open.size;
        const tgt = avg + dir * tp1Dist;
        if (reached(b, tgt)) {
          closeAll(tgt);
          break;
        }
      }
      if (k - firstFillK >= maxHold) {
        closeAll(b.close);
        break;
      }
    }
    if (!done && open.size) {
      decided = false;
      const mark = B.length ? B.at(-1).close : spec.signal_close;
      if (finite(mark)) closeAll(mark);
    }
  }
  perRung.forEach((x, i) => {
    if (x.filled) x.r.basket = basket[i];
  });

  const n = rungs.length;
  const filled = perRung.filter((x) => x.filled);
  const total = {};
  const avg = {};
  for (const ex of AL_ZONE_LADDER_EXITS) {
    const rs = filled.map((x) => x.r[ex]).filter(finite);
    total[ex] = filled.length ? r2(rs.reduce((a, v) => a + v, 0) / n) : 0;
    avg[ex] = rs.length ? r2(rs.reduce((a, v) => a + v, 0) / rs.length) : null;
  }
  return {
    n,
    rungs: perRung.map((x, i) => ({
      e: r2(rOf(spec.plan_entry, rungs[i])),
      f: x.filled ? 1 : 0,
      fbs: x.fill_bar_sl ? 1 : 0,
      ...(x.filled ? { r: Object.fromEntries(AL_ZONE_LADDER_EXITS.map((ex) => [ex, r2(x.r[ex])])) } : {}),
    })),
    sl_r: r2(rOf(spec.plan_entry, stop)),
    fills: filled.length,
    fill_bar_sl: filled.filter((x) => x.fill_bar_sl).length,
    total,
    avg,
    decided,
  };
}

// ------------------------------------------------------------------------------------------------ context (pure)

/**
 * Pure: the pending context of a zone signal that opened a paper trade, in ATR offsets from the signal bar's close (no
 * price). null when the plan or its zone cannot be read.
 */
export function zoneLadderContext({ evalRes, frame5m, signalClose, atr }) {
  const plan = evalRes?.plan;
  const dir = evalRes?.action === "BUY" ? 1 : evalRes?.action === "SELL" ? -1 : 0;
  if (!dir || !plan || !finite(signalClose) || !(atr > 0)) return null;
  const cand = selectPrimary5mSignal(frame5m, ALGO_LABS_RULES);
  const z = cand?.z;
  if (!z || z.pattern_dir !== dir || !finite(z.low) || !finite(z.high)) return null;
  const near = dir === 1 ? z.high : z.low;
  const far = dir === 1 ? z.low : z.high;
  const off = (px) => (finite(px) ? r6((px - signalClose) / atr) : null);
  return {
    src: "zone",
    dir,
    atr,
    order_type: plan.order_type,
    entry: off(plan.entry),
    stop: off(plan.stop),
    tp1: off(plan.tp1),
    tp2: off(plan.tp2),
    near: off(near),
    far: off(far),
    z: off(nextOpposingZoneEdge(frame5m?.ob_volume_zones ?? [], dir, Number(plan.entry))),
  };
}

/**
 * Pure: the session volume profile half of the exhaustion trigger for a side, price-free. `profile`: the session profile
 * in price ({ poc, vah, val, anchor }) or { why } when it could not be read; `unit`: the 1H ATR it is measured in.
 * "tail": the close beyond VAH for a SELL (dir -1) or below VAL for a BUY (dir +1); else "not_tail". Distances: the close
 * minus POC, VAH and VAL in 1H ATR. Without a reading: { state: "unavailable", why }.
 */
export function exhaustionVpOf(dir, signalClose, profile, unit) {
  if (dir !== 1 && dir !== -1) return { state: "unavailable", why: "no_side" };
  if (!profile) return { state: "unavailable", why: "vp_not_read" };
  if (profile.why) return { state: "unavailable", why: String(profile.why) };
  if (!finite(signalClose) || !(unit > 0) || !finite(profile.poc) || !finite(profile.vah) || !finite(profile.val)) return { state: "unavailable", why: "vp_no_unit" };
  const tail = dir === -1 ? signalClose > profile.vah : signalClose < profile.val;
  return {
    state: tail ? "tail" : "not_tail",
    poc: r2((signalClose - profile.poc) / unit),
    vah: r2((signalClose - profile.vah) / unit),
    val: r2((signalClose - profile.val) / unit),
    anchor: profile.anchor ?? null,
  };
}

/** The stamped VP state of a context or result: "tail" | "not_tail" | "unavailable" (older rows: the string). */
const vpStateOf = (vp) => (vp && typeof vp === "object" && (vp.state === "tail" || vp.state === "not_tail") ? vp.state : "unavailable");

/**
 * Pure: the pending context of an exhaustion signal (no zone), in ATR offsets from the signal close, or null. `vp`: the
 * session profile reading for exhaustionVpOf ({ profile, unit }), stamped on the row; it never decides whether one opens.
 */
export function exhaustionLadderContext({ pdPct, frame5m, signalClose, atr, vp = null, rules = AL_ZONE_LADDER_RULES }) {
  const dir = exhaustionDir(pdPct, rules);
  if (!dir || !finite(signalClose) || !(atr > 0)) return null;
  const deepest = -dir * rules.exh_step_atr * (rules.exh_rungs - 1);
  const stop = deepest - dir * rules.sl_pad_atr;
  const risk = Math.abs(stop); // the first rung (the close) to the stop, in ATR
  const z = nextOpposingZoneEdge(frame5m?.ob_volume_zones ?? [], dir, signalClose);
  return {
    src: "exhaustion",
    dir,
    atr,
    pd_pct: r2(pdPct),
    vp: exhaustionVpOf(dir, signalClose, vp?.profile ?? null, vp?.unit ?? null),
    order_type: "LIMIT",
    entry: 0,
    stop: r6(stop),
    tp1: r6(dir * (ALGO_LABS_RULES.max_tp1_r * risk + rules.cost_atr)),
    tp2: r6(dir * ALGO_LABS_RULES.max_tp2_r * risk),
    near: 0,
    far: r6(deepest),
    z: finite(z) ? r6((z - signalClose) / atr) : null,
  };
}

/**
 * Pure: the R-only result of a pending signal from its context, the signal bar's close and the closed 5m bars after it,
 * plus the held ORB breakouts in its direction. Every variant and exit; `decided` false while any is still open.
 */
export function zoneLadderResult(ctx, { signalClose, signalMs, bars = [], orb = [] } = {}, rules = AL_ZONE_LADDER_RULES) {
  const { dir, atr } = ctx;
  const px = (o) => (finite(o) ? signalClose + o * atr : null);
  const entry = px(ctx.entry);
  const planStop = px(ctx.stop);
  const near = px(ctx.near);
  const far = px(ctx.far);
  const tp1 = px(ctx.tp1);
  const tp2 = px(ctx.tp2);
  const z0 = px(ctx.z);
  const risk = dir * (entry - planStop);
  if (!(risk > 0) || !finite(tp1)) return null;
  const z = finite(z0) && dir * (z0 - entry) > 0 ? z0 : null;
  const width = Math.abs(far - near);
  const pad = rules.sl_pad_atr * atr;
  const after = (Array.isArray(bars) ? bars : []).filter((b) => finite(b?.close_ms) && b.close_ms > signalMs).sort((a, b) => a.close_ms - b.close_ms);
  const base = { dir, tp1, tp2, z, plan_entry: entry, risk, atr, ttl: rules.ttl_bars_5m, max_hold: rules.max_hold_bars_5m, cost_atr: rules.cost_atr, signal_close: signalClose, signal_ms: signalMs, orb };
  const farther = (a, b) => (dir === 1 ? Math.min(a, b) : Math.max(a, b));
  const specs = {};
  if (ctx.src === "exhaustion") {
    specs.single = { ...base, rungs: [entry], stop: planStop };
    specs.n3 = { ...base, rungs: ladderRungs(near, far, rules.exh_rungs), stop: planStop };
  } else {
    specs.single = { ...base, rungs: [entry], stop: planStop, fill_at_signal: ctx.order_type === "MARKET" };
    if (width > 0) {
      const zoneStop = farther(planStop, far - dir * pad);
      specs.n3 = { ...base, rungs: ladderRungs(near, far, 3), stop: zoneStop };
      specs.n5 = { ...base, rungs: ladderRungs(near, far, 5), stop: zoneStop };
      const deep = beyondRungs(far, width, dir, rules.beyond_widths);
      specs.beyond = { ...base, rungs: deep, stop: deep.at(-1) - dir * pad };
    }
  }
  const variants = {};
  let decided = true;
  for (const [k, s] of Object.entries(specs)) {
    const v = simulateLadderVariant(s, after);
    decided = decided && v.decided;
    const { decided: _d, ...rest } = v;
    variants[k] = rest;
  }
  const rOf = (p) => (finite(p) ? r2((dir * (p - entry)) / risk) : null);
  return {
    v: AL_ZONE_LADDER_VERSION,
    src: ctx.src,
    side: dir === 1 ? "BUY" : "SELL",
    decided,
    zone_to_zone: z != null,
    z_r: rOf(z ?? tp1),
    tp1_r: rOf(tp1),
    tp2_r: rOf(tp2),
    risk_atr: r2(risk / atr),
    width_atr: r2(width / atr),
    orb_breakouts: orb.length,
    ...(ctx.src === "exhaustion" ? { pd_pct: ctx.pd_pct, vp: ctx.vp ?? "unavailable" } : {}),
    variants,
  };
}

// ------------------------------------------------------------------------------------------------ summary (pure)

const Z95 = 1.959964;

/** Pure: Wilson 95% interval of k successes in n, as shares (2 decimals); nulls when n is 0. */
export function wilsonCi(k, n, z = Z95) {
  if (!(n > 0)) return { k: 0, n: 0, rate: null, ci95: null };
  const p = k / n;
  const den = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return { k, n, rate: r2(p), ci95: [r2(Math.max(0, mid - half)), r2(Math.min(1, mid + half))] };
}

/** Pure: n, mean R, win % and a normal-approximation 95% CI of the mean (null under two values). */
export function meanCi(values = [], z = Z95) {
  const xs = (Array.isArray(values) ? values : []).filter(finite);
  const n = xs.length;
  if (!n) return { n: 0, mean_r: null, win_pct: null, ci95: null };
  const mean = xs.reduce((a, v) => a + v, 0) / n;
  const wins = xs.filter((v) => v > 0).length;
  let ci = null;
  if (n >= 2) {
    const sd = Math.sqrt(xs.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1));
    const half = (z * sd) / Math.sqrt(n);
    ci = [r2(mean - half), r2(mean + half)];
  }
  return { n, mean_r: r2(mean), win_pct: Math.round((1000 * wins) / n) / 10, ci95: ci };
}

/** Pure: the summary of resolved rows ({ result_json | result, paper_r }) per source, variant and exit. R only. */
export function summarizeZoneLadder(rows = []) {
  const results = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    let res = row?.result ?? null;
    if (!res && row?.result_json) {
      try {
        res = JSON.parse(row.result_json);
      } catch {
        res = null;
      }
    }
    if (res?.v === AL_ZONE_LADDER_VERSION) results.push({ res, paper_r: row?.paper_r ?? null });
  }
  const bySource = (src, variantNames, keep = () => true) => {
    const rs = results.filter((x) => x.res.src === src && keep(x.res));
    const variants = {};
    for (const vName of variantNames) {
      const vs = rs.map((x) => x.res.variants?.[vName]).filter(Boolean);
      const filled = vs.filter((v) => v.fills > 0);
      const exits = {};
      for (const ex of AL_ZONE_LADDER_EXITS) {
        exits[ex] = { ...meanCi(filled.map((v) => v.total?.[ex])), mean_avg_r: meanCi(filled.map((v) => v.avg?.[ex])).mean_r };
      }
      const fills = vs.reduce((a, v) => a + (v.fills ?? 0), 0);
      const fbs = vs.reduce((a, v) => a + (v.fill_bar_sl ?? 0), 0);
      variants[vName] = { signals: vs.length, fill_rate: wilsonCi(filled.length, vs.length), fill_bar_sl: wilsonCi(fbs, fills), exits };
    }
    return {
      signals: rs.length,
      zone_to_zone: wilsonCi(rs.filter((x) => x.res.zone_to_zone).length, rs.length),
      ...(src === "zone" ? { paper: meanCi(rs.map((x) => (finite(Number(x.paper_r)) && x.paper_r !== null ? Number(x.paper_r) : null))) } : {}),
      variants,
    };
  };
  // The exhaustion arm split by the volume-profile half of the trigger: "tail" is the owner's full trigger (P/E/D and the
  // close in the side's low-volume tail); "not_tail" P/E/D alone; "unavailable" not read (rows before the reading too).
  const exhaustion = bySource("exhaustion", AL_ZONE_LADDER_EXH_VARIANTS);
  exhaustion.by_vp = Object.fromEntries(["tail", "not_tail", "unavailable"].map((st) => [st, bySource("exhaustion", AL_ZONE_LADDER_EXH_VARIANTS, (res) => vpStateOf(res.vp) === st)]));
  return {
    schema: AL_ZONE_LADDER_VERSION,
    applied: false,
    zone: bySource("zone", AL_ZONE_LADDER_VARIANTS),
    exhaustion,
  };
}

// ------------------------------------------------------------------------------------------------ D1 (record only)

const barCloseAt = (bars, ms) => (Array.isArray(bars) ? bars : []).find((b) => b?.close_ms === ms)?.close;

/**
 * The record step, called after the Algo Labs paper step at each 5m bar close with that run's context and the step's
 * result. Off: returns at once (nothing read, computed or written). Never throws; never touches the paper trade's row.
 * ctx: { evalRes, frame5m, frame15m, closed5m, closed15m, atrH1 }. vp: the session volume profile at this close for the
 * exhaustion row's stamp ({ profile, unit }, src/al-filter-snapshot.mjs algoEntryContextFrom), or null when not read.
 */
export async function runZoneLadder(env, { now = Date.now(), ctx = null, step = null, vp = null } = {}) {
  if (zoneLadderMode(env) === "off") return { status: "off" };
  const db = env?.DB;
  if (!db?.prepare) return { status: "no_db" };
  const closed5m = Array.isArray(ctx?.closed5m) ? ctx.closed5m : [];
  const last = closed5m.at(-1);
  try {
    await ensureAlZoneLadderSchema(db);
    let recorded = 0;
    const insert = async (key, src, tradeKey, c) => {
      const res = await db
        .prepare("INSERT OR IGNORE INTO al_zone_ladder (signal_key, source, trade_key, side, signal_ms, status, ctx_json, at_ms) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)")
        .bind(key, src, tradeKey, c.dir === 1 ? "BUY" : "SELL", last.close_ms, JSON.stringify(c), now)
        .run();
      recorded += (res?.meta?.changes ?? 1) > 0 ? 1 : 0;
    };
    const atr = ctx?.frame5m?.available ? ctx.frame5m.atr : null;
    if (last && finite(last.close_ms) && finite(last.close)) {
      // 1. A zone signal that opened a paper trade on this bar.
      if (step?.opened) {
        const c = zoneLadderContext({ evalRes: ctx.evalRes, frame5m: ctx.frame5m, signalClose: last.close, atr });
        if (c) await insert(`zone:${step.opened}`, "zone", step.opened, c);
      }
      // 2. The exhaustion trigger (opened on P/E/D; the session VP reading stamped, never gating): one per 15m close, none
      // while one of its side is pending.
      const pd = ctx?.frame15m?.available ? ctx.frame15m.dealing_range?.pd_pct : null;
      const c = exhaustionLadderContext({ pdPct: pd, frame5m: ctx?.frame5m, signalClose: last.close, atr, vp });
      if (c) {
        const side = c.dir === 1 ? "BUY" : "SELL";
        const busy = await db.prepare("SELECT 1 AS x FROM al_zone_ladder WHERE source = 'exhaustion' AND status = 'pending' AND side = ? LIMIT 1").bind(side).first();
        if (!busy) await insert(`exh:${ctx.frame15m.last_close_ms ?? last.close_ms}:${side}`, "exhaustion", null, c);
      }
    }
    // 3. Resolve the pending rows.
    const pending = (await db.prepare("SELECT signal_key, source, trade_key, side, signal_ms, ctx_json FROM al_zone_ladder WHERE status = 'pending' ORDER BY signal_ms LIMIT 20").all())?.results ?? [];
    let resolved = 0;
    for (const row of pending) {
      let c = null;
      try {
        c = JSON.parse(row.ctx_json);
      } catch {
        c = null;
      }
      const signalClose = barCloseAt(closed5m, Number(row.signal_ms));
      const stale = now - Number(row.signal_ms) > AL_ZONE_LADDER_RULES.force_after_ms;
      if (!c || !finite(signalClose)) {
        if (!c || stale || (closed5m.length && closed5m[0].close_ms > Number(row.signal_ms))) {
          await db.prepare("UPDATE al_zone_ladder SET status = 'orphan', ctx_json = NULL, at_ms = ? WHERE signal_key = ? AND status = 'pending'").bind(now, row.signal_key).run();
        }
        continue;
      }
      let paperR = null;
      if (row.source === "zone" && row.trade_key) {
        const p = await db.prepare("SELECT status, realised_r FROM algo_labs_paper_trades WHERE trade_key = ?").bind(row.trade_key).first();
        const paperDone = !p || p.status === "CLOSED" || p.status === "EXPIRED";
        if (!paperDone && !stale) continue;
        paperR = p && finite(Number(p.realised_r)) && p.realised_r !== null ? Number(p.realised_r) : null;
      }
      const orb = orbHeldBreakouts(ctx?.closed15m ?? [], { dir: c.dir, atrH1: ctx?.atrH1 }).filter((e) => e.breakout_ms > Number(row.signal_ms));
      const result = zoneLadderResult(c, { signalClose, signalMs: Number(row.signal_ms), bars: closed5m, orb });
      if (!result) {
        await db.prepare("UPDATE al_zone_ladder SET status = 'orphan', ctx_json = NULL, at_ms = ? WHERE signal_key = ? AND status = 'pending'").bind(now, row.signal_key).run();
        continue;
      }
      const horizonOver = finite(last?.close_ms) && last.close_ms - Number(row.signal_ms) >= (AL_ZONE_LADDER_RULES.ttl_bars_5m + AL_ZONE_LADDER_RULES.max_hold_bars_5m + 1) * M5;
      if (!result.decided && !horizonOver && !stale) continue;
      await db
        .prepare("UPDATE al_zone_ladder SET status = 'done', ctx_json = NULL, result_json = ?, paper_r = ?, at_ms = ? WHERE signal_key = ? AND status = 'pending'")
        .bind(JSON.stringify(result), paperR, now, row.signal_key)
        .run();
      resolved += 1;
    }
    return { status: recorded || resolved ? "written" : "idle", recorded, resolved, pending: pending.length - resolved };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}

/** The summary for GET /api/algo-labs (paper.zone_ladder): R, shares and counts only. Off: nothing read. Never throws. */
export async function readZoneLadderSummary(env, { now = Date.now() } = {}) {
  const mode = zoneLadderMode(env);
  const empty = () => ({ mode, window_days: AL_ZONE_LADDER_RETENTION_DAYS, pending: 0, ...summarizeZoneLadder([]) });
  if (mode === "off") return empty();
  const db = env?.DB;
  if (!db?.prepare) return empty();
  try {
    const since = now - AL_ZONE_LADDER_RETENTION_DAYS * 86_400_000;
    const rows = (await db.prepare("SELECT result_json, paper_r FROM al_zone_ladder WHERE status = 'done' AND signal_ms >= ? ORDER BY signal_ms DESC LIMIT 2000").bind(since).all())?.results ?? [];
    const pending = (await db.prepare("SELECT COUNT(*) AS n FROM al_zone_ladder WHERE status = 'pending'").first())?.n ?? 0;
    return { mode, window_days: AL_ZONE_LADDER_RETENTION_DAYS, pending: Number(pending), ...summarizeZoneLadder(rows) };
  } catch {
    return empty();
  }
}

/** Retention: rows older than 90 days. Off: nothing. */
export async function pruneAlZoneLadder(env, { now = Date.now() } = {}) {
  const db = env?.DB;
  if (!db?.prepare || zoneLadderMode(env) === "off") return { status: "off" };
  try {
    await ensureAlZoneLadderSchema(db);
    const res = await db.prepare("DELETE FROM al_zone_ladder WHERE at_ms < ?").bind(now - AL_ZONE_LADDER_RETENTION_DAYS * 86_400_000).run();
    return { status: "ok", deleted: res?.meta?.changes ?? 0 };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}
