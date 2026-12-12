// KEY_LEVEL_SET (owner 2026-12-04, relayed by the orchestrator: "Key Level terlalu noise, kita akan ubah hanya key level
// supply/demmand yang sesuai SMC dan ICT saja yang akan ditampilkan di omega dan posting cta. sekaligus menjadi referensi
// dan target posisi decision/signal/omega"; then "Zona terdekat bisa di off" and, on the design note, "Setuju sesuai
// rekomendasi dan lanjut"). The Key Level set limited to SMC/ICT supply and demand.
//
// The qualifying rule (the design note of 2026-12-04, approved): a zone qualifies only if it is a box (low < high) on 15m,
// 1H, 4H or 1D, read by src/smc-structure.mjs (SMC_TOOLKIT, closed bars only), and is one of:
//   (a) an active, unmitigated order block: the last opposite candle before a BOS or CHoCH, so a structure origin;
//   (b) a breaker: an order block whose far side a close broke, its role flipped;
//   (c) an ICT fair value gap: an open gap born inside the displacement leg of the chart's latest structure shift (from
//       the shift's pivot to its break bar + 1);
//   (d) a Prophet / GMI / whale supply-demand box (the Z6 sources, key_levels.sd_levels), only when an (a), (b) or (c) box
//       of the same side overlaps it by at least half of the smaller box.
// OTE is not a level (it refines an entry inside a qualifying zone). Same-side boxes overlapping by at least half merge,
// the higher timeframe kept. Freshness follows the zone typing's rule (src/zone-types.mjs: touches on the 40 closed 15m
// bars, fresh / tested / worn); a worn zone stays, marked worn (R.drop_worn false: dropping it left a plan on 15% of the
// directional replays against 67%). Kept: the nearest
// KEY_LEVEL_SET_RULES.per_side per side within window_atr x ATR(1H), plus any zone price is in.
// Liquidity targets (equal highs/lows pools, the previous day's and week's highs and lows, each only while untaken: a high
// above price that no closed bar since it formed has traded above, a low mirrored) are TARGETS only,
// in their own list (liquidity_targets): never an entry or stop reference. Everything else (Camarilla, pivots, value
// area, round numbers, bands, HVN/LVN, Fibonacci, cones, trendlines, chart patterns, harmonics, session levels) drops.
//
// TP1 under smc_ict (option D2 of the design note): the nearest qualifying opposing zone or liquidity target paying at
// least TP1_MIN_R; nearer zones are skipped (they stay the Position Manager's partials and trailing reference). With
// none, the target as TP1_KEY_ZONE_MODE "off" sets it (the nearest zone beyond the target gap, else a 2R projection) and
// the mode's reward guard decides. TP1_KEY_ZONE_MODE itself is not read under smc_ict.
//
// KEY_LEVEL_SET: "all" (code default: today's set, byte for byte) | "record" (wrangler.jsonc: today's set in force, the
// filtered set and a shadow arm recorded beside it, and the Algo Labs TP1 stamped) | "smc_ict" (the owner flips it: the
// filtered set everywhere) | "smc_ict_confluence" | "algo_labs" (today's set, TP1 at Algo Labs' targets: src/kls-algo-labs.mjs).
// smc_ict changes entries and targets in every mode: src/mode-shadow.mjs ruleVersionOf adds "+key_level_set:smc_ict";
// algo_labs changes TP1 in every mode and adds "+key_level_set:algo_labs".

import { smcBars, analyzeBars, SMC_TOOLKIT } from "./smc-structure.mjs";
import { replayStance } from "./mss-witness.mjs";
import { zoneTouches, freshnessOf, ZONE_RULES } from "./zone-types.mjs";

