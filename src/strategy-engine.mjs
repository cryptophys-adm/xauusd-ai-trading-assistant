// Strategy engine (owner decision 2026-11-06): the trading decision is the consensus of ALL
// agents across the timeframes, not the three-model H1 chain, and it states its key levels and
// reward-to-risk. Deterministic: no model call.
//
// Top-down, as a discretionary multi-timeframe trader works:
//   D1  macro trend      the D1 War Room: every agent's bias, confidence weighted
//   4H  intraday trend   the 4H War Room
//   1H  setup            the 1H War Room, aligned with the trend; GMI and Prophet vetoes
//   15m structure        the 15m War Room must not lean against it; price at a key level
//   5m  entry trigger    a VERIFIED 5m Prophet confirmation (or the 15m Prophet confirmation)
//                        (owner decision 2026-11-08: the engine is evaluated at every closed 5m
//                        bar, with that bar's confirmation and close, not only at the 15m close)
// Key levels come from the HUD snapshots, which are computed from closed bars: Camarilla 1H, 4H,
// daily and weekly, the daily and weekly CPR, the 1H value area and the recent 15m swing. The
// stop sits beyond the next level against the trade, the targets are the next levels with it, and
// BUY or SELL needs a reward-to-risk of at least MIN_RRR to the final target.
//
// Advisory only: no orders, no position size, no broker. The H1 chain stays one input (its
// decision is the 1H Desk's view inside the 1H room) and is reported beside the engine's decision.
import { slLiquidityBuffered } from "./execution-gating.mjs";
import { ictSetupMode } from "./ict-setup.mjs";
import { mssWitnessMode } from "./mss-witness.mjs";
import { readTimeframeThread } from "./timeframe-threads.mjs";
import { feedLabel } from "./feed.mjs";
import { readWarRoom } from "./war-room.mjs";
import { readNewsDaily } from "./news-daily.mjs";
import { loadHudSnapshot } from "./hud-store.mjs";
import { KEY_LEVEL_SET_MODES, KEY_LEVEL_SET_RULES, keyLevelSetMode, smcIctSet, filteredReading, d2Target, keyLevelSetSummary, klsInForce } from "./key-level-set.mjs";
import { confluenceReading, confluenceInternal } from "./key-level-confluence.mjs";
import { WORN_ZONE_OBSTACLE_MODES, wornZoneObstacleMode, wornZoneObstacleReading, wornSkipped, isWornZone, trendExempt, isInternal15, zoneSkip } from "./worn-zone-obstacle.mjs";
import { buildKeyLevels, buildKeyLevelsWithHarmonic, keyLevelsByChart, keyLevelFamiliesModes, BROKER_LIQUIDITY_FAMILY } from "./key-level-agent.mjs";
import { harmonicPrzLevelMode, harmonicPrzScan, harmonicMicroOf, harmonicPrzCautions } from "./harmonic-prz-levels.mjs";
import { harmonicNavInputs, navTargetLevels } from "./harmonic-nav.mjs";
import { harmonic1mInputs, harmonic1mLevels, harmonic1mPrzMode } from "./harmonic-1m-prz.mjs";
import { readLiquidityState, liquidityConditionsOn } from "./liquidity-lens.mjs";
import { readLensState, lensKnobs } from "./lens-policy.mjs";
import { chartPatternsMode } from "./projection-agent.mjs";
import { readPatternCalibration } from "./pattern-calibration.mjs";
import { eventRisk, eventCaution, gatedEvents } from "./econ-calendar.mjs";
import { recentReleases } from "./econ-releases.mjs";
import { verifiedM5Confirmation } from "./m5-verification.mjs";
import { marketStructure, dealingRanges } from "./market-structure.mjs";
import { structureMap } from "./structure-map.mjs";
import { setupType } from "./level-readers.mjs";
import { orderImbalance } from "./producer/m5-orderbook.mjs";
import { orbLevelsMode, orbLevelsModes } from "./opening-range.mjs";
import { smcZoneAheadMode, smcObInputs, smcObLevels, smcObReading } from "./smc-zone-ahead.mjs";
import { readAlLevels, alRawLevels, closeAtOrBefore } from "./al-levels.mjs";
import { readKlsAl, klsAlPlan, klsAlCarry } from "./kls-algo-labs.mjs";
import { keyLevelZoneTypesMode, zoneWords, typedZones, withZoneAhead, zoneSourcesList, zoneSourcesOffMode, zoneSourcesModes, sdLevelsMode, sdLevelsModes, sdModeOf } from "./zone-types.mjs";

export const STRATEGY_VERSION = "cryptophys.strategy-engine.v1";
export const TREND_WEIGHTS = Object.freeze({ D1: 0.5, H4: 0.5 });
export const ALIGNMENT_WEIGHTS = Object.freeze({ D1: 0.3, H4: 0.3, H1: 0.25, M15: 0.15 });
export const MIN_RRR = 1.5;
export const MIN_CONFIDENCE = 0.4;
const LEAN = 0.15; // a lean inside +-LEAN is neutral
/**
 * The engine's thresholds. buildStrategy takes them as `params` (default: these), so the A8 tuning
 * replay (src/strategy-replay.mjs) can recompute a stored hour with a candidate set. The live engine
 * always uses these values; changing one is an owner PR.
 */
export const STRATEGY_PARAMS = Object.freeze({ min_rrr: MIN_RRR, min_confidence: MIN_CONFIDENCE, lean: LEAN, strong_h1: 0.3, near_atr: 0.35 });
const PERIOD_MS = { D1: 86_400_000, H4: 14_400_000, H1: 3_600_000, M15: 900_000 };
const LAYER = {
  D1: { label: "D1", role: "Macro" },
  H4: { label: "4H", role: "Intraday" },
  H1: { label: "1H", role: "Setup" },
  M15: { label: "15m", role: "Location" },
  M5: { label: "5m", role: "Trigger" }
};

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const sideOf = (v) => (!isNum(v) || Math.abs(v) < LEAN ? "NEUTRAL" : v > 0 ? "BULLISH" : "BEARISH");
const dirOf = (s) => (s === "BUY" || s === "BULLISH" ? 1 : s === "SELL" || s === "BEARISH" ? -1 : 0);
const word = (v) => (!isNum(v) ? "no data" : Math.abs(v) < LEAN ? "neutral" : `${Math.abs(v) < 0.4 ? "slightly " : Math.abs(v) >= 0.7 ? "strongly " : ""}${v > 0 ? "bullish" : "bearish"}`);
const fmt = (p) => (isNum(p) ? p.toFixed(2) : "n/a");

/**
 * Confidence-weighted mean direction of the agents that spoke, in [-1, 1], or null. Each agent's
 * direction is its bias (owner decision 2026-11-06: the action is mostly WAIT without a
 * confirmation, the bias carries the lean); openings stored before the bias existed use the action.
 */
export function roomLean(openings) {
  const ok = (openings || []).filter((o) => o?.status === "ok" && isNum(o.confidence));
  const w = ok.reduce((sum, o) => sum + o.confidence, 0);
  return ok.length && w > 0 ? r2(ok.reduce((sum, o) => sum + dirOf(o.bias || o.stance) * o.confidence, 0) / w) : null;
}

/** Average true range of closed candles ({ high, low, close }), or null. */
export function atr(candles, n = 14) {
  const c = (candles || []).filter((b) => isNum(b?.high) && isNum(b?.low) && isNum(b?.close));
  if (c.length < 2) return null;
  const tr = [];
  for (let i = 1; i < c.length; i++) tr.push(Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close)));
  const last = tr.slice(-n);
  return last.reduce((s, v) => s + v, 0) / last.length;
}

/** A room's layer: the confidence-weighted lean of every agent that spoke, its decision and bias. */
function roomLayer(key, room, now) {
  const at = room?.bar_close ?? room?.bar_time ?? null;
  const c = room?.conclusion?.status === "ok" ? room.conclusion : null;
  let lean = room ? roomLean(room.openings) : null;
  if (lean == null && c?.bias) lean = dirOf(c.bias) * (isNum(c.confidence) ? c.confidence : 0.5);
  const agents = (room?.openings || []).filter((o) => o?.status === "ok").length;
  return {
    key, ...LAYER[key], available: lean != null, lean: r2(lean), side: sideOf(lean), agents,
    decision: c?.stance ?? null, bias: c?.bias ?? null, at,
    stale: Boolean(at && now - Date.parse(at) > 2 * PERIOD_MS[key])
  };
}

/**
 * Entry, stop and targets for a direction (+1 long, -1 short) from the price, the key level zones
 * ({ low, high, price, label, major }; a plain level is a zone of zero width) and the 1H ATR.
 * - At a zone with the trade (price inside it or within 0.35 ATR of it, or inside a demand or
 *   supply zone of the 15m HUDs): the entry is the price. Otherwise the planned entry is the
 *   near edge of the nearest zone with the trade (a pullback).
 * - The stop sits beyond the far edge of the first zone against the trade at least 0.5 ATR from
 *   the entry, padded by 0.2 ATR; without one, or beyond 2.5 ATR, it is 1.5 ATR.
 * - The targets are the near edges of the next two MAJOR zones (Key Level Agent candidates), each
 *   at least 0.5 ATR beyond the previous one, or 2R and 3R projections.
 * Z0 (recorded only): with typed zones (z.ds, KEY_LEVEL_ZONE_TYPES on) the plan also carries zone_types { entry, stop,
 * tp1, tp2 }: the words { type, strength, freshness } of the zone each came from, or null (a projection, the 1.5 ATR
 * stop, an entry at price with no key zone behind it). Its prices never change.
 */
