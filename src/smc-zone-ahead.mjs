// PR-RFC2b-SMC (SMC_ZONE_AHEAD_MODE; the 2026-12-02 16:45Z incident: a SELL at market entered right in front of a 15m
// swing Demand OB with about 72% buy volume while Gating showed `zone_ahead = not evaluated`). The active SMC Demand and
// Supply order blocks of the Structure view's own analysis (src/smc-structure.mjs analyzeBars with SMC_TOOLKIT, the
// feed's closed 15m, 1H, 4H and daily bars, at most 500 per chart) become:
//   key levels      their top and bottom in the Key Level Agent's "order block" family (src/key-level-agent.mjs), at
//                   SMC_OB_RULES.base_weight x quality x the chart's timeframe weight. The family is the one the HUD's
//                   best order blocks already use, so on one timeframe it adds only its heaviest level (no double count);
//   zone_ahead      smcZoneAhead: an opposing OB ahead of a plan's entry (a Demand OB under a SELL, a Supply OB over a
//                   BUY) inside the room the plan needs (Z2's geometry, src/zone-types.mjs zoneNeed: max(1R, 0.75
//                   ATR(1H))) blocks it: a STRONG one always (no trend exemption: the incident SELL was with the trend,
//                   its recorded opposing_ahead read with_trend true), a weaker one only against the trend (Z2's 'trend'
//                   rule). It is a check of its own (`smc_zone_ahead`), not in ZONE_HOLDABLE: the zone-priority breaker
//                   never holds it. The record also carries what it would decide if the trend exempted every OB or none.
// Never a primary entry: an OB never sets a plan's entry, stop or target here (RFC1 §F: F1, OB entry and stop, lost
// -5.50R OOS). It only blocks (zone_ahead) and adds confluence (the key levels).
//
// Quality (bounded, pre-registered in the PR body):
//   q_mit  = 1 - 0.5 x mitigation_pct          an unmitigated OB 1.0, down to 0.5 as price trades into it (an OB fully
//                                             traded is "mitigated" and no longer active, so it never reaches here);
//   q_vol  = clamp(0.5 + dominance, 0.75, 1.25) dominance = the OB's own side's share of its formation bars' MT5 tick
//                                             volume (#803's buy_pct: a Demand OB buy_pct, a Supply OB 1 - buy_pct);
//                                             1.0 when there is no MT5 volume (buy_pct null: no_volume, mixed_source);
//   q_tier = 1.0 swing, 0.8 internal;
//   quality = q_mit x q_vol x q_tier, in [0.30, 1.25];   score = quality x TF weight (15m 1, 1H 1.5, 4H 2, daily 2.5).
//   An OB is strong at score >= SMC_OB_RULES.min_score (1.0): an unmitigated swing 15m OB with no volume reading is
//   exactly strong; an internal 15m one needs buy-side dominance; every unmitigated 1H-or-higher OB is strong.
//
// Modes (FS1 SMC_ZONE_AHEAD_MODE; code default "off", deployed "record"):
//   off     nothing is read or computed; every output is as before this module.
//   record  the OBs are read and decision.smc_zone_ahead records what the check would have decided (block or pass, which
//           OB, the room in ATR and R) for each side's plan and for the decision's trade. The key levels, the guardrails,
//           the council's evidence, the stance, the trade, the EA signal and Omega are byte-equal to "off".
//   on      the OB levels join the key levels, each side's guardrails carry the `smc_zone_ahead` check, and a BUY or SELL
//           whose trade enters in front of a strong opposing OB becomes WAIT (overruled by "smc_zone_ahead").
// Price-free record: words, counts, scores, ATR and R multiples, and each OB's origin bar time; never a price.

import { SMC_TOOLKIT, analyzeBars, smcBars } from "./smc-structure.mjs";
import { zoneNeed, ZONE_NEED, ZONE_TREND_LEAN } from "./zone-types.mjs";

export const SMC_ZONE_AHEAD_VERSION = "cryptophys.smc-zone-ahead.v1";
export const SMC_ZONE_AHEAD_MODES = Object.freeze(["off", "record", "on"]);
/** The check's id in the guardrails (mode "on") and in an overruled decision's `failed`. */
export const SMC_ZONE_AHEAD_CHECK = "smc_zone_ahead";
/** The charts read (the Structure view's, without 5m): the KV series interval and the Key Level Agent's timeframe key. */
export const SMC_OB_CHARTS = Object.freeze([
  Object.freeze({ tf: "15", label: "15m", interval: "15m" }),
  Object.freeze({ tf: "60", label: "1H", interval: "1h" }),
  Object.freeze({ tf: "240", label: "4H", interval: "4h" }),
  Object.freeze({ tf: "D", label: "daily", interval: "1D" })
]);
/** The timeframe weights (the Key Level Agent's TF_WEIGHT; test/smc-zone-ahead.test.mjs holds them equal). */
export const SMC_OB_TF_WEIGHT = Object.freeze({ "15": 1, "60": 1.5, "240": 2, D: 2.5 });
/** The pre-registered rules (PR-RFC2b-SMC body). */
export const SMC_OB_RULES = Object.freeze({
  base_weight: 0.7,
  mitigation_cut: 0.5,
  dominance_floor: 0.75, dominance_cap: 1.25,
  tier: Object.freeze({ swing: 1, internal: 0.8 }),
  min_score: 1.0
});

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** SMC_ZONE_AHEAD_MODE: "off" (the code default) | "record" | "on"; an unknown value reads "off". */
export function smcZoneAheadMode(env) {
  const v = String(env?.SMC_ZONE_AHEAD_MODE ?? "off").trim().toLowerCase();
  return v === "record" || v === "on" ? v : "off";
}

