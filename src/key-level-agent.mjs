// Key Level Agent (owner decision 2026-11-06): key levels are not only Camarilla. The agent
// gathers every key level of every chart, groups the ones that stack inside a narrow band into a
// zone, and a zone confirmed by at least two independent sources becomes a candidate key level.
// Deterministic: no model call; every price comes from closed bars or the HUD snapshots computed
// from them.
//
// Sources, each weighted by its kind and by its timeframe (15m 1, 1H 1.5, 4H 2, daily 2.5, weekly 3):
//   Camarilla        H3/L3 0.6, H4/L4 1.0, H5/L5 0.8, of the 15m, 1H, 4H, daily and weekly sets
//   pivot ranges     the daily and weekly pivot 1.0, CPR top and bottom 0.7
//   value area       the point of control 0.9, value area high and low 0.8, of the 15m, 1H, 4H and D1 charts
//   swings           the last swing highs and lows (2-bar fractals) of the 15m, 1H, 4H and D1 bars, 0.9
//   previous day     high and low 1.0, close 0.6; previous week high and low 1.0
//   round numbers    every 50 dollars 0.8, every 25 dollars 0.4, near price
//   order blocks     the best bullish and bearish block of each chart, top and bottom 0.7 (P6, 2026-11-07); under
//                    SMC_ZONE_AHEAD_MODE "on" also the active SMC Demand and Supply OBs of the 15m, 1H, 4H and daily
//                    bars, top and bottom 0.7 x quality (PR-RFC2b-SMC, src/smc-zone-ahead.mjs), in the same family
//   supertrend       the Supertrend line of each chart 0.6 (P6, 2026-11-07)
//   chart plane      every GMI chart object of each chart, through the four level readers
//                    (src/level-readers.mjs, owner decision 2026-11-08): bands, liquidity,
//                    projection and session, each with its own base weight
//   chart patterns   the Projection Agent's pattern knowledge (src/chart-patterns.mjs, owner
//                    2026-11-12): the breakout lines of the patterns of the 15m, 1H, 4H and D1 bars
//                    0.6, a broken line 0.8 (where a throwback or pullback returns), the measured
//                    target 0.7, the other line 0.5; they count in the projection family
//   Algo Labs        under AL_INTEGRATION levels "on" only (src/al-levels.mjs, owner 2026-12-11): Algo Labs' 5m order
//                    blocks, breakers and S&D-confirmed zones (edges), its frames' swing and BOS/CHoCH levels and PDH/PDL,
//                    each in its kind's existing family and tagged source "algo_labs" (a zone counts them, al_levels)
// A zone is a run of levels, sorted by price, whose span stays within the tolerance (0.3 x the 1H
// ATR, at least 1 dollar). Strength: strong (score >= 6), medium (>= 3), weak.
// Independence (owner decision 2026-11-08, after the chart plane gave 11 candidates): a source is a
// level FAMILY (Camarilla, pivot, value area, swing, previous day/week, round number, order block,
// Supertrend, and the readers' band, liquidity, projection and session), not a (kind, timeframe)
// pair, so one chart's KWW mean, Fibonacci 0.5 and PA line no longer count as three confirmations.
// The timeframe still weighs a level. A family on one timeframe adds only its heaviest level to the
// score, so levels of one family that sit together are not summed. Candidate: 3+ families and at
// least medium strength (owner decision 2026-11-06), and at most MAX_CANDIDATES_PER_SIDE per side
// (the strongest, then the nearest); a zone "at price" is always kept. The other qualified zones
// stay zones (qualified, not candidates).

import { readPlane, READERS } from "./level-readers.mjs";
import { detectPatterns, patternLevels } from "./chart-patterns.mjs";
import { patternFactor } from "./pattern-calibration.mjs";
import { zoneTypes as typeZones, dsEvidence, sdLevels as sdLevelsOf, sdModeOf } from "./zone-types.mjs";
import { openingRanges } from "./opening-range.mjs";
import { HARMONIC_PRZ_KIND, harmonicPrzPlan, harmonicPrzEffect, harmonicPrzTelemetry } from "./harmonic-prz-levels.mjs";

