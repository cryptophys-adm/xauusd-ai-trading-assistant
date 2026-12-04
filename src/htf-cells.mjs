// Range mode, step 1 (owner 2026-11-18, confirmed: "Setuju"): the H4/D1 trend filter and the evidence gate per cell.
//
// The replay showed the range strategies win on one side and lose on the other: selling the top of a range in a
// downtrend paid, buying its bottom lost 0/11. So for the range strategies (RANGE_GATED_AGENTS):
//   1. The HTF trend: H4 and D1, each "up", "down" or "flat" from its EMA(50) and the EMA's slope over 5 closed bars,
//      combined ("mixed" when they disagree). A side is "with", "against" or "neutral" to it.
//   2. Against a clear HTF trend a range strategy does not trade (htf_against). Its counter-trend trades are the
//      reversal probation's (a later step), never this gate's. An unknown trend (too few bars) trades nothing.
//   3. With the trend or with no clear trend, a range strategy trades only in a cell (agent x side x HTF context)
//      whose own replayed record passes CELL_GATE: at least 30 resolved setups at +0.10R or better. Fewer setups
//      collect; a record below the bar holds the cell.
// Every other agent is untouched. Nothing here sizes a trade or bypasses a risk check: a gated trade has no side.

export const RANGE_GATED_AGENTS = Object.freeze(["range_fade", "sweep_reversal"]);
export const CELL_GATE = Object.freeze({ min_setups: 30, min_mean_r: 0.10 });
export const HTF_RULES = Object.freeze({ ema_period: 50, slope_bars: 5, min_bars: 56 });
export const HTF_CONTEXTS = Object.freeze(["with", "against", "neutral", "unknown"]);

// Counter-trend reversal probation (owner 2026-11-18, confirmed: "Setuju"; live: "Ya, lanjut di live"). A reversal against
// the H4/D1 trend may trade before its cell passes, but only:
//   - for the reversal strategy (sweep_reversal: its plan already needs a sweep of a key zone reclaimed at the 15m close,
//     and puts the stop beyond the sweep's extreme);
//   - with a change of structure (CHoCH/BOS) on a closed H1 or H4 candle: its close beyond the latest swing point against
//     the trade (structureShift);
//   - at half the risk and half the hard cap, one probation position at a time, never against an open position;
//   - until it graduates (its cell passes: full risk) or reverts (its last PROBATION.revert_last_n probation trades
//     average under 0R: no more probation for the cell until it passes); the owner can switch it off.
export const PROBATION = Object.freeze({ agents: ["sweep_reversal"], risk_scale: 0.5, revert_last_n: 5, swing_bars: 2, lookback: 30 });
export const PROBATION_KEY = "omega:probation:v1";

/**
 * Pure: a change of structure on closed bars at `closeMs`: the last closed bar's close beyond the latest swing point
 * against the trade (for a BUY above the latest swing high, a high with PROBATION.swing_bars lower highs each side).
 * Returns { ok, level } (ok false with level null when no swing point is found).
 */
export function structureShift(bars, side, closeMs, rules = PROBATION) {
  const closed = (Array.isArray(bars) ? bars : []).filter((b) => isNum(b?.close) && isNum(b?.high) && isNum(b?.low) && isNum(closeMsOf(b)) && closeMsOf(b) <= closeMs)
    .sort((a, b) => closeMsOf(a) - closeMsOf(b)).slice(-rules.lookback);
  const k = rules.swing_bars, last = closed.at(-1);
  if (!last || closed.length < 2 * k + 2) return { ok: false, level: null };
  const buy = side === "BUY";
  for (let i = closed.length - 1 - k; i >= k; i -= 1) {
    const v = buy ? closed[i].high : closed[i].low;
    const around = [...closed.slice(i - k, i), ...closed.slice(i + 1, i + 1 + k)];
    const pivot = around.every((b) => (buy ? b.high < v : b.low > v));
    if (!pivot) continue;
    return { ok: buy ? last.close > v : last.close < v, level: v };
  }
  return { ok: false, level: null };
}

