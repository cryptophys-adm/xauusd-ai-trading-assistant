// HMTF-RETEST study script (PLAN-RETEST.md sha256 2b5814a6…). Read-only, price-free output (counts, rates, R).
// Usage: node retest.mjs <dir holding PLAN-RETEST.md and data/> <main worktree (b9178b5)>
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const [DIR, MAIN] = process.argv.slice(2);
const { detectHarmonicPatterns, HARMONIC_PROFILES } = await import(`${MAIN}/src/harmonic-patterns.mjs`);
const { HARMONIC_TARGET_RATIOS } = await import(`${MAIN}/src/harmonic-targets.mjs`);
const { applyExecutionCosts, DEFAULT_REALISTIC_COST_MODEL } = await import(`${MAIN}/src/quant-cost-model.mjs`);
const { SMC_V1, smcBars, analyzeBars } = await import(`${MAIN}/src/smc-structure.mjs`);
const { htfBiasOf } = await import(`${MAIN}/src/ict-setup.mjs`);
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const CUT = 1796274000000, M = 60_000, SPLIT = Date.parse("2026-11-27T18:00:00Z");

// ---- data (as HMTF)
const raw1 = JSON.parse(readFileSync(`${DIR}/data/bars1m.json`, "utf8"));
if (raw1.some((b) => b.minute_ms >= CUT)) throw new Error("held-out bar present");
const b1 = raw1.map((b) => ({ t: b.minute_ms, ct: b.minute_ms + M, o: b.o, h: b.h, l: b.l, c: b.c }));
const series = JSON.parse(readFileSync(`${DIR}/data/series.json`, "utf8"));
function agg(src, ms) { const out = []; let cur = null, n = 0;
  for (const b of src) { const k = Math.floor(b.t / ms) * ms;
    if (!cur || cur.t !== k) { if (cur && n === ms / M) out.push(cur); cur = { t: k, ct: k + ms, o: b.o, h: b.h, l: b.l, c: b.c }; n = 1; }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; n++; } }
  if (cur && n === ms / M) out.push(cur); return out; }
const feed = (a) => a.map((b) => ({ t: Date.parse(b.open_time), ct: Date.parse(b.close_time), o: b.open, h: b.high, l: b.low, c: b.close })).filter((b) => b.ct <= CUT);
const CH = [
  { tf: "5m", min: 5, bars: agg(b1, 5 * M) }, { tf: "15m", min: 15, bars: feed(series.m15Bars) },
  { tf: "1H", min: 60, bars: feed(series.h1Bars) }, { tf: "4H", min: 240, bars: feed(series.h4Bars) },
  { tf: "1D", min: 1440, bars: feed(series.d1Bars) }];
const byTf = Object.fromEntries(CH.map((C) => [C.tf, C]));

// ---- reversals (first REVERSAL_CONFIRMED sighting per identity)
const revs = [];
for (const C of CH) {
  const { bars } = C; const seen = new Set();
  for (let t = 39; t < bars.length; t++) {
    const s = Math.max(0, t - 159);
    const det = detectHarmonicPatterns(bars.slice(s, t + 1).map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c })));
    if (det.status !== "ok") continue;
    for (const p of det.patterns) {
      if (p.state !== "REVERSAL_CONFIRMED" || !p.direction || !Number.isInteger(p.confirmation_index) || p.prz?.prz_low == null || p.prz?.prz_high == null || p.invalidation?.level == null) continue;
      const g = (i) => bars[s + i].t;
      const id = `${p.pattern}:${p.direction}:${g(p.points.x_idx)}:${g(p.points.a_idx)}:${g(p.points.b_idx)}:${g(p.points.c_idx)}`;
      if (seen.has(id)) continue; seen.add(id);
      revs.push({ tf: C.tf, min: C.min, id, t, r: s + p.confirmation_index, dir: p.direction, pattern: p.pattern, lo: p.prz.prz_low, hi: p.prz.prz_high,
        inv: p.invalidation.level, k: p.scale_k, A: p.points.A, Cp: p.points.C, D: p.points.D });
    }
  }
}

// ---- retest walk on the pattern chart
for (const e of revs) {
  const bars = byTf[e.tf].bars, last = e.r + e.k * 20; e.endMs = bars[e.r].ct + e.k * 20 * e.min * M;
  let left = false; e.status = null;
  for (let i = e.r + 1; i <= last; i++) {
    if (i >= bars.length) { e.status = "censored"; break; }
    const b = bars[i];
    if (e.dir > 0 ? b.c < e.inv : b.c > e.inv) { e.status = "invalidated"; e.at = i; break; }
    if (!left) { if (e.dir > 0 ? b.l > e.hi : b.h < e.lo) left = true; continue; }
    if (e.dir > 0 ? b.l <= e.hi : b.h >= e.lo) { e.status = "retested"; e.j = i; break; }
  }
  if (!e.status) e.status = "expired";
  e.retested = e.status === "retested"; e.never = e.status === "invalidated" || e.status === "expired";
  if (e.retested && e.j <= e.t) e.beforeSighting = true;
}

