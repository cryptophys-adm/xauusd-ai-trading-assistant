// MSS witness study (the owner 2026-12-03 via the orchestrator: "lakukan komputasi supaya bobotnya proper bukan
// spekulasi"): the MSS witness's freshness, timeframe weights and witness weight are fitted from stored data, not chosen.
//
// Data (read-only exports of production D1, SELECT only; kept out of the repository, `--data <dir>`):
//   decisions.json  engine_decisions projected as the witness tuner loads them (witnesses, both sides' checks, mode);
//   outcomes.json   outcome_scores subject engine:15 (the decision's own resolved outcome);
//   plans.json      plan_setups (agent, side, source, results_json: R per variant; the canonical e0@s1 is read);
//   series.json     the feed's closed 15m, 1H, 4H and 1D bars, each bar as first seen closed in the hourly
//                   strategy_inputs captures (so no bar is read before it closed);
//   bars1m.json     ledger_bars_1m, aggregated to closed 5m bars (from 2026-11-17 only).
//
// Method (pre-registered here, before the results were read):
//   - For every 15m decision bar, each chart's MSS reading exactly as the live reader sees it at the bar's close
//     (src/mss-witness.mjs mssChartReading: SMC_V1, closed bars only; its prefix test is test/mss-witness.test.mjs MW-4).
//   - Labels: forward 15m direction at horizons 4 (scalp, the outcome scoring's own), 8 (intraday) and 16 (swing) bars
//     (src/outcome-scoring.mjs scoreStance: which side reaches 0.5 x ATR first; neither = no label); the decision's own
//     resolved outcome (engine:15); the plan R of plans aligned with and against the MSS (canonical variant e0@s1).
//   - Walk-forward: chronological 70 / 30 split by decision close (no shuffling). Everything fitted on train only:
//     each chart's freshness cap (the cap whose hit rate is furthest above 0.5 in binomial z, n >= 30), the timeframe
//     weights (a 0.1 grid over the simplex of the five charts, minimum Brier score of p(up) = 0.5 + a x lean, a fitted
//     by least squares), and the witness weight.
//   - Witness weight: the witness tuner's own estimator (src/witness-tuning.mjs): each decision replayed
//     (replayDecision) with its recorded witnesses at their recorded weights, plus the MSS card at weight w (outside the
//     tuner, the rest scaled by 1 - w), scored by scoreStance on the closed 15m bars; arms w in {0.02, 0.05, 0.10, 0.15,
//     0.20, 0.25, 0.28} (the tuner's bounds 0.02 to 0.28) against the control w = 0 (no MSS); paired sign test
//     (pairedTally), Holm across the arms, the discovery minimum (SHADOW_MIN_SAMPLE) on train, and test as the holdout
//     (no worse). The fitted weight is the largest-accuracy arm that passes; none passing = 0 (MSS adds nothing).
//   - Day-block bootstrap (2000 resamples, seeded) for the CIs; splits per trading mode and with / counter the 4H/1D
//     structure; the counterfactual on test (decisions that change and the R of the changed ones, 1:1 at 0.5 x ATR).
// Price-free report: counts, rates, R and weights only.
//
// Run: node scripts/studies/mss-witness/mss-study.mjs --data .study-data [--out scripts/studies/mss-witness]

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { mssChartReading, MSS_CHARTS } from "../../../src/mss-witness.mjs";
import { replayDecision, decisionFromRow } from "../../../src/witness-tuning.mjs";
import { scoreStance } from "../../../src/outcome-scoring.mjs";
import { liquiditySweeps } from "../../../src/ict-setup.mjs";
import { SMC_V1, smcBars, analyzeBars } from "../../../src/smc-structure.mjs";
import { pairedTally, holmAdjust, SHADOW_MIN_SAMPLE, SHADOW_SIGNIFICANCE } from "../../../src/shadow-versions.mjs";

export const STUDY_ID = "mss-witness-study-v1";
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const DATA = arg("--data", ".study-data"), OUT = arg("--out", "scripts/studies/mss-witness");
const read = (f) => readFileSync(`${DATA}/${f}`, "utf8");
const files = ["decisions.json", "outcomes.json", "plans.json", "series.json", "bars1m.json"];
const dataHash = createHash("sha256").update(files.map(read).join("\n")).digest("hex");
const scriptHash = createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex");

