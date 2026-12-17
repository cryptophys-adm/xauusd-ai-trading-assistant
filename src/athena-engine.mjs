// Athena (Nexus Local, RFC #1064): the four-trend burst plan, ported from the local engine of the private repository
// cryptophys-adm/cryptophys-algo-labs-local: the live version, tag nexus-local-live-2026-12-17 (f8c341a), whose engine is
// byte for byte bc8d439's; the live settings (deploy/nexus-local.live.env): the burst plan, no candle confirmation, the
// daily trend asked, 1 position (test/athena-live-settings.test.mjs).
// Pure: no I/O, no clock. Record only: nothing in a decision, guardrail, council, Omega, EA, mode-selector or
// AL_INTEGRATION path reads it (src/athena-record.mjs is its only caller, besides its tests and the report).
//
//   readings D1, 4H, 1H, 15m   (close - mean of the last 20 closes) / (2 x 14-bar ATR over the last 30 bars), -1..+1;
//                              the daily bars are completed trading days built from closed 1H bars (dailyBars)
//   cards                      the four readings, KEY_LEVELS (local swing zones), REGIME (1H direction x efficiency),
//                              TREND_TF (D1, 4H, 1H weighted 0.4, 0.35, 0.25), with the cloud's B-11 weights
//   side                       the seven-card quorum (quorumOf, quorumPasses: LEAN 0.15, QUORUM_MIN 0.5)
//   entry rule                 all four readings at least 0.15 on that side, at a 15m close from 07:00 to 20:00 UTC
//   plan                       at market, a fixed stop and target (60 of price each, 1R), locks 8:1, 20:8, 40:25
// The parity test (test/athena-parity.test.mjs) checks every output against the local engine's own, exported by
// scripts/athena/export-parity-fixtures.mjs.

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const clamp1 = (v) => Math.max(-1, Math.min(1, v));

export const ATHENA_ENGINE_VERSION = "cryptophys.athena-engine.v1";
/**
 * The version copied (the owner on #1064, 2026-12-17: "an exact copy of the Nexus Local version that runs live"): the tag
 * nexus-local-live-2026-12-17 at f8c341a. Its engine, entry step, settings loader and executor are byte for byte those of
 * bc8d439, where the parity fixtures were exported (re-exported at the tag: identical but for the commit label). The
 * study harness of the RFC's evidence (8362eb1, branch research/neutral-mark-study) is not in the tag; it only adds the
 * backtest's `spread` option, so the fixtures' 1.5x runs come from it.
 */
export const ATHENA_SOURCE = Object.freeze({ repo: "cryptophys-adm/cryptophys-algo-labs-local", live_tag: "nexus-local-live-2026-12-17", engine_commit: "f8c341a", fixture_commit: "bc8d439", study_commit: "8362eb1", rfc: 1064 });
/** The cloud engine's B-11 weights of the seven witnesses the plan has (src/decision-engine.mjs B11_SW1B_WEIGHTS). */
export const ATHENA_WEIGHTS = Object.freeze({ D1: 0.1263, H4: 0.1263, H1: 0.1263, M15: 0.0947, KEY_LEVELS: 0.0395, REGIME: 0.0395, TREND_TF: 0.0395 });
export const ATHENA_TFS = Object.freeze(["D1", "H4", "H1", "M15"]);
export const ATHENA_RULES = Object.freeze({
  lean: 0.15, // a card under this is neutral; also the entry rule's mark for the four readings
  quorum_min: 0.5,
  pivot_k_h4: 3, pivot_k_h1: 5, // bars on each side that confirm a swing
  min_h1_bars: 480, min_h4_bars: 120, // the history the plan was tested with; with less it waits ("not_enough_history")
  buffers: Object.freeze({ m15: 520, h1: 520, h4: 140 }), // the bars the engine is given (the study's getBars)
  burst_tp: 60, burst_stop: 60, // in units of price: 1R
  burst_locks: Object.freeze([Object.freeze([8, 1]), Object.freeze([20, 8]), Object.freeze([40, 25])]), // [at, to]: after `at` in favour the stop goes `to` beyond the entry
  burst_from_hour: 7, burst_to_hour: 20, // UTC hour of the decided bar's close
});

