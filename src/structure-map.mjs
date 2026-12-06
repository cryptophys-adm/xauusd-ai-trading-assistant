// SM1, the structure map (the owner, 2026-12-04, relayed by the orchestrator: "jangan bawa nama smc/ict di post. gunakan
// seperti di market structure supply/demand, Order Block, Demand/Supply Breaker. Area to watch premium/discount. Pada area
// tersebut baru validasi dengan info dari key level lama: eqh, eql, swing high low, camarilla dan lainnya seperti di key
// level sebelumnya. Jadi smc/ict market structure sebagai primary lalu key level versi lama sebagai validasi."; then
// "area to watch jangan cuma premium & discount, tapi apa yang ada di hadapannya atau apa yang sudah dilewati misal order
// block juga harus menjadi perhatian. apa yang tidak diantaranya cukup masuk ke liquidity to watch.").
//
// Display and public only (the public analysis CTA posts from): no decision, plan, guardrail or switch reads it, and it
// adds nothing to the decision record or to buildStrategy's output.
//
// PRIMARY: every market-structure zone of each chart (src/key-level-set.mjs chartBoxes on the set's own series: active
//   order blocks, breakers, fair value gaps of the latest structure shift; a box an S/D level confirms is "Supply/Demand"),
//   each at its own band, same-side boxes overlapping by half merged (the order block kept). Per zone `where`:
//   "inside" (price in the band), "passed" (a close of the chart's last STRUCTURE_MAP_RULES.passed_bars closed bars was
//   not on the side price is on now: price crossed or left it; `passed` { dir, bars_ago }), else "above" or "below"
//   (ahead). Per chart: every inside zone, the nearest STRUCTURE_MAP_RULES.ahead_per_side above and below, the most recent
//   STRUCTURE_MAP_RULES.passed_per_chart passed; nearest first.
// VALIDATION: the names of the old Key Level Agent's levels (the full reading: swing highs and lows, Camarilla, pivots,
//   previous day/week, round numbers, Fibonacci, VWAP, value area, ...) and the set's liquidity targets (equal highs and
//   lows, previous day/week highs and lows) within STRUCTURE_MAP_RULES.validator_tol_atr x ATR(1H) of the zone's band.
//   Names only, deduplicated, at most STRUCTURE_MAP_RULES.max_validators, the higher timeframe first, then the heavier;
//   a zone may have none.
// PREMIUM / DISCOUNT: each chart's dealing range (src/market-structure.mjs dealingRanges: the swing tier's trailing leg of
//   the set's own series); a zone above its midpoint is "premium", below "discount", across it "equilibrium" (`pd`).
//   Per chart `range` { pd_of_price, high, low, eq } (the range's swing extremes and midpoint, structure levels as MS2's
//   protected_level).
// LEVELS TO WATCH: the old key levels of WATCH_KINDS (swings, previous day/week, Camarilla, pivots, round numbers) and the
//   liquidity targets inside no listed zone, untaken (a high above price, a low below;
//   any other level on its side of price), the nearest STRUCTURE_MAP_RULES.levels_per_side a side: { name, price, side }.
import { zoneMetrics } from "./public-analysis.mjs";
import { chartBoxes } from "./key-level-set.mjs";
import { zoneTouches, freshnessOf, ZONE_RULES } from "./zone-types.mjs";