// ---- trend class (HMTF-TREND)
function trendOf(candles, now) {
  try { const bars = smcBars(candles, { now, maxBars: 160 }); return analyzeBars(bars, { opts: SMC_V1 }).trend.swing ?? null; } catch { return null; }
}
const candlesAt = (tf, now) => byTf[tf].bars.filter((b) => b.ct <= now).map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c, close_time: new Date(b.ct).toISOString() }));
const PAIRS = { "5m": ["15m", "1H"], "15m": ["1H", "4H"], "1H": ["4H", "1D"], "4H": ["1D", null], "1D": ["1D", null] };
const classAt = (e, now) => { const [x, y] = PAIRS[e.tf]; const bias = htfBiasOf(trendOf(candlesAt(x, now), now), y ? trendOf(candlesAt(y, now), now) : null);
  return bias == null ? "unknown" : bias === "mixed" ? "against" : (bias === "up" ? 1 : -1) === e.dir ? "with" : "against"; };

// ---- 1m outcomes
const first1 = (ms) => { let lo = 0, hi = b1.length - 1, a = b1.length; while (lo <= hi) { const m = (lo + hi) >> 1; if (b1[m].t >= ms) { a = m; hi = m - 1; } else lo = m + 1; } return a; };
function sim(e, entry, i0, end, target, entryBarCanHitTarget) {
  for (let i = i0; i < b1.length && b1[i].t < end; i++) {
    const b = b1[i], stopped = e.dir > 0 ? b.l <= e.inv : b.h >= e.inv, hit = (entryBarCanHitTarget || i > i0) && (e.dir > 0 ? b.h >= target : b.l <= target);
    if (stopped) return { first: "stop", exit: e.inv, ms: b.ct };
    if (hit) return { first: "target", exit: target, ms: b.ct };
  }
  const j = first1(end) - 1; return { first: "neither", exit: b1[j].c, ms: b1[j].ct };
}
const netR = (e, entry, openMs, x) => applyExecutionCosts({ side: e.dir > 0 ? "BUY" : "SELL", entry, exit: x.exit, stop: e.inv, open_ms: openMs, close_ms: x.ms, lots: 0.01 }, DEFAULT_REALISTIC_COST_MODEL).net_r;
const unscored = {}; const miss = (k, tf) => { (unscored[k] ??= {}); unscored[k][tf] = (unscored[k][tf] || 0) + 1; };
for (const e of revs) {
  const bars = byTf[e.tf].bars;
  const anchor = HARMONIC_PROFILES[e.pattern]?.c_beyond_a ? e.Cp : e.A; const at = (x) => e.D + x * (anchor - e.D);
  e.T1 = at(HARMONIC_TARGET_RATIOS.t1); e.T2 = at(HARMONIC_TARGET_RATIOS.t2);
  const covered = bars[e.r].ct >= b1[0].t && e.endMs <= b1.at(-1).ct;
  const score = (entry, openMs, i0, canHit) => { if (!(e.dir * (entry - e.inv) > 0)) return null; const o = {};
    for (const [k, T] of [["t1", e.T1], ["t2", e.T2]]) { if (!(e.dir * (T - entry) > 0)) { o[k] = null; continue; } const x = sim(e, entry, i0, e.endMs, T, canHit); o[k] = { first: x.first, r: netR(e, entry, openMs, x) }; }
    return o; };
  // reversal entry (all scorable reversals; used for never-retested and the paired figures)
  if (covered) { const rc = bars[e.r].ct, entry = bars[e.r].c; e.revEntry = score(entry, rc, first1(rc), true); e.revTime = rc; if (!e.revEntry) miss("reversal entry: stop not behind entry", e.tf); }
  else miss("window not covered by 1m", e.tf);
  if (e.retested && !e.beforeSighting && covered) {
    const jb = bars[e.j], edge = e.dir > 0 ? e.hi : e.lo; let i0 = -1;
    for (let i = first1(jb.t); i < b1.length && b1[i].t < jb.ct; i++) if (e.dir > 0 ? b1[i].l <= edge : b1[i].h >= edge) { i0 = i; break; }
    if (i0 < 0) miss("retest: no 1m touch", e.tf);
    else { e.retTime = jb.ct; e.retEntry = score(edge, b1[i0].t, i0, false); if (!e.retEntry) miss("retest entry: stop not behind entry", e.tf);
      // T1 touched between the reversal close and the retest touch?
      let pre = false; for (let i = first1(bars[e.r].ct); i < i0; i++) if (e.dir > 0 ? b1[i].h >= e.T1 : b1[i].l <= e.T1) { pre = true; break; } e.t1BeforeRetest = pre; }
  }
  e.cls = e.retested ? classAt(e, bars[e.j].ct) : classAt(e, bars[e.r].ct);
}