export function tradeLevels({ dir, price, levels, atrH1, inZone = false, zoneNote = null, nearAtr = STRATEGY_PARAMS.near_atr, targetGapAtr = 0.5, keyZone = false, entryZone = false, tp1MinR = TP1_MIN_R, targets = [], skipWorn = false }) {
  if (!dir || !isNum(price) || !isNum(atrH1) || atrH1 <= 0) return null;
  const near = nearAtr * atrH1, gap = 0.5 * atrH1, pad = 0.2 * atrH1;
  // How far beyond the entry the first target must lie (0.5 ATR; scalp 0.25 ATR, owner 2026-11-12).
  const tgap = targetGapAtr * atrH1;
  const lo = (z) => (isNum(z.low) ? z.low : z.price), hi = (z) => (isNum(z.high) ? z.high : z.price);
  const nearEdge = (z) => (dir > 0 ? hi(z) : lo(z)), farEdge = (z) => (dir > 0 ? lo(z) : hi(z));
  // Zones with the trade's back to them: support for a long, resistance for a short.
  const behind = levels.filter((z) => (dir > 0 ? lo(z) <= price : hi(z) >= price)).sort((a, b) => dir * (nearEdge(b) - nearEdge(a)));
  const nearest = behind[0] ?? null;
  const atZone = nearest && price >= lo(nearest) - near && price <= hi(nearest) + near;
  const atLevel = inZone || Boolean(atZone);
  const entry = atLevel ? price : nearest ? nearEdge(nearest) : price;
  const entryNote = atZone ? `price holds at ${nearest.label}` : inZone ? (zoneNote ?? "price is inside a demand or supply zone with the trade") : nearest ? `a pullback to ${nearest.label}` : "price";
  const stopZone = levels.filter((z) => dir * (entry - farEdge(z)) >= gap).sort((a, b) => dir * (farEdge(b) - farEdge(a)))[0] ?? null;
  let stop = stopZone ? farEdge(stopZone) - dir * pad : null;
  let stopNote = stopZone ? `beyond ${stopZone.label}` : null;
  const risk0 = isNum(stop) ? Math.abs(entry - stop) : null;
  let stopFrom = stopZone;
  if (!isNum(risk0) || risk0 > 2.5 * atrH1) { stop = entry - dir * 1.5 * atrH1; stopNote = "1.5 times the 1H average range"; stopFrom = null; }
  const risk = Math.abs(entry - stop);
  const targetEdge = (z) => (dir > 0 ? lo(z) : hi(z));
  const ahead = levels.filter((z) => z.major !== false && dir * (targetEdge(z) - entry) >= tgap).sort((a, b) => dir * (targetEdge(a) - targetEdge(b)));
  // TP1-KZ (keyZone): the first target is the nearest key zone ahead, else today's nearest level; under TP1_MIN_R, no plan.
  // KEY_LEVEL_SET smc_ict (keyZone "d2", src/key-level-set.mjs): the nearest qualifying opposing zone or liquidity target
  // (`targets`) paying at least tp1MinR, nearer ones skipped; with none, the "off" target (ahead[0], else the projection).
  // WORN_ZONE_OBSTACLE_MODE "on" (skipWorn): D2's TP1 choice skips worn zones (src/worn-zone-obstacle.mjs).
  const d2Levels = skipWorn ? levels.filter((z) => !isWornZone(z)) : levels, d2Ahead = skipWorn ? ahead.filter((z) => !isWornZone(z)) : ahead;
  const t1 = keyZone === "d2" ? d2Target({ dir, entry, risk, levels: d2Levels, targets, minR: tp1MinR, edge: targetEdge }) ?? d2Ahead[0] ?? null
    : keyZone ? tp1KeyZoneOf(ahead, levels, { dir, entry, tgap, edge: targetEdge }) ?? null : ahead[0] ?? null;
  const t2 = t1
    ? ahead.find((z) => dir * (targetEdge(z) - targetEdge(t1)) >= gap && Math.abs(targetEdge(z) - entry) / risk >= 1.5) ?? null
    : null;
  const tp1 = t1 ? targetEdge(t1) : entry + dir * 2 * risk;
  if (keyZone === true && Math.abs(tp1 - entry) / risk < tp1MinR) return null;
  const tp2 = t2 ? targetEdge(t2) : entry + dir * Math.max(3 * risk, Math.abs(tp1 - entry) + risk);
  const rr = (tp) => r2(Math.abs(tp - entry) / risk);
  // EZ1 (entryZone): the band of the key zone the entry came from (at it, or a pullback to it), clipped around the entry;
  // an entry at price with no key zone behind it (a demand or supply zone of the chart plane only) has none.
  const zone = entryZone && nearest && (atZone || !atLevel) ? entryZoneOf({ dir, entry, stop, atrH1, band: [lo(nearest), hi(nearest)] }) : null;
  // Z0: the type words of the zones the entry, stop and targets came from (only with typed zones).
  const types = typedZones(levels) ? { zone_types: { entry: nearest && (atZone || !atLevel) ? zoneWords(nearest) : null, stop: zoneWords(stopFrom), tp1: zoneWords(t1), tp2: zoneWords(t2) } } : {};
  return {
    at_level: atLevel, entry: r2(entry), entry_note: entryNote,
    ...(zone ?? {}),
    stop: r2(stop), stop_note: stopNote, risk: r2(risk),
    tp1: r2(tp1), tp1_note: t1 ? t1.label : "a 2R projection",
    tp2: r2(tp2), tp2_note: t2 ? t2.label : "a projection beyond the first target",
    progressive_stop: r2(entry),
    rrr: { tp1: rr(tp1), tp2: rr(tp2) },
    ...types
  };
}

/**
 * EZ1, the entry zone (owner 2026-11-23: "decision & signal harusnya memberi nilai zone bukan exact, sehingga omega tidak
 * akan info limit through price"): beside the plan's `entry` (unchanged), the band Omega may place its limit in, on the
 * feed's scale. Switch ENTRY_ZONE_MODE "edge" (default, EZ1b) | "on" (EZ1 alone) | "off" (no zone anywhere: today's plans,
 * signals and limits).
 *   band_max_atr    a key zone's band is clipped to at most this x ATR(1H) wide, centred on the entry;
 *   structural_atr  a structural plan (sweep, breakout retest, patterns) takes the entry +/- this x ATR(1H);
 *   stop_share      the edge on the stop's side lies at most this share of the way from the entry to the stop.
 */
export const ENTRY_ZONE = Object.freeze({ band_max_atr: 0.5, structural_atr: 0.15, stop_share: 0.5 });
export function entryZoneMode(env) {
  const v = String(env?.ENTRY_ZONE_MODE ?? "edge").trim().toLowerCase();
  // EZ1b (owner 2026-11-23, "setuju"): "edge" (default) is EZ1 plus the zone's near edge when the plan's own level is
  // out of the placement band; "on" is EZ1 alone; "off" no zone at all.
  return v === "off" ? "off" : v === "on" ? "on" : "edge";
}
/**
 * Pure: the entry zone { entry_low, entry_high } around `entry` (feed scale, 2 decimals), or null. With `band` [low,
 * high] (a key zone) the band, widened to hold the entry and clipped to ENTRY_ZONE.band_max_atr x ATR(1H) centred on the
 * entry; without one, entry +/- ENTRY_ZONE.structural_atr x ATR(1H). Either way the stop's side never reaches past
 * ENTRY_ZONE.stop_share of the risk, so the zone never crosses to the stop's side. Null when no band of width remains.
 */
export function entryZoneOf({ dir, entry, stop, atrH1, band = null }) {
  if (!(dir === 1 || dir === -1) || ![entry, stop, atrH1].every(isNum) || atrH1 <= 0 || !(dir * (entry - stop) > 0)) return null;
  const half = band ? (ENTRY_ZONE.band_max_atr * atrH1) / 2 : ENTRY_ZONE.structural_atr * atrH1;
  let low = entry - half, high = entry + half;
  if (band && band.every(isNum)) { low = Math.max(low, Math.min(band[0], entry)); high = Math.min(high, Math.max(band[1], entry)); }
  const toStop = ENTRY_ZONE.stop_share * Math.abs(entry - stop);
  if (dir > 0) low = Math.max(low, entry - toStop); else high = Math.min(high, entry + toStop);
  const zl = r2(low), zh = r2(high);
  return zh > zl && zl <= r2(entry) && r2(entry) <= zh ? { entry_low: zl, entry_high: zh } : null;
}

/**
 * The squeeze guardrail (owner 2026-11-13): on unless SQUEEZE_GUARD is "off". The key's one reader (FS1 row, PR-G2.1:
 * an emergency stop that restarts the mode evidence: src/mode-shadow.mjs ruleVersionOf adds SQUEEZE_OFF_RULE while off).
 * Here, not in src/decision-engine.mjs (which re-exports it), so mode-shadow reads it without an import cycle.
 */
export function squeezeGuardEnabled(env) { return String(env?.SQUEEZE_GUARD ?? "on").trim().toLowerCase() !== "off"; }
export const SQUEEZE_OFF_RULE = "squeeze_guard:off";
/**
 * TP1 at the nearest key zone, at least 1R (owner 2026-11-23: "ok setuju, TP1 ke key zone minimal 1R, karena di
 * perjalanan position manager juga mengawal jika perlu close lebih cepat untuk mengamankan profit"; it replaces the
 * owner's 2026-11-12 scalp rule for TP1, "target di Key Level terdekat", "Tanpa batas RRR"). A key zone is a Key
 * Level Agent candidate (`key`). Switch TP1_KEY_ZONE_MODE "on" (default) | "off" (today's targets and gates).
 */
export const TP1_MIN_R = 1;
// Gating phase 2, PR-G2.5 (owner "Ok fase 2", relayed by the orchestrator; "Approve gating phase 2"): the owner's TP1 floor,
// FS1 number row TP1_MIN_R, 0.8 to 1.5R in steps of 0.1. A value outside the bounds or off a step reads as the code's
// (TP1_MIN_R, 1R). Any other value than 1 joins the rule version ("+tp1_min_r:<value>"): it moves every agent's TP1
// and the reward check in every mode, so the mode evidence restarts. Omega's 1m re-entry keeps its own 1R (REENTRY_1M).
export const TP1_MIN_R_BOUNDS = Object.freeze({ min: 0.8, max: 1.5, step: 0.1 });
export function tp1MinROf(env) {
  const raw = env?.TP1_MIN_R;
  const t = raw == null ? "" : String(raw).trim();
  const n = t === "" ? NaN : Number(t);
  const b = TP1_MIN_R_BOUNDS;
  if (!Number.isFinite(n) || n < b.min - 1e-9 || n > b.max + 1e-9) return TP1_MIN_R;
  const k = (n - b.min) / b.step;
  return Math.abs(k - Math.round(k)) < 1e-6 ? Math.round(n * 1e6) / 1e6 : TP1_MIN_R;
}
/** The rule version's token for the owner's TP1 floor: null at the code's 1R (the version as before). */
export function tp1MinRRuleToken(env) { const v = tp1MinROf(env); return v === TP1_MIN_R ? null : `tp1_min_r:${v}`; }
export function tp1KeyZoneMode(env) {
  return String(env?.TP1_KEY_ZONE_MODE ?? "on").trim().toLowerCase() === "off" ? "off" : "on";
}
/**
 * Pure: the first target under TP1-KZ: the nearest key zone (`key`) beyond the target gap, never jumped (a key zone
 * that pays under 1R is an obstacle: the caller drops the plan); without one, today's nearest level beyond the gap
 * (`ahead[0]`), else null (the projection). `levels` are every zone; `ahead` today's candidates, sorted nearest first.
 */
export function tp1KeyZoneOf(ahead, levels, { dir, entry, tgap, edge }) {
  const key = (levels || []).filter((z) => z.key === true && dir * (edge(z) - entry) >= tgap).sort((a, b) => dir * (edge(a) - edge(b)))[0];
  return key ?? ahead[0] ?? null;
}

