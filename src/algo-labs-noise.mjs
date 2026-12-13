// Record-only noise reading of an Algo Labs paper trade (xauusd#903), stored in the trade's meta_json.noise.
//
// The entropy guard of the owner's CryptoPhys postulates, mapped onto what this system already computes and kept as a
// record. Nothing reads it to decide, gate or size: not Algo Labs' validators or plan, the paper ledger's rules, a
// guardrail, the council, Omega, the EA or a mode selector (test/algo-labs-noise.test.mjs NZ-6). It answers one offline
// question once enough paper trades have closed: do entries taken in a noisy market lose more?
//
// Per timeframe (5m, 15m, 1H), from that timeframe's own closed bars:
//   er          the 20-bar efficiency ratio, market-regime.mjs's formula: |close(t) - close(t-20)| / sum |close(i) - close(i-1)|;
//   noise       1 - er: 0 for a straight line, 1 when the path went nowhere;
//   noise_pct   the share of the previous history_bars noise values below the current one (its own quantile, no fixed cut);
//   class       "stable" at or below q30 of that history, "turbulent" above q70, "transition" between;
//   regime      market-regime.mjs's regime of the bar (ATR-share tercile x trending/ranging), for comparison.
// From the GMI HUD snapshots the view already loads for the S&D boxes: the kinetic engine's entropy and is_chaos on 15m
// and 1H, with the snapshot's age (older than two of its bars: fresh false).
// would_be_multiplier = 1 - the 5m noise_pct: the risk multiplier a noise-damped sizing would have used. Never applied.
//
// The 5m trend R² is not repeated here: it is in meta_json.context_record.trend_signals.reading.trend_strength_r2.
// The reading carries no price.

import { ER_PERIOD, atrShares, regimeAt } from "./market-regime.mjs";

export const ALGO_NOISE_VERSION = "algo_noise_v1";

export const ALGO_NOISE_RULES = Object.freeze({
  er_period: ER_PERIOD,
  history_bars: 200,
  min_history: 30,
  q_low: 0.3,
  q_high: 0.7,
  hud_max_age_bars: 2,
});

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const round = (v, k) => Math.round(v * 10 ** k) / 10 ** k;
const isBar = (b) => ["open", "high", "low", "close"].every((f) => finite(b?.[f]));

/** Pure: the efficiency ratio of every bar over `period` bars (null without enough history). */
export function efficiencyRatios(bars, period = ER_PERIOD) {
  const out = new Array(bars.length).fill(null);
  for (let i = period; i < bars.length; i++) {
    let path = 0;
    for (let j = i - period + 1; j <= i; j++) path += Math.abs(bars[j].close - bars[j - 1].close);
    out[i] = path > 0 ? Math.abs(bars[i].close - bars[i - period].close) / path : 0;
  }
  return out;
}

/** Pure: the noise reading of one timeframe's closed bars (oldest first), or { available: false, reason }. */
export function noiseOfBars(bars, rules = ALGO_NOISE_RULES) {
  const clean = (Array.isArray(bars) ? bars : []).filter(isBar);
  const ers = efficiencyRatios(clean, rules.er_period);
  const i = clean.length - 1;
  if (i < 0 || ers[i] == null) return { available: false, reason: "insufficient_bars" };
  const history = ers.slice(Math.max(0, i - rules.history_bars), i).filter((er) => er != null).map((er) => 1 - er);
  if (history.length < rules.min_history) return { available: false, reason: "insufficient_history" };
  const noise = 1 - ers[i];
  const pct = history.filter((x) => x < noise).length / history.length;
  return {
    available: true,
    er: round(ers[i], 3),
    noise: round(noise, 3),
    noise_pct: round(pct, 2),
    class: pct <= rules.q_low ? "stable" : pct > rules.q_high ? "turbulent" : "transition",
    regime: regimeAt(clean, i, atrShares(clean)),
    history: history.length,
  };
}

/** Pure: the GMI kinetic engine's entropy and chaos flag on a stored HUD snapshot, with its age; null without one. */
export function hudKineticOf(snapshot, intervalMs, { now = Date.now(), rules = ALGO_NOISE_RULES } = {}) {
  const k = snapshot?.huds?.kinetic_engine?.fields;
  if (!k || typeof k !== "object") return null;
  const openMs = Date.parse(String(snapshot?.candle_time ?? ""));
  const ageMin = Number.isFinite(openMs) ? Math.round((now - (openMs + intervalMs)) / 60_000) : null;
  return {
    entropy: finite(k.entropy) ? round(k.entropy, 3) : null,
    is_chaos: k.is_chaos === true,
    age_min: ageMin,
    fresh: ageMin != null && ageMin * 60_000 <= rules.hud_max_age_bars * intervalMs,
  };
}

/** Pure: the record-only noise reading of the bar a paper trade is opened on. */
export function algoNoiseReading({ closed5m = [], closed15m = [], closed1h = [], hud15 = null, hud60 = null, now = Date.now() } = {}, rules = ALGO_NOISE_RULES) {
  const tf = { "5m": noiseOfBars(closed5m, rules), "15m": noiseOfBars(closed15m, rules), "1H": noiseOfBars(closed1h, rules) };
  return {
    schema: ALGO_NOISE_VERSION,
    applied: false,
    tf,
    hud: { "15m": hudKineticOf(hud15, 900_000, { now, rules }), "1H": hudKineticOf(hud60, 3_600_000, { now, rules }) },
    would_be_multiplier: tf["5m"].available ? round(1 - tf["5m"].noise_pct, 2) : null,
  };
}