// ---- statistics
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = rng(20261206), mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null), day = (ms) => new Date(ms).toISOString().slice(0, 10);
function boot(rows, stat) { const days = [...new Set(rows.map((r) => day(r.time)))], by = Object.fromEntries(days.map((d) => [d, rows.filter((r) => day(r.time) === d)]));
  const v = []; for (let i = 0; i < 2000; i++) { const pick = []; for (let k = 0; k < days.length; k++) pick.push(...by[days[Math.floor(R() * days.length)]]); const s = stat(pick); if (s != null) v.push(s); }
  v.sort((a, b) => a - b); if (!v.length) return { ci: null, p: null };
  const le = v.filter((x) => x <= 0).length / v.length, ge = v.filter((x) => x >= 0).length / v.length;
  return { ci: [v[Math.floor(0.025 * v.length)], v[Math.min(v.length - 1, Math.floor(0.975 * v.length))]], p: Math.max(1 / 2000, Math.min(1, 2 * Math.min(le, ge))) }; }
const RET = revs.filter((e) => e.retEntry?.t1).map((e) => ({ e, time: e.retTime, t1: e.retEntry.t1, t2: e.retEntry.t2, rev: e.revEntry }));
const NEV = revs.filter((e) => e.never && e.revEntry?.t1).map((e) => ({ e, time: e.revTime, t1: e.revEntry.t1, t2: e.revEntry.t2 }));
const inScope = (s) => (x) => s === "overall" || x.e.tf === s;
const half = (rows, test) => rows.filter((x) => (test ? x.time > SPLIT : x.time <= SPLIT));
const fam = [];
for (const s of ["overall", "5m", "15m"]) {
  const ret = RET.filter(inScope(s)), nev = NEV.filter(inScope(s));
  const hold = (test) => { const a = half(ret, test), b = half(nev, test), rows = [...a.map((x) => ({ ...x, g: "ret" })), ...b.map((x) => ({ ...x, g: "nev" }))];
    const st = (xs) => { const p = xs.filter((x) => x.g === "ret"), q = xs.filter((x) => x.g === "nev"); return p.length && q.length ? mean(p.map((x) => +(x.t1.first === "target"))) - mean(q.map((x) => +(x.t1.first === "target"))) : null; };
    return { nA: a.length, nB: b.length, a: mean(a.map((x) => +(x.t1.first === "target"))), b: mean(b.map((x) => +(x.t1.first === "target"))), diff: st(rows), ...boot(rows, st) }; };
  fam.push({ scope: s, metric: "H: T1-first rate, retested - never retested", train: hold(false), test: hold(true), mins: (c) => [c.test.nA, c.test.nB] });
  for (const k of ["t1", "t2"]) { const one = (test) => { const rows = half(ret.filter((x) => x[k]), test); const st = (xs) => (xs.length ? mean(xs.map((x) => x[k].r)) : null); return { n: rows.length, diff: st(rows), hit: mean(rows.map((x) => +(x[k].first === "target"))), ...boot(rows, st) }; };
    fam.push({ scope: s, metric: `R${k === "t1" ? 1 : 2}: net R to ${k.toUpperCase()} at retest entry`, train: one(false), test: one(true), mins: (c) => [c.test.n] }); }
}
{ const idx = fam.map((c, i) => [c.test.p ?? 1, i]).sort((a, b) => a[0] - b[0]); let run = 0;
  idx.forEach(([p, i], r) => { run = Math.max(run, Math.min(1, (fam.length - r) * p)); fam[i].holm = run; });
  for (const c of fam) { const n = Math.min(...c.mins(c)); delete c.mins;
    c.verdict = n < 30 ? "insufficient" : c.test.ci && (c.test.ci[0] > 0 || c.test.ci[1] < 0) && c.train.diff != null && Math.sign(c.train.diff) === Math.sign(c.test.diff) && c.holm < 0.05 ? "proven" : "not_proven"; } }