const zoneText = (z) => `${z.candidate ? "the" : "a"} ${z.low === z.high ? z.low.toFixed(2) : `${z.low.toFixed(2)}–${z.high.toFixed(2)}`} ${z.candidate ? "key zone" : "level"} (${z.label})`;
/**
 * The Key Level Agent's zones as tradeLevels input: candidates are the major zones; with `qualified`,
 * also the zones that qualified as candidates but were left out by the cap of two per side. A typed zone
 * passes its demand/supply type (ds, Z0) along.
 */
export function zoneLevels(zones, { qualified = false } = {}) {
  return (zones || []).filter((z) => isNum(z.low) && isNum(z.high)).map((z) => ({ low: z.low, high: z.high, price: z.price, major: z.candidate === true || (qualified && z.qualified === true), key: z.candidate === true, label: zoneText(z), ...(z.ds ? { ds: z.ds } : {}) }));
}

/**
 * Squeezed between key zones (owner 2026-11-13: "jika masuk zone kejepit abstain, sehingga akan no trade",
 * then "no trade"): no entry while the nearest key zone below price and the nearest one above it are less
 * than CORRIDOR_ATR times the 1H average range apart, because neither side has room to move. Key zones
 * here are the Key Level Agent's candidates (at most two a side, the strongest; the qualified zones are
 * too dense to measure room with: production 2026-11-13, price sat at one on both sides in 22 of 22
 * decisions). A candidate price is at (within a third of the agent's tolerance, as the agent reads "at
 * price") is the place of the trade, not a wall. Without a candidate on one side there is room.
 */
export const SQUEEZE_RULE = Object.freeze({ corridor_atr: 1, min_atr: 0.5, max_atr: 1.5 });
/**
 * Pure: the room the guardrail asks for, in 1H average ranges: the learned value of the trading mode (src/room-tuning.mjs,
 * owner 2026-11-19) held inside the owner's bounds (min_atr to max_atr), else the rule's 1. The guard is never switched off.
 */
export function roomAtrOf(v) {
  const n = Number(v);
  if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return SQUEEZE_RULE.corridor_atr;
  return Math.round(Math.min(SQUEEZE_RULE.max_atr, Math.max(SQUEEZE_RULE.min_atr, n)) * 100) / 100;
}
/**
 * Pure: the corridor price stands in: { squeezed, corridor, corridor_atr, needed, below, above } (the facing
 * edges of the two zones; below and above are { low, high } or null), or null without a price or a 1H range.
 */
export function squeezeOf(strategy, { corridorAtr = SQUEEZE_RULE.corridor_atr, dir = 0 } = {}) {
  const price = strategy?.price, atr = strategy?.atr_h1;
  if (!isNum(price) || !isNum(atr) || atr <= 0) return null;
  const reach = Math.max(1, 0.3 * atr) / 3;
  // WORN_ZONE_OBSTACLE_MODE "on" (src/worn-zone-obstacle.mjs): a worn key zone is no wall of the squeeze.
  // On a trend-exempt side (`dir`, the guardrails' own) a 15m internal-tier zone is no wall either.
  const skipWorn = wornSkipped(strategy), exempt = Boolean(dir) && trendExempt(strategy, dir);
  const major = (strategy.key_levels?.zones || []).filter((z) => z?.candidate === true && isNum(z.low) && isNum(z.high) && z.low <= z.high && !(skipWorn && isWornZone(z)) && !(exempt && isInternal15(z, strategy)));
  const b = major.filter((z) => z.high < price - reach).sort((x, y) => y.high - x.high)[0] ?? null;
  const a = major.filter((z) => z.low > price + reach).sort((x, y) => x.low - y.low)[0] ?? null;
  const slim = (z) => (z ? { low: r2(z.low), high: r2(z.high) } : null);
  const needed = r2(corridorAtr * atr);
  if (!a || !b) return { squeezed: false, corridor: null, corridor_atr: null, needed, below: slim(b), above: slim(a) };
  const corridor = a.low - b.high;
  return { squeezed: corridor < corridorAtr * atr, corridor: r2(corridor), corridor_atr: r2(corridor / atr), needed, below: slim(b), above: slim(a) };
}

/** The scalp target's search (owner 2026-11-12, production 13:00 UTC): the nearest key level 0.25 ATR or more ahead, qualified zones included. */
export const SCALP_TARGET = Object.freeze({ targetGapAtr: 0.25, qualified: true });

/**
 * The plan for a direction chosen elsewhere (owner decision 2026-11-09: the H1 decision is the 1H War
 * Room's quorum; its prices come from here). The same tradeLevels as the strategy, on the strategy's
 * price, 1H ATR and Key Level Agent zones; the strategy's own location (at a level, or inside a
 * demand or supply zone) counts only when the strategy points the same way. Null without a price,
 * an ATR or a direction.
 */
export function planForDirection(strategy, dir, { scalp = false, keyZone = false, entryZone = false, slBuffer = null, tp1MinR = TP1_MIN_R } = {}) {
  if (!strategy || !(dir === 1 || dir === -1)) return null;
  const sameWay = (strategy.direction === "LONG" && dir > 0) || (strategy.direction === "SHORT" && dir < 0);
  const setupNote = sameWay && strategy.setup?.type && strategy.setup.type !== "none" ? `${strategy.setup.type === "continuation_pullback" ? "a pullback with the trend" : "a stretched sweep into liquidity"}: ${(strategy.setup.evidence || []).join(", ")}` : null;
  // KEY_LEVEL_SET smc_ict: the strategy carries the filtered set; TP1 by D2 whatever keyZone says (src/key-level-set.mjs).
  const d2 = klsInForce(strategy.key_level_set?.mode);
  const kzArgs = d2 ? { keyZone: "d2", tp1MinR, targets: strategy.key_levels?.liquidity_targets ?? [], ...(wornSkipped(strategy) ? { skipWorn: true } : {}) } : keyZone ? { keyZone: true, tp1MinR } : {};
  const plan = tradeLevels({ dir, price: strategy.price, levels: zoneLevels(strategy.key_levels?.zones, { qualified: scalp && SCALP_TARGET.qualified }), atrH1: strategy.atr_h1, inZone: Boolean(sameWay && strategy.plan?.at_level), zoneNote: setupNote, ...(scalp ? { targetGapAtr: SCALP_TARGET.targetGapAtr } : {}), ...kzArgs, ...(entryZone ? { entryZone: true } : {}) });
  // Z0 (recorded only): the nearest decisive opposing zone ahead, last, on the final entry and stop (src/zone-types.mjs).
  const skip = zoneSkip(strategy, dir);
  const out = withZoneAhead(plan, strategy, dir, skip ? { skip } : {});
  // RFC2c (SL_LIQUIDITY_BUFFER_MODE "on" only; src/execution-gating.mjs): the stop moved beyond an open liquidity pool it
  // sits just inside, the RRR recomputed. `slBuffer` ({ pools, atrH1 }) is passed only under "on": otherwise the plan as before.
  const final = slBuffer ? slLiquidityBuffered(out, dir, slBuffer) : out;
  // KEY_LEVEL_SET algo_labs (src/kls-algo-labs.mjs): the zones, entry and stop as above; TP1 at the nearest Algo Labs target
  // in [TP1_MIN_R, 3R] of this plan's own risk, else this plan's TP1 (stamped as a fall-back). Any other mode: as before.
  const kal = strategy.key_level_set?.mode === "algo_labs" ? strategy.key_level_set.algo_labs : null;
  return kal ? klsAlPlan(final, dir, kal, { tp1MinR: kal.tp1_min_r ?? tp1MinR, atrH1: strategy.atr_h1 }).plan : final;
}

/**
 * The plan for the H1 decision from the 1-hour chart only (owner decisions 2026-11-09: independent
 * timeframes): the Key Level Agent's zones built from the 1H HUD snapshot and the closed 1H bars, the
 * 1H ATR and the last 1H close. No other chart's levels, no other room. Null without price or ATR.
 */
export function ownTimeframePlan({ snapshot = null, bars = [], modes = null } = {}, dir) {
  if (!(dir === 1 || dir === -1)) return null;
  const closed = (bars || []).filter((b) => isNum(b?.close));
  const price = closed.at(-1)?.close ?? snapshot?.huds?.interstellar_eyes?.fields?.close ?? null;
  const atrH1 = atr(closed);
  if (!isNum(price) || !isNum(atrH1)) return null;
  // CHART_PATTERNS_MODE "off" leaves the 1H chart patterns out of this plan's zones too (Track A PR 1 review).
  // KEY_LEVEL_ZONE_TYPES "off" leaves this plan's zones untyped too (Z0; the plan then carries no zone_types);
  // ZONE_SOURCES_OFF leaves those sources out of its typing (Z1a).
  const reading = buildKeyLevels({ snapshots: { "60": snapshot }, bars: { H1: closed }, price, atrH1, patterns: modes?.chartPatterns === "off" ? "off" : "on", zoneTypes: modes?.zoneTypes === "off" ? "off" : "on", zoneSourcesOff: zoneSourcesList(modes?.zoneSourcesOff) });
  const plan = tradeLevels({ dir, price, levels: zoneLevels(reading.zones), atrH1 });
  return plan ? { ...plan, source: "1H chart only", reference_price: r2(price), atr_h1: r2(atrH1) } : null;
}

/** Loads the 1-hour chart's own inputs for ownTimeframePlan. */
export async function loadOwnTimeframePlanInputs(env) {
  let snapshot = null;
  try { snapshot = await loadHudSnapshot(env, { timeframe: "60" }); } catch { snapshot = null; }
  const bars = await seriesCandles(env, "1h");
  return { snapshot, bars: bars.slice(-60), modes: { chartPatterns: chartPatternsMode(env), zoneTypes: keyLevelZoneTypesMode(env), ...zoneSourcesModes(env) } };
}