/** Average true range of closed bars: the mean of the last n true ranges. */
export function atr(bars, n = 14) {
  const c = (bars || []).filter((b) => isNum(b?.high) && isNum(b?.low) && isNum(b?.close));
  if (c.length < 2) return null;
  const tr = [];
  for (let i = 1; i < c.length; i++) tr.push(Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close)));
  const last = tr.slice(-n);
  return last.reduce((s, v) => s + v, 0) / last.length;
}

/**
 * Daily bars from closed 1H bars: a new trading day starts at the first 1H bar after a gap of more than 1.5 hours (the
 * daily break, the weekend), so no time zone or DST rule is needed. The day in progress is never a daily bar, and a day
 * cut off at the start of the buffer (under 20 bars) is dropped.
 */
export function dailyBars(h1Bars) {
  const days = [];
  let cur = null;
  for (const b of h1Bars || []) {
    if (!isNum(b?.open_ms) || !isNum(b?.close)) continue;
    if (!cur || b.open_ms - cur.last_open_ms > 1.5 * 3_600_000) { if (cur) days.push(cur); cur = { open_ms: b.open_ms, open: b.open, high: b.high, low: b.low, close: b.close, close_ms: b.close_ms, last_open_ms: b.open_ms, bars: 1 }; continue; }
    cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low); cur.close = b.close; cur.close_ms = b.close_ms; cur.last_open_ms = b.open_ms; cur.bars += 1;
  }
  return days.filter((d, i) => i > 0 || d.bars >= 20);
}

/** One timeframe's trend reading, or null under 20 bars. */
export function trendLean(bars) {
  const c = (bars || []).filter((b) => isNum(b?.close));
  if (c.length < 20) return null;
  const mean = c.slice(-20).reduce((t, b) => t + b.close, 0) / 20;
  const a = atr(c.slice(-30));
  return isNum(a) && a > 0 ? clamp1((c.at(-1).close - mean) / (2 * a)) : null;
}

/** Direction x efficiency of the last 20 1H closes, times 0.6 (the cloud's regimeLean without its Hurst sensor). */
export function regimeLean(h1Bars, n = 20) {
  const c = (h1Bars || []).filter((b) => isNum(b?.close)).slice(-(n + 1)).map((b) => b.close);
  if (c.length < 6) return null;
  const net = c.at(-1) - c[0];
  let path = 0;
  for (let i = 1; i < c.length; i++) path += Math.abs(c[i] - c[i - 1]);
  return clamp1(Math.sign(net) * (path > 0 ? Math.abs(net) / path : 0) * 0.6);
}

/** D1, 4H and 1H readings weighted 0.4, 0.35, 0.25 (a missing one drops out). */
export function trendTfLean({ d1 = null, h4 = null, h1 = null } = {}) {
  const parts = [[d1, 0.4], [h4, 0.35], [h1, 0.25]].filter((p) => isNum(p[0]));
  if (!parts.length) return null;
  return parts.reduce((t, p) => t + p[0] * p[1], 0) / parts.reduce((t, p) => t + p[1], 0);
}

/**
 * Local key zones: a confirmed swing high is a zone from its bar's body top to its high, a swing low from its low to the
 * body bottom; a zone a later bar closed through is gone. 4H swings and the previous day's high and low are major, 1H
 * swings minor. Overlapping zones merge. Used for the KEY_LEVELS card only.
 */
