// HMTF-CP-FWD forward test (PLAN-CP-FWD.md). Read-only, price-free output. Frozen 2026-12-03; runs on or after 2026-12-24T00:00Z.
// Usage: node cp-fwd.mjs <dir holding PLAN-CP-FWD.md> <bars1m export json: [{minute_ms,o,h,l,c}]> <repo dir>
//   CPFWD_SMOKE=1: smoke mode on the PRE-cutoff HMTF export (no held-out bar), writes result-cp-fwd-SMOKE.json only.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
const [DIR, DATA, REPO] = process.argv.slice(2);
const SMOKE = process.env.CPFWD_SMOKE === "1";
const shaB = (b) => createHash("sha256").update(b).digest("hex"), sha = (f) => shaB(readFileSync(f));
const M = 60_000, CUT = 1796274000000, END = 1798070400000, LO = 1795651200000;
if (!SMOKE && Date.now() < END) throw new Error("HMTF-CP-FWD runs only on or after 2026-12-24T00:00Z");
// ---- frozen code
const COMMIT = "b9178b52491fe1ac7bc27a7609980d55d9f1213e";
const SRC = { "harmonic-patterns.mjs": "dab5258bbd03cfbc1f4702da0e8cb1bd127a75acf7055e919e6f7064dbc9a599", "harmonic-targets.mjs": "9b6f6854db825013407e616ba5bb2974fc80e3b4ec5c37dc06866e211a544e42",
  "chart-patterns.mjs": "e2670d4287f2ff4484e8242999a514092dfad71c3b6ba9a5c6ba701cd97b3784", "quant-cost-model.mjs": "2b34f25354fbce8d283ef017c984901147849bce7aeebe250637733e0015543a",
  "ict-setup.mjs": "c3745b426a3b2763d6d85edda1d1b71489921902377bfec8ae7b5ebbeb49110b", "smc-structure.mjs": "45883daaa9fdcb57080c87711138ff1ffa65d8ee66b06dda0bcd099d32759b10" };
const FROZEN = `${DIR}/frozen-src-cpfwd`; mkdirSync(FROZEN, { recursive: true });
execSync(`git -C ${REPO} archive ${COMMIT} src | tar -x -C ${FROZEN}`);
for (const [f, h] of Object.entries(SRC)) if (sha(`${FROZEN}/src/${f}`) !== h) throw new Error(`frozen ${f} hash mismatch`);
const { detectHarmonicPatterns, HARMONIC_PROFILES } = await import(`${FROZEN}/src/harmonic-patterns.mjs`);
const { HARMONIC_TARGET_RATIOS } = await import(`${FROZEN}/src/harmonic-targets.mjs`);
const { detectPatterns } = await import(`${FROZEN}/src/chart-patterns.mjs`);
const { applyExecutionCosts, DEFAULT_REALISTIC_COST_MODEL } = await import(`${FROZEN}/src/quant-cost-model.mjs`);
const { SMC_V1, smcBars, analyzeBars } = await import(`${FROZEN}/src/smc-structure.mjs`);
const { htfBiasOf } = await import(`${FROZEN}/src/ict-setup.mjs`);
// ---- data
const rawText = readFileSync(DATA);
const raw = JSON.parse(rawText);
const rows = (Array.isArray(raw) ? raw : raw.rows).slice().sort((a, b) => a.minute_ms - b.minute_ms);
if (!SMOKE && (rows[0].minute_ms < LO || rows.at(-1).minute_ms >= END)) throw new Error("export outside the pre-registered range");
if (SMOKE && rows.some((r) => r.minute_ms >= CUT)) throw new Error("smoke mode must not see held-out bars");
const EV_FROM = SMOKE ? Date.parse("2026-11-24T00:00:00Z") : CUT; // smoke: a pre-cutoff stand-in window
const b1 = rows.map((b) => ({ t: b.minute_ms, ct: b.minute_ms + M, o: b.o, h: b.h, l: b.l, c: b.c }));
function agg(src, ms) { const out = []; let cur = null, n = 0;
  for (const b of src) { const k = Math.floor(b.t / ms) * ms;
    if (!cur || cur.t !== k) { if (cur && n === ms / M) out.push(cur); cur = { t: k, ct: k + ms, o: b.o, h: b.h, l: b.l, c: b.c }; n = 1; }
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; n++; } }
  if (cur && n === ms / M) out.push(cur); return out; }