export const KEY_LEVEL_VERSION = "cryptophys.key-level-agent.v2";
/** Track A PR 8: an opening-range edge's weight (the session family, the 15m chart). */
export const ORB_LEVEL_WEIGHT = 0.5;
export const TF_WEIGHT = Object.freeze({ "15": 1, "60": 1.5, "240": 2, D: 2.5, "1D": 2.5, W: 3, "1W": 3 });
const TF_NAME = { "15": "15m", "60": "1H", "240": "4H", D: "daily", "1D": "daily", W: "weekly", "1W": "weekly" };
const CAMARILLA_WEIGHT = { h3: 0.6, l3: 0.6, h4: 1, l4: 1, h5: 0.8, l5: 0.8 };
const SWING_LOOKBACK = 60, SWINGS_PER_SIDE = 4, ROUND_RANGE_ATR = 4;
export const CANDIDATE_MIN_SOURCES = 3, CANDIDATE_MIN_SCORE = 3, MAX_CANDIDATES_PER_SIDE = 2;
/** Level kind -> family: the unit of independence. */
const FAMILY = Object.freeze({
  liquidity: "liquidity", whale: "liquidity", fvg: "liquidity", "volume node": "liquidity",
  fibonacci: "projection", cone: "projection", trendline: "projection", pa: "projection", pattern: "projection",
  // PR-RFC2b (HARMONIC_PRZ_LEVEL_MODE "on"): a harmonic PRZ is Fibonacci ratios of the Projection Agent's own swings.
  [HARMONIC_PRZ_KIND]: "projection",
  open: "session", "session profile": "session"
});
export const familyOf = (kind) => FAMILY[kind] ?? kind;

/**
 * B18 (Track B PR 18; owner 2026-11-22): lens B's members as management candidates. The family `broker_liquidity` is
 * the Positioning & Liquidity analyst's lens B levels (sweep extremes, untaken pools, high-volume nodes, on the feed's
 * scale) under rule 3's gates (src/strategy-engine.mjs loadStrategyInputs). They never join the zones: a member only
 * names the zone it would promote (key_levels.management), read by the room_liquidity guard, Omega's management mode
 * and the Nexus view; never by plans, entries, the squeeze guard's inputs or the candidates.
 */
export const BROKER_LIQUIDITY_FAMILY = "broker_liquidity";
export const BROKER_LIQUIDITY_WEIGHT = 1;
/** The Key Level families an owner switch can leave out (KEY_LEVEL_FAMILIES_OFF). */
export const KEY_LEVEL_FAMILIES = Object.freeze([BROKER_LIQUIDITY_FAMILY]);
/** KEY_LEVEL_FAMILIES_OFF: the known family tokens, comma- or space-separated; [] (default) leaves every family in. */
export function keyLevelFamiliesOffMode(env) {
  const given = new Set(String(env?.KEY_LEVEL_FAMILIES_OFF ?? "").split(/[\s,]+/).map((t) => t.trim().toLowerCase()));
  return KEY_LEVEL_FAMILIES.filter((f) => given.has(f));
}
/** The strategy modes' entry: { keyLevelFamiliesOff: [...] } when a family is off, else {} (modes unchanged). */
export function keyLevelFamiliesModes(env) {
  const off = keyLevelFamiliesOffMode(env);
  return off.length ? { keyLevelFamiliesOff: off } : {};
}

/**
 * Pure (B18): the zones lens B's members would promote to candidate, at most one per side (support, resistance), the
 * strongest then the nearest. A member counts for a zone when the zone and the member together stay within the
 * tolerance; it adds the family once at BROKER_LIQUIDITY_WEIGHT. Only zones neither candidate nor qualified (capped)
 * are eligible, and one promotes when its families + 1 and its score + the weight reach the candidate rule. Each entry
 * is a copy with the zone's own edges and `candidate_by: "broker_liquidity"`; the zones are not touched. [] for none.
 */
