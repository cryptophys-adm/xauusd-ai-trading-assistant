// SM1, the structure map (the owner, 2026-12-04, relayed by the orchestrator: "jangan bawa nama smc/ict di post. gunakan
// seperti di market structure supply/demand, Order Block, Demand/Supply Breaker. Area to watch premium/discount. Pada area
// tersebut baru validasi dengan info dari key level lama: eqh, eql, swing high low, camarilla dan lainnya seperti di key
// level sebelumnya. Jadi smc/ict market structure sebagai primary lalu key level versi lama sebagai validasi.").
//
// Display and public only (the public analysis CTA posts from): no decision, plan, guardrail or switch reads it, and it
// adds nothing to the decision record or to buildStrategy's output.
//
// PRIMARY: the market-structure zones (KEY_LEVEL_SET's set, src/key-level-set.mjs smcIctSet: order blocks, breakers,
//   fair value gaps of the latest structure shift, and supply/demand boxes an order block confirms, on 15m, 1H, 4H and 1D),
//   each at its own band (never the intersection the engine's confluence uses), per chart.
// VALIDATION: the names of the old Key Level Agent's levels (the full reading: swing highs and lows, Camarilla, pivots,
//   previous day/week, round numbers, Fibonacci, VWAP, value area, ...) and the set's untaken liquidity (equal highs and
//   lows, previous day/week highs and lows) that sit on the zone (within STRUCTURE_MAP_RULES.validator_tol_atr x
//   ATR(1H) of its band). Names only, deduplicated, at most STRUCTURE_MAP_RULES.max_validators, the higher timeframe
//   first, then the heavier. A zone with no validator is not listed.
// PREMIUM / DISCOUNT: each chart's dealing range (src/market-structure.mjs dealingRanges: the swing tier's trailing leg of
//   the set's own series);
//   a zone above its chart's equilibrium (the range's midpoint) is "premium", below "discount", across it "equilibrium".
//   Per chart only the price's location is published (pd_of_price), never the range's prices.
import { zoneMetrics } from "./public-analysis.mjs";

export const STRUCTURE_MAP_VERSION = "cryptophys.structure-map.v1";
export const STRUCTURE_MAP_RULES = Object.freeze({ validator_tol_atr: 0.1, max_validators: 4 });
/** The set's timeframe -> the public chart name, highest first. */
export const STRUCTURE_MAP_CHARTS = Object.freeze({ "1D": "D1", "4H": "H4", "1H": "H1", "15m": "15m" });
const STRUCTURE_KEY = Object.freeze({ D1: "d1", H4: "h4", H1: "h1", "15m": "m15" });
const PD = new Set(["premium", "equilibrium", "discount"]);
// The old reading's own order blocks and FVGs are the structure itself, not a validation of it.
const NOT_VALIDATORS = new Set(["fvg", "order block"]);
const NAMED = Object.freeze({ PDH: "previous day high", PDL: "previous day low", PWH: "previous week high", PWL: "previous week low" });
const TF_TAG = Object.freeze({ "15m": "15m", "1H": "1H", "4H": "4H", "1D": "daily", "1W": "weekly" });

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (x) => Math.round(x * 100) / 100;
const band = (z) => z && isNum(z.low) && isNum(z.high) && z.low > 0 && z.low <= z.high;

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
 * Pure: the validator names of `zone` from the old reading's members (`reading.zones[].members`: { price, label, kind,
 * weight }) and the set's liquidity targets (`liquidity`: { low, high, kind, tf }) within `tol` of its band.
 */
export function validatorsOf(zone, { reading = null, liquidity = [], tol = 0, max = STRUCTURE_MAP_RULES.max_validators } = {}) {
  if (!band(zone)) return [];
  const lo = zone.low - tol, hi = zone.high + tol;
  const found = [];
  for (const c of Array.isArray(reading?.zones) ? reading.zones : []) {
    for (const m of Array.isArray(c?.members) ? c.members : []) {
      if (!isNum(m?.price) || m.price < lo || m.price > hi || NOT_VALIDATORS.has(m.kind) || typeof m.label !== "string") continue;
      found.push({ label: m.label, rank: nameRank(m.label), weight: isNum(m.weight) ? m.weight : 0 });
    }
  }
  for (const l of Array.isArray(liquidity) ? liquidity : []) {
    if (!band(l) || l.high < lo || l.low > hi) continue;
    const label = NAMED[l.kind] ?? (l.kind === "EQH" || l.kind === "EQL" ? `${TF_TAG[l.tf] ?? ""} ${l.kind}`.trim() : null);
    if (label) found.push({ label, rank: nameRank(label) || (l.tf === "1W" ? 5 : l.tf === "1D" ? 4 : 0), weight: 2 });
  }
  found.sort((a, b) => b.rank - a.rank || b.weight - a.weight);
  // The public metric names (src/public-analysis.mjs zoneMetrics: never a price, never a trade word), with no SMC/ICT naming.
  return zoneMetrics({ members: found.filter((f) => !/\b(smc|ict)\b/i.test(f.label)) }, { max });
}

/**
 * Pure: the structure map, or null without the set's zones. `set`: smcIctSet's ({ zones, liquidity_targets });
 * `reading`: the Key Level Agent's full reading (every family); `ranges`: dealingRanges's ({ d1, h4, h1, m15 },
 * each { mid, location } or null); `atrH1`: ATR(1H) on the same scale. Prices to 2 decimals, as every public price.
 *   { version, zones: [{ chart, type, name, side, low, high, strength, freshness, pd, validators }] (highest first),
 *     zones_by_chart: { D1, H4, H1, "15m" } (the same zones, per chart), range: { <chart>: { pd_of_price } } }
 */
export function structureMap({ set = null, reading = null, ranges = null, atrH1 = null } = {}) {
  if (!Array.isArray(set?.zones)) return null;
  const tol = isNum(atrH1) && atrH1 > 0 ? STRUCTURE_MAP_RULES.validator_tol_atr * atrH1 : 0;
  const zones = [];
  for (const z of set.zones) {
    const chart = STRUCTURE_MAP_CHARTS[z?.tf];
    const t = structureType(z?.basis, z?.side);
    if (!chart || !t || !band(z)) continue;
    const validators = validatorsOf(z, { reading, liquidity: set.liquidity_targets, tol });
    if (!validators.length) continue;
    const fresh = z.ds?.freshness ?? z.freshness;
    zones.push({
      chart, type: t.type, name: `${chart} ${t.name}`, side: z.side, low: r2(z.low), high: r2(z.high),
      strength: ["weak", "medium", "strong"].includes(z.ds?.strength ?? z.strength) ? (z.ds?.strength ?? z.strength) : null,
      freshness: ["fresh", "tested", "worn"].includes(fresh) ? fresh : null,
      pd: pdOf(z, ranges?.[STRUCTURE_KEY[chart]]), validators
    });
  }
  zones.sort((a, b) => b.high - a.high || b.low - a.low);
  const zonesByChart = {}, range = {};
  for (const chart of Object.values(STRUCTURE_MAP_CHARTS)) {
    zonesByChart[chart] = zones.filter((z) => z.chart === chart);
    const loc = ranges?.[STRUCTURE_KEY[chart]]?.location;
    range[chart] = { pd_of_price: PD.has(loc) ? loc : null };
  }
  return { version: STRUCTURE_MAP_VERSION, zones, zones_by_chart: zonesByChart, range };
}