/** Vetoes and cautions for a direction from the 1H and 15m HUD snapshots, the news and the economic calendar. */
export function compositeSentimentLocal({ news = null, macro = null, newsLean = null, macroScore = null } = {}) {
  let nl = isNum(newsLean) ? newsLean : null;
  if (nl == null && news) {
    if (isNum(news.lean)) nl = news.lean;
    else if (news.counts) {
      const c = news.counts;
      const b = Number(c.bullish) || 0, s = Number(c.bearish) || 0, n = Number(c.neutral) || 0;
      if (b + s + n) nl = (b - s) / (b + s + n);
    } else if (news?.tldr?.status === "ok") {
      nl = (news.tldr.stance === "BUY" || news.tldr.stance === "BULLISH" ? 1 : news.tldr.stance === "SELL" || news.tldr.stance === "BEARISH" ? -1 : 0) * (isNum(news.tldr.confidence) ? news.tldr.confidence : 0.5);
    }
  }
  let ms = isNum(macroScore) ? macroScore : null;
  if (ms == null && macro) {
    const mc = macro?.conclusion?.status === "ok" ? macro.conclusion : macro?.conclusion ?? null;
    if (mc && isNum(mc.confidence)) ms = (mc.bias === "BULLISH" || mc.bias === "BUY" ? 1 : mc.bias === "BEARISH" || mc.bias === "SELL" ? -1 : 0) * mc.confidence;
    else if (isNum(macro.lean)) ms = macro.lean;
    else if (isNum(macro.score)) ms = macro.score;
  }
  const parts = [];
  if (isNum(nl)) parts.push({ v: nl, w: 0.5 });
  if (isNum(ms)) parts.push({ v: ms, w: 0.5 });
  if (!parts.length) return null;
  const tw = parts.reduce((s, p) => s + p.w, 0);
  return Math.round((parts.reduce((s, p) => s + p.v * p.w, 0) / tw) * 100) / 100;
}
// Gating phase 2, PR-G2.6 (owner "Ok fase 2" and "Approve gating phase 2", relayed by the orchestrator): the owner's veto
// list, FS1 token row STRATEGY_VETOES_OFF (an emergency stop). The env holds the vetoes left OFF; by default none is, so
// all three stand. prophet: Prophet R38 t_enc 4 against a long; gmi: the GMI verdict ±3 against the side; swing_sentiment:
// swing mode's composite sentiment at -0.6 or worse against the side (the threshold stays code). A veto left off is not a
// veto and not a caution: the risk result names it in `waived` (absent when none). Any veto off joins the rule version
// ("+vetoes_off:<tokens>"), because the shadow modes replay the vetoes, so the mode evidence restarts.
export const STRATEGY_VETO_IDS = Object.freeze(["prophet", "gmi", "swing_sentiment"]);
/** The vetoes the owner left off (known ids only, in STRATEGY_VETO_IDS' order). */
export function vetoesOff(env) {
  const given = new Set(String(env?.STRATEGY_VETOES_OFF ?? "").split(/[\s,]+/).map((t) => t.trim().toLowerCase()).filter(Boolean));
  return STRATEGY_VETO_IDS.filter((t) => given.has(t));
}
/** The rule version's token for the vetoes left off: null with all three on (the version as before). */
export function vetoesOffRuleToken(env) { const off = vetoesOff(env); return off.length ? `vetoes_off:${off.join(",")}` : null; }
export function riskChecks(dir, { h1Snapshot, m15Snapshot, news, calendar = null, macro = null, macroScore = null, composite = null, mode = null, tradingMode = null, env = null, now = Date.now() }) {
  const vetoes = [], cautions = [], supports = [], waived = [];
  // PR-G2.6: each veto under its id; one left off by the owner is named in `waived` instead.
  const off = new Set(vetoesOff(env));
  const veto = (id, text) => (off.has(id) ? waived.push({ id, text }) : vetoes.push(text));
  const dm = h1Snapshot?.huds?.decision_matrix?.fields || {};
  const tm = h1Snapshot?.huds?.trade_management?.fields || {};
  const prophet = h1Snapshot?.huds?.prophet?.fields || {};
  // Owner decision 2026-11-06: a GMI and Prophet conflict and a closed GMI gate are cautions (each
  // -0.1 confidence), not vetoes; production 14:15 had a clear bearish consensus blocked by them.
  if (dm.conflict === true || tm.conflict === true) cautions.push("GMI and Prophet conflict on the 1-hour chart");
  if (dm.gate === -1 || tm.gate === -1) cautions.push("the GMI confluence gate is closed on the 1-hour chart");
  // Prophet R38 t_enc 4 "RUTHLESS CUT LOSS" comes only from d_enc 3, a bearish structure break on the 1-hour
  // chart (a bull trap or a true breakdown without a strong trend); its bullish mirror, d_enc -3, is t_enc 1
  // "PYRAMID BULL". It tells longs to get out, so it blocks a long only. Owner 2026-11-12 ("setuju … justru
  // jadikan ini sebagai opportunity"): production 07:01-08:46 UTC held eight bearish decisions (quorum -0.65 to
  // -0.76, every other short guardrail passed) at WAIT because it vetoed both sides; for a short it is support.
  if (prophet.t_enc === 4) {
    if (dir > 0) veto("prophet", "Prophet signals a ruthless cut loss on the 1-hour chart: the structure broke down, so no long");
    else if (dir < 0) supports.push("Prophet signals a ruthless cut loss for longs on the 1-hour chart: the structure broke down, which supports a short");
  }
  if (dir > 0 && dm.verdict === -3) veto("gmi", "the GMI verdict is a strong sell on the 1-hour chart");
  if (dir < 0 && dm.verdict === 3) veto("gmi", "the GMI verdict is a strong buy on the 1-hour chart");
  const chaos = [h1Snapshot, m15Snapshot].filter((s) => s?.huds?.kinetic_engine?.fields?.is_chaos === true).length;
  if (chaos === 2) cautions.push("both the 1-hour and the 15-minute regime read chaotic");
  if (dir && news?.tldr?.status === "ok" && dirOf(news.tldr.stance) === -dir && (news.tldr.confidence ?? 0) >= 0.6) cautions.push(`the last 24 hours of news lean ${String(news.tldr.stance).toLowerCase()}, against the trade`);
  // Event-risk gate (backlog 11.1, owner decision 2026-11-08): a high-impact USD event from 2 hours
  // before to 30 minutes after it is a caution, never a forced WAIT.
  const event = Array.isArray(calendar?.events) ? eventCaution(eventRisk(calendar.events, now)) : null;
  if (event) cautions.push(event);
  const MODE = String(mode ?? tradingMode ?? env?.TRADING_MODE ?? "intraday").trim().toLowerCase();
  const cs = isNum(composite) ? composite : compositeSentimentLocal({ news, macro, macroScore });
  if (MODE === "swing" && isNum(cs) && dir) {
    if (dir * cs <= -0.6) veto("swing_sentiment", "swing mode: composite sentiment leans strongly against the trade");
    else if (dir * cs < 0) cautions.push("swing mode: composite sentiment leans against the trade");
  }
  return { vetoes, cautions, supports, ...(waived.length ? { waived } : {}) };
}

/** The entry trigger in a direction: a verified 5m confirmation or the 15m Prophet confirmation/setup state. */
export function triggerOf(dir, { confirmations, m15Snapshot }) {
  if (!dir) return { fired: false, source: null, note: "no direction to confirm" };
  const side = dir > 0 ? "buy_confirmed" : "sell_confirmed";
  const readySide = dir > 0 ? "buy_setup_ready" : "sell_setup_ready";
  const m5 = confirmations?.m5_prophet_r38;
  const at = typeof m5?.candle_time === "string" ? ` on the 5m bar closing ${m5.candle_time.slice(11, 16)} UTC` : "";
  if (m5?.verified === true && m5[side] === true) return { fired: true, source: "5m", note: `a verified 5m Prophet ${dir > 0 ? "buy" : "sell"} confirmation${at}` };
  const c15 = confirmations?.chart_prophet_r38;
  if (c15?.[side] === true) return { fired: true, source: "15m", note: `a 15m Prophet ${dir > 0 ? "buy" : "sell"} confirmation` };
  if (c15?.[readySide] === true) return { fired: true, source: "15m", note: `a 15m Prophet ${dir > 0 ? "buy" : "sell"} setup is ready` };
  if (m15Snapshot?.huds?.r37_funnel?.fields?.[side] === true) return { fired: true, source: "15m", note: `a 15m Prophet ${dir > 0 ? "buy" : "sell"} confirmation` };
  if (m15Snapshot?.huds?.prophet?.fields?.[side] === true) return { fired: true, source: "15m", note: `a 15m Prophet ${dir > 0 ? "buy" : "sell"} confirmation` };
  if (m15Snapshot?.huds?.prophet?.fields?.[readySide] === true) return { fired: true, source: "15m", note: `a 15m Prophet ${dir > 0 ? "buy" : "sell"} setup is ready` };
  if (m5?.[side] === true && m5.verified !== true) return { fired: false, source: null, note: "the 5m confirmation is unverified, so it does not count" };
  return { fired: false, source: null, note: `waiting for a verified 5m (or 15m) Prophet ${dir > 0 ? "buy" : "sell"} confirmation` };
}

/** The strategy's price: the latest closed 5m close when the engine runs at a 5m close (owner decision 2026-11-08), else the 15m close. */
export function strategyPrice({ m5Price = null, m15Bars = [], m15Snapshot = null, h1Snapshot = null } = {}) {
  return [m5Price, m15Bars.at(-1)?.close, m15Snapshot?.huds?.interstellar_eyes?.fields?.close, h1Snapshot?.huds?.interstellar_eyes?.fields?.close].find(isNum) ?? null;
}

/** Pure: the Key Level Agent's arguments from the strategy's inputs (buildStrategy's reading and KM1's per-chart one). */
function keyLevelArgs({ env, h1Snapshot, m15Snapshot, h4Snapshot, d1Snapshot, w1Snapshot = null, h1Bars, m15Bars, h4Bars, d1Bars, w1Bars, releases, patternCalibration, modes, price, atrH1, brokerLiquidity = null, harmonicPrz = null, navTargets = [], m1Levels = [] }) {
  return {
    // ZF2: the weekly snapshot, when there is one, types the zones only (key-level-agent.mjs levelSnapshots).
    snapshots: { "15": m15Snapshot, "60": h1Snapshot, "240": h4Snapshot, "1D": d1Snapshot, ...(w1Snapshot ? { "1W": w1Snapshot } : {}) },
    bars: { M15: m15Bars, H1: h1Bars, H4: h4Bars, D1: d1Bars, W1: w1Bars }, price, atrH1,
    // The Projection Agent's chart patterns (owner 2026-11-12); the released figures feed the event patterns.
    // CHART_PATTERNS_MODE travels in the inputs (loadStrategyInputs), not in env: buildStrategy is called
    // without env by the decision engine, the Global Conclusion and the capture, so "off" never reached it.
    patterns: modes?.chartPatterns === "off" ? "off" : chartPatternsMode(env), events: releases,
    // Their measured record on gold scales their weights (src/pattern-calibration.mjs, hourly).
    calibration: patternCalibration,
    // Z0: demand/supply types on the zones (recorded only); KEY_LEVEL_ZONE_TYPES travels in the inputs as modes.zoneTypes.
    zoneTypes: modes?.zoneTypes === "off" ? "off" : keyLevelZoneTypesMode(env),
    // Z1a: ZONE_SOURCES_OFF travels in the inputs as modes.zoneSourcesOff (present only when a source is off).
    zoneSourcesOff: zoneSourcesList([...zoneSourcesList(modes?.zoneSourcesOff), ...zoneSourcesOffMode(env)]),
    // Z6: SD_LEVELS travels in the inputs as modes.sdLevels (present only when it is not "off"); env when called with one.
    sdLevels: modes?.sdLevels ? sdModeOf(modes.sdLevels) : sdLevelsMode(env),
    // Track A PR 8: ORB_LEVELS (and orb_breakout's switch) travels in the inputs as modes.orbLevels (present only when off).
    orbLevels: modes?.orbLevels === "off" ? "off" : orbLevelsMode(env),
    // B18: lens B's members (given only under rule 3's gates, loadStrategyInputs) and KEY_LEVEL_FAMILIES_OFF, from the
    // inputs only (modes.keyLevelFamiliesOff, present only when a family is off; never env, rule 5).
    ...(brokerLiquidity ? { brokerLiquidity, familiesOff: Array.isArray(modes?.keyLevelFamiliesOff) ? modes.keyLevelFamiliesOff : [] } : {}),
    // PR-RFC2b: the harmonic PRZ scan (loadStrategyInputs, present only while HARMONIC_PRZ_LEVEL_MODE is not "off"; its
    // mode travels inside it, never env); without it the reading is as before.
    ...(harmonicPrz ? { harmonicPrz } : {}),
    // PR-H2: the harmonic navigator's T1/T2 levels, only under HARMONIC_NAV_MODE "on" (its mode travels in the inputs'
    // harmonicNav, never env); without them the reading is as before.
    ...(navTargets.length ? { navTargets } : {}),
    // PR-H5: the 1m harmonic PRZ and T1/T2 levels, only under HARMONIC_1M_PRZ_MODE "on" (its mode travels in the inputs'
    // harmonic1m, never env); without them the reading is as before.
    ...(m1Levels.length ? { m1Levels } : {})
  };
}