const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const M15 = 900_000;
const HORIZONS = { scalp: 4, intraday: 8, swing: 16 };
const AGE_GRID = [2, 4, 8, 12, 16, 24, 32, 48];
const TIER = { swing: 1, internal: 0.6 }; // the internal factor is fitted on train with the horizon weights (below)
const TIER_GRID = [0.2, 0.4, 0.6, 0.8, 1];
const ARMS = [0.02, 0.05, 0.1, 0.15, 0.2, 0.25, 0.28];
const TF = MSS_CHARTS.map((c) => c.tf);

// ---------------------------------------------------------------- data
const series = JSON.parse(read("series.json"));
const m15 = series.m15Bars;
const bars1m = JSON.parse(read("bars1m.json"));
/** Closed 5m bars from the 1m ledger (a 5m bar only when all its minutes from its open are present or it is complete). */
function fiveMinute(b1) {
  const by = new Map();
  for (const b of b1) {
    const open = Math.floor(b.t / 300_000) * 300_000;
    const x = by.get(open);
    if (!x) by.set(open, { open_time: new Date(open).toISOString(), close_time: new Date(open + 300_000).toISOString(), open: b.o, high: b.h, low: b.l, close: b.c, n: 1 });
    else { x.high = Math.max(x.high, b.h); x.low = Math.min(x.low, b.l); x.close = b.c; x.n += 1; }
  }
  return [...by.values()].filter((x) => x.n >= 3).sort((a, b) => Date.parse(a.open_time) - Date.parse(b.open_time));
}
const charts = { "5": fiveMinute(bars1m), "15": m15, "60": series.h1Bars, "240": series.h4Bars, D: series.d1Bars };

const outcomes = new Map(JSON.parse(read("outcomes.json")).map((o) => [o.k, o]));
const plans = JSON.parse(read("plans.json")).filter((p) => p.st === "resolved" && p.r);
const planR = (p) => { try { const v = JSON.parse(p.r)["e0@s1"]; return Number.isFinite(v?.r) ? v.r : null; } catch { return null; } };

const rows = JSON.parse(read("decisions.json"));
const decisions = rows.map((r) => {
  const d = decisionFromRow({ decision_key: r.k, w: r.w, gl: r.gl, gs: r.gs, mode: r.m ?? "intraday", decided_at: r.c });
  if (!d) return null;
  const weights = Object.fromEntries((JSON.parse(r.w) || []).filter((x) => Number.isFinite(x[5])).map((x) => [x[0], x[5]]));
  return { ...d, close_ms: Date.parse(r.c), recorded_weights: weights, stance: r.s, mode: r.m ?? "intraday" };
}).filter((d) => d && d.checks.long.length && d.checks.short.length).sort((a, b) => a.close_ms - b.close_ms);

// ---------------------------------------------------------------- readings and labels
const sliceTo = (bars, t) => { let lo = 0, hi = bars.length; while (lo < hi) { const m = (lo + hi) >> 1; if (Date.parse(bars[m].close_time) <= t) lo = m + 1; else hi = m; } return bars.slice(Math.max(0, lo - 160), lo); };
const m15Idx = new Map(m15.map((b, i) => [Date.parse(b.close_time), i]));
const outcomeMemo = new Map();
const scoreAt = (stance, closeMs, horizon = 4) => {
  const k = `${stance}|${closeMs}|${horizon}`;
  if (outcomeMemo.has(k)) return outcomeMemo.get(k);
  const s = scoreStance({ stance, bars: m15, closeMs, horizon });
  const v = ["hit", "miss", "neutral", "missed_opportunity"].includes(s.result) ? s.result : null;
  outcomeMemo.set(k, v);
  return v;
};
const dirLabel = (closeMs, h) => {
  const b = scoreAt("BUY", closeMs, h), s = scoreAt("SELL", closeMs, h);
  if (b === null || s === null) return null;
  return b === "hit" && s !== "hit" ? 1 : s === "hit" && b !== "hit" ? -1 : 0;
};
for (const d of decisions) {
  d.read = Object.fromEntries(MSS_CHARTS.map((c) => {
    const r = mssChartReading(sliceTo(charts[c.tf], d.close_ms), c, { now: d.close_ms });
    return [c.tf, { dir: r.side === "buy" ? 1 : r.side === "sell" ? -1 : 0, tier: r.tier, age: r.bars_ago, kind: r.kind, trend: r.swing_trend }];
  }));
  const h4 = d.read["240"].trend, d1 = d.read.D.trend;
  d.htf = h4 && d1 ? (h4 === d1 ? h4 : "mixed") : h4 ?? d1 ?? null;
  d.y = Object.fromEntries(Object.entries(HORIZONS).map(([m, h]) => [m, dirLabel(d.close_ms, h)]));
}
const usable = decisions.filter((d) => d.y.scalp !== null);
const cut = Math.floor(usable.length * 0.7);
const train = usable.slice(0, cut), test = usable.slice(cut);