export const STRUCTURE_MAP_VERSION = "cryptophys.structure-map.v2";
export const STRUCTURE_MAP_RULES = Object.freeze({ validator_tol_atr: 0.1, max_validators: 4, passed_bars: 20, ahead_per_side: 2, passed_per_chart: 2, levels_per_side: 3, merge_overlap: 0.5 });
/** The set's timeframe -> the public chart name, highest first. */
export const STRUCTURE_MAP_CHARTS = Object.freeze({ "1D": "D1", "4H": "H4", "1H": "H1", "15m": "15m" });
const STRUCTURE_KEY = Object.freeze({ D1: "d1", H4: "h4", H1: "h1", "15m": "m15" });
const TF_STRENGTH = Object.freeze({ "15m": "weak", "1H": "medium", "4H": "strong", "1D": "strong" });
const BASIS_ORDER = Object.freeze({ ob: 0, breaker: 1, fvg: 2 });
const PD = new Set(["premium", "equilibrium", "discount"]);
// The old reading's own order blocks and FVGs are the structure itself, not a validation of it.
const NOT_VALIDATORS = new Set(["fvg", "order block"]);
// Levels to watch (the owner's list: "eqh, eql, swing high low, camarilla", previous day/week, pivots, round numbers):
// liquidity and the classic levels, not the readers' bands, trendlines or projections.
export const WATCH_KINDS = Object.freeze(["swing", "previous", "camarilla", "pivot", "round", "EQH", "EQL", "PDH", "PDL", "PWH", "PWL"]);
const NAMED = Object.freeze({ PDH: "previous day high", PDL: "previous day low", PWH: "previous week high", PWL: "previous week low" });
const TF_TAG = Object.freeze({ "15m": "15m", "1H": "1H", "4H": "4H", "1D": "daily", "1W": "weekly" });

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (x) => Math.round(x * 100) / 100;
const r2n = (x) => (isNum(x) ? r2(x) : null);
const band = (z) => z && isNum(z.low) && isNum(z.high) && z.low > 0 && z.low <= z.high;
const overlapShare = (a, b) => {
  const inter = Math.min(a.high, b.high) - Math.max(a.low, b.low);
  const smaller = Math.min(a.high - a.low, b.high - b.low);
  return smaller > 0 ? inter / smaller : inter >= 0 ? 1 : 0;
};
const closeMs = (b) => (isNum(b?.close_time) ? b.close_time : Date.parse(String(b?.close_time ?? "")));
const closed = (bars, now) => (Array.isArray(bars) ? bars : []).filter((b) => [b?.high, b?.low, b?.close].every(isNum) && closeMs(b) <= now);

/** Pure: a validator name's timeframe rank from its words (weekly 5, daily 4, 4H 3, 1H 2, 15m 1, else 0). */
export function nameRank(label) {
  const s = String(label ?? "");
  if (/\bweekly\b|\bweek\b|\b1W\b/i.test(s)) return 5;
  if (/\bdaily\b|\bday\b|\b1D\b/i.test(s)) return 4;
  if (/\b4H\b/.test(s)) return 3;
  if (/\b1H\b/.test(s)) return 2;
  if (/\b15m\b/.test(s)) return 1;
  return 0;
}

/** Pure: the zone's type and name in the owner's words ("Order Block", "Demand Breaker", "Fair Value Gap", "Demand Zone"). */
export function structureType(basis, side) {
  const S = side === "demand" ? "Demand" : side === "supply" ? "Supply" : null;
  if (!S) return null;
  if (basis === "ob") return { type: "Order Block", name: `${S} Order Block` };
  if (basis === "breaker") return { type: "Breaker", name: `${S} Breaker` };
  if (basis === "fvg") return { type: "Fair Value Gap", name: `${S} Fair Value Gap` };
  if (basis === "sd_confirmed") return { type: "Supply/Demand", name: `${S} Zone` };
  return null;
}

/** Pure: a zone's place in its chart's dealing range `range` ({ mid }): "premium" | "discount" | "equilibrium", or null. */
export function pdOf(zone, range) {
  if (!band(zone) || !isNum(range?.mid)) return null;
  if (zone.low > range.mid) return "premium";
  if (zone.high < range.mid) return "discount";
  return "equilibrium";
}

/**
 * Pure: where a zone is for price `price`, on its chart's closed bars `bars` (oldest first): { where: "inside" } in the
 * band; { where: "passed", passed: { dir, bars_ago } } when one of the last `n` closes was not on the side price is on
 * now (dir "up" when price is above the zone now; bars_ago the closed bars since the last such close, 0 when it was the
 * last bar); else { where: "above" | "below" }. Null without a band or a price.
 */
export function whereOf(zone, price, bars = [], n = STRUCTURE_MAP_RULES.passed_bars) {
  if (!band(zone) || !isNum(price)) return null;
  if (price >= zone.low && price <= zone.high) return { where: "inside" };
  const up = price > zone.high;
  const tail = (Array.isArray(bars) ? bars : []).slice(-n);
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const c = tail[i].close;
    if (up ? c <= zone.high : c >= zone.low) return { where: "passed", passed: { dir: up ? "up" : "down", bars_ago: tail.length - 1 - i } };
  }
  return { where: up ? "below" : "above" };
}

