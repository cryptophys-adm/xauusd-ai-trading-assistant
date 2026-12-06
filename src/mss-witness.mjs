// MSS witness (the owner 2026-12-03, relayed by the orchestrator: "setuju kerjakan dan beri bobot yang cukup dominan"):
// the newest market structure shift (an internal or swing BOS, CHoCH or CHoCH+) on each of 5m, 15m, 1H, 4H and 1D, read
// into one witness of the Decision Engine's quorum, at the weight fitted from data (MSS_RULES: 0, MSS adds nothing
// significant on the 2026-12-03 study). Before it, no component carried
// SMC structure across timeframes into the decision (Prophet's d_enc / subtype is the only structure the rooms read; the
// ICT setup, AMD, smc_choch_plus, SMC_CONFIRM_MODE and htf-cells' structureShift are record, off or narrow).
//
// Reuse only (no new primitive): the bars, the structure events and the swing trend are src/smc-structure.mjs's, pinned
// to SMC_V1 (as the studies and the ICT layer pin it). Pure, closed bars only (close_time <= now), no lookahead: the
// reading at a bar reads bars 0..that bar only (test/mss-witness.test.mjs proves it with a prefix test). No KV, no D1:
// the caller passes each chart's candles (src/strategy-engine.mjs loadStrategyInputs reads them, only while the switch
// is not off, and never stores them with the strategy inputs).
//
// MSS_WITNESS_MODE (FS1, code default off, wrangler.jsonc record):
//   off     nothing is read or computed;
//   record  decision.mss_witness stores the per-timeframe readings, the lean and the counterfactual (the quorum and the
//           deterministic replay stance with the witness against the actual ones, would_change and to which side); the
//           witnesses, the quorum, the stance, the trade, the EA signal and Omega are byte for byte off's;
//   on      the MSS card joins the quorum at MSS_WITNESS_WEIGHT, every other witness scaled by 1 - w (the POSITIONING
//           rule: outside the witness tuner, so neither the tuner nor WITNESS_TUNING_MODE's freeze can shrink it). A
//           missing or stale reading (no fresh MSS on a weighted chart) adds no card and the others keep their weights.
//           It changes the quorum guardrail in every mode, so it restarts the mode evidence (src/mode-shadow.mjs
//           ruleVersionOf adds "+mss_witness@1" in on only). RFC1 (§D: SMC confirmation removed winners; §F: OB entries
//           -5.50 R out of sample) is why on is the owner's flip alone, after the record counterfactual is reported.

import { SMC_V1, smcBars, analyzeBars } from "./smc-structure.mjs";

export const MSS_WITNESS_VERSION = "cryptophys.mss-witness.v1";
export const MSS_WITNESS_MODES = Object.freeze(["off", "record", "on"]);
/** MSS_WITNESS_MODE: "off" unless "record" or "on". */
export function mssWitnessMode(env) {
  const v = String(env?.MSS_WITNESS_MODE ?? "").trim().toLowerCase();
  return MSS_WITNESS_MODES.includes(v) ? v : "off";
}

/** The charts, in order, with the bars the reader analyses on each (the newest of the feed's closed bars). */
export const MSS_CHARTS = Object.freeze([
  Object.freeze({ tf: "5", label: "5m", bars: 160 }),
  Object.freeze({ tf: "15", label: "15m", bars: 160 }),
  Object.freeze({ tf: "60", label: "1H", bars: 160 }),
  Object.freeze({ tf: "240", label: "4H", bars: 160 }),
  Object.freeze({ tf: "D", label: "1D", bars: 160 })
]);

