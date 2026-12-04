// LR1 (owner decision 2026-12-04 ~10:00Z, relayed by the orchestrator: "RR minimum 1R untuk limit"; "RR jangan dibatasi
// max 1.5R terkadang client hanya menghendaki max 10R biasanya setup akan mengikuti swing atau intraday"):
// LIMIT_RR_MODE (off | record | on; code default "off", wrangler "record"; FS1 group plans) and LIMIT_TP_MAX_R (FS1
// number row, default 10R, 2 to 20 in steps of 0.5). Only the owner sets "on" or the knob.
//
// Owner's answer 2026-12-04 ~10:35Z ("Ikuti target swing/intraday"): a limit's target follows the swing/intraday
// target, never scalp's nearest level: the nearest key level ahead with an H1-or-higher source (1H, 4H, daily, weekly,
// the previous day's or week's levels; an SMC/ICT zone of 1H or higher) that pays at least LIMIT_RR_MIN_R (1R) against
// the plan's stop and at most LIMIT_TP_MAX_R. Today a TP1 under 1R reaches a limit through the nearest-level fallback
// (TP1_KEY_ZONE_MODE off, or KEY_LEVEL_SET smc_ict with no target at TP1_MIN_R) and scalp's reward guard of 0R (audit
// 2026-12-04: limits with TP1 of 0.35 to 0.87R). Under "on", for a BUY or SELL ENTER_LIMIT decided:
//   keep  the trade's TP is that target already;
//   move  the TP moves to that target (its zone's target edge: a BUY's low, a SELL's high, as the plans take targets);
//   wait  no such level in [1R, max]: the decision becomes WAIT ("no target pays 1R for the limit"), overruled by
//         limit_rr, check reward, as the guardrails overrule.
// TP1_MIN_R's bound, Omega's scale-out, the Position Manager and the floors are untouched (the owner's answer).
// record: the same verdict stamped on the record (limit_rr, price-free: R multiples and the candidate's kind), nothing
//         else changes; the Signal Ledger replays the moved TP (entry +/- to_r x risk) beside the row (omega_json.limit_rr).
// off:    nothing is computed. A market entry is never touched. Omega, the EA and the replays read only the decision's
// trade, so no engine code reads this switch.

export const LIMIT_RR_MODES = Object.freeze(["off", "record", "on"]);
export const limitRrMode = (env) => { const v = String(env?.LIMIT_RR_MODE ?? "off").trim().toLowerCase(); return v === "record" || v === "on" ? v : "off"; };
/** The floor (1R, the owner's) and the max-R knob's default and bounds. */
export const LIMIT_RR_MIN_R = 1;
export const LIMIT_TP_MAX_R_DEFAULT = 10;
export const LIMIT_TP_MAX_R_BOUNDS = Object.freeze({ min: 2, max: 20, step: 0.5 });
/** LIMIT_TP_MAX_R: a set number on a step inside the bounds, else the default (10R). */
export function limitTpMaxR(env) {
  const raw = env?.LIMIT_TP_MAX_R, t = raw == null ? "" : String(raw).trim(), n = t === "" ? NaN : Number(t), b = LIMIT_TP_MAX_R_BOUNDS;
  if (!Number.isFinite(n) || n < b.min - 1e-9 || n > b.max + 1e-9) return LIMIT_TP_MAX_R_DEFAULT;
  const k = (n - b.min) / b.step;
  return Math.abs(k - Math.round(k)) < 1e-6 ? n : LIMIT_TP_MAX_R_DEFAULT;
}
export const LIMIT_RR_CHECK_ID = "reward";
export const LIMIT_RR_REASON = "no target pays 1R for the limit";
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;

const HTF_LABEL = /^(1H|4H|H1|H4|D1|W1|daily|weekly|monthly|previous day|previous week)\b/i;
const HTF_TF = /^(1H|4H|60|240|1D|D|1W|W|1440|10080)$/i;
/** Pure: the highest timeframe word of a key level zone's H1-or-higher sources ("1W", "1D", "4H", "1H"), else null. */
export function zoneHtf(z) {
  const tfs = (Array.isArray(z?.members) ? z.members : []).map((m) => {
    const t = String(m?.tf ?? "").trim(), l = String(m?.label ?? "").trim();
    if (HTF_TF.test(t)) return /W|10080/i.test(t) ? "1W" : /D|1440/i.test(t) ? "1D" : /4H|240/i.test(t) ? "4H" : "1H";
    if (!HTF_LABEL.test(l)) return null;
    return /^(weekly|monthly|previous week|W1)/i.test(l) ? "1W" : /^(daily|previous day|D1)/i.test(l) ? "1D" : /^(4H|H4)/i.test(l) ? "4H" : "1H";
  }).filter(Boolean);
  const rank = { "1H": 1, "4H": 2, "1D": 3, "1W": 4 };
  return tfs.sort((a, b) => rank[b] - rank[a])[0] ?? null;
}