// ---------------------------------------------------------------- per-chart predictive value
const z = (k, n) => (n ? (k - n / 2) / Math.sqrt(n / 4) : 0);
function chartStats(list, tf, cap, h = "scalp", filter = () => true) {
  let n = 0, k = 0, base = 0, bn = 0;
  for (const d of list) {
    const y = d.y[h];
    if (y === null || y === 0) continue;
    bn += 1; if (y > 0) base += 1;
    const r = d.read[tf];
    if (!r.dir || r.age === null || r.age > cap || !filter(d, r)) continue;
    n += 1; if (r.dir === y) k += 1;
  }
  return { n, hit_rate: n ? r3(k / n) : null, z: r3(z(k, n)), base_up_rate: bn ? r3(base / bn) : null };
}
const caps = Object.fromEntries(TF.map((tf) => {
  let best = { cap: AGE_GRID[0], z: -Infinity };
  for (const cap of AGE_GRID) { const s = chartStats(train, tf, cap); if (s.n >= 30 && s.z > best.z) best = { cap, z: s.z }; }
  return [tf, best.cap];
}));
const perChart = Object.fromEntries(TF.map((tf) => [tf, {
  cap_bars: caps[tf],
  train: Object.fromEntries(Object.keys(HORIZONS).map((h) => [h, chartStats(train, tf, caps[tf], h)])),
  test: Object.fromEntries(Object.keys(HORIZONS).map((h) => [h, chartStats(test, tf, caps[tf], h)])),
  test_with_trend: chartStats(test, tf, caps[tf], "scalp", (d, r) => d.htf && d.htf !== "mixed" && (d.htf === "up") === (r.dir > 0)),
  test_counter_trend: chartStats(test, tf, caps[tf], "scalp", (d, r) => d.htf && d.htf !== "mixed" && (d.htf === "up") !== (r.dir > 0))
}]));

// ---------------------------------------------------------------- the timeframe weights (train, Brier)
const leanOf = (d, w) => {
  let s = 0;
  for (const tf of TF) { const r = d.read[tf]; if (r.dir && r.age !== null && r.age <= caps[tf]) s += (w[tf] ?? 0) * r.dir * (TIER[r.tier] ?? 0); }
  return Math.max(-1, Math.min(1, s));
};
function brierFit(list, w) {
  const xs = [], ys = [];
  for (const d of list) { const y = d.y.scalp; if (y === null || y === 0) continue; xs.push(leanOf(d, w)); ys.push(y > 0 ? 1 : 0); }
  const sxx = xs.reduce((s, x) => s + x * x, 0), sxy = xs.reduce((s, x, i) => s + x * (ys[i] - 0.5), 0);
  const a = sxx > 0 ? Math.max(0, Math.min(0.5, sxy / sxx)) : 0;
  const p = xs.map((x) => Math.min(0.99, Math.max(0.01, 0.5 + a * x)));
  const brier = ys.reduce((s, y, i) => s + (p[i] - y) ** 2, 0) / (ys.length || 1);
  const ll = -ys.reduce((s, y, i) => s + (y ? Math.log(p[i]) : Math.log(1 - p[i])), 0) / (ys.length || 1);
  const base = ys.reduce((s, y) => s + y, 0) / (ys.length || 1);
  const bBrier = ys.reduce((s, y) => s + (base - y) ** 2, 0) / (ys.length || 1);
  const bLl = -ys.reduce((s, y) => s + (y ? Math.log(Math.max(0.01, base)) : Math.log(Math.max(0.01, 1 - base))), 0) / (ys.length || 1);
  return { a, n: ys.length, brier, log_loss: ll, base_brier: bBrier, base_log_loss: bLl };
}
let fit = null;
const steps = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
for (const ti of TIER_GRID) for (const a of steps) for (const b of steps) for (const c of steps) for (const d of steps) {
  TIER.internal = ti;
  const e = 10 - a - b - c - d;
  if (e < 0) continue;
  const w = { "5": a / 10, "15": b / 10, "60": c / 10, "240": d / 10, D: e / 10 };
  const f = brierFit(train, w);
  if (!fit || f.brier < fit.f.brier - 1e-12) fit = { w, f, tier_internal: ti };
}
const tfWeights = fit.w;
TIER.internal = fit.tier_internal;
const tfFitTest = brierFit(test, tfWeights);