export const KEY_LEVEL_SET_VERSION = "cryptophys.key-level-set.v1";
// "smc_ict_confluence" (owner 2026-12-04, "key level filter baru ini menjadi zona bagi decision/signal/omega/position"):
// the Key Level Agent's candidates that meet the SMC/ICT set, as the engine's zones (src/key-level-confluence.mjs).
// "algo_labs" (owner 2026-12-12 via the orchestrator drill, "Bangun, langsung bisa on"; src/kls-algo-labs.mjs): today's set
// in force ("all"), only TP1 taken at the nearest Algo Labs target confluence or zone edge in [TP1_MIN_R, 3R]. It is not a
// filtered set: klsInForce stays false for it.
export const KEY_LEVEL_SET_MODES = Object.freeze(["all", "record", "smc_ict", "smc_ict_confluence", "algo_labs"]);
export const KEY_LEVEL_SET_RULE_TOKEN = "key_level_set:smc_ict";
export const KEY_LEVEL_SET_CONFLUENCE_RULE_TOKEN = "key_level_set:smc_ict_confluence";
export const KEY_LEVEL_SET_ALGO_LABS_RULE_TOKEN = "key_level_set:algo_labs";
/** Pure: is a filtered set in force (smc_ict or smc_ict_confluence: TP1 by D2, TP1-KZ not read)? */
export const klsInForce = (mode) => mode === "smc_ict" || mode === "smc_ict_confluence";
export const KEY_LEVEL_SET_RULES = Object.freeze({
  charts: Object.freeze([["15m", "m15"], ["1H", "h1"], ["4H", "h4"], ["1D", "d1"]]),
  bars: 500, window_atr: 4, per_side: 2, overlap: 0.5, worn_touches: 3,
  liquidity_window_atr: 6, profile: "SMC_TOOLKIT", drop_worn: false
});
const TF_RANK = Object.freeze({ "15m": 1, "1H": 2, "4H": 3, "1D": 4 });
/** Strength by timeframe (a confirmed (d) box is one step stronger). */
const TF_STRENGTH = Object.freeze({ "15m": "weak", "1H": "medium", "4H": "strong", "1D": "strong" });
const STEP_UP = Object.freeze({ weak: "medium", medium: "strong", strong: "strong" });
const STRENGTH_SCORE = Object.freeze({ weak: 1, medium: 2, strong: 3 });
const BASIS_WORD = Object.freeze({ ob: "order block", breaker: "breaker", fvg: "FVG", sd_confirmed: "confirmed supply/demand" });

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100;

/** KEY_LEVEL_SET: "all" unless "record", "smc_ict", "smc_ict_confluence" or "algo_labs". */
export function keyLevelSetMode(env) {
  const v = String(env?.KEY_LEVEL_SET ?? "").trim().toLowerCase();
  return KEY_LEVEL_SET_MODES.includes(v) ? v : "all";
}
/** The rule version's token (src/mode-shadow.mjs): only while a filtered set or the Algo Labs TP1 is in force, one token each. */
export const keyLevelSetRuleToken = (env) => {
  const m = keyLevelSetMode(env);
  return m === "smc_ict" ? KEY_LEVEL_SET_RULE_TOKEN : m === "smc_ict_confluence" ? KEY_LEVEL_SET_CONFLUENCE_RULE_TOKEN : m === "algo_labs" ? KEY_LEVEL_SET_ALGO_LABS_RULE_TOKEN : null;
};

const overlapShare = (a, b) => {
  const inter = Math.min(a.high, b.high) - Math.max(a.low, b.low);
  const smaller = Math.min(a.high - a.low, b.high - b.low);
  return smaller > 0 ? inter / smaller : inter >= 0 ? 1 : 0;
};

/** Pure: how many times closed 15m bars entered a box after `fromMs` (an entry is a bar touching it after one that did not). */
export function touchesOf(box, m15, fromMs) {
  let n = 0, inside = false;
  for (const b of Array.isArray(m15) ? m15 : []) {
    const t = Date.parse(b?.open_time ?? "");
    if (!Number.isFinite(t) || !(t > fromMs) || ![b.high, b.low].every(isNum)) continue;
    const touch = b.low <= box.high && b.high >= box.low;
    if (touch && !inside) n += 1;
    inside = touch;
  }
  return n;
}