/**
 * The fitted rules (the owner 2026-12-03: "lakukan komputasi supaya bobotnya proper bukan spekulasi"; the hand-picked
 * 0.25 and the 15m > 1H > 4H > 1D order were dropped). Every number below is the output of scripts/studies/mss-witness
 * (mss-witness-study-v1, report.md), fitted on the chronological train 70% of 1,565 production decisions, 2026-11-09
 * to 2026-12-03, and checked on the newest 30%. A change is a re-run of the study and a new version, not a hand edit:
 *   max_age_bars  per chart, the freshness cap whose MSS-side hit rate stood furthest above 0.5 on train (binomial z,
 *                 n >= 30, grid 2..48 bars);
 *   tier_weight   a swing break 1; the internal factor fitted on train jointly with the horizon weights (grid 0.2..1):
 *                 0.2, the grid's floor (internal breaks carry almost nothing);
 *   tf_weights    the train argmin of the Brier score of p(up) = 0.5 + a x lean over a 0.1 simplex grid, one set for
 *                 every mode (intraday, swing and range were too thin to fit apart). NOT validated: the calibration
 *                 slope on test was 0 and neither half beat the base rate, so the lean is recorded, not trusted;
 *   weight        the witness tuner's estimator (replayDecision, arms 0.02..0.28 against no MSS, pairedTally, Holm,
 *                 discovery 200 on train, the test holdout no worse): no arm passed (Holm p 1 for every arm; every test
 *                 bootstrap CI included 0), so the fitted weight is 0. With weight 0, `on` adds no card and moves
 *                 nothing; `record` keeps storing the readings so a re-fit on more data can revisit it.
 * w = 0 IS the fit, not a placeholder. Re-fit trigger (MSS_STUDY.refit_when): re-run the study when at least 200
 * non-scalp (intraday, swing, range) decisions are scorable, or 60 more trading days have passed; the fit moves only
 * through a new study version and its hashes here.
 */
export const MSS_STUDY = Object.freeze({
  id: "mss-witness-study-v1", date: "2026-12-03",
  data_sha256: "a7e81aaa738a494b9448129e33621d4259b8b256cc7f1f13eae30525ad1b0993",
  script_sha256: "681a6229074c9ce2dd7b7a75ea5a9b1082738309940f2b25ee101b0ffaadf3f9",
  result_sha256: "b6210d7abaf1f9a9b86a4a179e53e05bbee86030e89b3f25cf982f01c9910684",
  verdict: "adds_nothing_significant",
  refit_when: "at least 200 non-scalp decisions scorable, or 60 more trading days"
});
const FITTED_TF_WEIGHTS = Object.freeze({ 5: 0, 15: 0, 60: 0.3, 240: 0, D: 0.7 });
export const MSS_RULES = Object.freeze({
  profile: "SMC_V1",
  max_age_bars: Object.freeze({ 5: 4, 15: 24, 60: 32, 240: 2, D: 8 }),
  tier_weight: Object.freeze({ swing: 1, internal: 0.2 }),
  tf_weights: Object.freeze({ scalp: FITTED_TF_WEIGHTS, intraday: FITTED_TF_WEIGHTS, range: FITTED_TF_WEIGHTS, swing: FITTED_TF_WEIGHTS }),
  weight: 0,
  study: MSS_STUDY
});
export const MSS_WITNESS_WEIGHT = MSS_RULES.weight;
/** The rule token src/mode-shadow.mjs ruleVersionOf adds while the switch is on. */
export const MSS_RULE_TOKEN = "mss_witness@1";
/** The witness card's key. */
export const MSS_KEY = "MSS";

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100;
const sideWord = (dir) => (dir > 0 ? "buy" : dir < 0 ? "sell" : null);

/** Pure: the trading mode's chart weights (intraday when unknown). */
export const mssTfWeights = (mode) => MSS_RULES.tf_weights[String(mode ?? "").toLowerCase()] ?? MSS_RULES.tf_weights.intraday;

/**
 * Pure: one chart's newest MSS at `now`: { tf (the chart's label), bars, side, dir, kind, tier, bars_ago, fresh, swing_trend } or a
 * reading with side null (too few bars, no break yet). Price-free.
 */
