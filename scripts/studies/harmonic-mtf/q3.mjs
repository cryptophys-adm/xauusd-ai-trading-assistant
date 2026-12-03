// HMTF-20261203 study script (PLAN.md sha256 279f5e5f…). Read-only, price-free output (counts, rates, R).
// Usage: node study.mjs <hmtf dir> <main worktree dir>
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const [DIR, MAIN] = process.argv.slice(2);
const { detectHarmonicPatterns, HARMONIC_PROFILES } = await import(`${MAIN}/src/harmonic-patterns.mjs`);
const { HARMONIC_TARGET_RATIOS } = await import(`${MAIN}/src/harmonic-targets.mjs`);
const { applyExecutionCosts, DEFAULT_REALISTIC_COST_MODEL } = await import(`${MAIN}/src/quant-cost-model.mjs`);
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const CUT = 1796274000000, M = 60_000;

const raw1 = JSON.parse(readFileSync(`${DIR}/data/bars1m.json`, "utf8"));
if (raw1.some((b) => b.minute_ms >= CUT)) throw new Error("held-out bar present");
const b1 = raw1.map((b) => ({ t: b.minute_ms, ct: b.minute_ms + M, o: b.o, h: b.h, l: b.l, c: b.c }));
const series = JSON.parse(readFileSync(`${DIR}/data/series.json`, "utf8"));
const KL = JSON.parse(readFileSync(`${DIR}/data/keylevels.json`, "utf8")).map((r) => ({ ...r, ms: Date.parse(r.bar_close) }));
function agg(src, ms) { const out = []; let cur = null, n = 0;
  for (const b of src) { const k = Math.floor(b.t / ms) * ms;
    if (!cur || cur.t !== k) { if (cur && n === ms / M) out.push(cur); cur = { t: k, ct: k + ms, o: b.o, h: b.h, l: b.l, c: b.c }; n = 1; }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; n++; } }
  if (cur && n === ms / M) out.push(cur); return out; }
const feed = (a) => a.map((b) => ({ t: Date.parse(b.open_time), ct: Date.parse(b.close_time), o: b.open, h: b.high, l: b.low, c: b.close })).filter((b) => b.ct <= CUT);
const CH = [
  { tf: "5m", min: 5, bars: agg(b1, 5 * M), rank: 1 }, { tf: "15m", min: 15, bars: feed(series.m15Bars), rank: 2 },
  { tf: "1H", min: 60, bars: feed(series.h1Bars), rank: 3 }, { tf: "4H", min: 240, bars: feed(series.h4Bars), rank: 4 },
  { tf: "1D", min: 1440, bars: feed(series.d1Bars), rank: 5 }];
const H1 = CH[2].bars;
const LIVE = new Set(["D_IN_PRZ", "REVERSAL_CONFIRMED"]);

// ---- detection walk
for (const C of CH) {
  const { bars } = C; C.live = new Array(bars.length).fill(null); C.events = []; const seen = new Set();
  for (let t = 39; t < bars.length; t++) {
    const s = Math.max(0, t - 159);
    const det = detectHarmonicPatterns(bars.slice(s, t + 1).map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c })));
    if (det.status !== "ok") continue;
    const list = [];
    for (const p of det.patterns) {
      if (!p.direction || p.prz?.prz_low == null || p.prz?.prz_high == null) continue;
      list.push({ dir: p.direction, state: p.state, lo: p.prz.prz_low, hi: p.prz.prz_high });
      if (!LIVE.has(p.state)) continue;
      const g = (i) => bars[s + i].t;
      const id = `${p.pattern}:${p.direction}:${g(p.points.x_idx)}:${g(p.points.a_idx)}:${g(p.points.b_idx)}:${g(p.points.c_idx)}`;
      if (seen.has(id)) continue; seen.add(id);
      C.events.push({ tf: C.tf, rank: C.rank, min: C.min, i: t, ct: bars[t].ct, entry: bars[t].c, dir: p.direction, state: p.state, pattern: p.pattern,
        lo: p.prz.prz_low, hi: p.prz.prz_high, stop: p.invalidation?.level, k: p.scale_k, A: p.points.A, Cp: p.points.C, D: p.points.D, geo: p.geometry_score });
    }
    C.live[t] = list;
  }
}
const lastIdx = (arr, ms) => { let lo = 0, hi = arr.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].ct <= ms) { a = m; lo = m + 1; } else hi = m - 1; } return a; };
const atrH1 = (ms) => { const i = lastIdx(H1, ms); if (i < 14) return null; let s = 0; for (let j = i - 13; j <= i; j++) s += Math.max(H1[j].h - H1[j].l, Math.abs(H1[j].h - H1[j - 1].c), Math.abs(H1[j].l - H1[j - 1].c)); return s / 14; };
const meet = (a, b, tol) => Math.max(a.lo, b.lo) - Math.min(a.hi, b.hi) <= tol;