// ---------------------------------------------------------------- the witness weight (the tuner's estimator)
const withMss = (d, w) => {
  const lean = leanOf(d, tfWeights);
  const counted = TF.some((tf) => tfWeights[tf] > 0 && d.read[tf].dir && d.read[tf].age !== null && d.read[tf].age <= caps[tf]);
  if (!counted || !(w > 0)) return d;
  return { ...d, witnesses: [...d.witnesses.filter((c) => c.key !== "MSS"), { key: "MSS", available: true, stale: false, lean: Math.round(lean * 100) / 100, at: null, weight: w }] };
};
const scored = (list, w) => {
  const out = new Map();
  for (const d of list) {
    const r = replayDecision(withMss(d, w), d.recorded_weights);
    const res = r ? scoreAt(r.stance, d.close_ms) : null;
    if (res) out.set(d.key, { stance: r.stance, result: res, day: new Date(d.close_ms).toISOString().slice(0, 10), mode: d.mode });
  }
  return out;
};
const pairsOf = (a, b, list) => list.filter((d) => a.has(d.key) && b.has(d.key)).map((d) => [a.get(d.key), b.get(d.key)]);
const ctrlTrain = scored(train, 0), ctrlTest = scored(test, 0);
const arms = ARMS.map((w) => {
  const tr = scored(train, w), te = scored(test, w);
  const pTr = pairsOf(tr, ctrlTrain, train), pTe = pairsOf(te, ctrlTest, test);
  return { w, train: pairedTally(pTr), test: pairedTally(pTe), changed_train: pTr.filter(([a, b]) => a.stance !== b.stance).length, changed_test: pTe.filter(([a, b]) => a.stance !== b.stance).length, pairsTe: pTe };
});
const holm = holmAdjust(arms.map((a) => (a.train.bars >= SHADOW_MIN_SAMPLE ? a.train.p_value : null)));
arms.forEach((a, i) => {
  a.p_holm = holm[i];
  a.passes = a.train.bars >= SHADOW_MIN_SAMPLE && a.train.accuracy !== null && a.train.accuracy > a.train.control_accuracy && a.p_holm !== null && a.p_holm < SHADOW_SIGNIFICANCE
    && a.test.accuracy !== null && a.test.accuracy >= a.test.control_accuracy;
});
const passing = arms.filter((a) => a.passes).sort((x, y) => y.train.accuracy - x.train.accuracy);
const fitted = passing[0] ?? null;
const best = [...arms].sort((x, y) => (y.train.accuracy ?? 0) - (x.train.accuracy ?? 0))[0];

