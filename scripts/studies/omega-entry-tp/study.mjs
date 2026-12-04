// OMEGA-ENTRY-TP study (PLAN-ENTRY-TP.md sha256 b54ae4dd…). Read-only, price-free output.
// Usage: node study.mjs <dir with PLAN-ENTRY-TP.md and data/> <repo or worktree with src/quant-cost-model.mjs>
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const [DIR, MAIN] = process.argv.slice(2);
const { applyExecutionCosts, DEFAULT_REALISTIC_COST_MODEL } = await import(`${MAIN}/src/quant-cost-model.mjs`);
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const CUT = 1796274000000, M = 60_000, HORIZON = 480 * M;
const raw1 = JSON.parse(readFileSync(`${DIR}/data/bars1m.json`, "utf8"));
if (raw1.some((b) => b.minute_ms >= CUT)) throw new Error("held-out bar present");
const b1 = raw1.map((b) => ({ t: b.minute_ms, ct: b.minute_ms + M, o: b.o, h: b.h, l: b.l, c: b.c }));
const trades = JSON.parse(readFileSync(`${DIR}/data/trades.json`, "utf8"));
const decisions = JSON.parse(readFileSync(`${DIR}/data/decisions.json`, "utf8")).map((d) => ({ ...d, ms: Date.parse(d.bar_close) }));
const byKey = new Map(decisions.map((d, i) => [d.decision_key, i]));
function agg(src, ms) { const out = []; let cur = null, n = 0;
  for (const b of src) { const k = Math.floor(b.t / ms) * ms;
    if (!cur || cur.t !== k) { if (cur && n === ms / M) out.push(cur); cur = { t: k, ct: k + ms, o: b.o, h: b.h, l: b.l, c: b.c }; n = 1; }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; n++; } }
  if (cur && n === ms / M) out.push(cur); return out; }