export function localZones({ h1 = [], h4 = [], d1 = [], rules = ATHENA_RULES } = {}) {
  const out = [];
  const swings = (bars, k, major) => {
    for (let i = k; i < bars.length - k; i++) {
      const b = bars[i];
      let hi = true, lo = true;
      for (let j = i - k; j <= i + k; j++) { if (j === i) continue; if (bars[j].high >= b.high) hi = false; if (bars[j].low <= b.low) lo = false; }
      if (!hi && !lo) continue;
      const top = Math.max(b.open, b.close), bottom = Math.min(b.open, b.close);
      const z = hi ? { low: top, high: b.high } : { low: b.low, high: bottom };
      let broken = false;
      for (let j = i + 1; j < bars.length; j++) { if (hi ? bars[j].close > z.high : bars[j].close < z.low) { broken = true; break; } }
      if (!broken) out.push({ low: r2(z.low), high: r2(z.high), major });
    }
  };
  swings(h4, rules.pivot_k_h4, true);
  swings(h1, rules.pivot_k_h1, false);
  const pd = d1.at(-1);
  if (pd && isNum(pd.high) && isNum(pd.low)) {
    out.push({ low: r2(pd.high), high: r2(pd.high), major: true });
    out.push({ low: r2(pd.low), high: r2(pd.low), major: true });
  }
  out.sort((a, b) => a.low - b.low);
  const merged = [];
  for (const z of out) {
    const m = merged.at(-1);
    if (m && z.low <= m.high) { m.high = Math.max(m.high, z.high); if (z.major && !m.major) m.major = true; }
    else merged.push({ ...z });
  }
  return merged;
}

/** Towards the side with more room to the nearest zone (the cloud's keyLevelsLean). */
export function keyLevelsLean({ price, zones = [], atrH1 = null } = {}) {
  if (!isNum(price) || !zones.length) return null;
  const mid = (z) => (z.low + z.high) / 2;
  const sup = zones.filter((z) => z.high < price || (z.low <= price && price <= z.high && price >= mid(z)));
  const res = zones.filter((z) => !sup.includes(z));
  const dSup = sup.length ? Math.min(...sup.map((z) => Math.max(0, price - z.high))) : null;
  const dRes = res.length ? Math.min(...res.map((z) => Math.max(0, z.low - price))) : null;
  const unit = isNum(atrH1) && atrH1 > 0 ? atrH1 : null;
  if (dSup != null && dRes != null) { const span = Math.max(dRes + dSup, unit ?? 0); return span > 0 ? (0.6 * (dRes - dSup)) / span : 0; }
  if (dSup != null) return unit && dSup <= unit ? 0.3 : 0;
  if (dRes != null) return unit && dRes <= unit ? -0.3 : 0;
  return null;
}

/** The weighted quorum of cards { key, weight, lean }: the score and each side's share of the directional weight. */
export function quorumOf(cards, { lean = ATHENA_RULES.lean } = {}) {
  const counting = (cards || []).filter((c) => isNum(c.lean) && isNum(c.weight) && c.weight > 0);
  const all = counting.reduce((s, c) => s + c.weight, 0);
  if (!all) return { score: null, long_share: 0, short_share: 0, witnesses: 0 };
  const directional = counting.filter((c) => Math.abs(c.lean) >= lean);
  const dirW = directional.reduce((s, c) => s + c.weight, 0);
  const total = dirW > 0 ? dirW : all;
  const share = (pred) => directional.filter(pred).reduce((s, c) => s + c.weight, 0) / total;
  return { score: r2(counting.reduce((s, c) => s + c.weight * c.lean, 0) / all), long_share: r2(share((c) => c.lean >= lean)), short_share: r2(share((c) => c.lean <= -lean)), witnesses: counting.length };
}

/** The quorum test for one side (dir +1 long, -1 short). */
export function quorumPasses(q, dir, rules = ATHENA_RULES) {
  if (!isNum(q?.score)) return false;
  const share = dir > 0 ? q.long_share : q.short_share, opposing = dir > 0 ? q.short_share : q.long_share;
  return share > rules.quorum_min || (q.score * dir >= rules.lean && share > opposing);
}

/** True when all four readings are at least `lean` on side `dir`. */
export function entryRuleHolds(cards, dir, rules = ATHENA_RULES) {
  if (!dir) return false;
  const lean = Object.fromEntries((cards || []).map((c) => [c.key, c.lean]));
  return ATHENA_TFS.every((k) => isNum(lean[k]) && lean[k] * dir >= rules.lean);
}