export function mssChartReading(candles, chart, { now = Infinity, withLevel = false } = {}) {
  const base = { tf: chart.label, bars: 0, side: null, dir: 0, kind: null, tier: null, bars_ago: null, fresh: false, swing_trend: null };
  let b;
  try { b = smcBars(candles, { now, maxBars: chart.bars }); } catch { return base; }
  if (b.length < 3 * SMC_V1.swingK) return { ...base, bars: b.length };
  let a;
  try { a = analyzeBars(b, { timeframe: chart.label, opts: SMC_V1 }); } catch { return { ...base, bars: b.length }; }
  const e = (a.structure || []).at(-1) ?? null;
  const out = { ...base, bars: b.length, swing_trend: a.trend?.swing ?? null };
  if (!e) return out;
  const ago = b.length - 1 - e.break_idx;
  // SW3 (src/technical-confluence.mjs): withLevel adds the broken swing's level for the engine's confluence anchors only
  // (internal: it is a price; never in this witness's record, which never asks for it).
  return { ...out, side: sideWord(e.direction), dir: e.direction, kind: e.kind, tier: e.tier, bars_ago: ago, fresh: ago <= (MSS_RULES.max_age_bars[chart.tf] ?? 0), ...(withLevel && Number.isFinite(e.price) ? { level: e.price } : {}) };
}

/** Pure: the 4H / 1D swing structure: both agree, one alone, else "mixed" or null. */
function htfOf(h4, d1) {
  if (h4 && d1) return h4 === d1 ? h4 : "mixed";
  return h4 ?? d1 ?? null;
}

/**
 * Pure: the MSS reading of every chart and the combined lean. `candles`: { "5", "15", "60", "240", "D": candles }.
 * `mode`: the trading mode (the chart weights). Returns { version, mode, tf_weights, htf, charts: [...], lean, fresh,
 * trigger_5m, available, summary }. The lean is Σ weight × direction × tier weight over the fresh weighted charts, in
 * [-1, 1]; available when at least one weighted chart has a fresh MSS. Price-free.
 */
export function mssReading(candles, { now = Infinity, mode = "intraday" } = {}) {
  const tw = mssTfWeights(mode);
  const raw = MSS_CHARTS.map((c) => mssChartReading(candles?.[c.tf] ?? [], c, { now }));
  const byTf = Object.fromEntries(MSS_CHARTS.map((c, i) => [c.tf, raw[i]]));
  const htf = htfOf(byTf["240"]?.swing_trend ?? null, byTf.D?.swing_trend ?? null);
  const charts = raw.map((r, i) => ({
    ...r, weight: tw[MSS_CHARTS[i].tf] ?? 0,
    with_trend: r.dir === 0 || htf === null || htf === "mixed" ? null : (htf === "up") === (r.dir > 0)
  }));
  const counted = charts.filter((c) => c.weight > 0 && c.fresh && c.dir !== 0);
  const lean = counted.length ? r2(Math.max(-1, Math.min(1, counted.reduce((s, c) => s + c.weight * c.dir * (MSS_RULES.tier_weight[c.tier] ?? 0), 0)))) : null;
  const t5 = byTf["5"];
  const words = counted.map((c) => `${c.tf} ${c.kind} ${c.side} (${c.tier}, ${c.bars_ago} bars ago)`).join("; ");
  return {
    // The charts by their labels (5m, 15m, 1H, 4H, 1D) in the record: never a bare minute count.
    version: MSS_WITNESS_VERSION, mode: String(mode ?? "intraday"), tf_weights: Object.fromEntries(MSS_CHARTS.map((c) => [c.label, tw[c.tf] ?? 0])), htf,
    charts: charts.map(({ dir, ...c }) => c), lean, fresh: counted.length, available: lean !== null,
    trigger_5m: t5?.fresh ? t5.side : null,
    summary: counted.length ? `The newest fresh market structure shifts: ${words}. The 4H/1D swing structure reads ${htf ?? "none"}.` : "No fresh market structure shift on a weighted chart."
  };
}

/** Pure: the witness card of a reading (null when there is none to count). */
export function mssCard(reading, { weight = MSS_WITNESS_WEIGHT } = {}) {
  if (!reading?.available || !finite(reading.lean)) return null;
  return {
    key: MSS_KEY, label: "Market structure (MSS)", role: "the newest structure shift per timeframe", weight,
    available: true, stale: false, lean: reading.lean, side: reading.lean >= 0.15 ? "BUY" : reading.lean <= -0.15 ? "SELL" : "NEUTRAL",
    decision: null, confidence: null, summary: reading.summary, at: null
  };
}

