// Athena (Nexus Local, RFC #1064): the paper positions of the burst plan, resolved bar by bar. A port of runPeriod in
// the local repository's scripts/nexus-local-study.mjs (at 8362eb1) together with the daemon's entry step
// (src/nexus-signal.mjs nexusPlanFrom and nexusStopStep): the same order of checks, the same prices.
//
// On each fill bar (1m where the Worker has them, else 5m), in this order:
//   1. what is open meets the bar: the stop first (a bar that touches both the stop and a lock or the target is the
//      stop), then the target, then the locks (the stop moves at the close of the bar that reached a trigger and is
//      never widened; a bar that closed back through the new stop exits there), then the 72 hour limit;
//   2. at the bar's close, the latest 15m decision's market plan may enter: within 10 minutes of its bar's close and
//      within half the stop distance of its price, at the ask (BUY) or the bid (SELL). An opposite plan closes what is
//      open, and the new side waits for the next bar. A plan enters once (one id); positions up to `max_positions`; the
//      3R day limit counts the day's realised R and, with several positions, the risk still open.
//   Cost: the spread (0.22 of price in the backtest; ATHENA_COST_MULTIPLE 1.5 times it by default, the live spread seen)
//   is paid at the entry (ask or bid) and charged once more on the result, as in the backtest.
// Pure: the state is a plain object (JSON-safe) that the record step keeps between runs; it holds prices (the open
// positions' levels), so it lives in KV, never in the price-free D1 tables.
import { ATHENA_RULES } from "./athena-engine.mjs";
import { athenaManageStep } from "./athena-manage.mjs";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100;

export const ATHENA_PAPER_VERSION = "cryptophys.athena-paper.v1";
export const ATHENA_BASE_SPREAD = 0.22; // the backtest's spread, in units of price (0.37% of the 60 stop)
export const ATHENA_COST_MULTIPLE = 1.5; // the live spread seen, against the backtest's (review of #1064)
export const ATHENA_PAPER_RULES = Object.freeze({
  hold_ms: 72 * 3_600_000,
  day_cap_r: 3,
  max_signal_age_ms: 10 * 60_000, // nexusPlanFrom maxSignalAgeMin
  max_chase_fraction: 0.5, // nexusPlanFrom maxChaseFraction
  handled_keep_ms: 2 * 86_400_000, // ids older than this are forgotten (a plan lives 15 minutes)
});
/** The runs kept: the two position counts at the default cost and at 1x, and the 1H-trend baseline (1 position). */
export const ATHENA_ARMS = Object.freeze([
  // the live version (ATHENA_SOURCE.live_tag): 1 position (NEXUS_BURST_MAX_POSITIONS=1), test/athena-live-settings.test.mjs
  Object.freeze({ arm: "p1", variant: 1, max_positions: 1, cost_multiple: ATHENA_COST_MULTIPLE, plan: "athena", live: true }),
  Object.freeze({ arm: "p5", variant: 5, max_positions: 5, cost_multiple: ATHENA_COST_MULTIPLE, plan: "athena" }),
  Object.freeze({ arm: "p1_c1", variant: 1, max_positions: 1, cost_multiple: 1, plan: "athena" }),
  Object.freeze({ arm: "p5_c1", variant: 5, max_positions: 5, cost_multiple: 1, plan: "athena" }),
  Object.freeze({ arm: "base", variant: 1, max_positions: 1, cost_multiple: ATHENA_COST_MULTIPLE, plan: "baseline" }),
  // Experimental, not the live version (src/athena-manage.mjs): the live arm's entries, managed by the local engine's
  // momentum extension, its ATR ratchet stop, or both.
  Object.freeze({ arm: "mom", variant: 1, max_positions: 1, cost_multiple: ATHENA_COST_MULTIPLE, plan: "momentum", manage: "momentum", experimental: true }),
  Object.freeze({ arm: "atr", variant: 1, max_positions: 1, cost_multiple: ATHENA_COST_MULTIPLE, plan: "atr_stop", manage: "atr_stop", experimental: true }),
  Object.freeze({ arm: "mom_atr", variant: 1, max_positions: 1, cost_multiple: ATHENA_COST_MULTIPLE, plan: "momentum_atr", manage: "momentum_atr", experimental: true }),
]);

/** A flat state for one arm. */
export function athenaPaperState({ maxPositions = 1, spread = ATHENA_BASE_SPREAD * ATHENA_COST_MULTIPLE, dayCapR = ATHENA_PAPER_RULES.day_cap_r, locks = ATHENA_RULES.burst_locks, manage = null } = {}) {
  return { v: 1, max_positions: maxPositions, spread, day_cap_r: dayCapR, locks: locks.map((l) => [l[0], l[1]]), open: [], day: null, day_r: 0, handled: [], signal: null, decided_close_ms: null, cursor_ms: null, ...(manage ? { manage } : {}) };
}