const B15 = agg(b1, 15 * M), B60 = agg(b1, 60 * M);
const lastIdx = (arr, ms) => { let lo = 0, hi = arr.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].ct <= ms) { a = m; lo = m + 1; } else hi = m - 1; } return a; };
const first1 = (ms) => { let lo = 0, hi = b1.length - 1, a = b1.length; while (lo <= hi) { const m = (lo + hi) >> 1; if (b1[m].t >= ms) { a = m; hi = m - 1; } else lo = m + 1; } return a; };
const cost = (dir, entry, exit, stop, openMs, closeMs) => applyExecutionCosts({ side: dir > 0 ? "BUY" : "SELL", entry, exit, stop, open_ms: openMs, close_ms: closeMs, lots: 0.01 }, DEFAULT_REALISTIC_COST_MODEL).net_r;
// replay: entry at fill minute; fill bar may hit SL only; first touch wins; same bar SL+TP = SL; MTM at horizon
function replay(e, stop, tp) {
  const end = e.fill + HORIZON; let i0 = first1(e.fill);
  for (let i = i0; i < b1.length && b1[i].t < end; i++) { const b = b1[i];
    if (e.dir > 0 ? b.l <= stop : b.h >= stop) return { hit: 0, sl: 1, exit: stop, ms: b.ct };
    if (i > i0 && tp != null && (e.dir > 0 ? b.h >= tp : b.l <= tp)) return { hit: 1, sl: 0, exit: tp, ms: b.ct }; }
  const j = first1(end) - 1; return { hit: 0, sl: 0, exit: b1[j].c, ms: b1[j].ct };
}
const excluded = {}; const ex = (w) => (excluded[w] = (excluded[w] || 0) + 1);
const S = [];
for (const t of trades) {
  const e = { id: t.id, mode: t.trading_mode ?? "unknown", exitReason: t.omega_exit, rOmega: t.r_omega, dir: t.side === "BUY" ? 1 : -1, entry: t.entry, stop: t.stop, tp1: t.tp1, tp2: t.tp2,
    fill: Date.parse(t.omega_filled_at), closeMs: Date.parse(t.omega_closed_at), key: t.candle_key, tpMoves: t.tp_moves, slMoves: t.sl_moves };
  e.risk = Math.abs(e.entry - e.stop);
  e.tp1R = e.tp1 != null && e.risk > 0 ? Math.abs(e.tp1 - e.entry) / e.risk : null; e.tp2R = e.tp2 != null && e.risk > 0 ? Math.abs(e.tp2 - e.entry) / e.risk : null;
  e.all = true; S.push(e);
  if (!(e.risk > 0) || !(e.dir * (e.entry - e.stop) > 0)) { e.why = "bad risk"; ex("stop not behind entry"); continue; }
  if (e.fill < b1[0].t) { e.why = "before 1m"; ex("filled before 1m coverage (11-17T23:04Z)"); continue; }
  if (e.fill + HORIZON > CUT || e.closeMs > CUT) { e.why = "held-out"; ex("replay window or close at/after the held-out cutoff"); continue; }
  e.scored = true;
  // actual net R
  e.actual = r_omegaNet(e);
  // Q1
  const d = byKey.get(e.key); const dec = d != null ? decisions[d] : null; e.atr = dec?.atr_h1 ?? null;
  const i15 = lastIdx(B15, e.fill), i60 = lastIdx(B60, e.fill);
  const mv = (arr, i, n) => (i >= n - 1 ? e.dir * (arr[i].c - arr[i - n + 1].o) : null);
  const m15 = mv(B15, i15, 4), h1 = mv(B60, i60, 4);
  let sw = null; if (i15 >= 15) { const w = B15.slice(i15 - 15, i15 + 1); const ext = e.dir > 0 ? Math.min(...w.map((b) => b.l)) : Math.max(...w.map((b) => b.h)); sw = e.dir * (e.entry - ext); }
  const inR = (x) => (x == null ? null : x / e.risk), inA = (x) => (x == null || !(e.atr > 0) ? null : x / e.atr);
  e.q1 = { m15R: inR(m15), h1R: inR(h1), swR: inR(sw), m15A: inA(m15), h1A: inA(h1), swA: inA(sw), ttd: null };
  if (d != null) { const side = e.dir > 0 ? "long_ok" : "short_ok"; const ok = (x) => x === 1 || x === true;
    if (ok(dec[side])) { let j = d; while (j - 1 >= 0 && ok(decisions[j - 1][side]) && decisions[j].ms - decisions[j - 1].ms === 15 * M) j--; e.q1.ttd = (dec.ms - decisions[j].ms) / M; }
    else e.q1.ttdNote = "decision not allowed"; } else e.q1.ttdNote = "no decision";
  // Q2 / Q3 arms
  const tpAt = (x) => e.entry + e.dir * x * e.risk, ahead = (p) => p != null && e.dir * (p - e.entry) > 0;
  e.arms = {};
  const run = (name, stop, tp, risk) => { if (tp != null && !ahead(tp)) return; const x = replay(e, stop, tp); // net R from the cost model, R in units of |entry - stop| (= risk for the SL variant)
    const net = cost(e.dir, e.entry, x.exit, stop, e.fill, x.ms); e.arms[name] = { hit: x.hit, sl: x.sl, r: net, ms: x.ms }; };
  for (const x of [0.5, 0.75, 1, 1.5, 2]) run(`TP ${x}R`, e.stop, tpAt(x), e.risk);
  run("plan TP1", e.stop, ahead(e.tp1) ? e.tp1 : null, e.risk); if (!ahead(e.tp1)) delete e.arms["plan TP1"];
  if (ahead(e.tp2)) run("plan TP2", e.stop, e.tp2, e.risk);
  for (const k of [1.25, 1.5]) { const st = e.entry - e.dir * k * e.risk;
    if (ahead(e.tp1)) run(`SL x${k} TP1`, st, e.tp1, k * e.risk);
    run(`SL x${k} TP 1R(orig)`, st, tpAt(1), k * e.risk); }
  // Q4: +0.3R before SL, for actual stops and for plan-TP1 counterfactual SL hits
  { let fav = false, hitSL = false; const end = e.fill + HORIZON; for (let i = first1(e.fill); i < b1.length && b1[i].t < end; i++) { const b = b1[i];
      if (e.dir > 0 ? b.l <= e.stop : b.h >= e.stop) { hitSL = true; break; } if (e.dir > 0 ? b.h >= tpAt(0.3) : b.l <= tpAt(0.3)) { fav = true; break; } }
    e.q4 = { favFirst: fav, slFirst: hitSL }; }
}
function r_omegaNet(e) { const exit = e.entry + e.dir * e.rOmega * e.risk; const net = cost(e.dir, e.entry, exit, e.stop, e.fill, e.closeMs); return net; }
const SC = S.filter((e) => e.scored);
// ---- statistics
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = rng(20261204), mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null), day = (ms) => new Date(ms).toISOString().slice(0, 10);
const qtl = (a, f) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(f * (s.length - 1))]; };
function boot(rows, stat) { const days = [...new Set(rows.map((r) => day(r.fill)))], by = Object.fromEntries(days.map((d) => [d, rows.filter((r) => day(r.fill) === d)]));
  const v = []; for (let i = 0; i < 2000; i++) { const pick = []; for (let k = 0; k < days.length; k++) pick.push(...by[days[Math.floor(R() * days.length)]]); const s = stat(pick); if (s != null) v.push(s); }
  v.sort((a, b) => a - b); if (!v.length) return { ci: null, p: null };
  const le = v.filter((x) => x <= 0).length / v.length, ge = v.filter((x) => x >= 0).length / v.length;
  return { ci: [v[Math.floor(0.025 * v.length)], v[Math.min(v.length - 1, Math.floor(0.975 * v.length))]], p: Math.max(1 / 2000, Math.min(1, 2 * Math.min(le, ge))) }; }