/** Pure: the cards with the MSS witness in (every other card scaled by 1 - w), or the cards as they are without one. */
export function withMssWitness(cards, reading, { weight = MSS_WITNESS_WEIGHT } = {}) {
  const card = mssCard(reading, { weight });
  if (!card || !(weight > 0 && weight < 1)) return cards;
  return [...(cards || []).map((c) => ({ ...c, weight: finite(c.weight) ? Math.round(c.weight * (1 - weight) * 1e4) / 1e4 : c.weight })), card];
}

/**
 * Pure: the deterministic stance of a quorum over the guardrails' other checks (the witness tuner's replay rule,
 * src/witness-tuning.mjs replayDecision): a side is allowed when its quorum passes and every other check passes; both
 * allowed, the larger share; one, that one; none, WAIT. `checks`: { long: [{ id, pass }], short }.
 */
export function replayStance(quorum, checks, { quorum_min, lean }) {
  const passQ = (dir) => {
    const share = dir > 0 ? quorum?.long_share : quorum?.short_share;
    const opposing = dir > 0 ? quorum?.short_share : quorum?.long_share;
    return share > quorum_min || (dir * (quorum?.score ?? 0) >= lean && share > opposing);
  };
  const others = (list) => (Array.isArray(list) ? list : []).every((c) => c?.id === "quorum" || c?.id === "confirmation" || c?.pass === true);
  const long = passQ(1) && others(checks?.long), short = passQ(-1) && others(checks?.short);
  const stance = long && short ? ((quorum?.long_share ?? 0) >= (quorum?.short_share ?? 0) ? "BUY" : "SELL") : long ? "BUY" : short ? "SELL" : "WAIT";
  return { stance, long, short, quorum_long: passQ(1), quorum_short: passQ(-1) };
}

const slimQ = (q) => (q ? { score: q.score ?? null, long_share: q.long_share ?? null, short_share: q.short_share ?? null } : null);

/**
 * Pure: decision.mss_witness. `actual`: the decision's own quorum; `withMss`: the quorum with the witness in (record:
 * the counterfactual; on: the one in force, so `actual` is then the quorum without it); `checks`: the guardrails'
 * checks; `stance`: the decision's stance. would_change compares the replay stances (the tuner's deterministic rule),
 * so the outcomes can score the counterfactual later; `to` is the replay stance with the witness. Price-free.
 */
export function mssWitnessRecord({ mode, reading, actual = null, withMss = null, checks = null, thresholds = {}, stance = "WAIT", weight = MSS_WITNESS_WEIGHT } = {}) {
  // available: a fresh weighted reading exists; counted: it would carry weight in the quorum (never at the fitted 0).
  const available = Boolean(mssCard(reading, { weight }));
  const counted = available && weight > 0 && weight < 1;
  const without = actual ? replayStance(actual, checks, thresholds) : null;
  const withIt = withMss ? replayStance(withMss, checks, thresholds) : null;
  const wouldChange = Boolean(counted && without && withIt && without.stance !== withIt.stance);
  return {
    version: MSS_WITNESS_VERSION, mode, rule: MSS_RULE_TOKEN, weight, available, counted, applied: mode === "on" && counted,
    lean: reading?.lean ?? null, fresh: reading?.fresh ?? 0, htf: reading?.htf ?? null, trigger_5m: reading?.trigger_5m ?? null,
    tf_weights: reading?.tf_weights ?? null,
    charts: (reading?.charts || []).map((c) => ({ tf: c.tf, side: c.side, kind: c.kind, tier: c.tier, bars_ago: c.bars_ago, fresh: c.fresh, with_trend: c.with_trend, weight: c.weight })),
    stance: ["BUY", "SELL"].includes(stance) ? stance : "WAIT",
    quorum_without: slimQ(actual), quorum_with: slimQ(withMss),
    replay_without: without ? without.stance : null, replay_with: withIt ? withIt.stance : null,
    allowed_without: without ? { long: without.long, short: without.short } : null, allowed_with: withIt ? { long: withIt.long, short: withIt.short } : null,
    would_change: wouldChange, to: wouldChange ? withIt.stance : null
  };
}
