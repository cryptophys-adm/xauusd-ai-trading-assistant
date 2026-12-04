// WORN_ZONE_OBSTACLE_MODE (owner 2026-12-04 ~10:00Z, relayed by the orchestrator, picked from options: "Worn zone bukan
// penghalang"). Since KEY_LEVEL_SET smc_ict went on (the 09:15Z bar) every short was blocked before the council while the
// short quorum read 73-79% and price kept falling: zone_ahead read "the nearest strong WORN demand zone" 0.02-0.17 ATR
// ahead (or the entry inside it), smc_zone_ahead a 15m internal demand OB 1.2-1.5 ATR ahead, room a squeeze. A zone price
// has traded into again and again is a weak wall, not a stop sign.
//
// The worn mark is the zone typing's (src/zone-types.mjs freshnessOf: touches on the 40 closed 15m bars before the
// decision bar, within 0.15 x ATR(1H), 3 bars apart; 3 touches = "worn"), read where it already lives:
//   key-level zones   z.ds.freshness (the Z0 typing of the "all" set; KEY_LEVEL_SET's smc_ict zones carry the same mark),
//                     and zone_freshness on the recorded set (aroundSet);
//   SMC order blocks  the same rule on the strategy's closed 15m bars (wornObFlags), since an OB carries no touch count of
//                     its own. An OB price CLOSED through is already gone: src/smc-structure.mjs turns it into a breaker
//                     (a close beyond its far side) or "mitigated" (the whole box traded), and smc_zone_ahead reads active
//                     OBs only. So "broken" needs nothing more here; "worn" is the part this switch adds.
//
// Under "on" a worn zone stays displayed (key_levels, the CTA, Omega's levels) but is no obstacle for:
//   zone_ahead       the nearest decisive opposing zone ahead skips worn zones (zoneAhead's skipWorn);
//   smc_zone_ahead   a worn OB never blocks (smcVerdictOf);
//   room             the squeeze's nearest key zones below and above skip worn ones (squeezeOf);
//   D2 TP1           KEY_LEVEL_SET smc_ict's TP1 choice skips worn zones (tradeLevels' skipWorn).
// A fresh or tested zone blocks exactly as before. Only decision guardrails narrow; the EA signal's own gates and Omega's
// checks (AGENTS.md rule 8) are untouched.
//
// Modes (FS1 plans row; code default "off", deployed "record"):
//   off     nothing is computed: every output is byte-equal to before this module.
//   record  the strategy carries worn_zone_obstacle { mode: "record", ob_worn }; decision.worn_zone_obstacle records,
//           price-free, which checks would flip on each side under "on" (a shadow guardrailsFor), and nothing else moves.
//   on      the rules above are in force; the rule token +worn_zone_obstacle:on restarts the mode evidence.

import { zoneTouches, freshnessOf, ZONE_RULES } from "./zone-types.mjs";

export const WORN_ZONE_OBSTACLE_VERSION = "cryptophys.worn-zone-obstacle.v1";
export const WORN_ZONE_OBSTACLE_MODES = Object.freeze(["off", "record", "on"]);
export const WORN_ZONE_OBSTACLE_RULE_TOKEN = "worn_zone_obstacle:on";
/** The checks a worn zone can decide (the record's flips are read for these only). */
export const WORN_ZONE_CHECKS = Object.freeze(["zone_ahead", "smc_zone_ahead", "room", "reward", "levels"]);

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/** WORN_ZONE_OBSTACLE_MODE: "off" (the code default) | "record" | "on"; an unknown value reads "off". */
export function wornZoneObstacleMode(env) {
  const v = String(env?.WORN_ZONE_OBSTACLE_MODE ?? "").trim().toLowerCase();
  return WORN_ZONE_OBSTACLE_MODES.includes(v) ? v : "off";
}
/** The rule version's token (src/mode-shadow.mjs): only under "on". */
export const wornZoneObstacleRuleToken = (env) => (wornZoneObstacleMode(env) === "on" ? WORN_ZONE_OBSTACLE_RULE_TOKEN : null);

/** Pure: is the rule in force on this strategy (its worn_zone_obstacle reading says "on")? */
export const wornSkipped = (strategy) => strategy?.worn_zone_obstacle?.mode === "on";