/**
 * Pure: the decision at the close of the latest 15m bar, from closed bars only ({ open_ms, close_ms, open, high, low,
 * close }): `m15` ends with the decided bar; 1H and 4H bars that close after it are left out here. Returns
 * { key, at_ms, price, stance, reason, history, history_ok, cards, quorum, side, entry_rule_holds, in_hours, atr_h1,
 * zones, trade }. `side` is the quorum's side (also when the plan waits), `trade` the market plan or null.
 */
export function athenaDecision({ m15 = [], h1 = [], h4 = [], rules = ATHENA_RULES, weights = ATHENA_WEIGHTS } = {}) {
  const last = m15.at(-1);
  if (!last || !isNum(last.close)) return null;
  const at = last.close_ms;
  const hour = new Date(at).getUTCHours();
  const inHours = hour >= rules.burst_from_hour && hour < rules.burst_to_hour;
  const base = { key: `ATHENA:XAUUSD:15:${last.open_ms}`, at_ms: at, price: last.close, stance: "WAIT", trade: null, in_hours: inHours, side: null, entry_rule_holds: false };
  const h1c = h1.filter((b) => b.close_ms <= at), h4c = h4.filter((b) => b.close_ms <= at);
  const d1 = dailyBars(h1c);
  const atrH1 = atr(h1c);
  const history = { m15: m15.length, h1: h1c.length, h4: h4c.length, d1: d1.length };
  const lean = { D1: trendLean(d1), H4: trendLean(h4c), H1: trendLean(h1c), M15: trendLean(m15) };
  if (!isNum(atrH1) || h1c.length < rules.min_h1_bars || h4c.length < rules.min_h4_bars || !Object.values(lean).every(isNum)) {
    return { ...base, reason: "not_enough_history", history, history_ok: false, cards: [], quorum: quorumOf([]), atr_h1: null, zones: null };
  }
  const zones = localZones({ h1: h1c, h4: h4c, d1, rules });
  const cards = [
    ...ATHENA_TFS.map((k) => ({ key: k, weight: weights[k], lean: r2(lean[k]) })),
    { key: "KEY_LEVELS", weight: weights.KEY_LEVELS, lean: r2(keyLevelsLean({ price: last.close, zones, atrH1 })) },
    { key: "REGIME", weight: weights.REGIME, lean: r2(regimeLean(h1c)) },
    { key: "TREND_TF", weight: weights.TREND_TF, lean: r2(trendTfLean({ d1: lean.D1, h4: lean.H4, h1: lean.H1 })) },
  ];
  const quorum = quorumOf(cards, rules);
  const out = { ...base, history, history_ok: true, cards, quorum, atr_h1: r2(atrH1), zones: zones.length };
  const dir = quorumPasses(quorum, 1, rules) ? 1 : quorumPasses(quorum, -1, rules) ? -1 : 0;
  if (!dir) return { ...out, reason: "no_quorum" };
  const side = dir > 0 ? "BUY" : "SELL";
  const holds = entryRuleHolds(cards, dir, rules);
  const withSide = { ...out, side, bias: side, entry_rule_holds: holds };
  if (!holds) return { ...withSide, reason: "trend_not_aligned" };
  if (!inHours) return { ...withSide, reason: "outside_burst_hours" };
  const entry = r2(last.close);
  // `bias` names the side of a plan that waits; a plan that trades carries it as its stance (the local engine's shape)
  const { bias: _bias, ...traded } = withSide;
  return {
    ...traded, stance: side, reason: "ok",
    trade: { side, action: "ENTER_MARKET", entry, stop: r2(entry - dir * rules.burst_stop), tp: r2(entry + dir * rules.burst_tp), locks: rules.burst_locks.map(([a, t]) => ({ at: a, to: t })) },
  };
}

/** Pure: the engine's inputs at the close `atMs` from full series: the last buffers' worth of bars closed by then. */
export function athenaInputsAt({ m15 = [], h1 = [], h4 = [] }, atMs, rules = ATHENA_RULES) {
  const closed = (bars, n) => { let j = bars.length; while (j > 0 && bars[j - 1].close_ms > atMs) j--; return bars.slice(Math.max(0, j - n), j); };
  return { m15: closed(m15, rules.buffers.m15), h1: closed(h1, rules.buffers.h1), h4: closed(h4, rules.buffers.h4) };
}