/** Pure: the reading's members and the set's liquidity targets as levels: { label, price, low, high, rank, weight, kind }. */
function levelsOf(reading, liquidity) {
  const out = [];
  for (const c of Array.isArray(reading?.zones) ? reading.zones : []) {
    for (const m of Array.isArray(c?.members) ? c.members : []) {
      if (!isNum(m?.price) || m.price <= 0 || NOT_VALIDATORS.has(m.kind) || typeof m.label !== "string" || /\b(smc|ict)\b/i.test(m.label)) continue;
      out.push({ label: m.label, price: m.price, low: m.price, high: m.price, rank: nameRank(m.label), weight: isNum(m.weight) ? m.weight : 0, kind: m.kind });
    }
  }
  for (const l of Array.isArray(liquidity) ? liquidity : []) {
    if (!band(l)) continue;
    const label = NAMED[l.kind] ?? (l.kind === "EQH" || l.kind === "EQL" ? `${TF_TAG[l.tf] ?? ""} ${l.kind}`.trim() : null);
    if (label) out.push({ label, price: (l.low + l.high) / 2, low: l.low, high: l.high, rank: nameRank(label) || (l.tf === "1W" ? 5 : l.tf === "1D" ? 4 : 0), weight: 2, kind: l.kind });
  }
  return out;
}
const onBand = (l, z, tol) => l.high >= z.low - tol && l.low <= z.high + tol;

/**
 * Pure: the validator names of `zone` from the old reading's members (`reading.zones[].members`: { price, label, kind,
 * weight }) and the set's liquidity targets (`liquidity`: { low, high, kind, tf }) within `tol` of its band.
 */
export function validatorsOf(zone, { reading = null, liquidity = [], tol = 0, max = STRUCTURE_MAP_RULES.max_validators } = {}) {
  if (!band(zone)) return [];
  const found = levelsOf(reading, liquidity).filter((l) => onBand(l, zone, tol));
  found.sort((a, b) => b.rank - a.rank || b.weight - a.weight);
  // The public metric names (src/public-analysis.mjs zoneMetrics: never a price, never a trade word).
  return zoneMetrics({ members: found }, { max });
}

/**
 * Pure: the high or low a level stands for ("high" | "low" | null): equal highs, the previous day's or week's high, a
 * swing high; and the lows likewise. A high below price (or a low above it) is taken.
 */
export function extremeOf(level) {
  if (["EQH", "PDH", "PWH"].includes(level?.kind) || /\bhighs?\b/i.test(level?.label ?? "")) return "high";
  if (["EQL", "PDL", "PWL"].includes(level?.kind) || /\blows?\b/i.test(level?.label ?? "")) return "low";
  return null;
}

/**
 * Pure: one chart's structure zones from its closed candles (chartBoxes, the set's rule), merged by side (half overlap,
 * the order block kept), with strength (the timeframe's; a step up when the set confirmed it) and freshness (the zone
 * typing's touches on closed 15m bars at ATR(1H) `atrH1`).
 */
export function chartStructureZones(candles, tf, { now = Infinity, set = null, m15 = [], atrH1 = null } = {}) {
  const boxes = chartBoxes(candles, tf, { now }).boxes.filter(band)
    .sort((a, b) => (BASIS_ORDER[a.basis] ?? 9) - (BASIS_ORDER[b.basis] ?? 9));
  const merged = [];
  for (const b of boxes) if (!merged.some((m) => m.side === b.side && overlapShare(m, b) >= STRUCTURE_MAP_RULES.merge_overlap)) merged.push(b);
  const recent = m15.slice(-(ZONE_RULES.touch_bars + 1));
  const touchBand = isNum(atrH1) && atrH1 > 0 ? ZONE_RULES.touch_band_atr * atrH1 : null;
  return merged.map((b) => {
    const s = (Array.isArray(set?.zones) ? set.zones : []).find((z) => z.tf === tf && z.side === b.side && band(z) && overlapShare(z, b) >= STRUCTURE_MAP_RULES.merge_overlap);
    const fresh = s?.ds?.freshness ?? freshnessOf(touchBand != null ? zoneTouches(b.low, b.high, recent, touchBand) : null);
    return { tf, side: b.side, basis: s?.basis === "sd_confirmed" ? "sd_confirmed" : b.basis, low: b.low, high: b.high,
      strength: s?.ds?.strength ?? s?.strength ?? TF_STRENGTH[tf] ?? null, freshness: ["fresh", "tested", "worn"].includes(fresh) ? fresh : null };
  });
}

const dist = (z, price) => (price < z.low ? z.low - price : price > z.high ? price - z.high : 0);

