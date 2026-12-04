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
// A fresh or tested zone blocks exactly as before, with one exemption (the owner, 2026-12-04 ~10:45Z, picked from options:
// "Pengecualian trend kuat"): on a side whose weighted quorum share is at least TREND_EXEMPT_SHARE (0.70), a 15m
// internal-tier order block or zone ahead does not block that side either (zone_ahead, smc_zone_ahead and room). A
// swing-tier zone, any 1H, 4H, daily or weekly zone, and every fresh zone under a weaker quorum still block. Internal:
// an SMC OB's own tier (smc_ob.zones); a key zone of KEY_LEVEL_SET smc_ict whose box is a 15m internal-tier OB or breaker
// (smcIctSet's internal_15m). A zone of the "all" set has no tier, so it is never exempt. Only decision guardrails narrow; the EA signal's own gates and Omega's
// checks (AGENTS.md rule 8) are untouched.
//
// Modes (FS1 plans row; code default "off", deployed "record"):
//   off     nothing is computed: every output is byte-equal to before this module.
//   record  the strategy carries worn_zone_obstacle { mode: "record", ob_worn, internal_zones }; decision.worn_zone_obstacle
//           records, price-free, which checks would flip on each side under "on" and why ("worn" when the worn rule alone
//           flips it, "trend_exempt" when only the exemption does: two shadow guardrailsFor), and nothing else moves.
//   on      the rules above are in force; the rule token +worn_zone_obstacle:on restarts the mode evidence.

import { zoneTouches, freshnessOf, ZONE_RULES } from "./zone-types.mjs";
import { overlayChecks } from "./key-level-set.mjs";

export const WORN_ZONE_OBSTACLE_VERSION = "cryptophys.worn-zone-obstacle.v1";
export const WORN_ZONE_OBSTACLE_MODES = Object.freeze(["off", "record", "on"]);
export const WORN_ZONE_OBSTACLE_RULE_TOKEN = "worn_zone_obstacle:on";
/** The checks a worn zone can decide (the record's flips are read for these only). */
export const WORN_ZONE_CHECKS = Object.freeze(["zone_ahead", "smc_zone_ahead", "room", "reward", "levels"]);
/** The trend exemption's quorum: the side's weighted share at least this (owner 2026-12-04, "Pengecualian trend kuat"). */
export const TREND_EXEMPT_SHARE = 0.7;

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
export function wornZoneObstacleReading(mode, { smcZones = null, m15Bars = [], atrH1 = null, now = Date.now(), internalZones = [] } = {}) {
  if (mode !== "record" && mode !== "on") return null;
  return { mode, ob_worn: Array.isArray(smcZones) ? wornObFlags(smcZones, m15Bars, atrH1, { now }) : [], internal_zones: Array.isArray(internalZones) ? internalZones : [] };
}

/**
 * Pure: the strategy with the trend exemption's sides marked from the decision's quorum (trend_exempt { long, short }:
 * the side's weighted share at least TREND_EXEMPT_SHARE), under "on" only; the strategy itself otherwise.
 * `exempt: false` marks no side (the record's worn-only arm).
 */
export function withQuorum(strategy, quorum, { exempt = true } = {}) {
  if (!wornSkipped(strategy)) return strategy;
  const at = (x) => exempt && isNum(x) && x >= TREND_EXEMPT_SHARE;
  return { ...strategy, worn_zone_obstacle: { ...strategy.worn_zone_obstacle, trend_exempt: { long: at(quorum?.long_share), short: at(quorum?.short_share) } } };
}
/** Pure: is a side (dir 1 long, -1 short) trend-exempt on this strategy (withQuorum marked it, under "on")? */
export const trendExempt = (strategy, dir) => wornSkipped(strategy) && strategy?.worn_zone_obstacle?.trend_exempt?.[dir > 0 ? "long" : "short"] === true;

