#!/usr/bin/env node
// The pre-registered evaluation of the shadow council (scripts/studies/council-shadow/prereg.md, committed before any
// shadow code or data): each shadow model's would-be trades against the live council's decisions on the same bars, with
// the Signal Ledger's fills (simulateSignal: the 8-hour fill window, the stop first on an ambiguous bar, the 72-hour hold;
// at most one open signal per side) on the 15m feed bars, net of the realistic cost model (SL-D3's spread, slippage and
// commission), and again at 1.5x the costs. Read-only; the report is price-free (R, counts, rates).
//
// Input (one JSON file, --dump): { decisions: [{ decision_key, bar_close, decided_at, decision_json }],
//   shadow: [council_shadow_outputs rows], trades: [council_shadow_trades rows], bars: [15m candles] }.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_REALISTIC_COST_MODEL, applyExecutionCosts, stressCostModels } from "../src/quant-cost-model.mjs";
import { evaluateSignals } from "./studies/amd/amd-structure-replay.mjs";
import { assertPriceFree } from "./quant-replay-cli.mjs";

export const COUNCIL_SHADOW_EVAL = "cryptophys.council-shadow-eval.v1";
/** The bar, as pre-registered (prereg.md); changing a number here is a new study, not this one. */
export const COUNCIL_SHADOW_BAR = Object.freeze({ min_non_wait: 50, oos_share: 0.4, stress: 1.5, folds: 5, folds_positive: 3, move_h: 4, move_both_min: 0.2, side_min: 0.1, lot_size: 0.01, fill_window_ms: 8 * 3_600_000 });

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const r4 = (x) => (isNum(x) ? Math.round(x * 10000) / 10000 : null);
const parse = (x) => { try { return typeof x === "string" ? JSON.parse(x) : x; } catch { return null; } };
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/** Pure: the live trade of a decision record (decision_json.trade), as a ledger signal; null for WAIT or no valid trade. */
function signalOf(trade, openedMs, kind) {
  const t = trade && typeof trade === "object" ? trade : null;
  const side = t?.side === "BUY" || t?.side === "SELL" ? t.side : null;
  const tp1 = isNum(t?.tp) ? t.tp : t?.tp1;
  if (!side || ![t.entry, t.stop, tp1].every(isNum)) return null;
  return { side, entry: t.entry, stop: t.stop, tp1, opened_ms: openedMs, fillWindowMs: COUNCIL_SHADOW_BAR.fill_window_ms, kind };
}

/** Pure: net R of closed trades under a cost model. */
function netR(trades, model) {
  return trades.map((t) => applyExecutionCosts({ ...t, lots: COUNCIL_SHADOW_BAR.lot_size }, model).net_r);
}
function stats(rs) {
  const n = rs.length, wins = rs.filter((r) => r > 0).length;
  return { trades: n, win_rate: n ? r4(wins / n) : null, net_r: r4(sum(rs)), expectancy_r: n ? r4(sum(rs) / n) : null };
}

/**
 * Pure: one shadow model against the live council on the bars both answered validly. Returns the price-free report and
 * the verdict per the pre-registered bar.
 */
