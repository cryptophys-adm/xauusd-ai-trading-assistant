// SW3 consumer 3b-1, the Key Level Agent (docs/RFC_SW3_TECHNICAL_CONFLUENCE.md §2b item 1; owner 2026-12-06: "technical
// juga beri inputan ke key level dan strategy, omega dan position/risk"). TC_KEY_LEVEL_MODE: "off" (the code default)
// computes nothing; "record" stamps decision.key_levels_confluence (price-free) and changes nothing; "on" ranks the key
// zones that sit in a confluence of n >= 2 parts first and adds a candidate level (source "confluence") for each such
// cluster no zone covers. The SMC/ICT set (KEY_LEVEL_SET) is untouched: this only ranks and adds.
//
// The clusters come from confluenceClusters (src/technical-confluence.mjs), the same picture the Technical lean reads.
// Unlike the lean, the clusters here keep the objects the speaking agents trade (no exclusions): an exclusion keeps one
// object from voting twice in the quorum; a level stays a level whoever trades it. The clusters are built before the
// agents' plans (the plans read the key zones), so the exclusions, which come from those plans, could not be read anyway.
import { zoneId } from "./technical-exclusions.mjs";

import { sw3RawMode } from "./sw3-consumers.mjs";
export const TC_KEY_LEVEL_VERSION = "cryptophys.tc-key-level.v1";
export const TC_KEY_LEVEL_MODES = Object.freeze(["off", "record", "on"]);
/** A cluster ranks or adds a level from this many agreeing parts. */
export const TC_KEY_LEVEL_MIN_N = 2;
/** "on" adds "+tc_key_level@v1" to the mode-evidence rule version (src/mode-shadow.mjs): the plans read the ranked set. */
export const TC_KEY_LEVEL_RULE_TOKEN = "tc_key_level@v1";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100;

/** TC_KEY_LEVEL_MODE: "off" (the code default), "record" or "on". */
export function tcKeyLevelMode(env) {
  const v = String(sw3RawMode(env, "TC_KEY_LEVEL_MODE") ?? "off").trim().toLowerCase();
  return TC_KEY_LEVEL_MODES.includes(v) ? v : "off";
}

const overlaps = (z, c) => z.low <= c.high && z.high >= c.low;

/** Pure: the confluence a zone sits in: the overlapping cluster with the most agreeing parts (then fewest against), or null. */
export function zoneConfluence(zone, clusters) {
  if (!zone || !isNum(zone.low) || !isNum(zone.high)) return null;
  const lo = Math.min(zone.low, zone.high), hi = Math.max(zone.low, zone.high);
  const best = (Array.isArray(clusters) ? clusters : []).filter((c) => isNum(c?.low) && isNum(c?.high) && overlaps({ low: lo, high: hi }, c))
    .sort((a, b) => b.n - a.n || a.m - b.m)[0];
  return best ? { n: best.n, m: best.m, dir: best.dir, parts_with: [...(best.parts_with ?? [])] } : null;
}

/**
 * Pure: the key levels under the confluence. Returns { key_levels, record }:
 *   key_levels  "on": the reading with every zone carrying `confluence` (or null), the zones in a cluster of n >= 2 first
 *               (stable: the agent's own order otherwise), then one candidate level per cluster of n >= 2 that no zone
 *               covers ({ low, high, price, candidate: true, source: "confluence", role, confluence }); otherwise the
 *               reading unchanged (the same object);
 *   record      the price-free stamp: { version, mode, status, zones: [{ id, n, m, dir, parts_with }] (zones in a cluster),
 *               first: [ids ranked first], added: [{ n, m, dir, parts_with, width_atr, distance_atr }] }.
 * `price` is the side of an added level (support below, resistance above, "at price" inside); `atr` the record's widths.
 */
export function keyLevelsWithConfluence(keyLevels, clusters, { mode = "record", price = null, atr = null } = {}) {
  const zones = Array.isArray(keyLevels?.zones) ? keyLevels.zones : [];
  const cs = (Array.isArray(clusters) ? clusters : []).filter((c) => isNum(c?.low) && isNum(c?.high));
  const status = !cs.length ? "no_cluster" : "ok";
  const tagged = zones.map((z) => ({ z, c: zoneConfluence(z, cs) }));
  const strong = (c) => Boolean(c) && c.dir !== 0 && c.n >= TC_KEY_LEVEL_MIN_N;
  const first = tagged.filter((t) => strong(t.c));
  const rest = tagged.filter((t) => !strong(t.c));
  const covered = (c) => zones.some((z) => isNum(z?.low) && isNum(z?.high) && overlaps({ low: Math.min(z.low, z.high), high: Math.max(z.low, z.high) }, c));
  const adds = cs.filter((c) => c.dir !== 0 && c.n >= TC_KEY_LEVEL_MIN_N && !covered(c));
  const width = (c) => (isNum(atr) && atr > 0 ? r2((c.high - c.low) / atr) : null);
  const dist = (c) => (isNum(atr) && atr > 0 && isNum(price) ? r2((price >= c.low && price <= c.high ? 0 : Math.min(Math.abs(price - c.low), Math.abs(price - c.high))) / atr) : null);
  const conf = (c) => ({ n: c.n, m: c.m, dir: c.dir, parts_with: [...(c.parts_with ?? [])] });
  const record = {
    version: TC_KEY_LEVEL_VERSION, mode, status,
    zones: tagged.filter((t) => t.c).map((t) => ({ id: zoneId(t.z), ...t.c })),
    first: first.map((t) => zoneId(t.z)),
    added: adds.map((c) => ({ ...conf(c), width_atr: width(c), distance_atr: dist(c) }))
  };
  if (mode !== "on") return { key_levels: keyLevels, record };
  const role = (c) => (!isNum(price) ? (c.dir > 0 ? "support" : "resistance") : price > c.high ? "support" : price < c.low ? "resistance" : "at price");
  const added = adds.map((c) => ({ low: r2(c.low), high: r2(c.high), price: r2((c.low + c.high) / 2), candidate: true, source: "confluence", role: role(c), confluence: conf(c) }));
  const ranked = [...first, ...rest].map((t) => ({ ...t.z, confluence: t.c }));
  return { key_levels: { ...keyLevels, zones: [...ranked, ...added] }, record };
}