/**
 * Pure: the structure map, or null without the set (KEY_LEVEL_SET all). `set`: smcIctSet's ({ zones, liquidity_targets });
 * `reading`: the Key Level Agent's full reading (every family); `bars`: closed candles { d1, h4, h1, m15 } (the set's own
 * series); `ranges`: dealingRanges's ({ d1, h4, h1, m15 }, each { high, low, mid, location } or null); `price` and
 * `atrH1` on the same scale; `now`. Prices to 2 decimals, as every public price.
 *   { version, zones (every listed zone, highest first), zones_by_chart { D1, H4, H1, "15m" } (nearest first),
 *     range { <chart>: { pd_of_price, high, low, eq } }, levels_to_watch [{ name, price, side }] }
 * Zone: { chart, type, name, side, low, high, strength, freshness, pd, where, passed?, validators }.
 */
export function structureMap({ set = null, reading = null, bars = {}, ranges = null, price = null, atrH1 = null, now = Infinity } = {}) {
  if (!Array.isArray(set?.zones) || !isNum(price)) return null;
  const R = STRUCTURE_MAP_RULES;
  const tol = isNum(atrH1) && atrH1 > 0 ? R.validator_tol_atr * atrH1 : 0;
  const m15 = closed(bars?.m15, now);
  const zonesByChart = {}, range = {}, listed = [];
  for (const [tf, chart] of Object.entries(STRUCTURE_MAP_CHARTS)) {
    const key = STRUCTURE_KEY[chart];
    const chartBars = closed(bars?.[key], now);
    const all = [];
    for (const z of chartStructureZones(chartBars, tf, { now, set, m15, atrH1 })) {
      const t = structureType(z.basis, z.side), w = whereOf(z, price, chartBars);
      if (!t || !w) continue;
      all.push({ chart, type: t.type, name: `${chart} ${t.name}`, side: z.side, low: r2(z.low), high: r2(z.high), strength: z.strength, freshness: z.freshness,
        pd: pdOf(z, ranges?.[key]), ...w, validators: validatorsOf(z, { reading, liquidity: set.liquidity_targets, tol }) });
    }
    const near = (a, b) => dist(a, price) - dist(b, price);
    const keep = [
      ...all.filter((z) => z.where === "inside"),
      ...all.filter((z) => z.where === "above").sort(near).slice(0, R.ahead_per_side),
      ...all.filter((z) => z.where === "below").sort(near).slice(0, R.ahead_per_side),
      ...all.filter((z) => z.where === "passed").sort((a, b) => a.passed.bars_ago - b.passed.bars_ago || near(a, b)).slice(0, R.passed_per_chart)
    ].sort(near);
    zonesByChart[chart] = keep;
    listed.push(...keep);
    const r = ranges?.[key];
    // SM2: strong = the extreme that caused the last BOS (an up break's low, a down break's high), weak = the other.
    const lb = r?.last_bos === "up" || r?.last_bos === "down" ? r.last_bos : null;
    range[chart] = { pd_of_price: PD.has(r?.location) ? r.location : null, high: r2n(r?.high), low: r2n(r?.low), eq: r2n(r?.mid),
      high_kind: lb ? (lb === "down" ? "strong" : "weak") : null, low_kind: lb ? (lb === "up" ? "strong" : "weak") : null };
  }
  // Levels to watch: inside no listed zone, untaken, the nearest a side; one name at one price.
  const seen = new Set(), sides = { above: [], below: [] };
  for (const l of levelsOf(reading, set.liquidity_targets).sort((a, b) => b.rank - a.rank || b.weight - a.weight)) {
    if (!WATCH_KINDS.includes(l.kind) || listed.some((z) => onBand(l, z, tol))) continue;
    const side = l.price > price ? "above" : l.price < price ? "below" : null;
    const ext = extremeOf(l);
    if (!side || (ext === "high" && side !== "above") || (ext === "low" && side !== "below")) continue;
    const name = zoneMetrics({ members: [l] }, { max: 1 })[0];
    const p = r2(l.price);
    if (!name || seen.has(`${name}|${p}`)) continue;
    seen.add(`${name}|${p}`);
    sides[side].push({ name, price: p, side });
  }
  const nearest = (list) => list.sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price)).slice(0, R.levels_per_side);
  return { version: STRUCTURE_MAP_VERSION, zones: [...listed].sort((a, b) => b.high - a.high || b.low - a.low), zones_by_chart: zonesByChart, range,
    levels_to_watch: [...nearest(sides.above), ...nearest(sides.below)] };
}
