// TC1 (owner decision 2026-12-04 ~10:00Z, relayed by the orchestrator: "Lanjutan trend"; stop: "Swing struktur 5m",
// ~10:35Z): TREND_CONTINUATION_MODE (off | record | on; code default "off", wrangler "record"; FS1 group plans). Only the
// owner sets "on".
//
// Evidence (Signal Ledger 2026-12-04): pullback SELL limits in a falling market were left behind (3 target_before_entry,
// 4 limit_wrong_side): price never came back to the limit and the move was missed. A limit that a strong side leaves
// behind may convert to a market entry in the same direction, once the 5m structure confirms the continuation.
//
// At decide time (every mode but "off") a BUY or SELL ENTER_LIMIT carries `trend_continuation` (price-free):
//   eligible     its side's quorum share >= TC_RULE.min_share (0.70);
//   decided_ms, expires_ms  the limit's life (LS1's stamp when it has one, else the mode's max_pending_life);
//   wrong_side   the decide-time check found the limit already past price (decide_price_check.wrong_side);
//   targets_r    the swing/intraday targets ahead (src/limit-rr.mjs limitTargets: 1H-or-higher key levels) as exact R
//                multiples of the plan (entry + dir x r x risk rebuilds each price), for the RR re-check at a new entry;
//   max_r        LIMIT_TP_MAX_R at the decision.
// continuationOf (pure; the live signal, v3 and v4 call the same function on 5m bars):
//   left behind  the limit was past price at decide time, or a 5m close lies TC_RULE.behind_r (0.5R) or more past the entry
//                in the trade's direction with no bar touching the entry since the decision (a touch fills the limit);
//   confirmed    smcConfirm5m (the existing rule: a BOS or CHoCH in the trade's direction within 3 closed 5m bars) from the
//                left-behind bar's close, inside the limit's life, with no touch of the entry before it;
//   the entry    the confirming bar's close; the stop the confirming leg's protected swing (a BUY's lowest low, a SELL's
//                highest high from the broken pivot to the break) beyond by TC_RULE.buffer_atr x ATR(1H), never wider than
//                the plan's stop distance; the target the nearest swing/intraday target paying 1R to max_r from the new
//                entry and stop (LR1's rule); none: no conversion (rr_fail).
// on:     the signal turns ENTER_MARKET with the same signal id (Omega's already_opened and the EA's issued_ms see one
//         signal; no double entry), decided_ms the confirmation (Omega's age gate), expires_ms the limit's expiry; its
//         own 5m confirmation stands for SMC_CONFIRM_MODE's gate. limit_first and entry-zone fields are dropped (the
//         entry is no longer the zone's).
// record: the stamp only; the EA signal and Omega as with "off"; the v3 ledger keeps what the conversion would have done
//         (omega_json.trend_continuation: status, times, R).
// off:    nothing is computed.
import { smcBars, structureEvents } from "./smc-structure.mjs";
import { smcConfirm5m, SMC_CONFIRM_RULE, SMC_CONFIRM_TIER_K } from "./smc-confirm.mjs";
import { limitTargets, LIMIT_RR_MIN_R, LIMIT_TP_MAX_R_DEFAULT } from "./limit-rr.mjs";
import { limitLifeMin, decisionMs } from "./limit-signal.mjs";

export const TREND_CONTINUATION_MODES = Object.freeze(["off", "record", "on"]);
export const trendContinuationMode = (env) => { const v = String(env?.TREND_CONTINUATION_MODE ?? "off").trim().toLowerCase(); return v === "record" || v === "on" ? v : "off"; };
export const TC_RULE = Object.freeze({ min_share: 0.7, behind_r: 0.5, buffer_atr: 0.1 });
const M1 = 60_000;
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const toMs = (v) => (typeof v === "number" ? v : Date.parse(String(v ?? "")));