/** Pure: one chart's SMC/ICT boxes: { boxes: [(a), (b), (c)], pools: [unswept equal highs/lows] }. */
export function chartBoxes(candles, tf, { now = Infinity } = {}) {
  let a;
  try { const sb = smcBars(candles, { now, maxBars: KEY_LEVEL_SET_RULES.bars }); a = { ...analyzeBars(sb, { timeframe: tf, opts: SMC_TOOLKIT }), bars_used: sb }; } catch { return { boxes: [], pools: [] }; }
  const box = (x, basis, side) => ({ tf, basis, side, ...(x.tier === "internal" || x.tier === "swing" ? { tier: x.tier } : {}), low: x.bottom, high: x.top, from_ms: Number.isFinite(Date.parse(x.break_time ?? x.born_time ?? "")) ? Date.parse(x.break_time ?? x.born_time) : -Infinity });
  const out = [];
  for (const o of a.order_blocks || []) if (isNum(o.top) && isNum(o.bottom) && o.top > o.bottom) out.push(box(o, "ob", o.side === "demand" ? "demand" : "supply"));
  for (const o of a.breakers || []) if (isNum(o.top) && isNum(o.bottom) && o.top > o.bottom) out.push(box(o, "breaker", o.side === "demand_breaker" ? "demand" : "supply"));
  const e = (a.structure || []).at(-1);
  if (e) {
    const from = Number.isInteger(e.pivot_idx) ? e.pivot_idx : e.break_idx;
    for (const f of a.fvgs || []) if (f.born_idx >= from && f.born_idx <= e.break_idx + 1 && isNum(f.top) && isNum(f.bottom) && f.top > f.bottom) out.push(box(f, "fvg", f.direction === 1 ? "demand" : "supply"));
  }
  // Pools: intact only (not wick-swept, not closed through) and, on the chart's own closed bars since the last member
  // pivot, never traded beyond (a wick past the pool short of the sweep ratio takes it too). from_ms: the last member
  // pivot bar's close, for the finer charts' check in smcIctSet (liquidityTaken).
  const bars = a.bars_used ?? null;
  const pools = (a.eq_pools || []).filter((p) => p.status === "intact" && isNum(p.price_low) && isNum(p.price_high))
    .filter((p) => !(Array.isArray(bars) && Number.isInteger(p.last_idx) && bars.slice(p.last_idx + 1).some((x) => (/H/i.test(p.kind) ? x.h > p.price_high : x.l < p.price_low))))
    .map((p) => ({ low: p.price_low, high: p.price_high, kind: String(p.kind ?? "EQ"), tf, from_ms: Number.isFinite(Date.parse(p.last_time ?? "")) ? Date.parse(p.last_time) : isNum(p.last_time) ? p.last_time : -Infinity }));
  return { boxes: out, pools };
}

/** A high-side liquidity kind (equal highs, the previous day's or week's high): the buy-side, resting above. */
const HIGH_SIDE = new Set(["EQH", "PDH", "PWH"]);
/** A low-side liquidity kind (equal lows, the previous day's or week's low): the sell-side, resting below. */
const LOW_SIDE = new Set(["EQL", "PDL", "PWL"]);
/**
 * Pure: is a liquidity level taken: has a closed bar of `charts` (m15, h1 candles) opened at or after `fromMs` traded
 * beyond it (above a high-side level, below a low-side one)? Closed at `now` only.
 */
export function liquidityTaken(level, highSide, fromMs, charts = [], now = Infinity) {
  for (const list of charts) for (const b of Array.isArray(list) ? list : []) {
    const ot = Date.parse(b?.open_time ?? ""), ct = Date.parse(b?.close_time ?? "");
    if (!Number.isFinite(ot) || !(ot >= fromMs) || !(ct <= now) || ![b.high, b.low].every(isNum)) continue;
    if (highSide ? b.high > level : b.low < level) return true;
  }
  return false;
}