/** The bar-close time (ISO) of the latest closed bar of a series, or null. */
function lastClose(bars, now) {
  let best = null;
  for (const b of Array.isArray(bars) ? bars : []) {
    const t = Date.parse(String(b?.close_time ?? ""));
    if (Number.isFinite(t) && t <= now && (best == null || t > best)) best = t;
  }
  return best == null ? null : new Date(best).toISOString();
}

/**
 * Pure, KM1 (owner 2026-11-25: "pull keymap dari xauusd per 1h dan 4h dan 1D … Jika waktunya sama berarti digabung"):
 * the Key Level Agent's zones of each chart alone (keyLevelsByChart) from the same inputs and arguments as
 * buildStrategy's reading, and per chart the bar-close time of the latest closed bar of its own series (H1 the 1H
 * bars, H4 the 4H bars, D1 the daily bars). Nothing of the strategy or its key_levels changes.
 */
export function keyLevelChartsOf({ env = null, h1Snapshot = null, m15Snapshot = null, h4Snapshot = null, d1Snapshot = null, h1Bars = [], m15Bars = [], h4Bars = [], d1Bars = [], w1Bars = [], releases = [], patternCalibration = null, modes = null, m5Price = null, harmonicPrz = null, now = Date.now() } = {}) {
  const price = strategyPrice({ m5Price, m15Bars, m15Snapshot, h1Snapshot });
  const zones = keyLevelsByChart(keyLevelArgs({ env, h1Snapshot, m15Snapshot, h4Snapshot, d1Snapshot, h1Bars, m15Bars, h4Bars, d1Bars, w1Bars, releases, patternCalibration, modes, price, atrH1: atr(h1Bars), harmonicPrz }));
  return { zones, closed: { H1: lastClose(h1Bars, now), H4: lastClose(h4Bars, now), D1: lastClose(d1Bars, now) } };
}

/**
 * Pure: the strategy from the four War Rooms (every agent's bias), News Daily, the 1H and 15m HUD
 * snapshots, the latest confirmations and the closed 1H and 15m bars.
 */