const r2 = (v) => Math.round(v * 100) / 100;
/** Pure: a zone is a 15m internal-tier one (an SMC OB's own tier and timeframe, or a key zone listed in internal_zones). */
export function isInternal15(z, strategy) {
  if (z?.tf === "15" || z?.tf === "15m") { if (z.tier === "internal") return true; if (z.tier === "swing") return false; }
  if (!isNum(z?.low) || !isNum(z?.high)) return false;
  const list = Array.isArray(strategy?.worn_zone_obstacle?.internal_zones) ? strategy.worn_zone_obstacle.internal_zones : [];
  return list.some((x) => x.low === r2(z.low) && x.high === r2(z.high));
}

/**
 * Pure: zoneAhead's skip predicate for a side under "on" (a worn zone; on a trend-exempt side also a 15m internal-tier
 * zone), or null when nothing is skipped.
 */
export function zoneSkip(strategy, dir) {
  if (!wornSkipped(strategy)) return null;
  const exempt = trendExempt(strategy, dir);
  return (z) => isWornZone(z) || (exempt && isInternal15(z, strategy));
}

/**
 * Pure: the OB zones that can block a side under the strategy's mode (every zone unless "on"; then the ones not worn and,
 * on a trend-exempt side, not a 15m internal-tier OB).
 */
export function obstacleObs(strategy, zones, dir = 0) {
  const list = Array.isArray(zones) ? zones : [];
  if (!wornSkipped(strategy)) return list;
  const flags = Array.isArray(strategy?.worn_zone_obstacle?.ob_worn) ? strategy.worn_zone_obstacle.ob_worn : [];
  const exempt = trendExempt(strategy, dir);
  return list.filter((z, i) => flags[i] !== true && z?.worn !== true && !(exempt && z?.tf === "15" && z?.tier === "internal"));
}

/**
 * Pure: decision.worn_zone_obstacle (price-free), or null under "off". `checks` and `shadowChecks` are each side's
 * guardrail checks ({ long: [{ id, pass }], short: [...] }) as decided and as "on" would decide them; `counts` how many
 * worn zones the recorded set and the OBs hold. flips: per side, the check ids whose pass would change, each with its
 * direction ("pass" when a failing check would pass, "fail" the other way); would_change: a side's allowed changes (every
 * check passing today against under "on"), so a flip that leaves another failing check in place is not a change.
 */
export function wornZoneObstacleRecord({ mode, checks = null, shadowChecks: rawShadow = null, wornChecks: rawWorn = null, counts = null, trendExempt: te = null } = {}) {
  // Each arm over the live checks (overlayChecks): a check assess adds after guardrailsFor (the AMD manipulation hold)
  // keeps its live result in both arms, so allowed_on and would_change read only what the rule changes.
  const shadowChecks = overlayChecks(checks, rawShadow), wornChecks = overlayChecks(checks, rawWorn);
  if (mode !== "record" && mode !== "on") return null;
  const out = { version: WORN_ZONE_OBSTACLE_VERSION, mode, ...(counts ? { worn: counts } : {}), ...(te ? { trend_exempt: te } : {}) };
  if (mode !== "record" || !checks || !shadowChecks) return out;
  const passOf = (list, id) => { const c = (list || []).find((x) => x.id === id); return c ? c.pass : null; };
  // reason: "worn" when the worn rule alone (wornChecks, the arm without the exemption) already flips the check,
  // "trend_exempt" when only the exemption does.
  const flipsOf = (live, shadow, wornOnly) => {
    const f = [];
    const ids = [...new Set([...(live || []).map((c) => c.id), ...(shadow || []).map((c) => c.id)])];
    for (const id of ids) {
      const a = passOf(live, id), b = passOf(shadow, id);
      if (b === null || a === b) continue;
      const w = wornOnly ? passOf(wornOnly, id) : b;
      f.push({ check: id, to: b ? "pass" : "fail", reason: w === b && w !== a ? "worn" : "trend_exempt" });
    }
    return f;
  };
  const allowed = (list) => (list || []).every((c) => c.pass);
  const long = flipsOf(checks.long, shadowChecks.long, wornChecks?.long), short = flipsOf(checks.short, shadowChecks.short, wornChecks?.short);
  const now = { long: allowed(checks.long), short: allowed(checks.short) }, on = { long: allowed(shadowChecks.long), short: allowed(shadowChecks.short) };
  return { ...out, flips: { long, short }, allowed: now, allowed_on: on, would_change: now.long !== on.long || now.short !== on.short };
}