// ---------------------------------------------------------------- bootstrap (day blocks, seeded)
let seed = 20261203;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const RIGHT = (s) => s.result === "hit" || (s.stance === "WAIT" && s.result === "neutral");
function bootDiff(pairs, n = 2000) {
  const days = [...new Set(pairs.map(([a]) => a.day))];
  const by = new Map(days.map((d) => [d, pairs.filter(([a]) => a.day === d)]));
  const acc = (ps) => { let a = 0, c = 0; for (const [x, y] of ps) { a += RIGHT(x) ? 1 : 0; c += RIGHT(y) ? 1 : 0; } return ps.length ? (a - c) / ps.length : 0; };
  const out = [];
  for (let i = 0; i < n; i += 1) { const ps = []; for (let j = 0; j < days.length; j += 1) ps.push(...by.get(days[Math.floor(rnd() * days.length)])); out.push(acc(ps)); }
  out.sort((a, b) => a - b);
  return { diff: r3(acc(pairs)), ci95: [r3(out[Math.floor(0.025 * n)]), r3(out[Math.floor(0.975 * n)])], days: days.length };
}
function bootRate(list, tf, n = 2000) {
  const rows = list.filter((d) => d.y.scalp && d.read[tf].dir && d.read[tf].age !== null && d.read[tf].age <= caps[tf]).map((d) => ({ day: new Date(d.close_ms).toISOString().slice(0, 10), ok: d.read[tf].dir === d.y.scalp ? 1 : 0 }));
  const days = [...new Set(rows.map((r) => r.day))];
  const by = new Map(days.map((d) => [d, rows.filter((r) => r.day === d)]));
  const rate = (rs) => (rs.length ? rs.reduce((s, r) => s + r.ok, 0) / rs.length : null);
  const out = [];
  for (let i = 0; i < n; i += 1) { const rs = []; for (let j = 0; j < days.length; j += 1) rs.push(...by.get(days[Math.floor(rnd() * days.length)])); const v = rate(rs); if (v !== null) out.push(v); }
  out.sort((a, b) => a - b);
  return { n: rows.length, hit_rate: r3(rate(rows)), ci95: out.length ? [r3(out[Math.floor(0.025 * out.length)]), r3(out[Math.floor(0.975 * out.length)])] : null };
}
const armCI = Object.fromEntries(arms.map((a) => [a.w, bootDiff(a.pairsTe)]));
const chartCI = Object.fromEntries(TF.map((tf) => [tf, bootRate(test, tf)]));

// ---------------------------------------------------------------- the decision's own outcome and the plans' R
function alignedOutcome(list) {
  const t = { aligned: { n: 0, hit: 0 }, against: { n: 0, hit: 0 }, none: { n: 0, hit: 0 } };
  for (const d of list) {
    if (!["BUY", "SELL"].includes(d.stance)) continue;
    const o = outcomes.get(d.key);
    if (!o || !["hit", "miss"].includes(o.r)) continue;
    const lean = leanOf(d, tfWeights), dir = d.stance === "BUY" ? 1 : -1;
    const g = Math.abs(lean) < 0.15 ? "none" : Math.sign(lean) === dir ? "aligned" : "against";
    t[g].n += 1; if (o.r === "hit") t[g].hit += 1;
  }
  for (const g of Object.values(t)) g.hit_rate = g.n ? r3(g.hit / g.n) : null;
  return t;
}
const byKey = new Map(usable.map((d) => [d.key, d]));
function planRs(list, src) {
  const keys = new Set(list.map((d) => d.key));
  const t = { aligned: [], against: [], none: [] };
  for (const p of plans) {
    if (!keys.has(p.k) || (src && p.src !== src)) continue;
    const d = byKey.get(p.k), r = planR(p);
    if (!d || r === null) continue;
    const lean = leanOf(d, tfWeights), dir = p.s === "BUY" ? 1 : -1;
    t[Math.abs(lean) < 0.15 ? "none" : Math.sign(lean) === dir ? "aligned" : "against"].push(r);
  }
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { n: v.length, mean_r: v.length ? r3(v.reduce((s, x) => s + x, 0) / v.length) : null }]));
}