/** The lock step (nexusStopStep with locks): the stop of the highest lock `price` reached, if tighter than `currentStop`. */
export function lockStep({ entry, tp, price, currentStop = null, locks }) {
  if (!isNum(entry) || !isNum(tp) || !isNum(price) || entry === tp || !locks?.length) return null;
  const dir = tp > entry ? 1 : -1, gain = dir * (price - entry);
  let step = -1;
  for (let i = 0; i < locks.length; i++) if (gain >= Number(locks[i][0])) step = i;
  if (step < 0) return null;
  const sl = r2(entry + dir * Number(locks[step][1]));
  if (currentStop != null && isNum(currentStop) && dir * (sl - currentStop) <= 0) return null;
  return { new_sl: sl, step: step + 1 };
}

/** The signal a decision gives (null without a market plan): the study feed's signal for the burst plan. */
export function athenaSignalOf(decision) {
  const t = decision?.trade;
  if (!t || (t.side !== "BUY" && t.side !== "SELL")) return null;
  return { id: decision.key, side: t.side, entry: t.entry, stop: t.stop, tp: t.tp, issued_ms: decision.at_ms, expires_ms: decision.at_ms + 900_000 };
}

/** The 1H-trend baseline (NL-2): the same plan, entered on the 1H reading alone (at least 0.15 either way), in hours. */
export function baselineSignalOf(decision, rules = ATHENA_RULES) {
  if (!decision?.history_ok || !decision.in_hours) return null;
  const h1 = decision.cards?.find((c) => c.key === "H1")?.lean;
  if (!isNum(h1) || Math.abs(h1) < rules.lean) return null;
  const dir = h1 > 0 ? 1 : -1, entry = r2(decision.price);
  return { id: `BASE:${decision.key}`, side: dir > 0 ? "BUY" : "SELL", entry, stop: r2(entry - dir * rules.burst_stop), tp: r2(entry + dir * rules.burst_tp), issued_ms: decision.at_ms, expires_ms: decision.at_ms + 900_000 };
}

/** The exit's name: a lock by its stage; on an experimental arm, the stop an extension or the ATR trail set, and a target
 * reached after an extension. The live arms never carry `set_by` or `ext`, so their names are the locks' and the plan's. */
const exitName = (pos, kind) => {
  if (kind === "sl_plus") return pos.set_by === "ext_lock" || pos.set_by === "atr_trail" ? pos.set_by : `lock${pos.stage}`;
  return kind === "target" && pos.ext > 0 ? "target_ext" : kind;
};

/**
 * Pure: one fill bar { open_ms, close_ms, open, high, low, close } against the state (mutated and returned).
 * `decide(clockMs)` gives { close_ms, signal } for the latest 15m bar closed by the bar's close (the caller computes the
 * decision only when that bar is new; `signal` is athenaSignalOf or baselineSignalOf of it). Returns { state, events }:
 * events { kind: "open", pos } and { kind: "close", pos, exit, exit_reason, r, close_ms }.
 */