function lastClosed(bars, now) {
  const list = (Array.isArray(bars) ? bars : []).filter((b) => Date.parse(b?.close_time ?? "") <= now && [b.high, b.low].every(isNum));
  return list.at(-1) ?? null;
}

/**
 * Pure: the filtered set. `bars`: { m15, h1, h4, d1, w1 } closed candles; `sdLevels`: the reading's Z6 boxes (rule d).
 * Returns { zones, liquidity_targets, sd_levels, counts } with zones in the Key Level Agent's zone shape (low, high, price,
 * candidate, role, strength, label, families, sources, members, ds) plus basis, tf and side. Price-bearing (as the
 * agent's own reading); records and public outputs project it.
 */
export function smcIctSet({ bars = {}, price = null, atrH1 = null, sdLevels = [], now = Infinity } = {}) {
  const empty = { zones: [], liquidity_targets: [], sd_levels: [], counts: { raw: 0, merged: 0, worn: 0, kept: 0, sd_confirmed: 0, liquidity: 0 } };
  if (!isNum(price) || !isNum(atrH1) || atrH1 <= 0) return empty;
  const R = KEY_LEVEL_SET_RULES;
  const boxes = [], pools = [];
  for (const [tf, key] of R.charts) {
    const c = chartBoxes(bars[key] || [], tf, { now });
    boxes.push(...c.boxes); pools.push(...c.pools);
  }
  const raw = boxes.length;
  // Rule (d): a Z6 box confirmed by an (a)-(c) box of its side.
  const sdConfirmed = [];
  for (const s of Array.isArray(sdLevels) ? sdLevels : []) {
    const side = s?.zone_type === "demand" ? "demand" : s?.zone_type === "supply" ? "supply" : null;
    if (!side || !isNum(s.low) || !isNum(s.high) || !(s.high > s.low)) continue;
    const by = boxes.find((b) => b.side === side && overlapShare(b, s) >= R.overlap);
    if (by) { by.confirmed = [...(by.confirmed || []), ...(Array.isArray(s.ds_sources) ? s.ds_sources : [])]; sdConfirmed.push(s); }
  }
  // Freshness by the zone typing's own rule (src/zone-types.mjs zoneTouches / freshnessOf: the 40 closed 15m bars before
  // the decision bar, within 0.15 x ATR(1H), 3 bars apart, up to 3); a worn zone drops only when R.drop_worn says so.
  const m15 = (bars.m15 || []).filter((b) => isNum(b?.high) && isNum(b?.low) && Date.parse(b?.close_time ?? "") <= now);
  const band = ZONE_RULES.touch_band_atr * atrH1;
  let worn = 0;
  const live = [];
  for (const b of boxes) {
    const touches = zoneTouches(b.low, b.high, m15.slice(-(ZONE_RULES.touch_bars + 1)), band) ?? 0;
    const freshness = freshnessOf(touches) ?? "fresh";
    if (freshness === "worn") { worn += 1; if (R.drop_worn) continue; }
    live.push({ ...b, touches, freshness });
  }
  // Merge: same side, overlapping by at least half, the higher timeframe kept (a confirmation carries over).
  live.sort((x, y) => TF_RANK[y.tf] - TF_RANK[x.tf] || (x.basis === "ob" ? -1 : 1));
  const merged = [];
  for (const b of live) {
    const into = merged.find((m) => m.side === b.side && overlapShare(m, b) >= R.overlap);
    if (into) { if (b.confirmed) into.confirmed = [...(into.confirmed || []), ...b.confirmed]; continue; }
    merged.push({ ...b });
  }
  const dist = (z) => (price < z.low ? z.low - price : price > z.high ? price - z.high : 0);
  const inWindow = merged.filter((z) => dist(z) <= R.window_atr * atrH1);
  const at = inWindow.filter((z) => dist(z) === 0);
  const pick = (side, beyond) => inWindow.filter((z) => dist(z) > 0 && z.side === side && beyond(z)).sort((a, b) => dist(a) - dist(b)).slice(0, R.per_side);
  // A box above price is resistance whatever its type, one below support (a flipped breaker serves the side it sits on).
  const kept = [...pick("supply", (z) => z.low > price), ...pick("demand", (z) => z.low > price), ...pick("demand", (z) => z.high < price), ...pick("supply", (z) => z.high < price), ...at];
  const above = kept.filter((z) => z.low > price).sort((a, b) => dist(a) - dist(b)).slice(0, R.per_side);
  const below = kept.filter((z) => z.high < price).sort((a, b) => dist(a) - dist(b)).slice(0, R.per_side);
  kept.length = 0; kept.push(...above, ...below, ...at);
  const zones = kept.map((z) => {
    const strength = z.confirmed?.length ? STEP_UP[TF_STRENGTH[z.tf]] : TF_STRENGTH[z.tf];
    const basis = z.confirmed?.length ? "sd_confirmed" : z.basis;
    const role = dist(z) === 0 ? "at price" : z.high < price ? "support" : "resistance";
    const label = `${z.tf} ${z.side} ${BASIS_WORD[z.basis]}${z.confirmed?.length ? " (confirmed)" : ""}`;
    return {
      low: r2(z.low), high: r2(z.high), price: r2((z.low + z.high) / 2), score: STRENGTH_SCORE[strength], sources: 1,
      families: ["smc_ict"], candidate: true, strength, role, label, members: [{ price: r2((z.low + z.high) / 2), label, kind: z.basis, weight: STRENGTH_SCORE[strength], tf: z.tf }],
      ds: { type: z.side, strength, score: STRENGTH_SCORE[strength], freshness: z.freshness, touches: z.touches, sources: [`smc_${z.basis}@${z.tf}`] },
      basis, tf: z.tf, side: z.side
    };
  }).sort((a, b) => a.low - b.low);
  // Liquidity targets: equal highs/lows, the previous day's and week's highs and lows, each only while untaken (the
  // orchestrator 2026-12-04, live under smc_ict: a high below price has been traded through, it is not liquidity). A
  // high-side level (EQH, PDH, PWH) qualifies only above price and when no closed m15 or 1H bar since it formed (the
  // pool's last member pivot; the D1/W1 bar's close) has traded above it; a low-side one mirrored.
  const liq = [];
  for (const p of pools) liq.push({ low: p.low, high: p.high, kind: /H/i.test(p.kind) ? "EQH" : "EQL", tf: p.tf, from_ms: p.from_ms });
  const d = lastClosed(bars.d1, now), w = lastClosed(bars.w1, now);
  const closeMs = (b) => (Number.isFinite(Date.parse(b?.close_time ?? "")) ? Date.parse(b.close_time) : Infinity);
  if (d) liq.push({ low: d.high, high: d.high, kind: "PDH", tf: "1D", from_ms: closeMs(d) }, { low: d.low, high: d.low, kind: "PDL", tf: "1D", from_ms: closeMs(d) });
  if (w) liq.push({ low: w.high, high: w.high, kind: "PWH", tf: "1W", from_ms: closeMs(w) }, { low: w.low, high: w.low, kind: "PWL", tf: "1W", from_ms: closeMs(w) });
  const fine = [bars.m15, bars.h1];
  const untaken = (l) => {
    const high = HIGH_SIDE.has(l.kind);
    if (high ? !(l.low > price) : !(l.high < price)) return false;
    return !liquidityTaken(high ? l.high : l.low, high, l.from_ms, fine, now);
  };
  const liquidity_targets = liq.filter((l) => untaken(l) && dist(l) > 0 && dist(l) <= R.liquidity_window_atr * atrH1)
    .map(({ from_ms, ...l }) => ({ ...l, low: r2(l.low), high: r2(l.high) }))
    .map((l) => ({ ...l, side: l.low > price ? "above" : "below", label: `liquidity ${l.kind} (${l.tf})` }))
    .sort((a, b) => a.low - b.low);
  // WORN_ZONE_OBSTACLE_MODE's trend exemption (src/worn-zone-obstacle.mjs): the kept zones that are a 15m internal-tier
  // order block or breaker (the zone's own box; a merge keeps the higher timeframe, so a 15m zone is 15m only). Never
  // part of a zone or the reading: read only by that switch.
  const internal_15m = kept.filter((z) => z.tf === "15m" && z.tier === "internal" && (z.basis === "ob" || z.basis === "breaker")).map((z) => ({ low: r2(z.low), high: r2(z.high) }));
  return {
    zones, liquidity_targets, internal_15m,
    sd_levels: (Array.isArray(sdLevels) ? sdLevels : []).filter((s) => sdConfirmed.includes(s)),
    counts: { raw, merged: merged.length, worn, kept: zones.length, sd_confirmed: sdConfirmed.length, liquidity: liquidity_targets.length }
  };
}