const cutT = qtl(SC.map((e) => e.fill), 0.7);
const half = (rows, test) => rows.filter((e) => (test ? e.fill > cutT : e.fill <= cutT));
function holm(fam, mins) { const idx = fam.map((c, i) => [c.test.p ?? 1, i]).sort((a, b) => a[0] - b[0]); let run = 0;
  idx.forEach(([p, i], r) => { run = Math.max(run, Math.min(1, (fam.length - r) * p)); fam[i].holm = run; });
  for (const c of fam) { const n = Math.min(...mins(c)); c.verdict = n < 30 ? "insufficient" : c.test.ci && (c.test.ci[0] > 0 || c.test.ci[1] < 0) && c.train.diff != null && Math.sign(c.train.diff) === Math.sign(c.test.diff) && c.holm < 0.05 ? "proven" : "not_proven"; } }
const isStop = (e) => e.exitReason === "stop", isWin = (e) => e.exitReason === "target" || e.exitReason === "trailed_target" || (e.exitReason === "sl_plus" && e.rOmega > 0);
// F1
const F1 = [];
for (const [m, v] of [["m15 move (R)", (e) => e.q1.m15R], ["h1 move (R)", (e) => e.q1.h1R], ["swing distance (R)", (e) => e.q1.swR], ["time-to-decision (min)", (e) => e.q1.ttd]]) {
  const one = (rs) => { rs = rs.filter((e) => v(e) != null && (isStop(e) || isWin(e))); const st = (xs) => { const a = xs.filter(isWin).map(v), b = xs.filter(isStop).map(v); return a.length && b.length ? mean(a) - mean(b) : null; };
    return { nWin: rs.filter(isWin).length, nStop: rs.filter(isStop).length, win: mean(rs.filter(isWin).map(v)), stop: mean(rs.filter(isStop).map(v)), diff: st(rs), ...boot(rs, st) }; };
  F1.push({ metric: `winners - stop: ${m}`, train: one(half(SC, false)), test: one(half(SC, true)) }); }
holm(F1, (c) => [c.test.nWin, c.test.nStop]);
const desc1 = Object.fromEntries([["m15A", "m15 move (ATR)"], ["h1A", "h1 move (ATR)"], ["swA", "swing distance (ATR)"], ["m15R", "m15 (R)"], ["h1R", "h1 (R)"], ["swR", "swing (R)"], ["ttd", "time-to-decision (min)"]].map(([k, name]) => [name, {
  stop: { n: SC.filter((e) => isStop(e) && e.q1[k] != null).length, mean: mean(SC.filter((e) => isStop(e) && e.q1[k] != null).map((e) => e.q1[k])), median: qtl(SC.filter((e) => isStop(e) && e.q1[k] != null).map((e) => e.q1[k]), 0.5) },
  winners: { n: SC.filter((e) => isWin(e) && e.q1[k] != null).length, mean: mean(SC.filter((e) => isWin(e) && e.q1[k] != null).map((e) => e.q1[k])), median: qtl(SC.filter((e) => isWin(e) && e.q1[k] != null).map((e) => e.q1[k]), 0.5) } }]));
const m15s = SC.filter((e) => e.q1.m15R != null).map((e) => e.q1.m15R), t1c = qtl(m15s, 1 / 3), t2c = qtl(m15s, 2 / 3);
const terc = Object.fromEntries([["low", (x) => x <= t1c], ["mid", (x) => x > t1c && x <= t2c], ["high", (x) => x > t2c]].map(([n, f]) => { const rs = SC.filter((e) => e.q1.m15R != null && f(e.q1.m15R)); return [n, { n: rs.length, stop_rate: mean(rs.map((e) => +isStop(e))), mean_actual_net_R: mean(rs.map((e) => e.actual)) }]; }));
// Q2/Q3
const ARMS = ["TP 0.5R", "TP 0.75R", "TP 1R", "TP 1.5R", "TP 2R", "plan TP1", "plan TP2", "SL x1.25 TP1", "SL x1.5 TP1"];
const F2 = ARMS.map((a) => { const one = (rs) => { rs = rs.filter((e) => e.arms[a]); const st = (xs) => (xs.length ? mean(xs.map((e) => e.arms[a].r - e.actual)) : null);
    return { n: rs.length, arm: mean(rs.map((e) => e.arms[a].r)), actual: mean(rs.map((e) => e.actual)), diff: st(rs), ...boot(rs, st) }; };
  return { arm: a, train: one(half(SC, false)), test: one(half(SC, true)) }; });