const B = { "5m": agg(b1, 5 * M), "15m": agg(b1, 15 * M), "1H": agg(b1, 60 * M) };
const lastIdx = (arr, ms) => { let lo = 0, hi = arr.length - 1, a = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m].ct <= ms) { a = m; lo = m + 1; } else hi = m - 1; } return a; };
const first1 = (ms) => { let lo = 0, hi = b1.length - 1, a = b1.length; while (lo <= hi) { const m = (lo + hi) >> 1; if (b1[m].t >= ms) { a = m; hi = m - 1; } else lo = m + 1; } return a; };
const H1 = B["1H"];
const atrH1 = (ms) => { const i = lastIdx(H1, ms); if (i < 14) return null; let s = 0; for (let j = i - 13; j <= i; j++) s += Math.max(H1[j].h - H1[j].l, Math.abs(H1[j].h - H1[j - 1].c), Math.abs(H1[j].l - H1[j - 1].c)); return s / 14; };
// ---- 5m harmonic events (HMTF definition)
const LIVE = new Set(["D_IN_PRZ", "REVERSAL_CONFIRMED"]);
const events = []; { const bars = B["5m"], seen = new Set();
  for (let t = 39; t < bars.length; t++) { const s = Math.max(0, t - 159);
    const det = detectHarmonicPatterns(bars.slice(s, t + 1).map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c }))); if (det.status !== "ok") continue;
    for (const p of det.patterns) { if (!p.direction || p.prz?.prz_low == null || p.prz?.prz_high == null || !LIVE.has(p.state)) continue;
      const g = (i) => bars[s + i].t; const id = `${p.pattern}:${p.direction}:${g(p.points.x_idx)}:${g(p.points.a_idx)}:${g(p.points.b_idx)}:${g(p.points.c_idx)}`;
      if (seen.has(id)) continue; seen.add(id);
      events.push({ i: t, ct: bars[t].ct, entry: bars[t].c, dir: p.direction, pattern: p.pattern, lo: p.prz.prz_low, hi: p.prz.prz_high, stop: p.invalidation?.level, k: p.scale_k, A: p.points.A, Cp: p.points.C, D: p.points.D }); } } }
// ---- outcomes (HMTF rules)
function trade(e, target, i0, end) { for (let i = i0; i < b1.length && b1[i].t < end; i++) { const b = b1[i], stopped = e.dir > 0 ? b.l <= e.stop : b.h >= e.stop, hit = e.dir > 0 ? b.h >= target : b.l <= target;
    if (stopped) return { hit: 0, exit: e.stop, ms: b.ct }; if (hit) return { hit: 1, exit: target, ms: b.ct }; }
  const j = first1(end) - 1; return { hit: 0, exit: b1[j].c, ms: b1[j].ct }; }