// ---------------------------------------------------------------- the counterfactual on test
const R = (s) => (s.stance === "WAIT" ? 0 : s.result === "hit" ? 1 : s.result === "miss" ? -1 : 0);
function counterfactual(w) {
  const a = scored(test, w);
  const pairs = pairsOf(a, ctrlTest, test).filter(([x, y]) => x.stance !== y.stance);
  const to = { BUY: 0, SELL: 0, WAIT: 0 };
  for (const [x] of pairs) to[x.stance] += 1;
  const rNew = pairs.reduce((s, [x]) => s + R(x), 0), rOld = pairs.reduce((s, [, y]) => s + R(y), 0);
  return { weight: w, changed: pairs.length, to, r_with: r3(rNew), r_without: r3(rOld), r_delta: r3(rNew - rOld) };
}
const modes = [...new Set(usable.map((d) => d.mode))];
const perMode = Object.fromEntries(modes.map((m) => {
  const tr = train.filter((d) => d.mode === m), te = test.filter((d) => d.mode === m);
  const w = best.w;
  const pa = pairsOf(scored(te, w), scored(te, 0), te);
  return [m, { train_n: tr.length, test_n: te.length, test_arm_w: w, test: pairedTally(pa), insufficient: te.length < 100 }];
}));

// ---------------------------------------------------------------- MSS after a liquidity sweep (the ICT premise)
// An event study over every closed 15m bar (prefix only: the bars up to that bar, SMC_V1, src/ict-setup.mjs
// liquiditySweeps for the equal-pool, swing and previous-day sweeps): an MSS breaking on that bar is
//   after_sweep_reversal     a sweep in the last 12 bars whose reversal side is the MSS's side (the ICT premise);
//   after_sweep_continuation a sweep in the last 12 bars against the MSS's side (price kept going the sweep's way);
//   no_sweep                 no sweep in the last 12 bars.
// follow_rate = the share of labelled events whose forward direction is the MSS's side (> 0.5: the MSS holds; for
// after_sweep_reversal that is the sweep reversing, < 0.5 the sweep's move continuing).
const SWEEP_WINDOW = 12;
const decisionAt = new Map(usable.map((d) => [d.close_ms, d]));
const events = [];
for (let t = 60; t < m15.length; t += 1) {
  const closeMs = Date.parse(m15[t].close_time);
  let bb, an;
  try { bb = smcBars(m15.slice(Math.max(0, t - 119), t + 1), { now: closeMs, maxBars: 120 }); an = analyzeBars(bb, { timeframe: "15m", opts: SMC_V1 }); } catch { continue; }
  const last = bb.length - 1, e = (an.structure || []).at(-1);
  if (!e || e.break_idx !== last) continue;
  const d1 = smcBars(sliceTo(series.d1Bars, closeMs), { now: closeMs, maxBars: 60 });
  const sw = liquiditySweeps(bb, an, d1).filter((x) => x.bar_idx >= last - SWEEP_WINDOW && x.bar_idx < last);
  const kind = sw.some((x) => x.dir === e.direction) ? "after_sweep_reversal" : sw.length ? "after_sweep_continuation" : "no_sweep";
  const y = Object.fromEntries(Object.entries(HORIZONS).map(([m, h]) => [m, dirLabel(closeMs, h)]));
  events.push({ kind, dir: e.direction, tier: e.tier, close_ms: closeMs, mode: decisionAt.get(closeMs)?.mode ?? null, y, train: closeMs < test[0].close_ms });
}
function followStats(list) {
  return Object.fromEntries(Object.keys(HORIZONS).map((h) => {
    const ys = list.filter((e) => e.y[h] !== null && e.y[h] !== 0);
    const k = ys.filter((e) => e.y[h] === e.dir).length;
    return [h, { n: ys.length, follow_rate: ys.length ? r3(k / ys.length) : null, z: r3(z(k, ys.length)) }];
  }));
}
const KINDS = ["after_sweep_reversal", "after_sweep_continuation", "no_sweep"];
const sweepMss = Object.fromEntries(KINDS.map((k) => {
  const l = events.filter((e) => e.kind === k);
  return [k, {
    events: l.length, all: followStats(l), train: followStats(l.filter((e) => e.train)), test: followStats(l.filter((e) => !e.train)),
    swing_tier: followStats(l.filter((e) => e.tier === "swing")), internal_tier: followStats(l.filter((e) => e.tier === "internal")),
    per_mode: Object.fromEntries(modes.map((m) => [m, followStats(l.filter((e) => e.mode === m))]))
  }];
}));

