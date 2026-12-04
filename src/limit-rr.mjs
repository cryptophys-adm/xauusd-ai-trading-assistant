// LR1 (owner decision 2026-12-04 ~10:00Z, relayed by the orchestrator: "RR minimum 1R untuk limit"; "RR jangan dibatasi
// max 1.5R terkadang client hanya menghendaki max 10R biasanya setup akan mengikuti swing atau intraday"):
// LIMIT_RR_MODE (off | record | on; code default "off", wrangler "record"; FS1 group plans) and LIMIT_TP_MAX_R (FS1
// number row, default 10R, 2 to 20 in steps of 0.5). Only the owner sets "on" or the knob.
//
// A limit entry's target (the trade's chosen TP) must pay at least LIMIT_RR_MIN_R (1R) against the plan's stop, and at
// most LIMIT_TP_MAX_R. Today a TP1 under 1R reaches a limit through the nearest-level fallback (TP1_KEY_ZONE_MODE off,
// or KEY_LEVEL_SET smc_ict with no target at TP1_MIN_R) and scalp's reward guard of 0R (audit 2026-12-04: limits with
// TP1 of 0.35 to 0.87R). Under "on", for a BUY or SELL ENTER_LIMIT decided:
//   keep  the TP pays 1R to LIMIT_TP_MAX_R: as it is;
//   move  under 1R: the nearest candidate level ahead at 1R or more (and at most the max); beyond the max: the farthest
//         candidate within it. Candidates are the plan's TP1 and TP2 and the strategy's key levels ahead, each at its
//         target edge (a BUY's the zone's low, a SELL's its high), as the plans take targets;
//   wait  no candidate in [1R, max]: the decision becomes WAIT ("no target pays 1R for the limit"), overruled by
//         limit_rr, check reward, as the guardrails overrule.
// record: the same verdict stamped on the record (limit_rr, price-free: R multiples and the candidate's kind), nothing
//         else changes; the Signal Ledger replays the moved TP (entry +/- to_r x risk) beside the row (omega_json.limit_rr).
// off:    nothing is computed. A market entry is never touched. Omega, the EA and the replays read only the decision's
// trade, so no engine code reads this switch.
import { zoneLevels } from "./strategy-engine.mjs";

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

/** Pure: the candidate targets of a trade ahead of its entry ({ price, kind } nearest first): TP1, TP2, key levels. */
export function limitTargets(trade, zones = []) {
  const dir = trade?.side === "BUY" ? 1 : trade?.side === "SELL" ? -1 : 0;
  if (!dir || !isNum(trade.entry)) return [];
  const edge = (z) => (dir > 0 ? (isNum(z.low) ? z.low : z.price) : (isNum(z.high) ? z.high : z.price));
  const list = [
    ...(isNum(trade.tp1) ? [{ price: trade.tp1, kind: "tp1" }] : []),
    ...(isNum(trade.tp2) ? [{ price: trade.tp2, kind: "tp2" }] : []),
    ...zoneLevels(zones, { qualified: true }).map((z) => ({ price: edge(z), kind: "key_level" }))
  ].filter((c) => isNum(c.price) && dir * (c.price - trade.entry) > 0);
  return list.sort((a, b) => dir * (a.price - b.price));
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
  if (fromR >= LIMIT_RR_MIN_R - 1e-9 && fromR <= maxR + 1e-9) return { ...base, would: "keep", to_r: fromR, source: "plan", reason: "the target pays 1R or more" };
  const inside = limitTargets(t, zones).filter((c) => rOf(c.price) >= LIMIT_RR_MIN_R - 1e-9 && rOf(c.price) <= maxR + 1e-9);
  const pick = fromR < LIMIT_RR_MIN_R ? inside[0] : inside.at(-1);
  if (!pick) return { ...base, would: "wait", to_r: null, source: null, reason: LIMIT_RR_REASON };
  return { ...base, would: "move", to_r: rOf(pick.price), source: pick.kind, reason: fromR < LIMIT_RR_MIN_R ? "the target paid under 1R: the nearest level at 1R or more" : `the target paid over ${maxR}R: the farthest level within it` };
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