const shares = (rows, k = "t1") => { const r = rows.filter((x) => x[k]); return { n: r.length, target_first: mean(r.map((x) => +(x[k].first === "target"))), stop_first: mean(r.map((x) => +(x[k].first === "stop"))), neither: mean(r.map((x) => +(x[k].first === "neither"))), meanR: mean(r.map((x) => x[k].r)) }; };
const scopes = ["overall", ...CH.map((C) => C.tf)];
const paired = Object.fromEntries(scopes.map((s) => [s, Object.fromEntries(["t1", "t2"].map((k) => { const rows = RET.filter(inScope(s)).filter((x) => x[k] && x.rev?.[k]).map((x) => ({ time: x.time, d: x[k].r - x.rev[k].r, a: x[k].r, b: x.rev[k].r }));
  return [k, { n: rows.length, retest_entry: mean(rows.map((x) => x.a)), reversal_entry: mean(rows.map((x) => x.b)), diff: mean(rows.map((x) => x.d)), ci: rows.length >= 2 ? boot(rows, (xs) => (xs.length ? mean(xs.map((x) => x.d)) : null)).ci : null }]; }))]));
const days = []; for (let d = Date.parse("2026-11-18"); d <= Date.parse("2026-12-02"); d += 86400000) if (b1.some((b) => b.t >= d && b.t < d + 86400000)) days.push(new Date(d).toISOString().slice(0, 10));
const vstat = (list) => { const m = {}; for (const ms of list) { const d = new Date(ms - 1).toISOString().slice(0, 10); m[d] = (m[d] || 0) + 1; } const v = days.map((d) => m[d] || 0); return { mean: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10, max: Math.max(...v), total: v.reduce((a, b) => a + b, 0) }; };
const freq = Object.fromEntries(scopes.map((s) => { const rv = revs.filter((e) => s === "overall" || e.tf === s), dec = rv.filter((e) => e.status !== "censored");
  const retT = (xs) => xs.filter((e) => e.retested).map((e) => byTf[e.tf].bars[e.j].ct);
  return [s, { reversals: rv.length, decided: dec.length, retested: rv.filter((e) => e.retested).length, share_retested: dec.length ? dec.filter((e) => e.retested).length / dec.length : null,
    status: rv.reduce((m, e) => { m[e.status] = (m[e.status] || 0) + 1; return m; }, {}), retest_before_sighting: rv.filter((e) => e.beforeSighting).length,
    per_day: { reversals: vstat(rv.map((e) => byTf[e.tf].bars[e.r].ct)), retests_all: vstat(retT(rv)), retests_with_trend: vstat(retT(rv.filter((e) => e.cls === "with"))) } }]; }));
const fmt = (x) => (typeof x === "number" ? Math.round(x * 1000) / 1000 : x);
const out = { study: "HMTF-RETEST", plan_sha256: sha(`${DIR}/PLAN-RETEST.md`), script_sha256: sha(new URL(import.meta.url).pathname),
  data_sha256: { bars1m: sha(`${DIR}/data/bars1m.json`), series: sha(`${DIR}/data/series.json`) },
  code: { harmonic_patterns: sha(`${MAIN}/src/harmonic-patterns.mjs`), quant_cost_model: sha(`${MAIN}/src/quant-cost-model.mjs`), ict_setup: sha(`${MAIN}/src/ict-setup.mjs`), smc_structure: sha(`${MAIN}/src/smc-structure.mjs`) },
  split: "2026-11-27T18:00Z", volume_days: days.length, unscored, q1_frequency: freq,
  q2_hold: Object.fromEntries(scopes.map((s) => [s, { retested_from_retest: shares(RET.filter(inScope(s))), never_from_reversal: shares(NEV.filter(inScope(s))),
    with_trend: { retested: shares(RET.filter(inScope(s)).filter((x) => x.e.cls === "with")), never: shares(NEV.filter(inScope(s)).filter((x) => x.e.cls === "with")) } }])),
  q3_retest_entry: Object.fromEntries(scopes.map((s) => [s, { t1: shares(RET.filter(inScope(s)), "t1"), t2: shares(RET.filter(inScope(s)), "t2"), with_trend_t1: shares(RET.filter(inScope(s)).filter((x) => x.e.cls === "with"), "t1"), with_trend_t2: shares(RET.filter(inScope(s)).filter((x) => x.e.cls === "with"), "t2") }])),
  q3_paired_vs_reversal_entry: paired, t1_touched_before_retest: RET.filter((x) => x.e.t1BeforeRetest).length, family: fam };
writeFileSync(`${DIR}/result-retest.json`, JSON.stringify(out, (k, v) => fmt(v), 2));
console.log("done", out.script_sha256.slice(0, 12), "reversals", revs.length, "retest entries", RET.length, "never", NEV.length);