/** Pure: the reading under smc_ict: the Key Level Agent's reading with zones, candidates and sd_levels replaced. */
export function filteredReading(reading, set) {
  if (!reading || !set) return reading;
  return { ...reading, zones: set.zones, candidates: set.zones.filter((z) => z.candidate), sd_levels: set.sd_levels, liquidity_targets: set.liquidity_targets, key_level_set: "smc_ict" };
}

/**
 * Pure, D2: TP1 at the nearest qualifying opposing zone or liquidity target of the trade's side (buy-side for a long,
 * sell-side for a short) paying at least `minR` (nearer ones skipped); `edge` reads a zone's near edge for the side. Returns the zone or target, or null (the caller falls back).
 */
export function d2Target({ dir, entry, risk, levels = [], targets = [], minR = 1, edge }) {
  if (!(dir === 1 || dir === -1) || !isNum(entry) || !isNum(risk) || !(risk > 0)) return null;
  const zoneEdge = edge ?? ((z) => (dir > 0 ? (isNum(z.low) ? z.low : z.price) : (isNum(z.high) ? z.high : z.price)));
  // Liquidity by side (the orchestrator 2026-12-04): a long targets buy-side liquidity (EQH, PDH, PWH: the stops resting
  // above highs), a short sell-side (EQL, PDL, PWL); a target of the other side never qualifies. Zones are unaffected.
  const sideKinds = dir > 0 ? HIGH_SIDE : LOW_SIDE;
  const pool = [...(levels || []).filter((z) => z.key === true), ...(targets || []).filter((t) => sideKinds.has(t?.kind)).map((t) => ({ ...t, price: (t.low + t.high) / 2 }))];
  return pool.filter((z) => isNum(zoneEdge(z)) && dir * (zoneEdge(z) - entry) >= minR * risk)
    .sort((a, b) => dir * (zoneEdge(a) - zoneEdge(b)))[0] ?? null;
}