/** Pure: the decide-time stamp of a BUY or SELL ENTER_LIMIT `record` under `mode` ("record" | "on"), else null. */
export function trendContinuationStamp(record, zones, { mode, maxR = LIMIT_TP_MAX_R_DEFAULT } = {}) {
  if (mode !== "record" && mode !== "on") return null;
  const t = record?.trade, stance = record?.stance;
  if (!t || !(stance === "BUY" || stance === "SELL") || t.side !== stance || t.action !== "ENTER_LIMIT" || ![t.entry, t.stop].every(finite)) return null;
  const dir = stance === "BUY" ? 1 : -1, risk = Math.abs(t.entry - t.stop);
  if (!(risk > 0)) return null;
  const share = Number(record?.quorum?.[dir > 0 ? "long_share" : "short_share"]);
  const at = decisionMs(record);
  const ls = record?.limit_signal;
  const expires = finite(ls?.expires_ms) && ls.signal_id === record.decision_key ? ls.expires_ms : finite(at) ? at + limitLifeMin(record.trading_mode) * M1 : null;
  return {
    mode, eligible: finite(share) && share >= TC_RULE.min_share - 1e-9, share: finite(share) ? r3(share) : null, min_share: TC_RULE.min_share,
    decided_ms: finite(at) ? at : null, expires_ms: expires, wrong_side: record?.decide_price_check?.wrong_side === true,
    targets_r: limitTargets(t, zones).map((c) => (dir * (c.price - t.entry)) / risk).filter((r) => r > 0), max_r: maxR
  };
}

/**
 * Pure: what a left-behind limit becomes on closed 5m `bars5` ({ open_time, close_time, open, high, low, close } or the
 * smcBars shape) up to `now`: { status: "converted", at_ms, entry, stop, tp, r, kind } or { status } with status one of
 * "ineligible", "not_left" (not left behind, or the life ended first), "filled_first" (a bar touched the entry: the limit
 * fills), "waiting" (the confirmation window is open), "missing" (no confirmation), "rr_fail" (no target pays 1R).
 */
export function continuationOf(trade, stamp, bars5, { now = Infinity, atrH1 = null } = {}) {
  if (!stamp?.eligible || !trade || !(trade.side === "BUY" || trade.side === "SELL") || ![trade.entry, trade.stop].every(finite) || !finite(stamp.decided_ms) || !finite(stamp.expires_ms)) return { status: "ineligible" };
  const dir = trade.side === "BUY" ? 1 : -1, risk = Math.abs(trade.entry - trade.stop);
  const end = Math.min(stamp.expires_ms, now);
  const b = smcBars(bars5, { now, maxBars: Infinity });
  const touched = (x) => (dir > 0 ? x.l <= trade.entry : x.h >= trade.entry);
  // The 5m bars after the decision (a bar closing after it; its open may be before: the decision lands inside it).
  const after = b.filter((x) => x.t > stamp.decided_ms && x.t <= end);
  // The left-behind bars, in order, up to the first touch of the entry (a touch fills the limit: no conversion after it).
  const lefts = [];
  let touchedMs = null;
  for (const x of after) {
    if (!stamp.wrong_side && touched(x)) { touchedMs = x.t; break; }
    if (stamp.wrong_side || dir * (x.c - trade.entry) >= TC_RULE.behind_r * risk) lefts.push(x.t);
  }
  if (!lefts.length) return { status: touchedMs != null ? "filled_first" : "not_left" };
  // The first left-behind bar whose confirmation window (3 closed 5m bars) holds a break in the trade's direction before
  // any touch and inside the life; a window still open is "waiting".
  let c = null, waiting = false;
  for (const leftMs of lefts) {
    const k = smcConfirm5m(bars5, { closeMs: leftMs, side: trade.side, now });
    if (k.status === "confirmed" && k.at_ms <= stamp.expires_ms && (touchedMs == null || k.at_ms < touchedMs)) { c = k; break; }
    if (k.status === "waiting") waiting = true;
  }
  if (!c) return { status: waiting ? "waiting" : touchedMs != null ? "filled_first" : "missing" };
  const sb = smcBars(bars5, { now, maxBars: SMC_CONFIRM_RULE.maxBars });
  const events = structureEvents(sb, { k: SMC_CONFIRM_TIER_K[SMC_CONFIRM_RULE.tier] ?? 2, tier: SMC_CONFIRM_RULE.tier }).events;
  const hit = events.find((e) => e.direction === dir && e.break_time === c.at_ms);
  if (!hit) return { status: "missing" };
  const leg = sb.slice(hit.pivot_idx, hit.break_idx + 1);
  const swing = dir > 0 ? Math.min(...leg.map((x) => x.l)) : Math.max(...leg.map((x) => x.h));
  const entry = sb[hit.break_idx].c;
  const buffer = finite(atrH1) && atrH1 > 0 ? TC_RULE.buffer_atr * atrH1 : 0;
  const structural = dir * (entry - (swing - dir * buffer));
  if (!(structural > 0)) return { status: "rr_fail" };
  const dist = Math.min(structural, risk);
  const stop = r2(entry - dir * dist);
  const maxR = finite(stamp.max_r) ? stamp.max_r : LIMIT_TP_MAX_R_DEFAULT;
  const tps = (Array.isArray(stamp.targets_r) ? stamp.targets_r : []).map((r) => trade.entry + dir * r * risk).sort((x, y) => dir * (x - y));
  const tp = tps.find((p) => { const r = (dir * (p - entry)) / Math.abs(entry - stop); return r >= LIMIT_RR_MIN_R - 1e-9 && r <= maxR + 1e-9; });
  if (!finite(tp)) return { status: "rr_fail" };
  return { status: "converted", at_ms: c.at_ms, kind: c.kind, entry: r2(entry), stop, tp: r2(tp), r: r3((dir * (r2(tp) - r2(entry))) / Math.abs(r2(entry) - stop)) };
}