// ---- events: confluence, outcomes
const events = CH.flatMap((C) => C.events).sort((a, b) => a.ct - b.ct || b.rank - a.rank);
const unscored = {};
const miss = (e, why) => { (unscored[why] ??= {}); unscored[why][e.tf] = (unscored[why][e.tf] || 0) + 1; e.why = why; };
const first1 = (ms) => { let lo = 0, hi = b1.length - 1, a = b1.length; while (lo <= hi) { const m = (lo + hi) >> 1; if (b1[m].t >= ms) { a = m; hi = m - 1; } else lo = m + 1; } return a; };
function trade(e, target, i0, end) {
  for (let i = i0; i < b1.length && b1[i].t < end; i++) {
    const b = b1[i], stopped = e.dir > 0 ? b.l <= e.stop : b.h >= e.stop, hit = target != null && (e.dir > 0 ? b.h >= target : b.l <= target);
    if (stopped) return { hit: 0, exit: e.stop, ms: b.ct };
    if (hit) return { hit: 1, exit: target, ms: b.ct };
  }
  const j = first1(end) - 1; return { hit: 0, exit: b1[j].c, ms: b1[j].ct };
}
const netR = (e, x) => applyExecutionCosts({ side: e.dir > 0 ? "BUY" : "SELL", entry: e.entry, exit: x.exit, stop: e.stop, open_ms: e.ct, close_ms: x.ms, lots: 0.01 }, DEFAULT_REALISTIC_COST_MODEL).net_r;
for (const e of events) {
  const tol = atrH1(e.ct); e.tol = tol;
  // confluence (other charts' live sets at e.ct)
  let same = 0, sameP = 0, conflict = false;
  for (const C of CH) { if (C.tf === e.tf) continue; const i = lastIdx(C.bars, e.ct); const L = i >= 0 ? C.live[i] : null; if (!L || tol == null) continue;
    if (L.some((p) => p.dir === e.dir && LIVE.has(p.state) && meet(p, e, tol))) same++;
    if (L.some((p) => p.dir === e.dir && (LIVE.has(p.state) || p.state === "PRZ_PROJECTED") && meet(p, e, tol))) sameP++;
    if (L.some((p) => p.dir === -e.dir && LIVE.has(p.state) && meet(p, e, tol))) conflict = true; }
  const grp = (n) => (n === 0 ? "single" : n === 1 ? "2 charts" : "3+ charts");
  e.group = grp(same); e.groupP = grp(sameP); e.conflict = conflict;
  // scoring
  if (tol == null) { miss(e, "no 1H ATR"); continue; }
  if (!(e.stop != null && e.dir * (e.entry - e.stop) > 0)) { miss(e, "stop not behind entry"); continue; }
  if (e.ct < b1[0].t) { miss(e, "before 1m coverage"); continue; }
  const end = e.ct + e.k * 20 * e.min * M;
  if (end > b1.at(-1).ct) { miss(e, "window past export end"); continue; }
  const i0 = first1(e.ct); e.risk = Math.abs(e.entry - e.stop); e.scored = true;
  // MFE / MAE until stop or window end
  let mfe = 0, mae = 0;
  for (let i = i0; i < b1.length && b1[i].t < end; i++) { const b = b1[i];
    mfe = Math.max(mfe, e.dir > 0 ? b.h - e.entry : e.entry - b.l); mae = Math.max(mae, e.dir > 0 ? e.entry - b.l : b.h - e.entry);
    if (e.dir > 0 ? b.l <= e.stop : b.h >= e.stop) break; }
  e.mfe = mfe / e.risk; e.mae = Math.min(1, mae / e.risk);
  const anchor = HARMONIC_PROFILES[e.pattern]?.c_beyond_a ? e.Cp : e.A;
  const at = (r) => e.D + r * (anchor - e.D), ahead = (x) => x != null && e.dir * (x - e.entry) > 0;
  const T1 = at(HARMONIC_TARGET_RATIOS.t1), T2 = at(HARMONIC_TARGET_RATIOS.t2);
  e.res = {}; e.why2 = {};
  const score = (key, tgt) => { const x = trade(e, tgt, i0, end); e.res[key] = { hit: x.hit, r: netR(e, x) }; };
  if (ahead(T1)) score("a", T1); else e.why2.a = "already beyond entry";
  if (ahead(T2)) score("b", T2); else e.why2.b = "already beyond entry";
  // (c) key zone from the decision at or just before the event
  let c = null; { let j = -1; for (let q = 0; q < KL.length && KL[q].ms <= e.ct; q++) j = q; const d = j >= 0 ? KL[j] : null;
    if (!d || e.ct - d.ms > 30 * M) e.why2.c = "no decision within 30 min";
    else if (!d.kl) e.why2.c = "key_levels null";
    else if (!d.kl.some((z) => z.zone_rank)) e.why2.c = "no zone rank recorded";
    else { const edge = (z) => (e.dir > 0 ? z.low : z.high), gap = 0.5 * d.atr_h1;
      const ok = (z) => e.dir * (edge(z) - e.entry) >= gap, by = (a, b) => e.dir * (edge(a) - edge(b));
      const key = d.kl.filter((z) => z.zone_rank === "candidate" && ok(z)).sort(by)[0];
      const maj = d.kl.filter((z) => (z.zone_rank === "candidate" || z.zone_rank === "qualified") && ok(z)).sort(by)[0];
      const z = key ?? maj; if (!z) e.why2.c = "no zone ahead"; else c = edge(z); } }
  if (c != null) { score("c", c);
    if (ahead(T1) && ahead(T2)) e.cpos = e.dir * (c - T1) < 0 ? "before T1" : e.dir * (c - T2) <= 0 ? "between T1 and T2" : "beyond T2"; }
  if (ahead(T1)) { const useC = c != null && Math.abs(c - e.entry) / e.risk >= 0.5 && e.dir * (c - T1) < 0; score("d", useC ? c : T1); e.dUsedC = useC; }
}
const scored = events.filter((e) => e.scored);
// clusters (independence)
{ const par = scored.map((_, i) => i); const f = (i) => (par[i] === i ? i : (par[i] = f(par[i])));
  for (let i = 0; i < scored.length; i++) for (let j = i + 1; j < scored.length && scored[j].ct - scored[i].ct <= 4 * 3600_000; j++) {
    const a = scored[i], b = scored[j]; if (a.dir === b.dir && meet(a, b, a.tol)) par[f(j)] = f(i); }
  const comp = {}; scored.forEach((e, i) => (comp[f(i)] ??= []).push(e));
  var clusters = Object.values(comp).map((m) => { const rep = m[0]; const order = ["single", "2 charts", "3+ charts"];
    return { ...rep, group: order[Math.max(...m.map((x) => order.indexOf(x.group)))], conflict: m.some((x) => x.conflict), members: m.length }; }); }