export function buildStrategy({ rooms = {}, news = null, macro = null, macroScore = null, mode = null, tradingMode = null, env = null, h1Snapshot = null, m15Snapshot = null, h4Snapshot = null, d1Snapshot = null, w1Snapshot = null, confirmations = null, h1Bars = [], m15Bars = [], h4Bars = [], d1Bars = [], w1Bars = [], h1Chain = null, calendar = null, releases = [], m5Price = null, patternCalibration = null, modes = null, brokerLiquidity = null, harmonicPrz = null, smcOb = null, harmonicNav = null, harmonic1m = null, alLevels = null, klsBars = null, klsAl = null, sink = null, now = Date.now() } = {}, params = STRATEGY_PARAMS) {
  const P = params === STRATEGY_PARAMS ? params : { ...STRATEGY_PARAMS, ...params };
  const LEAN = P.lean, MIN_RRR = P.min_rrr, MIN_CONFIDENCE = P.min_confidence;
  const layers = Object.fromEntries(["D1", "H4", "H1", "M15"].map((k) => [k, roomLayer(k, rooms[k], now)]));
  const usable = (k) => layers[k].available && !layers[k].stale;

  // 1. Trend: D1 and 4H. 2. Setup: 1H with the trend (or a strong 1H with a neutral trend and 15m).
  let tw = 0, ts = 0;
  for (const [k, w] of Object.entries(TREND_WEIGHTS)) if (usable(k)) { ts += layers[k].lean * w; tw += w; }
  const trend = tw ? ts / tw : null;
  const h1 = usable("H1") ? layers.H1.lean : null;
  const m15 = usable("M15") ? layers.M15.lean : null;
  let dir = 0, why;
  if (trend == null || h1 == null) why = "the trend or the 1-hour room is missing or stale";
  else if (Math.abs(trend) >= LEAN && h1 * Math.sign(trend) > -LEAN) { dir = Math.sign(trend); why = `the trend is ${word(trend)} and the 1-hour room does not lean against it`; }
  else if (Math.abs(trend) < LEAN && Math.abs(h1) >= P.strong_h1 && m15 != null && m15 * Math.sign(h1) >= LEAN) { dir = Math.sign(h1); why = `the trend is neutral, and the 1-hour and 15-minute rooms both lean ${h1 > 0 ? "bullish" : "bearish"}`; }
  else why = Math.abs(trend) >= LEAN ? `the trend is ${word(trend)} but the 1-hour room leans ${word(h1)}, against it` : `the trend is neutral and the lower rooms do not agree on a side`;
  if (dir && m15 != null && m15 * dir <= -LEAN) { why = `the trend and the 1-hour setup point ${dir > 0 ? "up" : "down"}, but the 15-minute room leans against them`; dir = 0; }

  // Alignment: how much of the weighted agent consensus points the trade's way (0..1).
  let aw = 0, as = 0;
  for (const [k, w] of Object.entries(ALIGNMENT_WEIGHTS)) if (usable(k)) { as += Math.max(0, layers[k].lean * (dir || 1)) * w; aw += w; }
  const alignment = dir && aw ? as / aw : 0;

  const atrH1 = atr(h1Bars);
  const price = strategyPrice({ m5Price, m15Bars, m15Snapshot, h1Snapshot });
  // Key Level Agent (owner decision 2026-11-06): the zones where the key levels of every chart stack.
  // PR-RFC2b: with the harmonic PRZ telemetry (null without harmonicPrz); "record" leaves the reading as "off" gives it.
  // PR-RFC2b-SMC: the SMC OB levels join the key levels only under SMC_ZONE_AHEAD_MODE "on" (smcOb's mode, from the inputs).
  // PR-H2: under HARMONIC_NAV_MODE "on" (the inputs' harmonicNav.mode) a confirmed harmonic reversal's T1/T2 join the raw
  // key levels (src/harmonic-nav.mjs navTargetLevels); "record" and "off" add none, so the reading is as before.
  const navTargets = harmonicNav?.mode === "on" ? navTargetLevels(harmonicNav) : [];
  // PR-H5: under HARMONIC_1M_PRZ_MODE "on" (the inputs' harmonic1m.mode) the fresh gated 1m PRZ (with microstructure) and
  // a fresh confirmed 1m reversal's T1/T2 join the raw key levels (src/harmonic-1m-prz.mjs); "record" and "off" add none.
  const m1Levels = harmonic1mLevels(harmonic1m);
  // AL_INTEGRATION levels (RFC #943, owner 2026-12-11; src/al-levels.mjs): under "on" (the inputs' alLevels.mode) Algo
  // Labs' zones, structure levels and PDH/PDL from its bar-close snapshot join the raw key levels here, where the SMC OB,
  // navigator and 1m PRZ levels join: every plan, the guardrails and the recorded key levels read the clustered zones, so
  // the entry, the stop and the targets use them like any other source. "record" and "off" add none: the reading as before.
  const alRaw = alRawLevels(alLevels);
  const { reading: keyLevelReading, harmonic: harmonicPrzReading } = buildKeyLevelsWithHarmonic({ ...keyLevelArgs({ env, h1Snapshot, m15Snapshot, h4Snapshot, d1Snapshot, w1Snapshot, h1Bars, m15Bars, h4Bars, d1Bars, w1Bars, releases, patternCalibration, modes, price, atrH1, brokerLiquidity, harmonicPrz, navTargets, m1Levels }), ...(smcOb?.mode === "on" ? { smcOb: smcObLevels(smcOb.zones) } : {}), ...(alRaw.length ? { alLevels: alRaw } : {}) });
  // KEY_LEVEL_SET (src/key-level-set.mjs; the mode travels in the inputs as modes.keyLevelSet, else env): "smc_ict" puts
  // the SMC/ICT set in force (the reading, every plan and TP1 by D2); "record" builds it beside today's reading, which
  // stays in force byte for byte; "all" builds nothing.
  const klMode = KEY_LEVEL_SET_MODES.includes(modes?.keyLevelSet) ? modes.keyLevelSet : keyLevelSetMode(env);
  // The set reads the full feed series (klsBars, loadStrategyInputs: the newest KEY_LEVEL_SET_RULES.bars per chart, never
  // stored with the inputs); without them (a replay of stored inputs) the inputs' own bars.
  const klBars = klsBars && typeof klsBars === "object" ? klsBars : { m15: m15Bars, h1: h1Bars, h4: h4Bars, d1: d1Bars, w1: w1Bars };
  // WORN_ZONE_OBSTACLE_MODE (src/worn-zone-obstacle.mjs; the mode travels in the inputs as modes.wornZoneObstacle, else
  // env): "on" makes a worn zone no obstacle (zone_ahead, smc_zone_ahead, room, D2's TP1); "record" only marks the OBs.
  const wzMode = WORN_ZONE_OBSTACLE_MODES.includes(modes?.wornZoneObstacle) ? modes.wornZoneObstacle : wornZoneObstacleMode(env);
  const wzOn = wzMode === "on";
  // algo_labs keeps today's set (the reading in force is keyLevelReading), so it builds no SMC/ICT set.
  const klSet = klMode !== "all" && klMode !== "algo_labs" ? smcIctSet({ bars: klBars, price, atrH1, sdLevels: keyLevelReading.sd_levels, now }) : null;
  const allReading = keyLevelReading;
  // SM1 (src/structure-map.mjs): readStrategyWithCharts alone passes a `sink` for the public structure map, which reads
  // the full reading and the set beside whatever is in force; nothing is added to the strategy, which stays as before.
  if (sink && typeof sink === "object") { sink.allReading = keyLevelReading; sink.set = klSet; }
  // smc_ict_confluence (src/key-level-confluence.mjs): the candidates that meet the set, at the band both agree on.
  const reading = klMode === "smc_ict" ? filteredReading(keyLevelReading, klSet) : klMode === "smc_ict_confluence" ? confluenceReading(keyLevelReading, klSet, atrH1) : keyLevelReading;
  const levels = zoneLevels(reading.zones);
  const zones = { ...(m15Snapshot?.huds?.aegis_footprint?.fields || {}), ...(m15Snapshot?.huds?.gabfx_price_action?.fields || {}) };
  const inZone = dir > 0 ? zones.in_bull_order_block === true || zones.in_bull_mitigation === true || zones.in_qm_buy === true || zones.in_rbs === true
    : dir < 0 ? zones.in_bear_order_block === true || zones.in_bear_mitigation === true || zones.in_qm_sell === true || zones.in_sbr === true : false;
  // The setup type at price (owner decision 2026-11-08): a pullback with the trend into liquidity,
  // or a stretched sweep into a QM or whale zone, read from the 15m chart plane. It counts as a
  // location with the trade, like a demand or supply zone.
  const setup = setupType({ dir, price, m15Plane: m15Snapshot?.chart_plane ?? null, h1Plane: h1Snapshot?.chart_plane ?? null, near: isNum(atrH1) ? P.near_atr * atrH1 : null });
  const setupNote = setup.type === "none" ? null : `${setup.type === "continuation_pullback" ? "a pullback with the trend" : "a stretched sweep into liquidity"}: ${setup.evidence.join(", ")}`;
  // EZ1 (the switch travels in the inputs as modes.entryZone, as TP1-KZ's): the plan carries its entry zone.
  const entryZone = modes?.entryZone !== "off" && entryZoneMode(env) !== "off";
  const ez = entryZone ? { entryZone: true } : {};
  const d2 = klsInForce(klMode) ? { keyZone: "d2", tp1MinR: tp1MinROf(env), targets: reading.liquidity_targets ?? [], ...(wzOn ? { skipWorn: true } : {}) } : {};
  const base = dir ? tradeLevels({ dir, price, levels, atrH1, inZone: inZone || setup.type !== "none", zoneNote: setupNote, nearAtr: P.near_atr, ...ez, ...d2 }) : null;
  // TP1-KZ (owner 2026-11-23; the switch travels in the inputs as modes.tp1KeyZone): the strategy's plan takes TP1 at
  // the nearest key zone, at least 1R. Under 1R the plan stays today's for its location (the guardrails read its
  // at_level), and the decision waits (state LOW_REWARD): no trade comes from a first target under 1R.
  // Under KEY_LEVEL_SET smc_ict TP1 is D2's (the base plan above): TP1_KEY_ZONE_MODE is not read.
  const keyZone = !klsInForce(klMode) && modes?.tp1KeyZone !== "off" && tp1KeyZoneMode(env) === "on";
  const kz = keyZone && base ? tradeLevels({ dir, price, levels, atrH1, inZone: inZone || setup.type !== "none", zoneNote: setupNote, nearAtr: P.near_atr, keyZone: true, tp1MinR: tp1MinROf(env), ...ez }) : null;
  // Z0 (recorded only): the plan's nearest decisive opposing zone ahead, from the recorded set, on its final entry and stop.
  const plan0 = withZoneAhead(keyZone && kz ? kz : base, { key_levels: reading, price: r2(price), atr_h1: r2(atrH1), trend: r2(trend), ...(wzOn ? { worn_zone_obstacle: { mode: "on" } } : {}) }, dir);
  // KEY_LEVEL_SET algo_labs (src/kls-algo-labs.mjs): the plan above (zones, entry and stop as "all", TP1 by TP1-KZ as
  // today) with TP1 at the nearest Algo Labs target in [TP1_MIN_R, 3R], else unchanged and stamped as a fall-back. The
  // carry (klsAlCarry) rides on the strategy so planForDirection and the agents take the same pick. Other modes: as before.
  const klsAlC = klMode === "algo_labs" || klMode === "record" ? klsAlCarry(klsAl, { tp1MinR: tp1MinROf(env) }) : null;
  const plan = klMode === "algo_labs" && plan0 ? klsAlPlan(plan0, dir, klsAlC, { tp1MinR: klsAlC.tp1_min_r, atrH1: r2(atrH1) }).plan : plan0;
  // An Algo Labs TP1 pays at least TP1_MIN_R, so TP1-KZ's short first target no longer holds the plan back.
  const tp1Short = keyZone && base && !kz && !(plan?.kls_al?.applied === true);
  // KEY_LEVEL_SET record: the plan the filtered set would give (D2), for the shadow arm; nothing reads it otherwise.
  let recordPlan = null, confluencePlan = null;
  const recordConfluence = klMode === "record" && klSet ? confluenceReading(allReading, klSet, atrH1) : null;
  if (klMode === "record" && klSet && dir) {
    const shadowPlan = (fr) => withZoneAhead(tradeLevels({ dir, price, levels: zoneLevels(fr.zones), atrH1, inZone: inZone || setup.type !== "none", zoneNote: setupNote, nearAtr: P.near_atr, ...ez, keyZone: "d2", tp1MinR: tp1MinROf(env), targets: fr.liquidity_targets }), { key_levels: fr, price: r2(price), atr_h1: r2(atrH1), trend: r2(trend) }, dir);
    recordPlan = shadowPlan(filteredReading(allReading, klSet));
    // The second shadow arm (smc_ict_confluence): the confluence reading's plan.
    confluencePlan = shadowPlan(recordConfluence);
  }
  const risk = riskChecks(dir, { h1Snapshot, m15Snapshot, news, macro, macroScore, mode: mode ?? tradingMode ?? env?.TRADING_MODE, env, calendar, now });
  const { vetoes, supports } = risk;
  // PR-RFC2b ("on" only): a projected harmonic PRZ near price against the side is a Caution (harmonicPrzCautions).
  const cautions = [...risk.cautions, ...harmonicPrzCautions(dir, harmonicPrzReading)];
  const trigger = triggerOf(dir, { confirmations, m15Snapshot });

  let confidence = dir ? 0.6 * alignment + (plan?.at_level ? 0.15 : 0) + (trigger.fired ? 0.2 : 0) - 0.1 * cautions.length + 0.1 * supports.length - (Object.values(layers).some((l) => l.stale) ? 0.1 : 0) : 0;
  confidence = r2(Math.max(0, Math.min(0.95, confidence)));

  let state, decision = "WAIT", headline;
  const side = dir > 0 ? "long" : "short";
  if (!dir) { state = "NO_SETUP"; headline = `No setup: ${why}.`; }
  else if (vetoes.length) { state = "BLOCKED"; headline = `The ${side} setup is blocked: ${vetoes.join("; ")}.`; }
  else if (!plan) { state = "NO_LEVELS"; headline = `A ${side} bias, but the key levels or the 1-hour range are not available yet.`; }
  else if (!plan.at_level) { state = "SETUP_FORMING"; headline = `A ${side} setup is forming: wait for ${plan.entry_note} near ${fmt(plan.entry)}.`; }
  else if (!trigger.fired) { state = "SETUP_READY"; headline = `The ${side} setup is ready at ${fmt(plan.entry)} (${plan.entry_note}); ${trigger.note}.`; }
  else if (tp1Short) { state = "LOW_REWARD"; headline = `The ${side} trigger fired, but the nearest key zone ahead pays under ${tp1MinROf(env)}R to the first target.`; }
  else if (plan.rrr.tp2 < MIN_RRR) { state = "LOW_REWARD"; headline = `The ${side} trigger fired, but the reward to the final target is only ${plan.rrr.tp2}R (at least ${MIN_RRR}R is needed).`; }
  else if (confidence < MIN_CONFIDENCE) { state = "LOW_CONFIDENCE"; headline = `The ${side} trigger fired, but the agents' alignment is too weak (confidence ${Math.round(confidence * 100)}%).`; }
  else { state = "TRIGGERED"; decision = dir > 0 ? "BUY" : "SELL"; headline = `${decision}: ${trigger.note}, with the trend and setup aligned; ${plan.rrr.tp2}R to the final target.`; }

  const layerList = [
    { ...layers.D1, pass: dir ? layers.D1.lean * dir > -LEAN : null, note: `${layers.D1.agents} agents lean ${word(layers.D1.lean)}` },
    { ...layers.H4, pass: dir ? layers.H4.lean * dir > -LEAN : null, note: `${layers.H4.agents} agents lean ${word(layers.H4.lean)}` },
    { ...layers.H1, pass: dir ? layers.H1.lean * dir > -LEAN && !vetoes.length : null, note: `${layers.H1.agents} agents lean ${word(layers.H1.lean)}${vetoes.length ? "; " + vetoes[0] : ""}` },
    { ...layers.M15, pass: dir ? layers.M15.lean * dir > -LEAN && Boolean(plan?.at_level) : null, note: `${layers.M15.agents} agents lean ${word(layers.M15.lean)}; ${plan ? (plan.at_level ? plan.entry_note : "price is away from a level with the trade") : "no levels"}` },
    { key: "M5", ...LAYER.M5, available: Boolean(confirmations?.m5_prophet_r38), lean: null, side: null, agents: null, decision: null, bias: null, at: null, stale: false, pass: dir ? trigger.fired : null, note: trigger.note }
  ];

  return {
    version: STRATEGY_VERSION,
    decision, state, direction: dir > 0 ? "LONG" : dir < 0 ? "SHORT" : "NONE", confidence, headline,
    why_direction: why, alignment: r2(alignment), trend: r2(trend),
    price: r2(price), atr_h1: r2(atrH1),
    plan, min_rrr: MIN_RRR,
    setup: dir ? setup : { type: "none", evidence: [] },
    key_levels: reading,
    // KEY_LEVEL_SET: "smc_ict" marks the set in force (planForDirection and the agents read it for D2); "record" carries the
    // filtered reading and its would-be plan for the shadow arm (src/decision-engine.mjs); absent under "all".
    ...(klMode === "smc_ict" ? { key_level_set: { mode: "smc_ict", summary: keyLevelSetSummary(klSet) } } : {}),
    // smc_ict_confluence: the confluence in force, its set's summary and the confluence's own count.
    ...(klMode === "smc_ict_confluence" && klSet ? { key_level_set: { mode: "smc_ict_confluence", summary: keyLevelSetSummary(klSet), confluence_zones: reading.zones.length } } : {}),
    ...(klMode === "record" && klSet ? { key_level_set: { mode: "record", summary: keyLevelSetSummary(klSet), reading: filteredReading(allReading, klSet), plan: recordPlan,
      // The second shadow arm (smc_ict_confluence): its reading and plan, for decision.key_level_set.confluence.
      confluence: { reading: recordConfluence, plan: confluencePlan, zones: recordConfluence.zones.length },
      // The Algo Labs TP1's inputs (src/kls-algo-labs.mjs), for decision.key_level_set.algo_labs only; no plan reads it here.
      algo_labs: klsAlC } } : {}),
    // algo_labs: today's set in force, the Algo Labs TP1's inputs for planForDirection and the agents (src/kls-algo-labs.mjs).
    ...(klMode === "algo_labs" ? { key_level_set: { mode: "algo_labs", algo_labs: klsAlC } } : {}),
    layers: layerList, trigger, vetoes, cautions, supports,
    h1_chain: h1Chain ? { decision: h1Chain.decision ?? null, confidence: h1Chain.confidence ?? null, candle_key: h1Chain.candle_key ?? null } : null,
    advisory: "Advisory only: no orders are placed and no position size is given.",
    // PR-RFC2b-SMC: the SMC OBs for the smc_zone_ahead check and record, only while SMC_ZONE_AHEAD_MODE is "record" or "on".
    ...(smcOb ? { smc_ob: smcObReading(smcOb, { atrH1: r2(atrH1), trend: r2(trend) }) } : {}),
    // WORN_ZONE_OBSTACLE_MODE record / on: the mode and the SMC OBs' worn flags (smc_ob.zones' order); absent under "off".
    ...(wzMode !== "off" ? { worn_zone_obstacle: wornZoneObstacleReading(wzMode, { smcZones: smcOb?.mode === "record" || smcOb?.mode === "on" ? smcOb.zones : null, m15Bars, atrH1, now, internalZones: klMode === "smc_ict" && klSet ? klSet.internal_15m ?? [] : klMode === "smc_ict_confluence" ? confluenceInternal(reading.zones) : [] }) } : {}),
    // PR-RFC2b: the harmonic PRZ telemetry (price-free), only while HARMONIC_PRZ_LEVEL_MODE is "record" or "on".
    ...(harmonicPrzReading ? { harmonic_prz: harmonicPrzReading } : {})
  };
}