export function evaluateModel({ model, decisions, shadow, trades, bars }) {
  const B = COUNCIL_SHADOW_BAR;
  const nowMs = Math.max(...bars.map((b) => Date.parse(b.close_time)));
  const tradeOf = new Map(trades.filter((t) => t.model === model).map((t) => [t.candle_key, parse(t.trade_json)]));
  const shadowOf = new Map(shadow.filter((s) => s.model === model).map((s) => [s.candle_key, s]));
  // Compared bars: the live council answered (not the fallback) and this model's answer passed the guardrails' parse.
  const compared = decisions
    .map((d) => ({ d, rec: parse(d.decision_json), s: shadowOf.get(d.decision_key) }))
    .filter((x) => x.rec && x.rec.source === "council" && x.s && x.s.status === "ok")
    .map((x) => ({ key: x.d.decision_key, ms: Date.parse(x.d.decided_at ?? x.d.bar_close), liveStance: x.rec.stance, liveTrade: x.rec.trade ?? null, stance: x.s.stance, lag: isNum(x.s.shadow_lag_s) ? x.s.shadow_lag_s : null, shadowTrade: tradeOf.get(x.d.decision_key) ?? null }))
    .filter((x) => isNum(x.ms))
    .sort((a, b) => a.ms - b.ms);
  const base = { model, compared_bars: compared.length, data: compared.length ? { from: new Date(compared[0].ms).toISOString(), to: new Date(compared.at(-1).ms).toISOString() } : null };
  if (!compared.length) return { ...base, verdict: "insufficient_n", reason: "no_compared_bars" };

  const cutMs = compared[Math.floor(compared.length * (1 - B.oos_share))]?.ms ?? Infinity;
  const run = (pick, kind) => evaluateSignals(compared.map((x) => signalOf(pick(x), x.ms, kind)).filter(Boolean), bars, nowMs);
  const shadowRun = run((x) => x.shadowTrade, "shadow"), liveRun = run((x) => x.liveTrade, "decision");
  const stress = stressCostModels(DEFAULT_REALISTIC_COST_MODEL, [B.stress])[0];
  const tally = (r, model_) => r.trades.map((t, i) => ({ ms: t.signal_ms, r: netR([t], model_)[0] }));
  const S = tally(shadowRun, DEFAULT_REALISTIC_COST_MODEL), L = tally(liveRun, DEFAULT_REALISTIC_COST_MODEL);
  const S15 = tally(shadowRun, stress), L15 = tally(liveRun, stress);
  const oos = (xs) => xs.filter((x) => x.ms >= cutMs).map((x) => x.r);
  const is = (xs) => xs.filter((x) => x.ms < cutMs).map((x) => x.r);
  const all = (xs) => xs.map((x) => x.r);

  // Folds: the compared bars in 5 chronological slices; the shadow's net R in each.
  const edges = Array.from({ length: B.folds + 1 }, (_, i) => (i === B.folds ? Infinity : compared[Math.floor((i * compared.length) / B.folds)].ms));
  const foldNet = Array.from({ length: B.folds }, (_, i) => r4(sum(S.filter((x) => x.ms >= edges[i] && x.ms < edges[i + 1]).map((x) => x.r))));

  // One-sidedness: the market moved both ways (next move_h-hour moves from the 15m closes) -> both sides present.
  const closeAt = (ms) => { let c = null; for (const b of bars) { if (Date.parse(b.close_time) <= ms) c = b.close; else break; } return c; };
  const moves = compared.map((x) => { const a = closeAt(x.ms), b = closeAt(x.ms + B.move_h * 3_600_000); return isNum(a) && isNum(b) ? Math.sign(b - a) : 0; });
  const upShare = moves.filter((m) => m > 0).length / compared.length, downShare = moves.filter((m) => m < 0).length / compared.length;
  const nonWait = compared.filter((x) => x.stance === "BUY" || x.stance === "SELL");
  const buyShare = nonWait.length ? nonWait.filter((x) => x.stance === "BUY").length / nonWait.length : 0;
  const sellShare = nonWait.length ? nonWait.filter((x) => x.stance === "SELL").length / nonWait.length : 0;
  const bothWays = upShare >= B.move_both_min && downShare >= B.move_both_min;

  const sOos = stats(oos(S)), sAll = stats(all(S)), lAll = stats(all(L)), sOos15 = stats(oos(S15)), sAll15 = stats(all(S15)), lAll15 = stats(all(L15));
  const conditions = [
    { id: 1, pass: nonWait.length >= B.min_non_wait, value: `${nonWait.length} non-WAIT shadow decisions (min ${B.min_non_wait})` },
    { id: 2, pass: isNum(sOos.expectancy_r) && sOos.expectancy_r > 0, value: `OOS expectancy ${sOos.expectancy_r} R on ${sOos.trades}` },
    { id: 3, pass: sAll.net_r > lAll.net_r, value: `net R ${sAll.net_r} vs live ${lAll.net_r} on the same bars` },
    { id: 4, pass: isNum(sOos15.expectancy_r) && sOos15.expectancy_r > 0 && sAll15.net_r > lAll15.net_r, value: `at ${B.stress}x: OOS expectancy ${sOos15.expectancy_r}, net R ${sAll15.net_r} vs live ${lAll15.net_r}` },
    { id: 5, pass: foldNet.filter((x) => x > 0).length >= B.folds_positive, value: `fold net R ${foldNet.join(", ")}` },
    { id: 6, pass: !bothWays || (buyShare >= B.side_min && sellShare >= B.side_min), value: `market up ${r4(upShare)} / down ${r4(downShare)}; shadow BUY ${r4(buyShare)} / SELL ${r4(sellShare)}` }
  ];
  const failed = conditions.filter((c) => !c.pass).map((c) => c.id);
  const verdict = nonWait.length < B.min_non_wait ? "insufficient_n" : failed.length ? "hold" : "promote_candidate";
  // Amendment 1: the sample's spread over the UTC sessions (Asia 22-07, London 07-13, New York 13-22) and the lag.
  const sessionOf = (ms) => { const h = new Date(ms).getUTCHours(); return h >= 7 && h < 13 ? "london" : h >= 13 && h < 22 ? "new_york" : "asia"; };
  const sessions = { asia: 0, london: 0, new_york: 0 };
  for (const x of compared) sessions[sessionOf(x.ms)] += 1;
  const lags = compared.map((x) => x.lag).filter(isNum).sort((a, b) => a - b);
  const medianLag = lags.length ? (lags.length % 2 ? lags[(lags.length - 1) / 2] : (lags[lags.length / 2 - 1] + lags[lags.length / 2]) / 2) : null;
  const stanceMix = (k) => ({ buy: compared.filter((x) => x[k] === "BUY").length, sell: compared.filter((x) => x[k] === "SELL").length, wait: compared.filter((x) => x[k] === "WAIT").length });
  return assertPriceFree({
    ...base,
    agreement_rate: r4(compared.filter((x) => x.stance === x.liveStance).length / compared.length),
    stances: { shadow: stanceMix("stance"), live: stanceMix("liveStance") },
    shadow: { all: sAll, in_sample: stats(is(S)), out_of_sample: sOos, at_1_5x: { all: sAll15, out_of_sample: sOos15 }, open_n: shadowRun.open },
    live: { all: lAll, in_sample: stats(is(L)), out_of_sample: stats(oos(L)), at_1_5x: { all: lAll15 }, open_n: liveRun.open },
    folds: foldNet,
    sessions,
    median_shadow_lag_s: medianLag,
    bar: { conditions, failed },
    verdict
  }, `council-shadow ${model}`);
}