// ---- statistics
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = rng(20261204), mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null), day = (ms) => new Date(ms).toISOString().slice(0, 10);
function boot(rows, stat) { // rows carry .ct; stat(rows) -> number|null
  const days = [...new Set(rows.map((r) => day(r.ct)))], by = Object.fromEntries(days.map((d) => [d, rows.filter((r) => day(r.ct) === d)]));
  const v = []; for (let i = 0; i < 2000; i++) { const pick = []; for (let k = 0; k < days.length; k++) pick.push(...by[days[Math.floor(R() * days.length)]]); const s = stat(pick); if (s != null) v.push(s); }
  v.sort((a, b) => a - b); if (!v.length) return { ci: null, p: null };
  const le = v.filter((x) => x <= 0).length / v.length, ge = v.filter((x) => x >= 0).length / v.length;
  return { ci: [v[Math.floor(0.025 * v.length)], v[Math.min(v.length - 1, Math.floor(0.975 * v.length))]], p: Math.max(1 / 2000, Math.min(1, 2 * Math.min(le, ge))) };
}
const cutOf = (rows) => { const ts = rows.map((r) => r.ct).sort((a, b) => a - b); return ts[Math.floor(0.7 * (ts.length - 1))]; };
function cmpGroups(rows, inA, inB, val) { // difference in means A - B
  const cut = cutOf(rows), part = (p) => rows.filter((r) => (p ? r.ct > cut : r.ct <= cut) && val(r) != null);
  const one = (rs) => { const A = rs.filter(inA), B = rs.filter(inB); const st = (x) => { const a = x.filter(inA).map(val), b = x.filter(inB).map(val); return a.length && b.length ? mean(a) - mean(b) : null; };
    return { nA: A.length, nB: B.length, a: mean(A.map(val)), b: mean(B.map(val)), diff: st(rs), ...boot(rs, st) }; };
  return { train: one(part(false)), test: one(part(true)) };
}
function oneSample(rows, val) { const cut = cutOf(rows); const one = (rs) => ({ n: rs.length, mean: mean(rs.map(val)), total: rs.reduce((s, r) => s + val(r), 0), ...boot(rs, (x) => (x.length ? mean(x.map(val)) : null)) });
  return { train: one(rows.filter((r) => r.ct <= cut)), test: one(rows.filter((r) => r.ct > cut)) }; }