// ---------------------------------------------------------------- the SMC_CONFIRM_MODE on window (labelled comparison)
// The owner had SMC_CONFIRM_MODE on from 2026-12-02 20:18Z to 2026-12-03 03:49Z (now record). The same per-chart and
// arm measures inside that window, against the rest of test: context only (a few dozen decisions), not a fit.
const SMC_ON = [Date.parse("2026-12-02T20:18:00Z"), Date.parse("2026-12-03T03:49:00Z")];
const inWin = (d) => d.close_ms >= SMC_ON[0] && d.close_ms <= SMC_ON[1];
const winList = usable.filter(inWin), restTest = test.filter((d) => !inWin(d));
const armIn = (list, w) => pairedTally(pairsOf(scored(list, w), scored(list, 0), list));
const smcConfirmWindow = {
  from: new Date(SMC_ON[0]).toISOString(), to: new Date(SMC_ON[1]).toISOString(), decisions: winList.length,
  per_chart: Object.fromEntries(TF.map((tf) => [tf, { window: chartStats(winList, tf, caps[tf]), rest_of_test: chartStats(restTest, tf, caps[tf]) }])),
  arm_best_train: { w: best.w, window: armIn(winList, best.w), rest_of_test: armIn(restTest, best.w) },
  sweep_mss_in_window: Object.fromEntries(KINDS.map((k) => [k, followStats(events.filter((e) => e.kind === k && e.close_ms >= SMC_ON[0] && e.close_ms <= SMC_ON[1]))]))
};

const result = {
  study: STUDY_ID, data_sha256: dataHash, script_sha256: scriptHash,
  data: { decisions: decisions.length, usable: usable.length, train: train.length, test: test.length, first: new Date(usable[0].close_ms).toISOString(), split_at: new Date(test[0].close_ms).toISOString(), last: new Date(usable.at(-1).close_ms).toISOString(), modes: Object.fromEntries(modes.map((m) => [m, usable.filter((d) => d.mode === m).length])), bars: Object.fromEntries(TF.map((tf) => [tf, charts[tf].length])) },
  freshness_caps_bars: caps, per_chart: perChart, per_chart_test_ci: chartCI,
  tf_weights: tfWeights, tier_weight: { ...TIER }, tf_fit: { train: { ...fit.f, a: r3(fit.f.a), brier: r3(fit.f.brier), log_loss: r3(fit.f.log_loss), base_brier: r3(fit.f.base_brier), base_log_loss: r3(fit.f.base_log_loss) }, test: { ...tfFitTest, a: r3(tfFitTest.a), brier: r3(tfFitTest.brier), log_loss: r3(tfFitTest.log_loss), base_brier: r3(tfFitTest.base_brier), base_log_loss: r3(tfFitTest.base_log_loss) } },
  arms: arms.map((a) => ({ w: a.w, changed_train: a.changed_train, changed_test: a.changed_test, train: a.train, p_holm: a.p_holm, test: a.test, test_accuracy_diff_ci95: armCI[a.w], passes: a.passes })),
  control: { train: pairedTally([...ctrlTrain.values()].map((s) => [s, s])).accuracy, test: pairedTally([...ctrlTest.values()].map((s) => [s, s])).accuracy },
  fitted_weight: fitted ? fitted.w : 0, best_train_arm: best.w,
  verdict: fitted ? "adds_value" : "adds_nothing_significant",
  own_outcome: { train: alignedOutcome(train), test: alignedOutcome(test) },
  plan_r: { test_live: planRs(test, "live"), test_all: planRs(test, null), train_all: planRs(train, null) },
  per_mode: perMode,
  counterfactual_test: { fitted: counterfactual(fitted ? fitted.w : 0), best_train_arm: counterfactual(best.w) },
  sweep_then_mss: sweepMss,
  smc_confirm_on_window: smcConfirmWindow,
  refit_trigger: "re-run when at least 200 non-scalp (intraday, swing, range) decisions are scorable, or 60 more trading days have passed"
};
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/mss-study.json`, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify({ verdict: result.verdict, fitted_weight: result.fitted_weight, tf_weights: tfWeights, caps, data: result.data }, null, 1));