/**
 * Pure: an active OB's quality ({ quality, q_mit, q_vol, q_tier, dominance }) from its analysis fields: mitigation_pct,
 * tier, side and buy_pct (with vol_total). Bounded: quality in [0.30, 1.25].
 */
export function obQuality(ob) {
  const R = SMC_OB_RULES;
  const m = isNum(ob?.mitigation_pct) ? clamp(ob.mitigation_pct, 0, 1) : 0;
  const qMit = 1 - R.mitigation_cut * m;
  const hasVol = isNum(ob?.buy_pct) && isNum(ob?.vol_total) && ob.vol_total > 0;
  const dominance = hasVol ? (ob.side === "supply" ? 1 - ob.buy_pct : ob.buy_pct) : null;
  const qVol = dominance == null ? 1 : clamp(0.5 + dominance, R.dominance_floor, R.dominance_cap);
  const qTier = R.tier[ob?.tier] ?? R.tier.internal;
  return { quality: r3(qMit * qVol * qTier), q_mit: r3(qMit), q_vol: r3(qVol), q_tier: qTier, dominance: r3(dominance) };
}

/**
 * Pure: the active Demand and Supply OBs of each chart's analysis (`analyses`: { tf: analyzeBars output }), each with its
 * quality and score: [{ tf, label, side, tier, low, high, mitigation_pct, origin_ms, quality, score, strong, ... }].
 * Breakers are left out. Prices on the feed's scale (they stay in memory: the record carries none).
 */
export function smcObZones(analyses) {
  const out = [];
  for (const c of SMC_OB_CHARTS) {
    const a = analyses?.[c.tf];
    for (const ob of Array.isArray(a?.order_blocks) ? a.order_blocks : []) {
      if (ob?.state !== "active" || (ob.side !== "demand" && ob.side !== "supply") || !isNum(ob.top) || !isNum(ob.bottom) || !(ob.top > ob.bottom)) continue;
      const q = obQuality(ob);
      const score = r3(q.quality * SMC_OB_TF_WEIGHT[c.tf]);
      out.push({
        tf: c.tf, label: c.label, side: ob.side, tier: ob.tier === "swing" ? "swing" : "internal", low: ob.bottom, high: ob.top,
        mitigation_pct: r3(isNum(ob.mitigation_pct) ? ob.mitigation_pct : 0), origin_ms: isNum(ob.origin_time) ? ob.origin_time : null,
        ...q, score, strong: score >= SMC_OB_RULES.min_score
      });
    }
  }
  return out;
}

/**
 * Pure: the OB analyses from the feed's closed bars per chart (`candles`: { "15": [...], "60": [...], "240": [...],
 * D: [...] }, the KV series' candles), the Structure view's profile (SMC_TOOLKIT, the newest analyzeBars bars closed at
 * or before `now`). { tf: analysis }; a chart without bars analyses to no OB.
 */
export function smcObAnalyses(candles, { now = Date.now(), opts = SMC_TOOLKIT } = {}) {
  const out = {};
  for (const c of SMC_OB_CHARTS) {
    const b = smcBars(Array.isArray(candles?.[c.tf]) ? candles[c.tf] : [], { now, maxBars: Number.isInteger(opts.analyzeBars) ? opts.analyzeBars : 500 });
    out[c.tf] = analyzeBars(b, { timeframe: c.label, opts });
  }
  return out;
}

/**
 * The strategy inputs' `smcOb` ({ mode, at, zones, charts }), or null while SMC_ZONE_AHEAD_MODE is "off" (nothing read).
 * `candles` are the series loadStrategyInputs already read (the full KV series, before its 60-bar slices). Pure.
 */