function holmVerdict(fam, minN) {
  const idx = fam.map((c, i) => [c.test.p ?? 1, i]).sort((a, b) => a[0] - b[0]); let run = 0;
  idx.forEach(([p, i], r) => { run = Math.max(run, Math.min(1, (fam.length - r) * p)); fam[i].holm = run; });
  for (const c of fam) { const t = c.test, tr = c.train; const nmin = Math.min(...minN(c));
    c.verdict = nmin < 30 ? "insufficient" : t.ci && (t.ci[0] > 0 || t.ci[1] < 0) && tr.diff != null && Math.sign(tr.diff) === Math.sign(t.diff) && c.holm < 0.05 ? "proven" : "not_proven"; }
}
const rev = (r) => r.res?.a?.hit ?? null, rA = (r) => r.res?.a?.r ?? null;
function q1(rows) {
  const fam = [];
  for (const [name, A, B] of [["2 charts vs single", (r) => r.group === "2 charts", (r) => r.group === "single"], ["3+ charts vs single", (r) => r.group === "3+ charts", (r) => r.group === "single"], ["conflict vs no conflict", (r) => r.conflict, (r) => !r.conflict]])
    for (const [m, v] of [["reversal rate", rev], ["mean net R (a)", rA]]) { const c = cmpGroups(rows, A, B, v); fam.push({ comparison: name, metric: m, ...c, train: { ...c.train, diff: c.train.diff }, test: c.test }); }
  fam.forEach((c) => { c.train.diff = c.train.diff; });
  holmVerdict(fam, (c) => [c.test.nA, c.test.nB]); return fam;
}
// ---- Q3 (PLAN-Q3.md): geometry_score vs outcome
const fmt = (x) => (typeof x === "number" ? Math.round(x * 1000) / 1000 : x);
const base = scored.filter((e) => e.res.a && typeof e.geo === "number");
const cut = cutOf(base), train = base.filter((e) => e.ct <= cut), test = base.filter((e) => e.ct > cut);
const q = (a, f) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(f * (s.length - 1))]; };
const g1 = q(train.map((e) => e.geo), 1 / 3), g2 = q(train.map((e) => e.geo), 2 / 3);
const bin = (e) => (e.geo <= g1 ? "low" : e.geo <= g2 ? "mid" : "high");
const MET = { reversal: (e) => e.res.a?.hit ?? null, "net R to T1": (e) => e.res.a?.r ?? null, "net R to T2": (e) => e.res.b?.r ?? null };
const ranks = (v) => { const idx = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]); const r = new Array(v.length); for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1; i = j + 1; } return r; };
const spear = (rows, val) => { const rs = rows.filter((e) => val(e) != null); if (rs.length < 3) return null; const a = ranks(rs.map((e) => e.geo)), b = ranks(rs.map(val)); const ma = mean(a), mb = mean(b); let n = 0, da = 0, db = 0; for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return da && db ? n / Math.sqrt(da * db) : null; };
const fam = [];
for (const [m, v] of Object.entries(MET)) {
  const one = (rs) => { const H = rs.filter((e) => bin(e) === "high" && v(e) != null), L = rs.filter((e) => bin(e) === "low" && v(e) != null);
    const st = (x) => { const h = x.filter((e) => bin(e) === "high" && v(e) != null).map(v), l = x.filter((e) => bin(e) === "low" && v(e) != null).map(v); return h.length && l.length ? mean(h) - mean(l) : null; };
    return { nHigh: H.length, nLow: L.length, high: mean(H.map(v)), low: mean(L.map(v)), diff: st(rs), ...boot(rs, st) }; };
  fam.push({ test_name: `high - low tertile: ${m}`, kind: "tertile", train: one(train), test: one(test) });
  const sp = (rs) => ({ n: rs.filter((e) => v(e) != null).length, diff: spear(rs, v), ...boot(rs, (x) => spear(x, v)) });
  fam.push({ test_name: `Spearman: ${m}`, kind: "spearman", train: sp(train), test: sp(test) });
}
holmVerdict(fam, (c) => (c.kind === "tertile" ? [c.test.nHigh, c.test.nLow] : [c.test.n]));
const cell = (rs) => ({ n: rs.length, reversal: mean(rs.map(MET.reversal)), r_t1: mean(rs.map(MET["net R to T1"])), r_t2: mean(rs.filter((e) => e.res.b).map(MET["net R to T2"])), insufficient: rs.length < 30 });
const out = { study: "HMTF-20261203-Q3", plan_sha256: sha(`${DIR}/PLAN-Q3.md`), script_sha256: sha(new URL(import.meta.url).pathname),
  data_sha256: { bars1m: sha(`${DIR}/data/bars1m.json`), series: sha(`${DIR}/data/series.json`), keylevels: sha(`${DIR}/data/keylevels.json`) },
  split_cut: new Date(cut).toISOString().slice(0, 16), n: { all: base.length, train: train.length, test: test.length },
  tertile_cuts: { low_max: g1, mid_max: g2 }, geometry_range: [Math.min(...base.map((e) => e.geo)), Math.max(...base.map((e) => e.geo))],
  family: fam,
  by_tertile: Object.fromEntries(["low", "mid", "high"].map((b) => [b, { train: cell(train.filter((e) => bin(e) === b)), test: cell(test.filter((e) => bin(e) === b)), all: cell(base.filter((e) => bin(e) === b)) }])),
  by_chart: Object.fromEntries(CH.map((C) => [C.tf, Object.fromEntries(["low", "mid", "high"].map((b) => [b, cell(base.filter((e) => e.tf === C.tf && bin(e) === b))]))])),
  gate_070: { pass: cell(base.filter((e) => e.geo >= 0.7)), fail: cell(base.filter((e) => e.geo < 0.7)) } };
writeFileSync(`${DIR}/result-q3.json`, JSON.stringify(out, (k, v) => fmt(v), 2));
console.log("done", out.script_sha256.slice(0, 12), "n", base.length);