export function athenaPaperStep(state, b, decide, manageCtx = null) {
  const events = [];
  const close = (pos, px, kind) => {
    const r = (pos.dir * (px - pos.entry) - state.spread) / pos.risk;
    const d = Math.floor(b.close_ms / 86_400_000);
    if (d !== state.day) { state.day = d; state.day_r = 0; }
    state.day_r += r; pos.done = true;
    events.push({ kind: "close", pos, exit: kind, exit_reason: exitName(pos, kind), r, close_ms: b.close_ms });
  };
  // 1. this bar's price action against what was open at its open
  for (const pos of state.open) {
    const adverse = pos.dir === 1 ? b.low : b.high, favour = pos.dir === 1 ? b.high : b.low;
    if (pos.dir === 1 ? adverse <= pos.stop : adverse >= pos.stop) close(pos, pos.stop, pos.plus ? "sl_plus" : "stop");
    else if (pos.dir === 1 ? favour >= pos.tp : favour <= pos.tp) close(pos, pos.tp, "target");
    else {
      const step = lockStep({ entry: pos.entry, tp: pos.tp, price: favour, currentStop: pos.stop, locks: state.locks });
      if (step) {
        pos.plus = true; pos.stop = step.new_sl; pos.stage = Math.max(pos.stage ?? 0, step.step);
        if (state.manage) pos.set_by = "lock";
        if (pos.dir === 1 ? b.close <= pos.stop : b.close >= pos.stop) close(pos, pos.stop, "sl_plus");
      }
      // an experimental arm's management at the bar's close (src/athena-manage.mjs); the live arms have no `manage`
      if (!pos.done && state.manage && manageCtx) {
        const done = athenaManageStep(state.manage, pos, { exitPx: b.close, clockMs: b.close_ms, ...manageCtx(b.close_ms, pos) });
        if (done && pos.stop !== undefined && (pos.dir === 1 ? pos.stop > pos.entry : pos.stop < pos.entry)) pos.plus = true;
      }
      if (!pos.done && b.close_ms - pos.fill_ms >= ATHENA_PAPER_RULES.hold_ms) close(pos, b.close, "time");
    }
  }
  state.open = state.open.filter((p) => !p.done);
  // 2. at the close: the decision of the latest 15m bar, and the entry step
  const clock = b.close_ms;
  state.cursor_ms = clock;
  const dec = decide(clock);
  if (dec && dec.close_ms !== state.decided_close_ms) { state.decided_close_ms = dec.close_ms; state.signal = dec.signal ?? null; }
  state.handled = state.handled.filter((h) => clock - h[1] <= ATHENA_PAPER_RULES.handled_keep_ms);
  const sig = state.signal;
  if (!sig) return { state, events };
  const handled = (id) => state.handled.some((h) => h[0] === id);
  const mark = (id) => { if (!handled(id)) state.handled.push([id, clock]); };
  if (handled(sig.id)) return { state, events };
  if (clock - sig.issued_ms > ATHENA_PAPER_RULES.max_signal_age_ms || clock >= sig.expires_ms) { mark(sig.id); return { state, events }; }
  const buy = sig.side === "BUY", dir = buy ? 1 : -1;
  const stopDist = Math.abs(sig.entry - sig.stop), tpDist = Math.abs(sig.tp - sig.entry);
  const px = buy ? b.close + state.spread / 2 : b.close - state.spread / 2;
  if (Math.abs(px - sig.entry) > ATHENA_PAPER_RULES.max_chase_fraction * stopDist) { mark(sig.id); return { state, events }; }
  // an opposite plan closes what is open; the new side waits until the account is flat
  if (state.open.some((p) => p.dir !== dir)) {
    for (const p of state.open) close(p, b.close, "opposite");
    state.open = [];
    return { state, events };
  }
  if (state.open.length >= state.max_positions) return { state, events };
  const today = Math.floor(clock / 86_400_000);
  if (today !== state.day) { state.day = today; state.day_r = 0; }
  if (state.day_r <= -state.day_cap_r) return { state, events };
  if (state.max_positions > 1 && Math.min(0, state.day_r) - state.open.filter((p) => p.dir * (p.stop - p.entry) <= 0).length - 1 < -state.day_cap_r - 1e-9) return { state, events };
  mark(sig.id);
  const entry = r2(px);
  const pos = { id: sig.id, side: sig.side, dir, entry, stop: r2(entry - dir * stopDist), tp: r2(entry + dir * tpDist), risk: r2(stopDist), fill_ms: clock, plus: false, stage: 0 };
  // an experimental arm keeps the trade's 5m ATR (the source's atr_5m), its extensions and what set its stop
  if (state.manage) Object.assign(pos, { atr5: manageCtx ? manageCtx(clock, pos).atr5 ?? null : null, ext: 0, set_by: null });
  state.open.push(pos);
  events.push({ kind: "open", pos });
  return { state, events };
}

/** The open R of a position at a price (the cost included, as a close there would book it). */
export function openR(pos, price, spread) {
  return isNum(price) ? (pos.dir * (price - pos.entry) - spread) / pos.risk : null;
}

/**
 * Pure: a whole run over fill bars, for the parity test and the replay. `decisionAt(clock)` returns the decision of the
 * latest 15m bar closed by `clock` ({ close_ms, decision }), `signalOf` turns it into a signal. Returns the closed trades
 * { id, side, open_ms, close_ms, exit, exit_reason, r, stage } and the state.
 */
export function runAthenaPaper(fills, { decisionAt, signalOf = athenaSignalOf, maxPositions = 1, spread = ATHENA_BASE_SPREAD * ATHENA_COST_MULTIPLE, dayCapR = ATHENA_PAPER_RULES.day_cap_r } = {}) {
  const state = athenaPaperState({ maxPositions, spread, dayCapR });
  const trades = [];
  const decide = (clock) => { const d = decisionAt(clock); return d ? { close_ms: d.close_ms, signal: signalOf(d.decision) } : null; };
  for (const b of fills) {
    const { events } = athenaPaperStep(state, b, decide);
    for (const e of events) if (e.kind === "close") trades.push({ id: e.pos.id, side: e.pos.side, open_ms: e.pos.fill_ms, close_ms: e.close_ms, exit: e.exit, exit_reason: e.exit_reason, r: e.r, stage: e.pos.stage });
  }
  return { trades, state };
}