async function seriesCandles(env, interval) {
  try {
    const r = JSON.parse((await env.SIGNAL_CACHE?.get?.(`market-data:v2:series:OANDA:XAUUSD|${interval}`)) || "null");
    return Array.isArray(r?.candles) ? r.candles : [];
  } catch { return []; }
}

/** A 5m context counts for the trigger while its bar closed at most this long ago. */
export const M5_LIVE_MAX_AGE_MS = 16 * 60_000;

/**
 * The live 5m inputs (owner decision 2026-11-08, "the confirmation is critical"): the Prophet R38
 * confirmation and the close of the latest closed 5m bar, from its context (the pull adapter sends it
 * at every 5m close), with VERIFIED only while the 5m Prophet implementation is parity-approved (verifiedM5Confirmation). Null when
 * no fresh context exists.
 */
export async function liveM5Inputs(env, { now = Date.now(), context = null } = {}) {
  let ctx = context;
  if (!ctx) { try { ctx = JSON.parse((await env?.SIGNAL_CACHE?.get?.("context:m5:latest")) || "null"); } catch { ctx = null; } }
  const t = Date.parse(String(ctx?.candle_time ?? ""));
  if (!ctx || !Number.isFinite(t) || now - t > M5_LIVE_MAX_AGE_MS || t > now + 60_000) return null;
  // The trigger is the Prophet R38 confirmation: verified while the 5m Prophet implementation is parity-approved.
  let verified = false;
  try { verified = (await verifiedM5Confirmation(env, ctx.candle_time)).verified === true; } catch { verified = false; }
  const last = Array.isArray(ctx.recent_bars) ? ctx.recent_bars.at(-1) : null;
  const recent = Array.isArray(ctx.recent_confirmations) ? ctx.recent_confirmations : [];
  const recentBuy = recent.some((c) => c?.buy_confirmed === true && now - Date.parse(c.candle_time) <= M5_LIVE_MAX_AGE_MS);
  const recentSell = recent.some((c) => c?.sell_confirmed === true && now - Date.parse(c.candle_time) <= M5_LIVE_MAX_AGE_MS);
  return {
    confirmation: { buy_confirmed: ctx.buy_confirmed === true || recentBuy, sell_confirmed: ctx.sell_confirmed === true || recentSell, verified, candle_time: new Date(t).toISOString() },
    price: isNum(last?.c) ? last.c : null,
    order_imbalance: orderImbalance(ctx),
    // The MT5 fallback (docs/RFC_MT5_FALLBACK.md): this 5m bar came from the broker while TradingView was down.
    feed: feedLabel(ctx.feed)
  };
}

/** Reads the rooms, News Daily, the latest 1H and 15m HUD snapshots and bars: the strategy's inputs. */
export async function loadStrategyInputs(env, { now = Date.now(), m5Context = null, closeMs = null } = {}) {
  const safe = async (fn) => { try { return await fn(); } catch { return null; } };
  const db = env.DB;
  const [d1, h4, h1, m15, news, h1Snapshot, m15Snapshot, h4Snapshot, d1Snapshot, h1Bars, m15Bars, h4Bars, d1Bars, w1Bars, w1Snapshot] = await Promise.all([
    safe(() => readTimeframeThread(db, "D1")), safe(() => readTimeframeThread(db, "H4")), safe(() => readTimeframeThread(db, "H1")),
    safe(() => readWarRoom(db)), safe(() => readNewsDaily(db)),
    safe(() => loadHudSnapshot(env, { timeframe: "60" })), safe(() => loadHudSnapshot(env, { timeframe: "15" })),
    safe(() => loadHudSnapshot(env, { timeframe: "240" })), safe(() => loadHudSnapshot(env, { timeframe: "1D" })),
    seriesCandles(env, "1h"), seriesCandles(env, "15m"), seriesCandles(env, "4h"), seriesCandles(env, "1D"), seriesCandles(env, "1W"),
    // ZF2: the weekly snapshot (hud:1W:latest), for the zone typing only; absent, the inputs are as before.
    safe(() => loadHudSnapshot(env, { timeframe: "1W" }))
  ]);
  // PR-RFC2b-SMC: the SMC OBs of the full feed series (before the 60-bar slices below), null while SMC_ZONE_AHEAD_MODE is off.
  const smcOb = smcObSafe(env, { "15": m15Bars, "60": h1Bars, "240": h4Bars, D: d1Bars }, now);
  // AL_INTEGRATION levels (src/al-levels.mjs): the newest Algo Labs snapshot whose 5m bar closed at or before this 15m
  // close (at most two 5m bars older; none: unavailable). One KV read; null while the surface is "off" (nothing read).
  const alLevels = await safe(() => readAlLevels(env, { closeMs: Number.isFinite(closeMs) ? closeMs : closeAtOrBefore(now) }));
  // KEY_LEVEL_SET record / algo_labs (src/kls-algo-labs.mjs): the same snapshot ring, its targets and zones for the Algo
  // Labs TP1 at this close, by the same age rule; null under any other value (nothing read).
  const klsAl = await safe(() => readKlsAl(env, { closeMs: Number.isFinite(closeMs) ? closeMs : closeAtOrBefore(now) }));
  const live = await safe(() => liveM5Inputs(env, { now, context: m5Context }));
  // The 5m series, read once and only for the ICT trigger or the MSS witness (neither reads it while off).
  const m5Bars = ictSetupMode(env) !== "off" || mssWitnessMode(env) !== "off" ? await seriesCandles(env, "5m") : [];
  // SW2 (orchestrator 2026-12-06, "one source"): the Technical card's harmonics and structure read the same windows as the
  // Harmonics and SMC pages (1m 240, 5m 192, the rest 160 closed bars), always,
  // whatever any switch says (never in slimInputs, so the stored inputs are unchanged). One 1m and one 5m read per decision,
  // shared with the 1m PRZ (PR-H5), the ICT trigger and the MSS witness.
  const [m1Tech, m5Tech] = await Promise.all([seriesCandles(env, "1m"), ictSetupMode(env) !== "off" || mssWitnessMode(env) !== "off" ? Promise.resolve(m5Bars) : seriesCandles(env, "5m")]);
  const technicalBars = { "1": m1Tech.slice(-240), "5": m5Tech.slice(-192), "15": m15Bars.slice(-160), "60": h1Bars.slice(-160), "240": h4Bars.slice(-160), D: d1Bars.slice(-160) };
  const familyModes = keyLevelFamiliesModes(env);
  // B18: lens B's levels on the feed's scale, only under rule 3's gates (the lens on and above its floor for the mode in
  // force, a fresh state and a known feed basis) and with KEY_LEVEL_FAMILIES_OFF not naming the family; else absent.
  const brokerLiquidity = (familyModes.keyLevelFamiliesOff ?? []).includes(BROKER_LIQUIDITY_FAMILY) ? null : await safe(() => brokerLiquidityInputs(env, { now }));
  // PR-RFC2b: the harmonic PRZ scan and the microstructure readings, only while HARMONIC_PRZ_LEVEL_MODE is not "off".
  const harmonicPrz = await safe(() => harmonicPrzInputs(env, { now, h1Bars, h4Bars, d1Bars, m15Bars, m15Snapshot }));
  // PR-H2: the harmonic navigator's patterns (1H, 4H, daily, gated, with their T1/T2), only while HARMONIC_NAV_MODE is
  // not "off"; absent, the inputs are as before.
  const harmonicNav = await safe(async () => harmonicNavInputs(env, { now, h1Bars, h4Bars, d1Bars }));
  // PR-H5: the 1m harmonic PRZ (the feed's closed 1m series, one KV read; the microstructure readings of harmonicPrz when
  // present, else read once here), only while HARMONIC_1M_PRZ_MODE is not "off"; absent, the inputs are as before.
  const harmonic1m = harmonic1mPrzMode(env) === "off" ? null : await safe(async () => harmonic1mInputs(env, {
    now, m1Bars: m1Tech,
    micro: harmonicPrz?.micro ?? await harmonicMicroInputs(env, { now, m15Bars, m15Snapshot })
  }));
  return {
    rooms: { D1: d1, H4: h4, H1: h1, M15: m15 }, news, h1Snapshot, m15Snapshot, h4Snapshot, d1Snapshot, ...(w1Snapshot ? { w1Snapshot } : {}),
    // The H1 confirmation from the latest 15m room; the 5m one from the latest closed 5m bar when fresh.
    confirmations: live ? { ...(m15?.confirmations ?? {}), m5_prophet_r38: live.confirmation } : (m15?.confirmations ?? null),
    m5Price: live?.price ?? null,
    m5Feed: live?.feed ?? null,
    // Enough closed bars for the ATR and the Key Level Agent's swings; the last week for its high and low.
    h1Bars: h1Bars.slice(-60), m15Bars: m15Bars.slice(-60), h4Bars: h4Bars.slice(-60), d1Bars: d1Bars.slice(-60), w1Bars: w1Bars.slice(-2),
    technicalBars,
    // KEY_LEVEL_SET record / smc_ict (src/key-level-set.mjs): the SMC/ICT set reads the full feed series, as the SMC OBs do
    // (never in slimInputs, so the stored inputs are unchanged); "all" reads nothing more.
    ...(["record", "smc_ict", "smc_ict_confluence"].includes(keyLevelSetMode(env)) ? { klsBars: { m15: m15Bars.slice(-KEY_LEVEL_SET_RULES.bars), h1: h1Bars.slice(-KEY_LEVEL_SET_RULES.bars), h4: h4Bars.slice(-KEY_LEVEL_SET_RULES.bars), d1: d1Bars.slice(-KEY_LEVEL_SET_RULES.bars), w1: w1Bars.slice(-3) } } : {}),
    // #707 PR 3: 120 closed M15 bars (~30h Asia-London-NY cycle) for AMD phase analysis without changing m15Bars.
    amdBars: m15Bars.slice(-120),
    // ICT_SETUP_MODE (src/ict-setup.mjs): the closed 5m bars of the ICT trigger, read only while the switch is not off
    // (never stored: slimInputs keeps only what buildStrategy reads).
    ...(ictSetupMode(env) !== "off" ? { ictM5Bars: m5Bars.slice(-160) } : {}),
    // MSS_WITNESS_MODE (src/mss-witness.mjs): the closed bars of each chart for the MSS witness, read only while the
    // switch is not off (never stored: slimInputs keeps only what buildStrategy reads).
    ...(mssWitnessMode(env) !== "off" ? { mssBars: { "5": m5Bars.slice(-160), "15": m15Bars.slice(-160), "60": h1Bars.slice(-160), "240": h4Bars.slice(-160), D: d1Bars.slice(-160) } } : {}),
    h1Chain: m15?.h1 ?? h1?.h1 ?? null,
    // The gated economic events around now (backlog 11.1); a missing calendar gives no caution.
    calendar: { events: await gatedEvents(env, { now }).catch(() => []) },
    // The released figures with a direction for gold: the events of the Projection Agent's event patterns.
    releases: (await safe(() => recentReleases(env, { now }))) ?? [],
    // The chart patterns' calibration on gold (src/pattern-calibration.mjs), or null for the default weights.
    patternCalibration: await safe(() => readPatternCalibration(env)),
    // The owner's switches the pure build reads (it never reads env for them).
    modes: { chartPatterns: chartPatternsMode(env), tp1KeyZone: tp1KeyZoneMode(env), entryZone: entryZoneMode(env), zoneTypes: keyLevelZoneTypesMode(env), ...zoneSourcesModes(env), ...sdLevelsModes(env), ...orbLevelsModes(env), ...familyModes,
      // KEY_LEVEL_SET, present only when it is not "all" (its default), so buildStrategy(inputs) without env reads it.
      ...(keyLevelSetMode(env) !== "all" ? { keyLevelSet: keyLevelSetMode(env) } : {}),
      // WORN_ZONE_OBSTACLE_MODE, present only when it is not "off" (its default), for the same reason.
      ...(wornZoneObstacleMode(env) !== "off" ? { wornZoneObstacle: wornZoneObstacleMode(env) } : {}) },
    ...(brokerLiquidity ? { brokerLiquidity } : {}),
    ...(harmonicPrz ? { harmonicPrz } : {}),
    ...(harmonicNav ? { harmonicNav } : {}),
    ...(harmonic1m ? { harmonic1m } : {}),
    // PR-RFC2b-SMC: the SMC OBs of the full feed series (SMC_TOOLKIT, as the Structure view), only while
    // SMC_ZONE_AHEAD_MODE is not "off" (src/smc-zone-ahead.mjs); absent, the inputs are as before.
    ...(smcOb ? { smcOb } : {}),
    // AL_INTEGRATION levels record / on: Algo Labs' levels at this close (buildStrategy reads them under "on" only);
    // absent while the surface is "off", the inputs as before.
    ...(alLevels ? { alLevels } : {}),
    // KEY_LEVEL_SET record / algo_labs: the Algo Labs TP1's inputs at this close; absent otherwise, the inputs as before.
    // The owner's TP1 floor (TP1_MIN_R) rides with it: the pure build reads no env for it.
    ...(klsAl ? { klsAl: { ...klsAl, tp1_min_r: tp1MinROf(env) } } : {}),
    now
  };
}