/** Pure: the record (price-free counts and words): what the filtered set holds. */
export function keyLevelSetSummary(set) {
  if (!set) return null;
  const by = {};
  for (const z of set.zones) by[`${z.tf}:${z.basis}`] = (by[`${z.tf}:${z.basis}`] || 0) + 1;
  return { version: KEY_LEVEL_SET_VERSION, counts: set.counts, by_tf_basis: by, liquidity_kinds: [...new Set(set.liquidity_targets.map((l) => l.kind))] };
}

/**
 * Pure: decision.key_level_set. Under "record": the shadow arm, decided with the filtered set: the decision's own quorum
 * over the shadow guardrails' checks by the witness tuner's deterministic replay rule (src/mss-witness.mjs replayStance),
 * beside the same rule over the live checks, so the two arms differ only by the set; `stance` is what the outcome scoring
 * scores as ENGINE_KLS_SUBJECT (src/outcome-scoring.mjs). Under "smc_ict": the set's counts only. Price-free: the plan by
 * its R multiples, at_level and its notes' kinds.
 */
/**
 * Pure: a shadow arm's checks laid over the live ones ({ long, short } of [{ id, pass }]): each live check takes the
 * shadow's pass where the shadow has it, and keeps its own where it does not (a check assess adds after guardrailsFor,
 * such as the AMD manipulation hold, is never in a shadow arm); a check only the shadow has is added. So the arm differs
 * from the live checks only where its rule does.
 */