const netR = (e, x) => applyExecutionCosts({ side: e.dir > 0 ? "BUY" : "SELL", entry: e.entry, exit: x.exit, stop: e.stop, open_ms: e.ct, close_ms: x.ms, lots: 0.01 }, DEFAULT_REALISTIC_COST_MODEL).net_r;
const num = (v) => typeof v === "number" && Number.isFinite(v);
const series60 = (tf, now) => { const bars = B[tf], i = lastIdx(bars, now); return i < 0 ? [] : bars.slice(Math.max(0, i - 59), i + 1).map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c, close_time: new Date(b.ct).toISOString() })); };
const patternsAt = (tf, now) => { try { return detectPatterns(series60(tf, now)); } catch { return []; } };
const withDir = (p, dir) => (p.status === "confirmed" && p.direction === dir) || (p.status === "forming" && num(dir > 0 ? p.target_up : p.target_down));
const tgtOf = (p, dir) => (dir > 0 ? p.target_up : p.target_down);
function trendOf(candles, now) { try { const bars = smcBars(candles, { now, maxBars: 160 }); return analyzeBars(bars, { opts: SMC_V1 }).trend.swing ?? null; } catch { return null; } }
const candlesAt = (tf, now) => B[tf].filter((b) => b.ct <= now).map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c, close_time: new Date(b.ct).toISOString() }));
const unscored = {}; const miss = (w) => (unscored[w] = (unscored[w] || 0) + 1);
const S = [];
for (const e of events) {
  if (e.ct <= EV_FROM) continue;
  const end = e.ct + e.k * 20 * 5 * M; if (end > b1.at(-1).ct) { miss("window past export end"); continue; }
  if (!(num(e.stop) && e.dir * (e.entry - e.stop) > 0)) { miss("stop not behind entry"); continue; }
  e.tol = atrH1(e.ct); if (e.tol == null) { miss("no 1H ATR"); continue; } e.tol *= 0.25;
  const i0 = first1(e.ct); const anchor = HARMONIC_PROFILES[e.pattern]?.c_beyond_a ? e.Cp : e.A; const at = (r) => e.D + r * (anchor - e.D);
  const T1 = at(HARMONIC_TARGET_RATIOS.t1), T2 = at(HARMONIC_TARGET_RATIOS.t2), ahead = (x) => num(x) && e.dir * (x - e.entry) > 0;
  const pats = [...patternsAt("5m", e.ct), ...patternsAt("15m", e.ct)];
  const same = pats.filter((p) => withDir(p, e.dir)), inPrz = (x) => num(x) && x >= e.lo - e.tol && x <= e.hi + e.tol;
  e.isC = pats.some((p) => !withDir(p, e.dir) && inPrz(e.dir > 0 ? p.target_down : p.target_up));
  const cp = same.map((p) => tgtOf(p, e.dir)).filter(ahead).sort((a, b) => e.dir * (a - b))[0];
  e.res = {}; for (const [k, T] of [["t1", T1], ["t2", T2], ["cp", cp]]) if (ahead(T)) { const x = trade(e, T, i0, end); e.res[k] = { hit: x.hit, r: netR(e, x) }; }
  if (num(cp) && ahead(T1) && ahead(T2)) e.cpos = e.dir * (cp - T1) < 0 ? "before T1" : e.dir * (cp - T2) <= 0 ? "between T1 and T2" : "beyond T2";
  const bias = htfBiasOf(trendOf(candlesAt("15m", e.ct), e.ct), trendOf(candlesAt("1H", e.ct), e.ct));
  e.cls = bias == null ? "unknown" : bias === "mixed" ? "against" : (bias === "up" ? 1 : -1) === e.dir ? "with" : "against";
  S.push(e);
}
// ---- statistics
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const R = rng(20261224), mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null), day = (ms) => new Date(ms).toISOString().slice(0, 10);
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
function bootDist(rows, stat) { const days = [...new Set(rows.map((r) => day(r.ct)))], by = Object.fromEntries(days.map((d) => [d, rows.filter((r) => day(r.ct) === d)]));
  const v = []; for (let i = 0; i < 2000; i++) { const pick = []; for (let k = 0; k < days.length; k++) pick.push(...by[days[Math.floor(R() * days.length)]]); const s = stat(pick); if (s != null) v.push(s); }
  return v.sort((a, b) => a - b); }
