// Athena (Nexus Local, RFC #1064): the experimental management arms (the owner 2026-12-17, via the orchestrator: "catat
// arm tambahan momentum dan stop ATR di Athena"). Experimental, not the live version: the live burst plan manages with
// fixed locks only. Same entries as the live arm (1 position); only the management differs:
//   momentum      the 5m momentum target extension: evaluateTp2ExtendAction
//   atr_stop      the ATR ratchet stop after the first lock: computeAtrRatchetStop
//   momentum_atr  both, as the daemon combines them after TP1 (extension first; else the trail)
// Ported from cryptophys-adm/cryptophys-algo-labs-local at the tag nexus-local-live-2026-12-17 (f8c341a):
//   engine/algo-labs-paper.mjs  trendAlignedFor (lines 465-469), computeAtrRatchetStop (569-595),
//                               evaluateTp2ExtendAction (602-635)
//   src/execution-manager.mjs   the combination after TP1 (1015-1060); the 5m trend reading (262-263: the last 300
//                               closed 5m bars through computeTrendSignals and trendSignalsReading, timeframe "5m")
//   engine/algo-structure-frame.mjs causalAtr14 (the trade's atr_5m)
// in their own units (price: 1R is the 60 stop), mapped onto the burst plan as listed in ATHENA_MGMT_MAPPING.
// src/trend-signals.mjs is byte for byte the local engine/trend-signals.mjs at the tag. Pure: no I/O.
import { computeTrendSignals, trendSignalsReading } from "./trend-signals.mjs";

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100;

export const ATHENA_MGMT_VERSION = "cryptophys.athena-manage.v1";
export const ATHENA_MGMT_RULES = Object.freeze({
  atr_mult: 1.5, min_step: 0.5, spot_buffer: 0.35, // computeAtrRatchetStop defaults
  max_extensions: 4, extend_r: 2.0, lock_share: 0.85, near_time_bars: 8, // evaluateTp2ExtendAction
  max_hold_bars_5m: 864, // the burst plan's 72 hours in 5m bars (the source's trade.max_hold_bars_5m, 36 there)
  trend_bars: 300, // the daemon's 5m trend reading reads the last 300 closed 5m bars
});
export const ATHENA_MGMT_LABEL = "experimental, not the live version";

/** The mapping of the source's assumptions onto the burst plan (the PR and #1064 print it). */
export const ATHENA_MGMT_MAPPING = Object.freeze([
  ["partial_taken = 1 (after TP1), for the extension", "always: the burst plan has no partial close, so its 1R target is the active target from entry"],
  ["partial_taken = 1 (after TP1), for the ATR trail", "once the first lock has fired (stage 1 or more)"],
  ["trade.tp2_price, the active target", "the position's target: 1R at entry, then each extension's"],
  ["trade.max_hold_bars_5m (36)", "864: the burst plan's 72 hours in 5m bars (no extension from bar 856)"],
  ["trade.atr_5m (frame5m.atr at the open)", "causalAtr14 of the closed 5m bars at the entry, fixed for the trade"],
  ["evalSnapshot.mtf.trend_5m", "computeTrendSignals over the last 300 closed 5m bars, read at the latest 5m close"],
  ["vetoSide (Algo Labs 5m veto)", "the cloud's Algo Labs veto of the latest 5m bar (al_pm_bar_ctx); none where none was recorded"],
  ["exitPx, each daemon tick", "the 1m fill bar's close, after the bar is resolved (stop first, target, locks)"],
  ["closed5m since trade.filled_bar_ms", "the 5m bars that closed at or after the entry"],
  ["computeCausalTrailStop (the daemon's structure trail beside the ATR one)", "not carried: the arms are the momentum and the ATR rules only"],
]);

/** The local engine's momentum test (trendAlignedFor): the 5m signal on the side, 3 overlays or more, no climax. */
export function trendAlignedFor(ts, dir) {
  return ts?.available === true && ts.signal_dir === dir && Number(ts.overlay_alignment ?? 0) >= 3 &&
    !((dir === 1 && ts.climax_exit === "long_exit") || (dir === -1 && ts.climax_exit === "short_exit"));
}

/** The 5m trend reading at `nowMs` from closed 5m bars ({ open_ms, close_ms, open, high, low, close }). */
export function trend5mReading(m5Closed, nowMs) {
  const candles = m5Closed.slice(-ATHENA_MGMT_RULES.trend_bars).map((b) => ({ time: Math.floor(b.open_ms / 1000), open_time: new Date(b.open_ms).toISOString(), close_time: new Date(b.close_ms).toISOString(), open: b.open, high: b.high, low: b.low, close: b.close }));
  return trendSignalsReading(computeTrendSignals(candles, { timeframe: "5m", nowMs }));
}

/** causalAtr14 (engine/algo-structure-frame.mjs): the mean true range of the last 14 closed bars. */
export function causalAtr14(bars) {
  const n = bars.length;
  if (n < 2) return null;
  const period = Math.min(14, n - 1);
  let sum = 0;
  for (let i = n - period; i < n; i += 1) {
    const prevC = bars[i - 1].close;
    sum += Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - prevC), Math.abs(bars[i].low - prevC));
  }
  return sum > 0 ? sum / period : null;
}

/**
 * computeAtrRatchetStop, ported: the stop `peak - 1.5 x ATR_5m` (BUY) / `trough + 1.5 x ATR_5m` (SELL) over the price
 * now and the 5m bars since the entry, kept only when it improves the stop by the minimum step, lies beyond the entry
 * and stays 0.35 inside the price. `pos`: { dir, entry, stop (now), risk, atr5, fill_ms }. Returns the new stop or null.
 */