export function smcObInputs(mode, candles, { now = Date.now() } = {}) {
  if (mode !== "record" && mode !== "on") return null;
  const analyses = smcObAnalyses(candles, { now });
  // Bars analysed per chart, keyed by the timeframe's word ("240" would read like a price: public-projection PRICE_LIKE).
  const charts = Object.fromEntries(SMC_OB_CHARTS.map((c) => [c.label, analyses[c.tf]?.bars ?? 0]));
  return { mode, at: new Date(now).toISOString(), zones: smcObZones(analyses), charts };
}

/**
 * Pure: the Key Level Agent's raw levels of the OBs ([{ price, tf, label, weight }], weight before the timeframe weight):
 * each OB's top and bottom at SMC_OB_RULES.base_weight x quality, in [0.21, 0.875]. The agent adds them in the
 * "order block" family (src/key-level-agent.mjs rawLevels `smcOb`).
 */
export function smcObLevels(zones) {
  const out = [];
  for (const z of Array.isArray(zones) ? zones : []) {
    if (!isNum(z?.low) || !isNum(z?.high) || !SMC_OB_TF_WEIGHT[z.tf]) continue;
    const weight = r3(SMC_OB_RULES.base_weight * (isNum(z.quality) ? z.quality : 1));
    const name = `SMC ${z.side} order block`;
    out.push({ price: z.high, tf: z.tf, label: `${name} top`, weight }, { price: z.low, tf: z.tf, label: `${name} bottom`, weight });
  }
  return out;
}

/** Pure: an OB's price-free words for the record (the room from an entry, given). */
const obWords = (z, room, risk, atrH1) => ({
  tf: z.label, side: z.side, tier: z.tier, quality: z.quality, score: z.score, strong: z.strong, mitigation_pct: z.mitigation_pct, dominance: z.dominance,
  room_atr: r2(room / atrH1), room_r: r2(room / risk), inside: room === 0, origin_ms: z.origin_ms
});

/**
 * Pure: the SMC zone_ahead verdict of a plan or trade ({ entry, stop }) on a side (dir 1 long, -1 short) against the
 * OB zones: { block, by, need_r, need_atr, ob, nearest, with_trend, trend_lean, variants }. An OB is ahead when part of
 * it lies beyond the entry (a Supply OB over a long, a Demand OB under a short); its room is the entry to its near edge,
 * 0 inside it; need = zoneNeed: max(1R, 0.75 ATR(1H)); with_trend: dir x trend >= ZONE_TREND_LEAN (Z2's lean).
 * The rule (the orchestrator's accepted design, 2026-12-02):
 *   by "strong"         the nearest STRONG opposing OB ahead (score >= min_score) is short of need: blocks, no trend
 *                       exemption;
 *   by "counter_trend"  else, an opposing OB below the strong score is short of need and the plan is not with the trend:
 *                       blocks (Z2's 'trend' rule for the weaker OBs: they keep the trend exemption).
 * `ob` is the blocking OB (else the nearest strong one ahead, for the record), `nearest` the nearest opposing OB of any
 * score. `variants` (recorded for the owner's promotion call, never read for a decision): exempt_all, what the check
 * would decide if the trend exempted every OB (Z2 'trend' on all OBs); exempt_none, if it exempted none (Z2 'all' on all
 * OBs). Null without an entry, a stop or an ATR.
 */
export function smcZoneAhead(plan, zones, { dir, atrH1, trend = null } = {}) {
  if (!plan || !(dir === 1 || dir === -1) || ![plan.entry, plan.stop, atrH1].every(isNum) || atrH1 <= 0) return null;
  const entry = plan.entry, risk = Math.abs(entry - plan.stop);
  if (!(risk > 0)) return null;
  const want = dir > 0 ? "supply" : "demand";
  const ahead = (Array.isArray(zones) ? zones : [])
    .filter((z) => z?.side === want && isNum(z.low) && isNum(z.high) && (dir > 0 ? z.high > entry : z.low < entry))
    .map((z) => ({ z, room: Math.max(0, dir > 0 ? z.low - entry : entry - z.high) }))
    .sort((a, b) => a.room - b.room || (b.z.score ?? 0) - (a.z.score ?? 0));
  const need = zoneNeed(risk, atrH1);
  const lean = isNum(trend) ? r2(trend) : null;
  const withTrend = isNum(lean) && dir * lean >= ZONE_TREND_LEAN;
  const strong = ahead.find((x) => x.z.strong) ?? null, nearest = ahead[0] ?? null;
  const short = ahead.find((x) => x.room < need) ?? null;
  const strongBlock = Boolean(strong) && strong.room < need;
  const weak = !strongBlock && !withTrend ? ahead.find((x) => !x.z.strong && x.room < need) ?? null : null;
  const by = strongBlock ? "strong" : weak ? "counter_trend" : null;
  const shown = strongBlock ? strong : weak ?? strong;
  return {
    block: Boolean(by), by,
    need_r: r2(need / risk), need_atr: r2(need / atrH1),
    ob: shown ? obWords(shown.z, shown.room, risk, atrH1) : null,
    nearest: nearest ? obWords(nearest.z, nearest.room, risk, atrH1) : null,
    with_trend: withTrend, trend_lean: lean,
    variants: { exempt_all: Boolean(short) && !withTrend, exempt_none: Boolean(short) }
  };
}