const q = (v, f) => (v.length ? v[Math.min(v.length - 1, Math.floor(f * v.length))] : null);
// H1
const P = S.filter((e) => e.res.cp && e.res.t2), d = (e) => e.res.cp.r - e.res.t2.r;
const distH1 = bootDist(P, (xs) => (xs.length ? mean(xs.map(d)) : null));
const lb = q(distH1, 0.05), mH1 = mean(P.map(d));
const H1v = P.length < 100 ? "INSUFFICIENT" : mH1 > 0 && lb > 0 ? "PASS" : "FAIL";
const cpR = P.map((e) => e.res.cp.r).sort((a, b) => b - a), top5 = cpR.slice(0, 5).reduce((s, x) => s + x, 0), tot = cpR.reduce((s, x) => s + x, 0);
const P5 = [...P].sort((a, b) => b.res.cp.r - a.res.cp.r).slice(5);
// secondaries
const sec = [];
{ const rs = S.filter((e) => e.res.cp && e.res.t1); const st = (xs) => (xs.length ? mean(xs.map((e) => e.res.cp.r - e.res.t1.r)) : null); const v = bootDist(rs, st);
  sec.push({ name: "S1: CP - T1 (paired net R), 5m", n: rs.length, diff: st(rs), ci: [q(v, 0.025), q(v, 0.975)], p: v.length ? Math.max(1 / 2000, Math.min(1, 2 * Math.min(v.filter((x) => x <= 0).length, v.filter((x) => x >= 0).length) / v.length)) : null, mins: [rs.length] }); }
{ const rs = S.filter((e) => e.res.t1); const st = (xs) => { const a = xs.filter((e) => e.isC).map((e) => e.res.t1.r), b = xs.filter((e) => !e.isC).map((e) => e.res.t1.r); return a.length && b.length ? mean(a) - mean(b) : null; }; const v = bootDist(rs, st);
  sec.push({ name: "S2: C - not-C, net R to T1, 5m", nC: rs.filter((e) => e.isC).length, nNotC: rs.filter((e) => !e.isC).length, diff: st(rs), ci: [q(v, 0.025), q(v, 0.975)], p: v.length ? Math.max(1 / 2000, Math.min(1, 2 * Math.min(v.filter((x) => x <= 0).length, v.filter((x) => x >= 0).length) / v.length)) : null, mins: [rs.filter((e) => e.isC).length, rs.filter((e) => !e.isC).length] }); }
{ const idx = sec.map((c, i) => [c.p ?? 1, i]).sort((a, b) => a[0] - b[0]); let run = 0; idx.forEach(([p, i], r) => { run = Math.max(run, Math.min(1, (sec.length - r) * p)); sec[i].holm = run; });
  for (const c of sec) { c.verdict = Math.min(...c.mins) < 30 ? "insufficient" : c.ci[0] != null && (c.ci[0] > 0 || c.ci[1] < 0) && c.holm < 0.05 ? "supported" : "not supported"; delete c.mins; } }
const W = S.filter((e) => e.cls === "with"), cellT = (rs, k) => { const r = rs.filter((e) => e.res[k]); return { n: r.length, hit: mean(r.map((e) => e.res[k].hit)), meanR: mean(r.map((e) => e.res[k].r)) }; };
const days = [...new Set(S.map((e) => day(e.ct - 1)))];
const fmt = (x) => (typeof x === "number" ? Math.round(x * 1000) / 1000 : x);
const out = { study: "HMTF-CP-FWD", smoke: SMOKE, plan_sha256: sha(`${DIR}/PLAN-CP-FWD.md`), script_sha256: sha(new URL(import.meta.url).pathname), data_sha256: shaB(rawText),
  code_commit: COMMIT, window: SMOKE ? "SMOKE (pre-cutoff stand-in)" : "2026-12-03T05:00Z .. 2026-12-24T00:00Z", bars_1m: b1.length, events_5m_in_window: S.length, unscored,
  H1: { hypothesis: "5m: CP target net R - T2 net R > 0 (paired, one-sided, alpha 0.05)", n: P.length, min_n: 100, mean_diff: mH1, lower_5pct: lb, verdict: H1v,
    median_diff: median(P.map(d)), cp_hit: mean(P.map((e) => e.res.cp.hit)), t2_hit: mean(P.map((e) => e.res.t2.hit)), cp_meanR: mean(P.map((e) => e.res.cp.r)), t2_meanR: mean(P.map((e) => e.res.t2.r)),
    top5_share_of_cp_total: tot ? top5 / tot : null, without_top5: { n: P5.length, mean_diff: mean(P5.map(d)) } },
  secondary: sec,
  with_trend: { n: W.length, t1: cellT(W, "t1"), t2: cellT(W, "t2"), cp: cellT(W, "cp"), cp_minus_t2: mean(W.filter((e) => e.res.cp && e.res.t2).map(d)) },
  all: { t1: cellT(S, "t1"), t2: cellT(S, "t2"), cp: cellT(S, "cp") },
  cp_position: S.reduce((m, e) => { if (e.cpos) m[e.cpos] = (m[e.cpos] || 0) + 1; return m; }, {}),
  events_per_day: { days: days.length, mean: days.length ? S.length / days.length : null } };
writeFileSync(`${DIR}/${SMOKE ? "result-cp-fwd-SMOKE.json" : "result-cp-fwd.json"}`, JSON.stringify(out, (k, v) => fmt(v), 2));
console.log(SMOKE ? "SMOKE done" : "done", "H1", H1v, "n", P.length);