/** Pure: the H1 and H4 structure for both sides at `closeMs`. */
export function structureAt({ h1 = [], h4 = [] } = {}, closeMs) {
  const at = (side) => ({ h1: structureShift(h1, side, closeMs).ok, h4: structureShift(h4, side, closeMs).ok });
  return { BUY: at("BUY"), SELL: at("SELL") };
}

/** Pure: the probation control from KV: { enabled, reverted: { [cellKey]: { at_ms, mean_r, trades } } } (enabled by default). */
export function probationFrom(raw) {
  let v = raw;
  if (typeof raw === "string") { try { v = JSON.parse(raw); } catch { v = null; } }
  return { enabled: v?.enabled !== false, reverted: v?.reverted && typeof v.reverted === "object" ? v.reverted : {} };
}

/** Pure: the mean R of the last `n` closed probation trades of a cell (newest last: [{ r }]), or null with fewer. */
export function probationVerdict(trades, n = PROBATION.revert_last_n) {
  const rs = (trades || []).map((t) => t?.r).filter(isNum);
  if (rs.length < n) return { revert: false, mean_r: null, trades: rs.length };
  const last = rs.slice(-n), mean = r3(last.reduce((a, b) => a + b, 0) / n);
  return { revert: mean < 0, mean_r: mean, trades: rs.length };
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const closeMsOf = (b) => (isNum(b?.close_ms) ? b.close_ms : Date.parse(b?.close_time ?? ""));
const r3 = (x) => Math.round(x * 1000) / 1000;

/** Pure: one timeframe's trend at `closeMs` from its bars closed by then: "up", "down", "flat", or null (too few). */
export function tfTrend(bars, closeMs, rules = HTF_RULES) {
  const closed = (Array.isArray(bars) ? bars : []).filter((b) => isNum(b?.close) && isNum(closeMsOf(b)) && closeMsOf(b) <= closeMs)
    .sort((a, b) => closeMsOf(a) - closeMsOf(b));
  if (closed.length < rules.min_bars) return null;
  const k = 2 / (rules.ema_period + 1);
  let ema = closed.slice(0, rules.ema_period).reduce((s, b) => s + b.close, 0) / rules.ema_period;
  const emas = [];
  for (let i = rules.ema_period; i < closed.length; i += 1) { ema = closed[i].close * k + ema * (1 - k); emas.push(ema); }
  if (emas.length <= rules.slope_bars) return null;
  const now = emas.at(-1), before = emas.at(-1 - rules.slope_bars), last = closed.at(-1).close;
  if (last > now && now > before) return "up";
  if (last < now && now < before) return "down";
  return "flat";
}

/** Pure: the HTF trend from H4 and D1: both agree, or one is flat and the other not: that way; they disagree: "mixed". */
export function htfTrend(h4, d1) {
  if (h4 == null || d1 == null) return null;
  if (h4 === d1) return h4;
  if (h4 === "flat") return d1;
  if (d1 === "flat") return h4;
  return "mixed";
}

/** Pure: a side's context to the HTF trend: "with", "against", "neutral" (flat or mixed) or "unknown". */
export function htfContext(side, trend) {
  if (trend == null || (side !== "BUY" && side !== "SELL")) return "unknown";
  if (trend === "up") return side === "BUY" ? "with" : "against";
  if (trend === "down") return side === "SELL" ? "with" : "against";
  return "neutral";
}

/** Pure: the HTF trend and both timeframes' own at `closeMs`. */
export function htfAt({ h4 = [], d1 = [] } = {}, closeMs) {
  const a = tfTrend(h4, closeMs), b = tfTrend(d1, closeMs);
  return { h4: a, d1: b, trend: htfTrend(a, b) };
}

/** The H1, H4 and D1 bars of the market-data cache (empty on any failure). */
export async function loadHtfBars(env) {
  const read = async (tf) => {
    try {
      const rec = JSON.parse((await env?.SIGNAL_CACHE?.get?.(`market-data:v2:series:OANDA:XAUUSD|${tf}`)) || "null");
      return Array.isArray(rec?.candles) ? rec.candles : [];
    } catch { return []; }
  };
  const [h1, h4, d1] = await Promise.all([read("1h"), read("4h"), read("1D")]);
  return { h1, h4, d1 };
}

export const cellKey = (agent, side, context) => `${agent}|${side}|${context}`;

/**
 * Pure: each gated agent's record per cell from resolved setups ({ agent, side, htf, results: { [arm]: { r } } }, `arm`
 * the plan as it is): [{ agent, side, context, setups, mean_r, status }], status per cellStatus.
 */
export function cellRecords(setups, { arm, gated = RANGE_GATED_AGENTS } = {}) {
  const by = new Map();
  for (const s of setups || []) {
    if (!gated.includes(s?.agent) || (s.side !== "BUY" && s.side !== "SELL")) continue;
    const r = s.results?.[arm]?.r;
    if (!isNum(r)) continue;
    const context = HTF_CONTEXTS.includes(s.htf) ? s.htf : "unknown";
    const k = cellKey(s.agent, s.side, context);
    const c = by.get(k) ?? { agent: s.agent, side: s.side, context, n: 0, r: 0 };
    c.n += 1; c.r += r;
    by.set(k, c);
  }
  return [...by.values()].sort((a, b) => cellKey(a.agent, a.side, a.context).localeCompare(cellKey(b.agent, b.side, b.context)))
    .map((c) => { const mean = r3(c.r / c.n); return { agent: c.agent, side: c.side, context: c.context, setups: c.n, mean_r: mean, status: cellStatus(c.n, mean) }; });
}

// Gating phase 2, PR-G2.4 (owner "Ok fase 2", relayed by the orchestrator): the owner's bar
// for the live gate, two FS1 number rows: CELL_GATE_MIN_SETUPS (20 to 60, steps of 5) and CELL_GATE_MIN_MEAN_R (+0.00R to
// +0.30R, steps of 0.05). A value outside its bounds or off its steps reads as the code's (CELL_GATE). The plan learner's
// cells are unchanged (their stored status keeps the code's bar); the signal's gate re-reads each cell's status under
// the bar in force (regateCells in src/ea-signal.mjs cellGateInputs).
export const CELL_GATE_BOUNDS = Object.freeze({ min_setups: Object.freeze({ min: 20, max: 60, step: 5 }), min_mean_r: Object.freeze({ min: 0, max: 0.3, step: 0.05 }) });
/** Pure: a bar value from its raw text: a set number inside `b` and on its steps, else `fallback`. */
export function cellBarValueOf(raw, b, fallback) {
  const t = raw == null ? "" : String(raw).trim();
  const n = t === "" ? NaN : Number(t);
  if (!Number.isFinite(n) || n < b.min - 1e-9 || n > b.max + 1e-9) return fallback;
  const k = (n - b.min) / b.step;
  return Math.abs(k - Math.round(k)) < 1e-6 ? Math.round(n * 1e6) / 1e6 : fallback;
}
export const cellGateMinSetups = (env) => cellBarValueOf(env?.CELL_GATE_MIN_SETUPS, CELL_GATE_BOUNDS.min_setups, CELL_GATE.min_setups);
export const cellGateMinMeanR = (env) => cellBarValueOf(env?.CELL_GATE_MIN_MEAN_R, CELL_GATE_BOUNDS.min_mean_r, CELL_GATE.min_mean_r);
/** Pure: the bar in force ({ min_setups, min_mean_r }). */
export const cellGateOf = (env) => ({ min_setups: cellGateMinSetups(env), min_mean_r: cellGateMinMeanR(env) });
/** Pure: the cells with their status under `gate`; the code's bar returns them as they are (byte-equal). */
export function regateCells(cells, gate = CELL_GATE) {
  const list = Array.isArray(cells) ? cells : [];
  if (gate?.min_setups === CELL_GATE.min_setups && gate?.min_mean_r === CELL_GATE.min_mean_r) return list;
  return list.map((c) => ({ ...c, status: cellStatus(c?.setups, c?.mean_r, gate) }));
}

/** Pure: "pass" (30+ setups at +0.10R or better), "collecting" (under 30) or "below_bar". */
export function cellStatus(setups, meanR, gate = CELL_GATE) {
  if (!(setups >= gate.min_setups)) return "collecting";
  return isNum(meanR) && meanR >= gate.min_mean_r ? "pass" : "below_bar";
}

// CGE2 (owner 2026-12-04: "tuning agar semua strategy tidak perlu evidence karena sudah ada di shadow dan omega bisa
// menggunakan"): RANGE_CELL_GATE "trend" keeps the HTF trend filter and drops only the evidence count. With or neutral to
// the trend a range strategy trades at full risk whatever its cell's record (no cell_collecting, no cell_below_bar); its
// cell_gate stamp still carries the status, setups and mean R, so the ledger and the Omega notes keep measuring it. An
// unknown trend (htf_unknown) and range_fade against the trend (htf_against) still hold; sweep_reversal against the trend
// keeps its probation unchanged (CHoCH/BOS, half risk, revert) and graduates to full risk only when its cell passes.
export const RANGE_CELL_GATE_MODES = Object.freeze(["on", "trend", "off"]);

/**
 * Pure: the gate on a signal (the EA signal of src/ea-signal.mjs). For a range strategy's BUY or SELL it adds `htf_trend`,
 * `htf_context` and `cell_gate`, and when the trade may not go live it has no side (awaiting_reason htf_against,
 * htf_unknown, cell_collecting or cell_below_bar), as the strategy arm does. Any other signal is unchanged.
 * `mode` "trend" (CGE2) lets a with or neutral cell trade whatever its record and stamps `cell_gate_mode: "trend"`.
 */
export function applyCellGate(sig, { htf = null, cells = [], gated = RANGE_GATED_AGENTS, structure = null, probation = null, mode = "on" } = {}) {
  if (!sig || (sig.side !== "BUY" && sig.side !== "SELL") || !gated.includes(sig.trade_agent)) return sig;
  const context = htfContext(sig.side, htf?.trend ?? null);
  const cell = (Array.isArray(cells) ? cells : []).find((c) => c.agent === sig.trade_agent && c.side === sig.side && c.context === context) ?? null;
  const gate = { agent: sig.trade_agent, side: sig.side, context, setups: cell?.setups ?? 0, mean_r: cell?.mean_r ?? null, status: cell?.status ?? "collecting" };
  const out = { ...sig, htf_trend: htf?.trend ?? "unknown", htf_h4: htf?.h4 ?? "unknown", htf_d1: htf?.d1 ?? "unknown", htf_context: context, cell_gate: `${gate.status}:${gate.setups}:${gate.mean_r ?? "na"}` };
  if (mode === "trend") out.cell_gate_mode = "trend";
  let reason = context === "unknown" ? "htf_unknown" : context === "against" ? "htf_against" : gate.status === "pass" || mode === "trend" ? null : gate.status === "collecting" ? "cell_collecting" : "cell_below_bar";
  if (context === "against" && PROBATION.agents.includes(sig.trade_agent)) {
    // The reversal strategy against the trend: full risk once its cell passes, else the probation's checks.
    const p = probationFrom(probation);
    const shift = structure?.[sig.side] ?? null;
    if (gate.status === "pass") { reason = null; out.probation_state = "graduated"; }
    else if (!p.enabled) reason = "htf_against";
    else if (p.reverted[cellKey(sig.trade_agent, sig.side, context)]) reason = "probation_reverted";
    else if (!(shift?.h1 === true || shift?.h4 === true)) reason = "probation_unconfirmed";
    else { reason = null; Object.assign(out, { probation: true, probation_state: "probation", risk_scale: PROBATION.risk_scale, structure_tf: shift.h1 === true ? "H1" : "H4" }); }
  }
  if (!reason) return out;
  return { ...out, awaiting_signal_id: out.signal_id, awaiting_side: out.side, awaiting_reason: reason, signal_id: "", side: "NONE", action: "", entry: 0, stop: 0, tp1: 0 };
}

/** Pure: the readable line for a gated signal (Omega page notes). */
export function cellGateText(sig) {
  const [status, setups, mean] = String(sig?.cell_gate ?? "").split(":");
  const who = `${sig?.trade_agent ?? "?"} ${sig?.awaiting_side ?? sig?.side ?? "?"}`;
  if (sig?.awaiting_reason === "htf_against") return `${who} against the H4/D1 trend (${sig.htf_trend}; H4 ${sig.htf_h4}, D1 ${sig.htf_d1}): range strategies fade only with the trend`;
  if (sig?.awaiting_reason === "htf_unknown") return `${who}: the H4/D1 trend is unknown (too few bars), so no range trade`;
  if (sig?.awaiting_reason === "cell_collecting") return `${who} (${sig.htf_context}): collecting evidence, ${setups}/${CELL_GATE.min_setups} setups`;
  if (sig?.awaiting_reason === "cell_below_bar") return `${who} (${sig.htf_context}): ${mean}R per setup over ${setups} setups, under the +${CELL_GATE.min_mean_r}R bar`;
  if (sig?.awaiting_reason === "range_breakout") return `range mode: the 1H regime is ${sig.regime_1h ?? "unknown"}, not ranging (a breakout): no range trade; the mode returns by itself`;
  if (sig?.awaiting_reason === "range_mode_agent") return `range mode: ${sig.trade_agent || "this agent"} is not a range strategy (only ${RANGE_GATED_AGENTS.join(" and ")} trade in range mode)`;
  if (sig?.awaiting_reason === "probation_unconfirmed") return `${who} against the H4/D1 trend (${sig.htf_trend}): probation waits for a change of structure on a closed H1 or H4 candle`;
  if (sig?.awaiting_reason === "probation_reverted") return `${who} against the H4/D1 trend: probation reverted for this cell (its last ${PROBATION.revert_last_n} probation trades averaged under 0R) until its record passes`;
  if (sig?.cell_gate_mode === "trend" && status && status !== "pass" && !sig?.awaiting_reason) return `${who} (${sig?.htf_context}): RANGE_CELL_GATE trend, no evidence needed; cell ${status}, ${setups} setups${mean && mean !== "na" ? ` at ${mean}R` : ""}`;
  return status ? `${who} (${sig?.htf_context}): cell ${status}` : "";
}

// Range as the 4th trading mode (owner 2026-11-18, confirmed: "Setuju"): on while the 1H regime ranges; only the range
// strategies trade in it (still through the cell gate above); it leaves by itself on a breakout (the 1H regime trending).
export const isRanging = (regime) => typeof regime === "string" && regime.endsWith("-ranging");

/**
 * Pure: the range mode on a signal (before applyCellGate). In "range" a BUY or SELL needs the 1H regime ranging
 * (range_breakout) and a range strategy as its agent (range_mode_agent); otherwise it has no side. Other modes: unchanged.
 */
export function applyRangeMode(sig, { regime = null, gated = RANGE_GATED_AGENTS } = {}) {
  if (!sig || sig.trading_mode !== "range" || (sig.side !== "BUY" && sig.side !== "SELL")) return sig;
  const reason = !isRanging(regime) ? "range_breakout" : !gated.includes(sig.trade_agent) ? "range_mode_agent" : null;
  if (!reason) return { ...sig, regime_1h: regime };
  return { ...sig, regime_1h: regime ?? "unknown", awaiting_signal_id: sig.signal_id, awaiting_side: sig.side, awaiting_reason: reason, signal_id: "", side: "NONE", action: "", entry: 0, stop: 0, tp1: 0 };
}

/**
 * Pure: the range mode's evidence for the mode selector, from the cells: "pass" when a range strategy's cell with the
 * trend or with no clear trend passes (its best mean R), "collecting" otherwise. Shaped like a walk-forward result.
 */
export function rangeEvidence(cells, { medianStop = null } = {}) {
  const ok = (Array.isArray(cells) ? cells : []).filter((c) => c?.status === "pass" && (c.context === "with" || c.context === "neutral"));
  if (!ok.length) return { status: "collecting", n: (cells || []).reduce((a, c) => a + (Number(c?.setups) || 0), 0), mean_r: null, holdout_mean_r: null, scope: "cells", median_stop: medianStop };
  const best = ok.reduce((a, c) => (c.mean_r > a.mean_r ? c : a));
  return { status: "pass", n: ok.reduce((a, c) => a + c.setups, 0), mean_r: best.mean_r, holdout_mean_r: null, scope: "cells", median_stop: medianStop, best_cell: cellKey(best.agent, best.side, best.context) };
}