/** Pure: the swing/intraday targets of a trade ahead of its entry ({ price, tf } nearest first): H1-or-higher key levels. */
export function limitTargets(trade, zones = []) {
  const dir = trade?.side === "BUY" ? 1 : trade?.side === "SELL" ? -1 : 0;
  if (!dir || !isNum(trade.entry)) return [];
  const edge = (z) => (dir > 0 ? (isNum(z.low) ? z.low : z.price) : (isNum(z.high) ? z.high : z.price));
  return (Array.isArray(zones) ? zones : []).filter((z) => isNum(z?.low) && isNum(z?.high)).map((z) => ({ price: edge(z), tf: zoneHtf(z) }))
    .filter((c) => c.tf && isNum(c.price) && dir * (c.price - trade.entry) > 0).sort((a, b) => dir * (a.price - b.price));
}

/**
 * Pure: the stamp of a decision `record` under `mode` ("record" or "on"), with `zones` the strategy's key level zones.
 * Price-free: { mode, would, from_r, to_r, min_r, max_r, source, reason }; to_r is exact (unrounded), so the ledger's
 * entry +/- to_r x risk is the price "on" sets. Null for "off" or anything but a BUY or SELL ENTER_LIMIT with its prices.
 */
export function limitRrStamp(record, zones, { mode, maxR = LIMIT_TP_MAX_R_DEFAULT } = {}) {
  if (mode !== "record" && mode !== "on") return null;
  const t = record?.trade, stance = record?.stance;
  if (!t || !(stance === "BUY" || stance === "SELL") || t.side !== stance || t.action !== "ENTER_LIMIT") return null;
  if (![t.entry, t.stop, t.tp].every(isNum)) return null;
  const risk = Math.abs(t.entry - t.stop);
  if (!(risk > 0)) return null;
  const rOf = (p) => Math.abs(p - t.entry) / risk;
  const fromR = rOf(t.tp);
  const base = { mode, from_r: r3(fromR), min_r: LIMIT_RR_MIN_R, max_r: maxR };
  const pick = limitTargets(t, zones).find((c) => rOf(c.price) >= LIMIT_RR_MIN_R - 1e-9 && rOf(c.price) <= maxR + 1e-9);
  if (!pick) return { ...base, would: "wait", to_r: null, source: null, reason: LIMIT_RR_REASON };
  if (Math.abs(pick.price - t.tp) < 0.005) return { ...base, would: "keep", to_r: fromR, source: pick.tf, reason: "the target is the swing/intraday target already" };
  return { ...base, would: "move", to_r: rOf(pick.price), source: pick.tf, reason: `the swing/intraday target: the nearest ${pick.tf} level at 1R or more` };
}

/** Pure: the TP a stamp sets for a trade (entry +/- to_r x risk, 2 decimals), or null. The ledger's and "on"'s one rule. */
export function limitRrTp(trade, stamp) {
  if (!isNum(stamp?.to_r) || ![trade?.entry, trade?.stop].every(isNum)) return null;
  const dir = trade.side === "BUY" ? 1 : -1;
  return r2(trade.entry + dir * stamp.to_r * Math.abs(trade.entry - trade.stop));
}

/** Pure: the record with the stamp applied ("on" only): move sets the TP, wait holds the decision; else as it is. */
export function applyLimitRr(record, stamp) {
  if (stamp?.mode !== "on" || !record?.trade) return record;
  if (stamp.would === "move") {
    const tp = limitRrTp(record.trade, stamp);
    if (!isNum(tp)) return record;
    return { ...record, trade: { ...record.trade, tp, rrr: r2(stamp.to_r), tp_note: `${record.trade.tp_note ?? "the plan's target"} moved by the limit RR rule (${stamp.source}, ${r2(stamp.to_r)}R)` } };
  }
  if (stamp.would !== "wait") return record;
  const body = String(record.summary ?? "").replace(/^Decision\s+(BUY|SELL|WAIT)[^:]*:\s*/i, "");
  const { summary_plan_note: _note, smc_confirm: _smc, ...rest } = record;
  return {
    ...rest, stance: "WAIT", trade: null,
    overruled: { by: "limit_rr", wanted: record.stance, failed: [{ check: LIMIT_RR_CHECK_ID, detail: LIMIT_RR_REASON }] },
    fallback_reason: record.fallback_reason ?? null,
    summary: `Decision WAIT, bias ${String(record.bias ?? "neutral").toLowerCase()}: the ${record.source === "council" ? "council's" : "strategy's"} ${record.stance} was held back (${LIMIT_RR_REASON}). ${body}`.trim()
  };
}
