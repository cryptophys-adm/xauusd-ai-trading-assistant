// RFC #943, AL_INTEGRATION `levels`: the bar-close snapshot of Algo Labs' levels, built from the frames the Algo Labs 5m
// run already built (src/al-levels.mjs reads it at the decision). Only the Algo Labs view imports this module, so the
// decision path never reaches the Algo Labs engine, the structure frame or its detectors (test HPM-4). Pure; it builds no
// frame. The snapshot holds prices on the feed's scale (internal KV state, never a record or a doc).
import { AL_LEVELS_SNAPSHOT_SCHEMA, AL_LEVELS_ZONES_PER_SIDE, AL_LEVELS_TARGETS_PER_SIDE } from "./al-levels.mjs";

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const pos = (x) => finite(x) && x > 0;
const SIDE = Object.freeze({ demand: "demand", demand_breaker: "demand", bullish_fvg: "demand", supply: "supply", supply_breaker: "supply", bearish_fvg: "supply" });
const KINDS = new Set(["order_block", "breaker", "fvg"]);

/**
 * Pure: the zones of a 5m frame that join: its order blocks and breakers, and any primary zone marked sd_confirmed
 * (an open FVG only when confirmed), the nearest AL_LEVELS_ZONES_PER_SIDE a side (by distance from the frame's price).
 */
export function alZonesOf(frame, { tf = "5m" } = {}) {
  if (!frame || frame.available !== true || !Array.isArray(frame.primary_zones)) return [];
  const price = frame.price;
  const dist = (z) => (!finite(price) ? 0 : price < z.low ? z.low - price : price > z.high ? price - z.high : 0);
  const list = frame.primary_zones
    .filter((z) => z && KINDS.has(z.kind) && SIDE[z.side] && pos(z.low) && pos(z.high) && z.high >= z.low && (z.kind !== "fvg" || z.sd_confirmed === true))
    .map((z) => ({ kind: z.kind, side: SIDE[z.side], tf, tier: z.tier === "swing" ? "swing" : "internal", low: z.low, high: z.high, ...(z.sd_confirmed === true ? { sd: true } : {}) }));
  const pick = (side) => list.filter((z) => z.side === side).sort((a, b) => dist(a) - dist(b) || a.low - b.low).slice(0, AL_LEVELS_ZONES_PER_SIDE);
  return [...pick("demand"), ...pick("supply")].sort((a, b) => a.low - b.low || a.high - b.high);
}

/** Pure: a frame's structure levels: its dealing range's swing high and low and its last BOS / CHoCH level. */
export function alStructureOf(frame, tf) {
  if (!frame || frame.available !== true) return [];
  const out = [];
  const rng = frame.dealing_range;
  if (rng && pos(rng.high) && pos(rng.low) && rng.high > rng.low) out.push({ kind: "swing_high", tf, price: rng.high }, { kind: "swing_low", tf, price: rng.low });
  const ev = frame.trend?.last_event;
  const k = typeof ev?.kind === "string" ? ev.kind : "";
  if (pos(ev?.price) && (k === "BOS" || k.startsWith("CHoCH"))) out.push({ kind: k === "BOS" ? "bos" : "choch", tf, price: ev.price });
  return out;
}

/**
 * Pure (KEY_LEVEL_SET algo_labs, owner 2026-12-12): a 5m frame's target-confluence clusters (frame.target_confluence
 * { above, below }, built by the run's own frame): the nearest AL_LEVELS_TARGETS_PER_SIDE a side by distance from the
 * frame's price, each { side, price, score, count, kind } (price on the feed's scale, like the zones; kind the cluster's
 * primary kind). [] without a frame or clusters.
 */
export function alTargetsOf(frame, { perSide = AL_LEVELS_TARGETS_PER_SIDE } = {}) {
  if (!frame || frame.available !== true || !frame.target_confluence) return [];
  const price = frame.price;
  const side = (list, s) => (Array.isArray(list) ? list : [])
    .filter((t) => t && pos(t.price))
    .map((t) => ({ side: s, price: t.price, score: finite(t.confluence_score) ? t.confluence_score : null, count: Number.isInteger(t.confluence_count) ? t.confluence_count : null, kind: typeof t.primary_kind === "string" ? t.primary_kind : null }))
    .sort((a, b) => (finite(price) ? Math.abs(a.price - price) - Math.abs(b.price - price) : 0) || a.price - b.price)
    .slice(0, perSide);
  return [...side(frame.target_confluence.below, "below"), ...side(frame.target_confluence.above, "above")].sort((a, b) => a.price - b.price);
}

/**
 * Pure: the snapshot of one Algo Labs 5m run. `barCloseMs`: the close of the newest closed 5m bar the run read. The
 * frames, PDH and PDL are the run's own (computeAlgoLabsContext). Null without a bar close.
 */
export function alLevelsSnapshotFrom({ frame5m = null, frame15m = null, frame1h = null, pdh = null, pdl = null, barCloseMs = null, now = Date.now() } = {}) {
  if (!finite(barCloseMs)) return null;
  return {
    schema: AL_LEVELS_SNAPSHOT_SCHEMA,
    bar_close_ms: barCloseMs,
    at_ms: now,
    zones: alZonesOf(frame5m, { tf: "5m" }),
    structure: [...alStructureOf(frame5m, "5m"), ...alStructureOf(frame15m, "15m"), ...alStructureOf(frame1h, "1H")],
    prev_day: { pdh: pos(pdh) ? pdh : null, pdl: pos(pdl) ? pdl : null },
    // v2 (KEY_LEVEL_SET algo_labs): the 5m target-confluence clusters, for its TP1 (src/kls-algo-labs.mjs).
    targets: alTargetsOf(frame5m),
  };
}
