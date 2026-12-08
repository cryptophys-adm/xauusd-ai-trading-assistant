// SW2c (owner 2026-12-06: "Session harusnya menentukan arah karena terkait volatilitas dan session clock, technical juga harus
// dilibatkan"): the session part of the Technical card. Pure; it reuses the session clock and the opening ranges
// (src/market-hours.mjs, src/opening-range.mjs openingRanges), never a copy of them.
//   - Only inside the London or New York session window while gold is open (New York's when both are). Outside them (Asia,
//     closed, paused, London's session_clock_mismatch weeks) there is no part: null, it does not dilute the quorum.
//   - Inputs, each within [-1, 1], never a price in the result:
//       orb   = (close - the opening range's mid) / (its width / 2);
//       drift = (close - the session's first open) / ATR14 (15m);
//       asia  = London only: +1 above the Asia range's high, -1 below its low, 0 inside (the Asia range: the 15m bars of the
//               8 hours before London's open).
//   - Blend: London 0.5 orb + 0.3 drift + 0.2 asia; New York 0.6 orb + 0.4 drift; before the range forms, 0.5 x drift.
//   - Volatility: v = ATR14 now / the median ATR14 at the same point of the same session over the last 20 sessions, within
//     [0.5, 1.2] (1 with fewer than 5 sessions of history); lean = v x blend within [-1, 1].
//   - A high-impact release inside the range (range_event): lean 0, the part is there.
// The lean resets at the session's end (a new window, a new range).
import { goldPausedAt, sessionWindow } from "./market-hours.mjs";
import { openingRanges } from "./opening-range.mjs";

export const SESSION_LEAN_BLEND = Object.freeze({ London: Object.freeze({ orb: 0.5, drift: 0.3, asia: 0.2 }), "New York": Object.freeze({ orb: 0.6, drift: 0.4, asia: 0 }), pre_range: 0.5 });
export const SESSION_V_BOUNDS = Object.freeze({ min: 0.5, max: 1.2, sessions: 20, min_sessions: 5 });
const BAR_MS = 15 * 60_000, DAY_MS = 86_400_000, ASIA_MS = 8 * 3_600_000;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const toMs = (v) => (typeof v === "number" ? v : Date.parse(v));
const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const r2 = (v) => Math.round(v * 100) / 100;

/** Pure: the 15m ATR(14) of the closed bars up to (and with) index i, or null. */
function atr14At(bars, i) {
  if (i < 14) return null;
  let s = 0;
  for (let k = i - 13; k <= i; k++) s += Math.max(bars[k].high - bars[k].low, Math.abs(bars[k].high - bars[k - 1].close), Math.abs(bars[k].low - bars[k - 1].close));
  return s / 14;
}

/**
 * Pure: the session part's reading at `now` from closed 15m bars (oldest first; { open_time, close_time, open, high, low,
 * close }), or null outside London and New York. { lean, session, status, inputs: { orb, drift, asia, v }, v_sessions,
 * reason, ref: { view: "orb", session, date } }; inputs are ratios, never prices.
 */
export function sessionLean(bars15, now, { events = [] } = {}) {
  const bars = (Array.isArray(bars15) ? bars15 : []).filter((b) => b && [b.open, b.high, b.low, b.close].every(isNum) && isNum(toMs(b.open_time)) && isNum(toMs(b.close_time)) && toMs(b.close_time) <= now);
  if (!bars.length || !isNum(now) || goldPausedAt(now)) return null;
  const open = openingRanges(bars, { events, now }).filter((r) => isNum(r.open_ms) && isNum(r.end_ms) && now > r.open_ms && now < r.end_ms && !["session_clock_mismatch", "window_over", "market_paused"].includes(r.status));
  if (!open.length) return null;
  const r = open.at(-1);
  const name = r.session;
  const sessionWord = name === "New York" ? "new_york" : "london";
  const ref = { view: "orb", session: sessionWord, date: new Date(r.open_ms).toISOString().slice(0, 10) };
  const base = { session: sessionWord, ref, tf: ["15m"] };
  if (r.status === "range_event") return { ...base, lean: 0, status: "range_event", inputs: { orb: null, drift: null, asia: null, v: null }, v_sessions: 0, reason: `${name}: a high-impact release inside the opening range, no lean.` };
  const i = bars.length - 1, c = bars[i].close;
  const atr = atr14At(bars, i);
  const first = bars.find((b) => toMs(b.open_time) === r.open_ms);
  const drift = atr && first ? clamp1((c - first.open) / atr) : null;
  const orb = r.status === "ok" && r.width > 0 ? clamp1((c - r.mid) / (r.width / 2)) : null;
  let asia = null;
  if (name === "London") {
    const pre = bars.filter((b) => toMs(b.open_time) >= r.open_ms - ASIA_MS && toMs(b.open_time) < r.open_ms);
    if (pre.length) { const hi = Math.max(...pre.map((b) => b.high)), lo = Math.min(...pre.map((b) => b.low)); asia = c > hi ? 1 : c < lo ? -1 : 0; }
  }
  // The volatility factor: the same minutes into the same session over the last 20 sessions.
  const since = now - r.open_ms, past = [], seen = new Set();
  for (let d = 1; d <= 30 && past.length < SESSION_V_BOUNDS.sessions; d++) {
    const w = sessionWindow(name, r.open_ms - d * DAY_MS + BAR_MS);
    if (!w || w.open_ms >= r.open_ms || seen.has(w.open_ms)) continue;
    seen.add(w.open_ms);
    const at = w.open_ms + since;
    const j = bars.findIndex((b) => toMs(b.close_time) === Math.floor(at / BAR_MS) * BAR_MS);
    const a = j >= 0 ? atr14At(bars, j) : null;
    if (a) past.push(a);
  }
  const sorted = past.slice().sort((x, y) => x - y);
  const median = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;
  const v = atr && median && sorted.length >= SESSION_V_BOUNDS.min_sessions ? Math.max(SESSION_V_BOUNDS.min, Math.min(SESSION_V_BOUNDS.max, atr / median)) : 1;
  const B = SESSION_LEAN_BLEND[name];
  let blend, status;
  if (orb == null) { blend = drift == null ? null : SESSION_LEAN_BLEND.pre_range * drift; status = "pre_range"; }
  else { blend = B.orb * orb + B.drift * (drift ?? 0) + B.asia * (asia ?? 0); status = "ok"; }
  if (blend == null) return null;
  const lean = r2(clamp1(v * blend));
  // SW3 anchor (internal, with prices; the card never copies it): the opening range's band, on the side price broke out of
  // it (a close beyond an edge); none inside the range, before it forms or on a range_event.
  const anchor = status === "ok" && isNum(r.high) && isNum(r.low) && (c > r.high || c < r.low) ? { part: "session", tf: "15m", id: `${sessionWord}:${ref.date}`, dir: c > r.high ? 1 : -1, low: r.low, high: r.high } : null;
  const word = (x) => (x == null ? "n/a" : `${x > 0 ? "+" : ""}${r2(x)}`);
  return {
    ...base, ...(anchor ? { anchor } : {}), lean, status, inputs: { orb: orb == null ? null : r2(orb), drift: drift == null ? null : r2(drift), asia, v: r2(v) }, v_sessions: sorted.length,
    reason: status === "pre_range" ? `${name}: the opening range is still forming; the drift since the open ${word(drift)} at half weight.` : `${name}: against the opening range ${word(orb)}, drift ${word(drift)}${name === "London" ? `, Asia range ${word(asia)}` : ""}; volatility x${r2(v)}.`
  };
}