export function overlayChecks(live, shadow) {
  if (!live || !shadow) return shadow ?? null;
  const side = (l, s) => {
    const by = new Map((s || []).map((c) => [c.id, c.pass]));
    const ids = new Set((l || []).map((c) => c.id));
    return [...(l || []).map((c) => (by.has(c.id) ? { id: c.id, pass: by.get(c.id) } : { id: c.id, pass: c.pass })), ...(s || []).filter((c) => !ids.has(c.id)).map((c) => ({ id: c.id, pass: c.pass }))];
  };
  return { long: side(live.long, shadow.long), short: side(live.short, shadow.short) };
}

export function keyLevelSetRecord({ mode, summary = null, plan = null, quorum = null, stance = "WAIT", checks = null, shadowChecks: rawShadow = null, thresholds = {}, confluence = null, algoLabs = null } = {}) {
  const out = { version: KEY_LEVEL_SET_VERSION, mode, ...(summary ? { counts: summary.counts, by_tf_basis: summary.by_tf_basis, liquidity_kinds: summary.liquidity_kinds } : {}), ...(mode === "smc_ict_confluence" && isNum(confluence?.zones) ? { confluence_zones: confluence.zones } : {}),
    // KEY_LEVEL_SET record and algo_labs (src/kls-algo-labs.mjs klsAlRecord): the Algo Labs TP1 per side, R and ATR only.
    ...((mode === "record" || mode === "algo_labs") && algoLabs ? { algo_labs: algoLabs } : {}) };
  if (mode !== "record") return out;
  const live = checks ? replayStance(quorum, checks, thresholds) : null;
  // A shadow arm over the live checks (overlayChecks): the checks assess adds after guardrailsFor count in every arm.
  const armOf = (raw, armPlan) => {
    const shadowChecks = overlayChecks(checks, raw);
    const shadow = shadowChecks ? replayStance(quorum, shadowChecks, thresholds) : null;
    const changed = Boolean(live && shadow && live.stance !== shadow.stance);
    return {
      stance: shadow ? shadow.stance : null,
      allowed: shadow ? { long: shadow.long, short: shadow.short } : null,
      failed: shadowChecks ? { long: shadowChecks.long.filter((c) => !c.pass).map((c) => c.id), short: shadowChecks.short.filter((c) => !c.pass).map((c) => c.id) } : null,
      would_change: changed, to: changed ? shadow.stance : null,
      plan: armPlan ? { at_level: armPlan.at_level === true, rrr: armPlan.rrr ?? null, tp1_kind: /liquidity/.test(String(armPlan.tp1_note)) ? "liquidity" : armPlan.tp1_note === "a 2R projection" ? "projection" : "zone" } : null
    };
  };
  return {
    ...out,
    decision_stance: ["BUY", "SELL"].includes(stance) ? stance : "WAIT",
    replay_live: live ? live.stance : null,
    ...armOf(rawShadow, plan),
    // The second arm (smc_ict_confluence; scored as engine:15:key_level_set_confluence): the same price-free shape.
    ...(confluence ? { confluence: { zones: isNum(confluence.zones) ? confluence.zones : null, ...armOf(confluence.shadowChecks ?? null, confluence.plan ?? null) } } : {})
  };
}