/** Pure: a zone's worn mark, wherever it carries it (a key-level zone's ds, the recorded set's zone_freshness, an OB's flag). */
export function isWornZone(z) {
  return z?.ds?.freshness === "worn" || z?.zone_freshness === "worn" || z?.worn === true;
}

/**
 * Pure: the worn flag of each SMC OB zone (`zones`, the strategy's smc_ob.zones, in order) by the typing's rule on the
 * closed 15m bars (`m15Bars`, closed at or before `now`) with the band at ZONE_RULES.touch_band_atr x ATR(1H). An OB
 * whose touches cannot be read is not worn.
 */
export function wornObFlags(zones, m15Bars, atrH1, { now = Date.now() } = {}) {
  const list = Array.isArray(zones) ? zones : [];
  if (!isNum(atrH1) || atrH1 <= 0) return list.map(() => false);
  const closed = (Array.isArray(m15Bars) ? m15Bars : []).filter((b) => isNum(b?.high) && isNum(b?.low) && (!b.close_time || Date.parse(b.close_time) <= now));
  const bars = closed.slice(-(ZONE_RULES.touch_bars + 1));
  const band = ZONE_RULES.touch_band_atr * atrH1;
  return list.map((z) => isNum(z?.low) && isNum(z?.high) && freshnessOf(zoneTouches(z.low, z.high, bars, band)) === "worn");
}

/**
 * Pure: the strategy's worn_zone_obstacle reading, or null under "off" (the strategy as before). `ob_worn`: the worn
 * flags of smc_ob.zones (wornObFlags), [] without an SMC reading.
 */
export function wornZoneObstacleReading(mode, { smcZones = null, m15Bars = [], atrH1 = null, now = Date.now() } = {}) {
  if (mode !== "record" && mode !== "on") return null;
  return { mode, ob_worn: Array.isArray(smcZones) ? wornObFlags(smcZones, m15Bars, atrH1, { now }) : [] };
}

/** Pure: the OB zones that can block under the strategy's mode (every zone unless "on"; then the ones not worn). */
export function obstacleObs(strategy, zones) {
  const list = Array.isArray(zones) ? zones : [];
  if (!wornSkipped(strategy)) return list;
  const flags = Array.isArray(strategy?.worn_zone_obstacle?.ob_worn) ? strategy.worn_zone_obstacle.ob_worn : [];
  return list.filter((z, i) => flags[i] !== true && z?.worn !== true);
}

/**
 * Pure: decision.worn_zone_obstacle (price-free), or null under "off". `checks` and `shadowChecks` are each side's
 * guardrail checks ({ long: [{ id, pass }], short: [...] }) as decided and as "on" would decide them; `counts` how many
 * worn zones the recorded set and the OBs hold. flips: per side, the check ids whose pass would change, each with its
 * direction ("pass" when a failing check would pass, "fail" the other way); would_change: a side's allowed changes (every
 * check passing today against under "on"), so a flip that leaves another failing check in place is not a change.
 */
export function wornZoneObstacleRecord({ mode, checks = null, shadowChecks = null, counts = null } = {}) {
  if (mode !== "record" && mode !== "on") return null;
  const out = { version: WORN_ZONE_OBSTACLE_VERSION, mode, ...(counts ? { worn: counts } : {}) };
  if (mode !== "record" || !checks || !shadowChecks) return out;
  const flipsOf = (live, shadow) => {
    const by = new Map((shadow || []).map((c) => [c.id, c.pass]));
    const f = [];
    for (const c of live || []) if (by.has(c.id) && by.get(c.id) !== c.pass) f.push({ check: c.id, to: by.get(c.id) ? "pass" : "fail" });
    for (const c of shadow || []) if (!(live || []).some((x) => x.id === c.id)) f.push({ check: c.id, to: c.pass ? "pass" : "fail" });
    return f;
  };
  const allowed = (list) => (list || []).every((c) => c.pass);
  const long = flipsOf(checks.long, shadowChecks.long), short = flipsOf(checks.short, shadowChecks.short);
  const now = { long: allowed(checks.long), short: allowed(checks.short) }, on = { long: allowed(shadowChecks.long), short: allowed(shadowChecks.short) };
  return { ...out, flips: { long, short }, allowed: now, allowed_on: on, would_change: now.long !== on.long || now.short !== on.short };
}