export function withBrokerLiquidity(zones, brokerLiquidity, { price = null, tolerance = 1 } = {}) {
  const members = (Array.isArray(brokerLiquidity?.levels) ? brokerLiquidity.levels : []).filter((m) => isNum(m?.low) && isNum(m?.high) && m.low <= m.high);
  if (!members.length || !Array.isArray(zones)) return [];
  const dist = (z) => (isNum(price) ? Math.abs(z.price - price) : 0);
  const out = [];
  for (const role of ["support", "resistance"]) {
    const eligible = zones.filter((z) => z.role === role && !z.candidate && !z.qualified && !(z.families ?? []).includes(BROKER_LIQUIDITY_FAMILY)).map((z) => {
      const hit = members.filter((m) => Math.max(z.high, m.high) - Math.min(z.low, m.low) <= tolerance + 1e-9);
      return hit.length && (z.sources ?? 0) + 1 >= CANDIDATE_MIN_SOURCES && (z.score ?? 0) + BROKER_LIQUIDITY_WEIGHT >= CANDIDATE_MIN_SCORE ? { z, kinds: [...new Set(hit.map((m) => m.kind))].sort() } : null;
    }).filter(Boolean).sort((a, b) => b.z.score - a.z.score || dist(a.z) - dist(b.z));
    const best = eligible[0];
    if (best) out.push({ low: best.z.low, high: best.z.high, price: best.z.price, role, score: r2(best.z.score + BROKER_LIQUIDITY_WEIGHT), families: [...best.z.families, BROKER_LIQUIDITY_FAMILY], kinds: best.kinds, candidate_by: BROKER_LIQUIDITY_FAMILY });
  }
  return out;
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
const r2 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

/** The last swing highs and lows of closed bars: 2-bar fractals, newest first. */
export function swings(bars, { lookback = SWING_LOOKBACK, perSide = SWINGS_PER_SIDE } = {}) {
  const b = (bars || []).filter((x) => isNum(x?.high) && isNum(x?.low)).slice(-lookback);
  const highs = [], lows = [];
  for (let i = b.length - 3; i >= 2; i--) {
    const h = b[i].high, l = b[i].low;
    if (h > b[i - 1].high && h > b[i - 2].high && h >= b[i + 1].high && h >= b[i + 2].high && highs.length < perSide) highs.push(h);
    if (l < b[i - 1].low && l < b[i - 2].low && l <= b[i + 1].low && l <= b[i + 2].low && lows.length < perSide) lows.push(l);
  }
  return { highs, lows };
}

/**
 * Every raw key level of every chart. A Camarilla level, a pivot or a CPR edge has ONE value: the
 * daily, weekly and 4H sets appear in several snapshots, computed at different times (production
 * 2026-11-06: the D1 snapshot still held the 5 November set beside the current one, and both were
 * counted as two sources). The freshest snapshot wins; "1D" is the daily set ("D").
 */
export function rawLevels({ snapshots = {}, bars = {}, price = null, atrH1 = null, patterns = null, factorOf = () => 1, orbLevels = "on", harmonic = [], smcOb = [], navTargets = [], m1Levels = [], alLevels = [] } = {}) {
  const out = [], seen = new Set();
  const add = (p, kind, tf, label, weight, { unique = true, reader = null, source = null } = {}) => {
    if (!isNum(p)) return;
    const key = unique ? `${kind}:${tf}:${label}` : `${kind}:${tf}:${label}:${r2(p)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ price: r2(p), kind, tf, label, weight: r2(weight * (TF_WEIGHT[tf] ?? 1)), ...(reader ? { reader } : {}), ...(source ? { source } : {}) });
  };
  const ORDER = ["15", "60", "240", "1D"];
  const fresh = Object.entries(snapshots).filter(([, snap]) => snap?.huds).sort(([a, x], [b, y]) => {
    const tx = Date.parse(x.computed_at ?? ""), ty = Date.parse(y.computed_at ?? "");
    if (Number.isFinite(tx) && Number.isFinite(ty) && tx !== ty) return ty - tx;
    return ORDER.indexOf(String(x.timeframe ?? a)) - ORDER.indexOf(String(y.timeframe ?? b));
  });
  for (const [chart, snap] of fresh) {
    const cam = snap.huds.interstellar_eyes?.fields?.camarilla || {};
    for (const [rawTf, lv] of Object.entries(cam)) {
      const tf = rawTf === "1D" ? "D" : rawTf;
      if (!lv || !TF_NAME[tf]) continue;
      for (const [k, w] of Object.entries(CAMARILLA_WEIGHT)) add(lv[k], "camarilla", tf, `${TF_NAME[tf]} Camarilla ${k.toUpperCase()}`, w);
    }
    const ch = snap.huds.chronos_matrix?.fields || {};
    for (const [tf, cpr] of [["D", ch.daily_cpr], ["W", ch.weekly_cpr]]) {
      if (!cpr) continue;
      add(cpr.pivot, "pivot", tf, `${TF_NAME[tf]} pivot`, 1);
      add(cpr.tc, "pivot", tf, `${TF_NAME[tf]} CPR top`, 0.7);
      add(cpr.bc, "pivot", tf, `${TF_NAME[tf]} CPR bottom`, 0.7);
    }
    // P6: the order blocks of each chart and its Supertrend line (a dynamic support or resistance).
    const obf = snap.huds.order_blocks?.fields || {};
    const obTf = String(snap.timeframe ?? chart);
    if (TF_NAME[obTf]) {
      add(obf.bull_top, "order block", obTf, `${TF_NAME[obTf]} bullish order block top`, 0.7);
      add(obf.bull_bottom, "order block", obTf, `${TF_NAME[obTf]} bullish order block bottom`, 0.7);
      add(obf.bear_top, "order block", obTf, `${TF_NAME[obTf]} bearish order block top`, 0.7);
      add(obf.bear_bottom, "order block", obTf, `${TF_NAME[obTf]} bearish order block bottom`, 0.7);
      add(snap.huds.supertrend?.fields?.line, "supertrend", obTf, `${TF_NAME[obTf]} Supertrend line`, 0.6);
    }
    const va = snap.huds.fabio_amt?.fields || {};
    const tf = String(snap.timeframe ?? chart);
    if (TF_NAME[tf]) {
      add(va.poc, "value", tf, `${TF_NAME[tf]} point of control`, 0.9);
      add(va.vah, "value", tf, `${TF_NAME[tf]} value area high`, 0.8);
      add(va.val, "value", tf, `${TF_NAME[tf]} value area low`, 0.8);
      // The four level readers of the chart plane. Session levels carry the daily timeframe and
      // one label for every chart, so the freshest snapshot's value is the one counted.
      for (const l of readPlane(snap.chart_plane, tf)) {
        const ltf = l.tf ?? tf;
        add(l.price, l.kind, ltf, l.tf ? l.label : `${TF_NAME[tf]} ${l.label}`, l.weight, { unique: l.unique !== false, reader: l.reader });
      }
    }
  }
  for (const [tf, series] of [["15", bars.M15], ["60", bars.H1], ["240", bars.H4], ["D", bars.D1]]) {
    const { highs, lows } = swings(series);
    highs.forEach((h) => add(h, "swing", tf, `${TF_NAME[tf]} swing high`, 0.9, { unique: false }));
    lows.forEach((l) => add(l, "swing", tf, `${TF_NAME[tf]} swing low`, 0.9, { unique: false }));
  }
  // The Projection Agent's chart patterns (precomputed by buildKeyLevels: { "15": [...], "60": [...] }).
  for (const [tf, list] of Object.entries(patterns || {})) {
    if (!TF_NAME[tf]) continue;
    for (const l of patternLevels(list, { factorOf })) add(l.price, l.kind, tf, `${TF_NAME[tf]} ${l.label}`, l.weight, { unique: false, reader: "projection" });
  }
  // Track A PR 8: the London and New York opening-range edges while their window is live (src/opening-range.mjs), in
  // the session family on the 15m chart: they can add the session family to a zone, never make a candidate alone.
  if (orbLevels !== "off") {
    for (const r of openingRanges(bars.M15 || [])) {
      if (r.status !== "ok") continue;
      add(r.high, "open", "15", `${r.session} opening range high`, ORB_LEVEL_WEIGHT, { unique: false, reader: "session" });
      add(r.low, "open", "15", `${r.session} opening range low`, ORB_LEVEL_WEIGHT, { unique: false, reader: "session" });
    }
  }
  // PR-RFC2b (HARMONIC_PRZ_LEVEL_MODE "on" only; src/harmonic-prz-levels.mjs harmonicPrzPlan): the 1H, 4H and daily
  // harmonic PRZ levels in the projection family (Projection Agent), at their base weight x the chart's timeframe weight.
  for (const l of Array.isArray(harmonic) ? harmonic : []) {
    if (TF_NAME[l?.tf]) add(l.price, HARMONIC_PRZ_KIND, l.tf, `${TF_NAME[l.tf]} ${l.label}`, l.weight, { unique: false, reader: "projection" });
  }
  // PR-H2 (HARMONIC_NAV_MODE "on" only; src/harmonic-nav.mjs navTargetLevels): a confirmed harmonic reversal's T1/T2 on
  // the same path as the PRZ levels (kind "harmonic", projection family, the PRZ base weight x the chart's weight).
  for (const l of Array.isArray(navTargets) ? navTargets : []) {
    if (TF_NAME[l?.tf]) add(l.price, HARMONIC_PRZ_KIND, l.tf, `${TF_NAME[l.tf]} ${l.label}`, l.weight, { unique: false, reader: "projection" });
  }
  // PR-H5 (HARMONIC_1M_PRZ_MODE "on" only; src/harmonic-1m-prz.mjs harmonic1mLevels): a fresh, gated 1m harmonic PRZ with
  // microstructure on its side (low, mid, high) and a fresh confirmed 1m reversal's T1/T2, on the same path (kind
  // "harmonic", projection family). The 1m chart has no TF_WEIGHT entry: each level carries its full weight already
  // (HARMONIC_PRZ_WEIGHT x HARMONIC_1M_TF_WEIGHT, 0.3), which the missing entry leaves at x 1.
  for (const l of Array.isArray(m1Levels) ? m1Levels : []) {
    if (l?.tf === "1") add(l.price, HARMONIC_PRZ_KIND, "1", `1m ${l.label}`, l.weight, { unique: false, reader: "projection" });
  }
  const pd = (bars.D1 || []).at(-1);
  if (pd) {
    add(pd.high, "previous", "D", "previous day high", 1);
    add(pd.low, "previous", "D", "previous day low", 1);
    add(pd.close, "previous", "D", "previous day close", 0.6);
  }
  const pw = (bars.W1 || []).at(-1);
  if (pw) {
    add(pw.high, "previous", "W", "previous week high", 1);
    add(pw.low, "previous", "W", "previous week low", 1);
  }
  // PR-RFC2b-SMC (SMC_ZONE_AHEAD_MODE "on" only; src/smc-zone-ahead.mjs smcObLevels): the active SMC Demand and Supply
  // order blocks' tops and bottoms, quality-weighted, in the "order block" family (one heaviest level per timeframe).
  for (const l of Array.isArray(smcOb) ? smcOb : []) {
    if (TF_NAME[l?.tf]) add(l.price, "order block", l.tf, `${TF_NAME[l.tf]} ${l.label}`, l.weight, { unique: false });
  }
  // AL_INTEGRATION levels "on" only (src/al-levels.mjs alRawLevels): Algo Labs' zones, structure levels and PDH/PDL, each
  // in the family its kind already has (order block, liquidity for an FVG, swing, previous) and tagged source
  // "algo_labs"; a 5m level carries its own weight (no TF_WEIGHT entry, x 1). [] leaves the levels as before.
  for (const l of Array.isArray(alLevels) ? alLevels : []) {
    if (typeof l?.kind === "string" && typeof l.label === "string" && isNum(l.weight)) add(l.price, l.kind, l.tf, l.label, l.weight, { unique: false, source: l.source ?? "algo_labs" });
  }
  if (isNum(price) && isNum(atrH1)) {
    const lo = price - ROUND_RANGE_ATR * atrH1, hi = price + ROUND_RANGE_ATR * atrH1;
    for (let p = Math.ceil(lo / 25) * 25; p <= hi; p += 25) add(p, "round", "15", `round ${p}`, p % 50 === 0 ? 0.8 : 0.4, { unique: false });
  }
  return out.sort((a, b) => a.price - b.price);
}

/** Groups sorted levels into zones whose span stays within `tolerance`. */
export function clusterLevels(levels, tolerance, price = null) {
  const zones = [];
  for (const l of levels) {
    const z = zones.at(-1);
    if (z && l.price - z.low <= tolerance) z.members.push(l);
    else zones.push({ low: l.price, members: [l] });
  }
  return zones.map((z) => {
    const m = z.members;
    const low = Math.min(...m.map((x) => x.price)), high = Math.max(...m.map((x) => x.price));
    // A family on one timeframe adds its heaviest level only.
    const best = new Map();
    for (const x of m) { const k = `${familyOf(x.kind)}:${x.tf}`; best.set(k, Math.max(best.get(k) ?? 0, x.weight)); }
    const score = [...best.values()].reduce((s, w) => s + w, 0);
    const center = m.reduce((s, x) => s + x.price * x.weight, 0) / m.reduce((s, x) => s + x.weight, 0);
    const sources = [...new Set(m.map((x) => familyOf(x.kind)))];
    const strength = score >= 6 ? "strong" : score >= 3 ? "medium" : "weak";
    const sorted = [...m].sort((a, b) => b.weight - a.weight);
    const role = !isNum(price) ? null : price >= low - tolerance / 3 && price <= high + tolerance / 3 ? "at price" : center < price ? "support" : "resistance";
    // AL_INTEGRATION levels "on": how many of the zone's members are Algo Labs levels (absent when none).
    const al = m.filter((x) => x.source === "algo_labs").length;
    return {
      low: r2(low), high: r2(high), price: r2(center), score: r2(score), sources: sources.length, families: sources,
      candidate: sources.length >= CANDIDATE_MIN_SOURCES && score >= CANDIDATE_MIN_SCORE, strength, role,
      label: sorted.slice(0, 3).map((x) => x.label).join(" / ") + (m.length > 3 ? ` +${m.length - 3}` : ""),
      members: sorted.map((x) => ({ price: x.price, label: x.label, kind: x.kind, weight: x.weight, ...(x.reader ? { reader: x.reader } : {}), ...(x.source ? { source: x.source } : {}) })),
      ...(al ? { al_levels: al } : {})
    };
  });
}

/**
 * Pure: at most MAX_CANDIDATES_PER_SIDE candidates per side (support, resistance), the strongest
 * first, then the nearest; the others keep their zone and read `qualified`. "At price" zones stay.
 * Mutates and returns `zones`.
 */
export function limitCandidates(zones, price = null) {
  const dist = (z) => (isNum(price) ? Math.abs(z.price - price) : 0);
  for (const role of ["support", "resistance"]) {
    const side = zones.filter((z) => z.candidate && z.role === role).sort((a, b) => b.score - a.score || dist(a) - dist(b));
    for (const z of side.slice(MAX_CANDIDATES_PER_SIDE)) { z.candidate = false; z.qualified = true; }
  }
  return zones;
}

/** Pure: the chart patterns of each chart's closed bars, by timeframe ({ "15": [...], "60": [...], "240": [...], D: [...] }). */
export function chartPatterns(bars = {}, { events = [] } = {}) {
  const out = {};
  for (const [tf, series] of [["15", bars.M15], ["60", bars.H1], ["240", bars.H4], ["D", bars.D1]]) {
    const found = detectPatterns(series, { events });
    if (found.length) out[tf] = found;
  }
  return out;
}

/**
 * Pure: the agent's tolerance (0.3 x the 1H ATR, at least 1 dollar), the chart patterns of each chart's closed bars
 * and every raw level, as buildKeyLevels and keyLevelsByChart both read them.
 */
function keyLevelRaw({ snapshots = {}, bars = {}, price = null, atrH1 = null, patterns = "on", events = [], calibration = null, orbLevels = "on", harmonicPrz = null, smcOb = [], navTargets = [], m1Levels = [], alLevels = [] } = {}) {
  const tolerance = Math.max(1, isNum(atrH1) ? 0.3 * atrH1 : 1);
  const found = patterns === "off" ? {} : chartPatterns(bars, { events });
  // The patterns' measured record on gold (src/pattern-calibration.mjs) scales their weights.
  const args = { snapshots: levelSnapshots(snapshots), bars, price, atrH1, patterns: found, factorOf: (id) => patternFactor(calibration, id), orbLevels, smcOb, navTargets, ...(m1Levels.length ? { m1Levels } : {}), ...(alLevels.length ? { alLevels } : {}) };
  const raw = rawLevels(args);
  // PR-RFC2b: the harmonic PRZ plan (null while HARMONIC_PRZ_LEVEL_MODE is "off" or the inputs carry none) and the raw
  // levels with its levels added (rawWith); `raw` stays the reading's own unless the mode is "on" (harmonicRawOf).
  const harmonic = harmonicPrzPlan(harmonicPrz, { price });
  const rawWith = harmonic ? rawLevels({ ...args, harmonic: harmonic.levels }) : raw;
  return { tolerance, found, raw, harmonic, rawWith };
}

/** The raw levels a reading stands on: with the PRZ levels only while the plan's mode is "on" (record and off: none). */
const harmonicRawOf = ({ raw, harmonic, rawWith }) => (harmonic?.mode === "on" ? rawWith : raw);

/**
 * ZF2 (owner 2026-11-26: "ZF2 snapshot Weekly"): the weekly snapshot ("1W") types the zones only (dsEvidence); it adds
 * no raw level, so the zones themselves (their members, clusters and candidates) are those of the other charts.
 */
const TYPING_ONLY_SNAPSHOTS = Object.freeze(["1W"]);
const levelSnapshots = (snapshots) => (snapshots && TYPING_ONLY_SNAPSHOTS.some((k) => k in snapshots)
  ? Object.fromEntries(Object.entries(snapshots).filter(([k]) => !TYPING_ONLY_SNAPSHOTS.includes(k))) : snapshots);

/** The zones near price: within four 1H ranges of it (every zone without a price or an ATR). */
const nearZones = (zones, price, atrH1) => (isNum(price) && isNum(atrH1) ? zones.filter((z) => Math.abs(z.price - price) <= 4 * atrH1) : zones);

/**
 * The Key Level Agent's reading: every zone near price, the candidates first among equals. `patterns`
 * "off" leaves the chart patterns out (CHART_PATTERNS_MODE); `events` are the released figures for the
 * event patterns ([{ time, gold_direction, title }]). `zoneTypes` "off" leaves the zones untyped (Z0,
 * KEY_LEVEL_ZONE_TYPES; src/zone-types.mjs): "on" adds z.ds to each zone near price, an overlay only.
 * `zoneSourcesOff` (Z1a, ZONE_SOURCES_OFF) leaves those evidence sources out of the typing. `sdLevels` (Z6, SD_LEVELS)
 * "record" or "signal" adds `sd_levels` (src/zone-types.mjs sdLevels, the boxes as their own levels, on the same
 * evidence after the typing) and `sd_levels_mode`; "off" (default) and untyped zones add neither. `brokerLiquidity` (B18,
 * { levels } on the feed scale, given only under rule 3's gates) adds `management` (withBrokerLiquidity) when non-empty,
 * unless `familiesOff` names broker_liquidity (KEY_LEVEL_FAMILIES_OFF); without it the reading is as before.
 */
export function buildKeyLevels(args = {}) {
  return buildKeyLevelsWithHarmonic(args).reading;
}

/**
 * PR-RFC2b: buildKeyLevels' reading and the harmonic PRZ telemetry (src/harmonic-prz-levels.mjs), or null for it while
 * `harmonicPrz` is absent or "off". "on": the PRZ levels are among the raw levels the reading clusters (in the
 * projection family). "record": the reading is the one without them, byte for byte; the telemetry's effect is the zones
 * they would make. Either way the effect compares the zones near price without and with them.
 */
export function buildKeyLevelsWithHarmonic({ snapshots = {}, bars = {}, price = null, atrH1 = null, patterns = "on", events = [], calibration = null, zoneTypes = "on", zoneSourcesOff = [], sdLevels = "off", orbLevels = "on", brokerLiquidity = null, familiesOff = [], harmonicPrz = null, smcOb = [], navTargets = [], m1Levels = [], alLevels = [] } = {}) {
  // AL_INTEGRATION levels: `alLevels` (Algo Labs' raw levels, given only under "on", src/al-levels.mjs); [] leaves it as before.
  // PR-RFC2b-SMC: `smcOb` (the OB levels, given only under SMC_ZONE_AHEAD_MODE "on"); [] leaves the reading as before.
  // PR-H2: `navTargets` (the harmonic navigator's T1/T2, given only under HARMONIC_NAV_MODE "on"); [] leaves it as before.
  // PR-H5: `m1Levels` (the 1m harmonic PRZ and T1/T2, given only under HARMONIC_1M_PRZ_MODE "on"); [] leaves it as before.
  const kr = keyLevelRaw({ snapshots, bars, price, atrH1, patterns, events, calibration, orbLevels, harmonicPrz, smcOb, navTargets, m1Levels, alLevels: Array.isArray(alLevels) ? alLevels : [] });
  const { tolerance, found } = kr;
  const raw = harmonicRawOf(kr);
  const near = nearZones(clusterLevels(raw, tolerance, price), price, atrH1);
  limitCandidates(near, price);
  // The other reading of the same inputs (without the PRZ levels under "on", with them under "record"), for the effect.
  let harmonic = null;
  if (kr.harmonic) {
    const other = limitCandidates(nearZones(clusterLevels(kr.harmonic.mode === "on" ? kr.raw : kr.rawWith, tolerance, price), price, atrH1), price);
    const [without, withPrz] = kr.harmonic.mode === "on" ? [other, near] : [near, other];
    harmonic = harmonicPrzTelemetry(kr.harmonic, harmonicPrzEffect(without, withPrz, { price, atrH1 }));
  }
  // Z0: demand/supply type, strength and freshness of each zone (z.ds); nothing else of a zone changes.
  const evidence = zoneTypes !== "off" ? dsEvidence({ snapshots, bars15: bars.M15, atrH1, sourcesOff: zoneSourcesOff }) : null;
  if (evidence) typeZones(near, evidence);
  // Z6: the supply and demand boxes as their own levels, once, on the same evidence; nothing above changes.
  const sdMode = evidence ? sdModeOf(sdLevels) : "off";
  const candidates = near.filter((z) => z.candidate);
  // B18: lens B's management candidates, only when given (rule 3's gates) and the family is on; nothing above changes.
  const management = brokerLiquidity && !(Array.isArray(familiesOff) && familiesOff.includes(BROKER_LIQUIDITY_FAMILY)) ? withBrokerLiquidity(near, brokerLiquidity, { price, tolerance }) : [];
  const nearestCandidate = (role) => candidates.filter((z) => z.role === role).sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))[0] ?? null;
  const sup = nearestCandidate("support"), res = nearestCandidate("resistance"), at = candidates.find((z) => z.role === "at price") ?? null;
  const fmt = (z) => `${z.low === z.high ? z.low.toFixed(2) : `${z.low.toFixed(2)}–${z.high.toFixed(2)}`} (${z.strength}, ${z.sources} sources: ${z.label})`;
  const summary = !isNum(price) ? "No price yet." : [
    at ? `Price is inside a candidate zone at ${fmt(at)}.` : null,
    sup ? `Nearest candidate support ${fmt(sup)}.` : "No candidate support within four 1H ranges.",
    res ? `Nearest candidate resistance ${fmt(res)}.` : "No candidate resistance within four 1H ranges."
  ].filter(Boolean).join(" ");
  // How many levels each chart-plane reader contributed (the other sources have no reader).
  const readers = Object.fromEntries(Object.entries(READERS).map(([id, r]) => [id, { name: r.name, role: r.role, levels: raw.filter((l) => l.reader === id).length }]));
  const reading = {
    version: KEY_LEVEL_VERSION, price: r2(price), atr_h1: r2(atrH1), tolerance: r2(tolerance),
    raw_count: raw.length, readers, zones: near, candidates, summary,
    ...(sdMode !== "off" ? { sd_levels: sdLevelsOf(evidence, near, price, atrH1), sd_levels_mode: sdMode } : {}),
    ...(management.length ? { management } : {}),
    // The Projection Agent's chart patterns, by chart (their levels are among the zones' members).
    patterns: Object.entries(found).flatMap(([tf, list]) => list.map((p) => ({ tf, chart: TF_NAME[tf], ...p })))
  };
  return { reading, harmonic };
}

// KM1 (owner 2026-11-25: "Agent harus punya kemampuan scheduling misal pull keymap dari xauusd per 1h dan 4h dan 1D …
// Jika waktunya sama berarti digabung"): one key-level map per chart, for the public analysis's zones_by_chart.
/** The charts of the per-chart key-level map. */
export const KEY_LEVEL_CHARTS = Object.freeze(["H1", "H4", "D1"]);
/** A level's timeframe -> its chart. The daily and weekly levels belong to no intraday chart: they go with D1. */
const CHART_OF_TF = Object.freeze({ "60": "H1", "240": "H4", D: "D1", "1D": "D1", W: "D1" });

/**
 * The chart a raw level belongs to, or null (a 15m level belongs to none of the three).
 *   H1  every level with the 1H timeframe: the 1H Camarilla set, value area, order blocks, Supertrend line, swings,
 *       chart-plane levels (bands, liquidity, projection) and chart patterns.
 *   H4  the same families on the 4H timeframe.
 *   D1  the same families on the daily chart, and the shared levels: the daily and weekly pivot and CPR, the daily and
 *       weekly Camarilla sets, the previous day high, low and close, the previous week high and low, the session
 *       levels (the true opens, the trading day and week opens, the session profile; daily timeframe in the reader)
 *       and the round numbers (filed under 15m by rawLevels, only for their weight of 1).
 */
export function chartOfLevel(level) {
  if (level?.kind === "round") return "D1";
  return CHART_OF_TF[String(level?.tf)] ?? null;
}

/**
 * Pure: the Key Level Agent's zones of each chart alone ({ H1, H4, D1 }): the same raw levels as buildKeyLevels, then
 * the agent's own clustering over only that chart's levels (chartOfLevel): the same tolerance, score, strength,
 * family independence, candidate rule (3+ families, at least medium) and cap per side (limitCandidates), and the same
 * window around price. Nothing buildKeyLevels returns changes: this is a second, separate reading of the same inputs.
 */
export function keyLevelsByChart({ snapshots = {}, bars = {}, price = null, atrH1 = null, patterns = "on", events = [], calibration = null, orbLevels = "on", harmonicPrz = null } = {}) {
  // PR-RFC2b: the 1H, 4H and daily PRZ levels join their own chart only under HARMONIC_PRZ_LEVEL_MODE "on".
  const kr = keyLevelRaw({ snapshots, bars, price, atrH1, patterns, events, calibration, orbLevels, harmonicPrz });
  const { tolerance } = kr, raw = harmonicRawOf(kr);
  const out = {};
  for (const chart of KEY_LEVEL_CHARTS) {
    const near = nearZones(clusterLevels(raw.filter((l) => chartOfLevel(l) === chart), tolerance, price), price, atrH1);
    out[chart] = limitCandidates(near, price);
  }
  return out;
}