export function atrRatchetStop(pos, { exitPx = null, m5Since = [], rules = ATHENA_MGMT_RULES } = {}) {
  const dir = pos.dir, entry = pos.entry, currentStop = pos.stop;
  const atr = finite(pos.atr5) && pos.atr5 > 0 ? pos.atr5 : pos.risk;
  if (!(atr > 0)) return null;
  let extreme = finite(exitPx) ? exitPx : entry;
  for (const b of m5Since) {
    if (dir === 1 && finite(b.high) && b.high > extreme) extreme = b.high;
    if (dir === -1 && finite(b.low) && b.low < extreme) extreme = b.low;
  }
  const candidate = dir === 1 ? r2(extreme - rules.atr_mult * atr) : r2(extreme + rules.atr_mult * atr);
  if (!finite(candidate)) return null;
  const safeFromSpot = !finite(exitPx) || (dir === 1 ? candidate <= exitPx - rules.spot_buffer : candidate >= exitPx + rules.spot_buffer);
  const improves = dir === 1
    ? candidate >= currentStop + rules.min_step && candidate > entry && safeFromSpot
    : candidate <= currentStop - rules.min_step && candidate < entry && safeFromSpot;
  return improves ? candidate : null;
}

/**
 * evaluateTp2ExtendAction, ported: within max(0.5 ATR_5m, 0.35R) of the active target while the 5m momentum is aligned
 * and no Algo Labs veto opposes, the stop locks at 85% of the target distance (kept 0.35 inside the price, never
 * widened) and the target moves out by 2R; at most 4 times, and not in the last 8 5m bars before the time stop.
 * `pos`: { side, dir, entry, stop, tp, risk, atr5, ext }. Returns { extend, step, new_sl, new_tp } or { extend: false }.
 */
export function tpExtendAction(pos, { exitPx, trend5m = null, vetoSide = null, barsHeld = 0, rules = ATHENA_MGMT_RULES } = {}) {
  if (!finite(exitPx)) return { extend: false };
  if (barsHeld >= rules.max_hold_bars_5m - rules.near_time_bars) return { extend: false, reason: "near_time_stop" };
  const prevExt = Number(pos.ext ?? 0);
  if (prevExt >= rules.max_extensions) return { extend: false, reason: "max_extensions_reached" };
  const dir = pos.dir, entry = pos.entry, currentStop = pos.stop, tp = pos.tp, risk = pos.risk;
  const atr = finite(pos.atr5) && pos.atr5 > 0 ? pos.atr5 : risk;
  if (!(risk > 0) || !(atr > 0)) return { extend: false };
  const distToTp = dir === 1 ? tp - exitPx : exitPx - tp;
  const triggerBand = Math.max(0.5 * atr, 0.35 * risk);
  if (distToTp <= 0 || distToTp > triggerBand) return { extend: false };
  const noVeto = !vetoSide || vetoSide !== pos.side;
  if (!trendAlignedFor(trend5m, dir) || !noVeto) return { extend: false, reason: "momentum_fading" };
  const tpDist = Math.abs(tp - entry);
  const lockDist = Math.min(tpDist * rules.lock_share, Math.max(risk, tpDist - 0.5));
  const targetSl = dir === 1 ? r2(Math.max(currentStop, entry + lockDist)) : r2(Math.min(currentStop, entry - lockDist));
  const safeSl = dir === 1 ? Math.min(targetSl, r2(exitPx - rules.spot_buffer)) : Math.max(targetSl, r2(exitPx + rules.spot_buffer));
  const finalSl = dir === 1 ? r2(Math.max(currentStop, safeSl)) : r2(Math.min(currentStop, safeSl));
  const newTp = dir === 1 ? r2(tp + rules.extend_r * risk) : r2(tp - rules.extend_r * risk);
  return { extend: true, step: prevExt + 1, new_sl: finalSl, new_tp: newTp };
}

/**
 * One management step of an experimental arm at a fill bar's close (after the bar was resolved): `mode` is "momentum",
 * "atr_stop" or "momentum_atr". Mutates `pos` (stop, tp, ext, set_by) and returns what changed, or null. `ctx`:
 * { exitPx, clockMs, trend5m, vetoSide, m5Since }.
 */
export function athenaManageStep(mode, pos, ctx, rules = ATHENA_MGMT_RULES) {
  const momentum = mode === "momentum" || mode === "momentum_atr", trail = mode === "atr_stop" || mode === "momentum_atr";
  if (momentum) {
    const barsHeld = Math.floor((ctx.clockMs - pos.fill_ms) / 300_000);
    const ext = tpExtendAction(pos, { exitPx: ctx.exitPx, trend5m: ctx.trend5m, vetoSide: ctx.vetoSide, barsHeld, rules });
    if (ext.extend) {
      const tighter = pos.dir === 1 ? ext.new_sl > pos.stop : ext.new_sl < pos.stop;
      if (tighter) { pos.stop = ext.new_sl; pos.set_by = "ext_lock"; }
      pos.tp = ext.new_tp; pos.ext = ext.step;
      return { kind: "extend", step: ext.step };
    }
  }
  if (trail && (pos.stage ?? 0) >= 1) {
    const s = atrRatchetStop(pos, { exitPx: ctx.exitPx, m5Since: ctx.m5Since, rules });
    if (s != null && (pos.dir === 1 ? s > pos.stop : s < pos.stop)) { pos.stop = s; pos.set_by = "atr_trail"; return { kind: "trail" }; }
  }
  return null;
}