/** Pure: a verdict as a guardrail check's { pass, detail }, in words, ATR and R only. */
export function smcZoneAheadCheck(v, dir) {
  const side = dir > 0 ? "long" : "short";
  if (!v) return { pass: true, detail: "no plan, stop or 1H range to measure the room to an order block against" };
  // A weaker OB inside the room, exempt because the plan is with the trend (the variants' exempt_none says one is there).
  const exempt = v.with_trend && v.variants?.exempt_none ? "; a weaker order block inside that room is exempt with the trend" : "";
  if (!v.ob) return { pass: true, detail: `no strong ${dir > 0 ? "Supply" : "Demand"} order block ahead of the ${side} entry${exempt}` };
  const o = v.ob, what = `a ${o.strong ? "strong" : "weaker"} ${o.tf} ${o.tier} ${o.side === "demand" ? "Demand" : "Supply"} order block (quality ${o.quality}, score ${o.score})`;
  const where = o.inside ? `the ${side} entry sits inside ${what}` : `${what} lies ${o.room_atr} ATR ahead of the ${side} entry (${o.room_r}R)`;
  if (v.by === "strong") return { pass: false, detail: `${where}, short of the ${v.need_r}R it needs (a strong one: no trend exemption)` };
  if (v.by === "counter_trend") return { pass: false, detail: `${where}, short of the ${v.need_r}R it needs, and the trend is not with the trade` };
  return { pass: true, detail: `${where}, at least the ${v.need_r}R it needs${exempt}` };
}

/** Pure: the strategy's `smc_ob` reading ({ mode, zones, atr_h1, trend, levels }) or null; built in buildStrategy. */
export function smcObReading(smcOb, { atrH1 = null, trend = null } = {}) {
  if (!smcOb || (smcOb.mode !== "record" && smcOb.mode !== "on")) return null;
  const zones = Array.isArray(smcOb.zones) ? smcOb.zones : [];
  return { mode: smcOb.mode, zones, atr_h1: isNum(atrH1) ? atrH1 : null, trend: isNum(trend) ? trend : null, levels: smcObLevels(zones).length, charts: smcOb.charts ?? null };
}

/** Pure: the verdict of a plan on a side from the strategy's smc_ob reading (null without one). */
export function smcVerdictOf(strategy, plan, dir) {
  const s = strategy?.smc_ob;
  if (!s) return null;
  return smcZoneAhead(plan, s.zones, { dir, atrH1: s.atr_h1, trend: s.trend });
}

/**
 * Pure: decision.smc_zone_ahead (price-free), or null while the mode is "off" (no smc_ob on the strategy). `guards` the
 * assessment's sides (their plans), `d` decide's result (its stance, trade and, under "on", smc_zone_ahead: the
 * verdict of the trade it held back).
 */
export function smcZoneAheadRecord(strategy, guards, d) {
  const s = strategy?.smc_ob;
  if (!s) return null;
  const zones = s.zones;
  const count = (side, strong = false) => zones.filter((z) => z.side === side && (!strong || z.strong)).length;
  const sideV = (g, dir) => (g?.plan ? smcVerdictOf(strategy, g.plan, dir) : null);
  const dir = d?.stance === "BUY" ? 1 : d?.stance === "SELL" ? -1 : 0;
  // The trade it held back under "on"; else the decision's own trade (record: what the check would have decided).
  const held = d?.smc_zone_ahead ?? null;
  const tradeV = held ? held.verdict : dir && d?.trade ? smcVerdictOf(strategy, d.trade, dir) : null;
  const side = held ? held.side : dir > 0 ? "BUY" : dir < 0 ? "SELL" : null;
  const outcome = held ? "blocked" : !tradeV ? "no_trade" : tradeV.block ? (s.mode === "on" ? "blocked" : "would_block") : (s.mode === "on" ? "passed" : "would_pass");
  return {
    version: SMC_ZONE_AHEAD_VERSION, mode: s.mode, min_score: SMC_OB_RULES.min_score, need: { r: ZONE_NEED.risk, atr: ZONE_NEED.atr },
    obs: { demand: count("demand"), supply: count("supply"), strong_demand: count("demand", true), strong_supply: count("supply", true), bars: s.charts ?? null },
    confluence: { levels: s.levels, applied: s.mode === "on" },
    long: sideV(guards?.long, 1), short: sideV(guards?.short, -1),
    trade: tradeV ? { side, agent: (held ? held.agent : d?.trade?.agent) ?? null, ...tradeV } : null,
    outcome
  };
}