/** Pure: the EA signal turned into the continuation's market entry (same id), without the limit's zone fields. */
export function withContinuation(sig, c, stamp) {
  if (c?.status !== "converted" || !(sig?.side === "BUY" || sig?.side === "SELL")) return sig;
  const out = {};
  for (const [k, v] of Object.entries(sig)) if (!/^(lf_|entry_zone_)/.test(k) && k !== "limit_life_ms") out[k] = v;
  return { ...out, action: "ENTER_MARKET", entry: c.entry, stop: c.stop, tp1: c.tp, risk_reward: c.r, decided_ms: c.at_ms, expires_ms: stamp.expires_ms, trigger_required: false, trigger_source: "trend_continuation_5m", trend_continuation: true };
}

/** Pure: the decision's stamp when "on" (the readers' one test), else null. */
export const trendContinuationOn = (d) => (d?.trend_continuation?.mode === "on" ? d.trend_continuation : null);

/** Pure: the 5m bars of 1m bars ({ open_time, close_time, open, high, low, close }), only complete 5m buckets. */
export function fiveMinuteBars(m1) {
  const out = [], M5 = 5 * M1;
  let cur = null;
  for (const b of Array.isArray(m1) ? m1 : []) {
    const o = toMs(b.open_time), c = toMs(b.close_time);
    if (!finite(o) || c - o !== M1) continue;
    const start = Math.floor(o / M5) * M5;
    if (!cur || cur.start !== start) { if (cur?.n === 5) out.push(cur.bar); cur = { start, n: 0, bar: { open_time: new Date(start).toISOString(), close_time: new Date(start + M5).toISOString(), open: b.open, high: b.high, low: b.low, close: b.close } }; }
    cur.n += 1; cur.bar.high = Math.max(cur.bar.high, b.high); cur.bar.low = Math.min(cur.bar.low, b.low); cur.bar.close = b.close;
  }
  if (cur?.n === 5) out.push(cur.bar);
  return out;
}