/** The whole evaluation: one report per shadow model present in the dump. */
export function evaluateCouncilShadow(dump) {
  const decisions = Array.isArray(dump?.decisions) ? dump.decisions : [];
  const shadow = Array.isArray(dump?.shadow) ? dump.shadow : [];
  const trades = Array.isArray(dump?.trades) ? dump.trades : [];
  const bars = (Array.isArray(dump?.bars) ? dump.bars : []).filter((b) => b?.close_time && isNum(b?.close)).sort((a, b) => Date.parse(a.close_time) - Date.parse(b.close_time));
  const models = [...new Set(shadow.map((s) => s.model))].sort();
  return { schema: COUNCIL_SHADOW_EVAL, prereg: "scripts/studies/council-shadow/prereg.md", bar: COUNCIL_SHADOW_BAR, synthetic: Boolean(dump?.synthetic), models: models.map((model) => evaluateModel({ model, decisions, shadow, trades, bars })) };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const i = process.argv.indexOf("--dump");
  if (i < 0) { console.error("Usage: node scripts/council-shadow-eval.mjs --dump <dump.json> [--out <report.json>]"); process.exit(1); }
  const report = evaluateCouncilShadow(JSON.parse(fs.readFileSync(path.resolve(process.argv[i + 1]), "utf8")));
  const o = process.argv.indexOf("--out");
  const text = JSON.stringify(report, null, 2) + "\n";
  if (o > 0) fs.writeFileSync(path.resolve(process.argv[o + 1]), text); else process.stdout.write(text);
  for (const m of report.models) console.error(`${m.model}: ${m.verdict} (compared ${m.compared_bars}${m.bar ? `, failed ${m.bar.failed.join(",") || "none"}` : ""})`);
}