/** PR-RFC2b-SMC: smcObInputs under the mode in force, or null ("off", or an analysis that throws: the inputs as before). */
function smcObSafe(env, candles, now) {
  try { return smcObInputs(smcZoneAheadMode(env), candles, { now }); } catch { return null; }
}

/**
 * PR-RFC2b: the inputs' `harmonicPrz` ({ mode, at, charts, micro }), or null while HARMONIC_PRZ_LEVEL_MODE is "off"
 * (nothing read, the inputs as before). `charts`: harmonicPrzScan over the feed's 1H, 4H and daily series (the newest 160
 * closed bars, the Harmonics page's window). `micro`: harmonicMicroOf over lens B's stored state (only while the lens is
 * on, as /api/amd reads it), the 15m HUD snapshot and the feed's 15m series. Every price stays on the feed's scale.
 */
export async function harmonicPrzInputs(env, { now = Date.now(), h1Bars = [], h4Bars = [], d1Bars = [], m15Bars = [], m15Snapshot = null } = {}) {
  const mode = harmonicPrzLevelMode(env);
  if (mode === "off") return null;
  return {
    mode, at: new Date(now).toISOString(),
    charts: harmonicPrzScan({ "60": h1Bars, "240": h4Bars, D: d1Bars }, { now }),
    micro: await harmonicMicroInputs(env, { now, m15Bars, m15Snapshot })
  };
}

/**
 * PR-RFC2b's microstructure readings (harmonicMicroOf) over lens B's stored state (read only while the lens is on), the
 * 15m HUD snapshot and the feed's 15m series: harmonicPrzInputs' and, when that is absent, PR-H5's.
 */
export async function harmonicMicroInputs(env, { now = Date.now(), m15Bars = [], m15Snapshot = null } = {}) {
  let liquidityState = null;
  try { liquidityState = (await readLensState(env, { now })).switches.liquidity ? await readLiquidityState(env) : null; } catch { liquidityState = null; }
  return harmonicMicroOf({ liquidityState, m15Snapshot, m15Candles: m15Bars, now });
}

/**
 * B18: lens B's members for the Key Level Agent ({ levels, at_ms }, the feed's scale), or null. Rule 3's gates: the
 * lens on and above its floor for the mode in force (lensKnobs("liquidity").active), a state fresher than
 * LIQUIDITY_STATE_FRESH_MS with its facts available (liquidityConditionsOn), and a known feed basis (the ledger step's).
 */
export async function brokerLiquidityInputs(env, { now = Date.now() } = {}) {
  const state = await readLiquidityState(env);
  if (!state || state.feed_basis_known !== true || !Array.isArray(state.levels_feed) || !state.levels_feed.length) return null;
  const lens = await readLensState(env, { now });
  const knobs = lensKnobs("liquidity", await strategyMode(env), { policy: lens.policy, floor: lens.floor, enabled: lens.switches.liquidity, baseline: state.baseline ?? null });
  return liquidityConditionsOn(state, knobs, now) ? { levels: state.levels_feed, at_ms: state.at_ms } : null;
}

/** The Projection Agent's chart patterns: CHART_PATTERNS_MODE = "on" (default) | "off" (src/projection-agent.mjs). */
export { chartPatternsMode };

/** The mode readStrategy builds in: the configured TRADING_MODE (the server's pin), else KV trading:mode, else intraday. */
export async function strategyMode(env) {
  let mode = String(env?.TRADING_MODE ?? "").trim().toLowerCase();
  if (!["scalp", "intraday", "swing", "range"].includes(mode)) {
    try {
      const v = String(await env?.SIGNAL_CACHE?.get?.("trading:mode") ?? "").trim().toLowerCase();
      if (["scalp", "intraday", "swing", "range"].includes(v)) mode = v; else mode = "intraday";
    } catch { mode = "intraday"; }
  }
  return mode;
}

/** The strategy from the live inputs (GET /api/strategy). */
export async function readStrategy(env, { now = Date.now(), m5Context = null } = {}) {
  const mode = await strategyMode(env);
  return buildStrategy(await loadStrategyInputs(env, { now, m5Context }), { mode });
}

/**
 * readStrategy with KM1's per-chart key levels from the same inputs (PublicProjection.analysis()): the same reads as
 * readStrategy, no other. `charts` is null when the per-chart reading fails; the strategy is readStrategy's.
 */
export async function readStrategyWithCharts(env, { now = Date.now(), m5Context = null } = {}) {
  const mode = await strategyMode(env);
  const inputs = await loadStrategyInputs(env, { now, m5Context });
  const sink = {};
  const strategy = buildStrategy({ ...inputs, sink }, { mode });
  let charts = null;
  try { charts = keyLevelChartsOf(inputs); } catch { charts = null; }
  // KEY_LEVEL_SET smc_ict: each chart's map is the SMC/ICT set's zones of that chart (H1, H4, D1), as the public reads them.
  if (charts && klsInForce(strategy?.key_level_set?.mode)) {
    const of = (tf) => (strategy.key_levels?.zones || []).filter((z) => z.tf === tf);
    charts = { ...charts, zones: { H1: of("1H"), H4: of("4H"), D1: of("1D") } };
  }
  // MS2 (owner 2026-12-04: "kenapa tidak ada market structure di key level ?"): the public analysis' structure, D1, H4, H1
  // and 15m with each chart's latest SMC event, from the bars already loaded here (no extra read).
  let structure = null;
  try { structure = marketStructure({ d1Bars: inputs.d1Bars ?? [], h4Bars: inputs.h4Bars ?? [], h1Bars: inputs.h1Bars ?? [], m15Bars: inputs.m15Bars ?? [], now, events: true }); } catch { structure = null; }
  // SM1 (owner 2026-12-04: the market structure as primary, the old key levels as validation, premium/discount): the
  // structure map from the set (null under KEY_LEVEL_SET all), the full reading and each chart's dealing range.
  let structureMapRead = null;
  if (sink.set) {
    // The dealing ranges read the set's own series (klsBars, the bars its zones come from), else the inputs' bars.
    const kb = inputs.klsBars && typeof inputs.klsBars === "object" ? inputs.klsBars : { d1: inputs.d1Bars, h4: inputs.h4Bars, h1: inputs.h1Bars, m15: inputs.m15Bars };
    const bars = { d1: kb.d1 ?? [], h4: kb.h4 ?? [], h1: kb.h1 ?? [], m15: kb.m15 ?? [] };
    try { structureMapRead = structureMap({ set: sink.set, reading: sink.allReading, bars, ranges: dealingRanges({ d1Bars: bars.d1, h4Bars: bars.h4, h1Bars: bars.h1, m15Bars: bars.m15, now }), price: strategy?.price, atrH1: strategy?.atr_h1, now }); } catch { structureMapRead = null; }
  }
  return { strategy, charts, structure, structure_map: structureMapRead };
}