holm(F2, (c) => [c.test.n]);
const armTable = Object.fromEntries([...ARMS, "SL x1.25 TP 1R(orig)", "SL x1.5 TP 1R(orig)"].map((a) => { const rs = SC.filter((e) => e.arms[a]); const w = rs.filter((e) => e.arms[a].r > 0).map((e) => e.arms[a].r), l = rs.filter((e) => e.arms[a].r <= 0).map((e) => -e.arms[a].r);
  const x = /TP ([\d.]+)R$/.exec(a)?.[1];
  return [a, { n: rs.length, hit_rate: mean(rs.map((e) => e.arms[a].hit)), sl_rate: mean(rs.map((e) => e.arms[a].sl)), timeout_rate: mean(rs.map((e) => +(!e.arms[a].hit && !e.arms[a].sl))), mean_net_R: mean(rs.map((e) => e.arms[a].r)), total_net_R: rs.reduce((s, e) => s + e.arms[a].r, 0),
    win_rate: rs.length ? w.length / rs.length : null, breakeven_win_rate_realized: w.length && l.length ? mean(l) / (mean(w) + mean(l)) : null, breakeven_cost_free: x ? 1 / (1 + Number(x)) : null }]; }));
const actual = { n: SC.length, mean_net_R: mean(SC.map((e) => e.actual)), total_net_R: SC.reduce((s, e) => s + e.actual, 0), stop_rate: mean(SC.map((e) => +isStop(e))), mean_gross_r_omega: mean(SC.map((e) => e.rOmega)) };
const tpDist = Object.fromEntries([...new Set(S.map((e) => e.mode))].map((m) => { const a = S.filter((e) => e.mode === m && e.tp1R != null).map((e) => e.tp1R), b = S.filter((e) => e.mode === m && e.tp2R != null).map((e) => e.tp2R);
  return [m, { n: a.length, tp1R: { q25: qtl(a, 0.25), median: qtl(a, 0.5), q75: qtl(a, 0.75) }, tp2R: { q25: qtl(b, 0.25), median: qtl(b, 0.5), q75: qtl(b, 0.75) }, tp_moved: S.filter((e) => e.mode === m && e.tpMoves > 0).length }]; }));
const st = SC.filter(isStop), cfs = SC.filter((e) => e.arms["plan TP1"]?.sl);
const q4 = { actual_stops: { n: st.length, reached_plus_0_3R_first: mean(st.map((e) => +e.q4.favFirst)) }, plan_tp1_counterfactual_sl_hits: { n: cfs.length, reached_plus_0_3R_first: mean(cfs.map((e) => +e.q4.favFirst)) } };
const fmt = (x) => (typeof x === "number" ? Math.round(x * 1000) / 1000 : x);
const out = { study: "OMEGA-ENTRY-TP", plan_sha256: sha(`${DIR}/PLAN-ENTRY-TP.md`), script_sha256: sha(new URL(import.meta.url).pathname),
  data_sha256: { trades: sha(`${DIR}/data/trades.json`), decisions: sha(`${DIR}/data/decisions.json`), bars1m: sha(`${DIR}/data/bars1m.json`) }, cost_model: sha(`${MAIN}/src/quant-cost-model.mjs`),
  coverage: { closed_trades: S.length, scored: SC.length, excluded, split_at: new Date(cutT).toISOString().slice(0, 16), train: half(SC, false).length, test: half(SC, true).length,
    by_exit: SC.reduce((m, e) => { m[e.exitReason] = (m[e.exitReason] || 0) + 1; return m; }, {}), by_mode: SC.reduce((m, e) => { m[e.mode] = (m[e.mode] || 0) + 1; return m; }, {}),
    ttd_notes: SC.reduce((m, e) => { if (e.q1.ttdNote) m[e.q1.ttdNote] = (m[e.q1.ttdNote] || 0) + 1; return m; }, {}) },
  q1: { family: F1, descriptive: desc1, m15_tercile_cuts_R: [t1c, t2c], stop_rate_by_m15_tercile: terc },
  q2: { tp_plan_distance_by_mode: tpDist, actual, arms: armTable, family: F2 }, q4 };
writeFileSync(`${DIR}/result.json`, JSON.stringify(out, (k, v) => fmt(v), 2));
console.log("done", out.script_sha256.slice(0, 12), "scored", SC.length);
