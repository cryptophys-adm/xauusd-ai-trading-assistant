// Tau clock study, the analysis itself (owner 2026-12-12: "ya, mulai studi offline τ pada seri 1m").
// One self-contained function with no import, so the same text runs in Node (tau-clock-study.mjs, the test) and beside a
// read-only D1 SELECT. Input: sets = [{ name, rows: [[minute, close, tick_volume], ...] }] (minute = epoch ms / 60000).
// Output: aggregates only (counts, ratios, exponents); no price and no row.
//
// Question: is activity time tau (cumulative MT5 tick volume) a better clock for XAUUSD than clock time? If price is a
// simple process in tau (Clark 1973), returns of bars of equal tau are closer to normal, their volatility is more even
// and clusters less, and the scaling is closer to a random walk than returns of bars of equal minutes.
//
// Method (pre-registered here, before any result was read):
//   - Rows with tick volume > 0, sorted; a gap above MAX_GAP minutes (the daily break, a weekend, a feed hole) ends a
//     segment, and nothing is measured across it: a hole stops every clock.
//   - Three clocks cut the same 1m increments into bars, for the scales 5, 15 and 60 (minutes of an average bar):
//       clock     a bar closes after `scale` minutes;
//       seasonal  a bar closes after the expected volume of `scale` average minutes, the expectation being the mean
//                 volume of that 15-minute slot of the day on the OTHER trading days (leave one day out): a clock that
//                 knows the sessions but not today's activity (the control);
//       tau       a bar closes after the actual volume of `scale` average minutes (the excess is carried).
//   - Per clock and scale: excess kurtosis of the bar returns, the share beyond 3 sigma, the lag-1 correlation of
//     |return| (clustering), the coefficient of variation of the bars' realised variance (evenness), and for scale 5 the
//     highest / lowest mean squared return by UTC hour (hours with >= 30 bars).
//   - Scaling on the scale-5 bars: sums of k = 1..32 bars, H from var ~ k^2H, zeta1 from mean|sum| ~ k^zeta1, and the
//     multifractal gap H - zeta1 (0 for a monofractal walk).
//   - Directional change on the 1m closes (thresholds 0.05, 0.1, 0.2, 0.4 %): the count, the mean overshoot / threshold
//     (about 1 in the literature), the exponent of count ~ threshold^-a (2 for a random walk), and the CV of an event's
//     length in minutes and in tau.
//   - Clock rate rho of a 15-minute bar = its volume / its seasonal expectation. Spearman correlation of rho with the
//     next bar's realised variance, beside the bar's own realised variance, and the partial correlation of rho given it.
//   - How unequal the clocks are: the volume of a 60-minute bar against the median (p5, p95), and the minutes one
//     60-scale tau bar takes (min, p5, p50, p95, max).
//   - Cross venue (two sets that overlap in time): Spearman of the 15-minute volume on common slots.
//   - Day-block bootstrap (BOOT resamples of trading days, a day rolls at 22:00 UTC, seeded) for the difference
//     tau - clock and tau - seasonal of the kurtosis, the |r| correlation and the CV.
// Verdict per set (the first set is the primary):
//   "tau_better"   on at least 2 of the 3 scales the 95% interval of tau - clock is below 0 for BOTH the kurtosis and
//                  the |r| correlation;
//   "live_info"    the same test for tau - seasonal: tau carries more than the time of day;
//   else "not_shown". A second venue replicates when its point differences have the same sign at >= 2 of 3 scales.

// v2 (owner 2026-12-12: "extend data history, kita sudah punya trading data 40hari"; written before the longer series
// were analysed): the same method on coarser rows, because only the feed's 5m, 15m and 1h series reach back further
// (19, 22 and 44 trading days). The caller gives the scales, a gap of two rows (maxGap), the seasonal slot, the scale
// of the clock-rate and unequal blocks and wider DC thresholds; the defaults are v1's, so a 1m run is unchanged.
// The feed's volume changed its source on 2026-11-30 (to MT5 tick volume): each source is a set of its own, never
// mixed; the verdict rule is the same ("2 of 3" scales, or all of them when fewer than 3 are given).

export const TAU_STUDY_ID = "tau-clock-study-v2";

export function analyzeTau(sets, opts = {}) {
  const MAX_GAP = opts.maxGap ?? 5, SCALES = opts.scales ?? [5, 15, 60], BOOT = opts.boot ?? 1000, SEED = opts.seed ?? 20261212;
  const DC = opts.dc ?? [0.0005, 0.001, 0.002, 0.004], DAY0 = 22 * 60, SLOT = opts.slot ?? 15, RATE = opts.rateScale ?? 15, UNEQ = opts.unequalScale ?? 60;
  const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);
  const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
  const quant = (a, p) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]; };
  const kurt = (a) => { const m = mean(a); let s2 = 0, s4 = 0; for (const x of a) { const d = x - m; s2 += d * d; s4 += d * d * d * d; } return a.length > 3 && s2 > 0 ? (a.length * s4) / (s2 * s2) - 3 : NaN; };
  const sd = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
  const corr = (x, y) => { const mx = mean(x), my = mean(y); let a = 0, b = 0, c = 0; for (let i = 0; i < x.length; i++) { a += (x[i] - mx) * (y[i] - my); b += (x[i] - mx) ** 2; c += (y[i] - my) ** 2; } return x.length > 2 && b > 0 && c > 0 ? a / Math.sqrt(b * c) : NaN; };
  const ranks = (a) => { const idx = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]); const r = new Array(a.length); for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2; i = j + 1; } return r; };
  const spearman = (x, y) => corr(ranks(x), ranks(y));
  const slope = (x, y) => { const mx = mean(x), my = mean(y); let a = 0, b = 0; for (let i = 0; i < x.length; i++) { a += (x[i] - mx) * (y[i] - my); b += (x[i] - mx) ** 2; } return b > 0 ? a / b : NaN; };
  const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const dayOf = (m) => Math.floor((m - DAY0) / 1440), slotOf = (m) => Math.floor((((m % 1440) + 1440) % 1440) / SLOT);

  function one(set) {
    const rows = set.rows.filter((r) => Number.isFinite(r[0]) && r[1] > 0 && r[2] > 0).sort((a, b) => a[0] - b[0]);
    // 1m increments, per segment
    const segs = []; let cur = null;
    for (let i = 0; i < rows.length; i++) {
      const [m, c, v] = rows[i];
      if (!cur || m - rows[i - 1][0] > MAX_GAP || m === rows[i - 1][0]) { cur = { inc: [], p0: c, closes: [[m, c, 0]] }; segs.push(cur); continue; }
      cur.inc.push({ m, dt: m - rows[i - 1][0], r: Math.log(c / rows[i - 1][1]), v, day: dayOf(m), w: 0 });
      cur.closes.push([m, c, v]);
    }
    const all = segs.flatMap((s) => s.inc);
    if (all.length < 500) return { name: set.name, rows: rows.length, error: "too few 1m increments" };
    // seasonal expectation, leave one day out
    const tot = new Map(), cnt = new Map(), dTot = new Map(), dCnt = new Map();
    for (const x of all) { const s = slotOf(x.m), k = `${x.day}|${s}`; tot.set(s, (tot.get(s) ?? 0) + x.v); cnt.set(s, (cnt.get(s) ?? 0) + 1); dTot.set(k, (dTot.get(k) ?? 0) + x.v); dCnt.set(k, (dCnt.get(k) ?? 0) + 1); }
    const vAll = mean(all.map((x) => x.v));
    for (const x of all) { const s = slotOf(x.m), k = `${x.day}|${s}`, n = cnt.get(s) - dCnt.get(k); x.w = n >= 5 ? (tot.get(s) - dTot.get(k)) / n : vAll; }
    const sumV = all.reduce((s, x) => s + x.v, 0), sumW = all.reduce((s, x) => s + x.w, 0), sumT = all.reduce((s, x) => s + x.dt, 0);

    const cut = (key, per) => { // bars of one clock; `per` = the clock units of one bar
      const bars = [];
      segs.forEach((sg, si) => {
        let acc = 0, b = null;
        for (const x of sg.inc) {
          b ??= { r: 0, rv: 0, v: 0, w: 0, n: 0, seg: si, day: x.day, end: 0 };
          b.r += x.r; b.rv += x.r * x.r; b.v += x.v; b.w += x.w; b.n += x.dt; b.end = x.m; acc += key(x);
          if (acc >= per) { bars.push(b); b = null; acc = key === kT ? 0 : acc - per; }
        }
      });
      return bars;
    };
    const kT = (x) => x.dt, kS = (x) => x.w, kV = (x) => x.v;
    const clocks = { clock: (s) => cut(kT, s), seasonal: (s) => cut(kS, (sumW / sumT) * s), tau: (s) => cut(kV, (sumV / sumT) * s) };
    // per trading day: the returns, the realised variances and the consecutive |r| pairs (same segment, same day)
    const byDay = (bars) => { const m = new Map(); const at = (d) => { let e = m.get(d); if (!e) m.set(d, (e = { r: [], rv: [], x: [], y: [] })); return e; };
      bars.forEach((b, i) => { const e = at(b.day); e.r.push(b.r); e.rv.push(b.rv); const p = bars[i - 1]; if (p && p.seg === b.seg && p.day === b.day) { e.x.push(Math.abs(p.r)); e.y.push(Math.abs(b.r)); } }); return m; };
    const stat3 = (parts) => { const cat = (k) => parts.flatMap((e) => e[k]); const rv = cat("rv"); return [kurt(cat("r")), corr(cat("x"), cat("y")), sd(rv) / mean(rv)]; };

    const days = [...new Set(all.map((x) => x.day))].sort((a, b) => a - b);
    const scales = {};
    for (const s of SCALES) {
      const out = {}, byClock = {};
      for (const [name, make] of Object.entries(clocks)) {
        const bars = (byClock[name] = make(s)), r = bars.map((b) => b.r), sg = sd(r), m = mean(r), [k, a1, cv] = stat3([...byDay(bars).values()]);
        out[name] = { bars: bars.length, excess_kurtosis: r4(k), beyond_3_sigma: r4(r.filter((x) => Math.abs(x - m) > 3 * sg).length / r.length), abs_r_lag1: r4(a1), rv_cv: r4(cv), minutes_p50: quant(bars.map((b) => b.n), 0.5) };
        if (s === SCALES[0]) {
          const h = new Map(); for (const b of bars) { const k2 = Math.floor((((b.end % 1440) + 1440) % 1440) / 60); const e = h.get(k2) ?? [0, 0]; e[0] += b.r * b.r; e[1]++; h.set(k2, e); }
          const hv = [...h.values()].filter((e) => e[1] >= 30).map((e) => e[0] / e[1]); out[name].hour_var_max_over_min = hv.length > 3 ? r4(Math.max(...hv) / Math.min(...hv)) : null;
        }
      }
      // day-block bootstrap of the differences
      const none = { r: [], rv: [], x: [], y: [] };
      const per = { clock: byDay(byClock.clock), seasonal: byDay(byClock.seasonal), tau: byDay(byClock.tau) }, rnd = rng(SEED + s), diffs = { clock: [[], [], []], seasonal: [[], [], []] };
      for (let it = 0; it < BOOT; it++) {
        const pick = days.map(() => days[Math.floor(rnd() * days.length)]);
        const st = {}; for (const c of ["clock", "seasonal", "tau"]) st[c] = stat3(pick.map((d) => per[c].get(d) ?? none));
        for (const c of ["clock", "seasonal"]) for (let q = 0; q < 3; q++) if (Number.isFinite(st.tau[q] - st[c][q])) diffs[c][q].push(st.tau[q] - st[c][q]);
      }
      const base = { clock: stat3([...per.clock.values()]), seasonal: stat3([...per.seasonal.values()]), tau: stat3([...per.tau.values()]) };
      const ci = (c, q) => ({ diff: r4(base.tau[q] - base[c][q]), lo: r4(quant(diffs[c][q], 0.025)), hi: r4(quant(diffs[c][q], 0.975)) });
      out.tau_minus_clock = { excess_kurtosis: ci("clock", 0), abs_r_lag1: ci("clock", 1), rv_cv: ci("clock", 2) };
      out.tau_minus_seasonal = { excess_kurtosis: ci("seasonal", 0), abs_r_lag1: ci("seasonal", 1), rv_cv: ci("seasonal", 2) };
      scales[s] = out;
      if (s === SCALES[0]) { // scaling
        out.scaling = {};
        for (const name of ["clock", "seasonal", "tau"]) {
          const bars = byClock[name], lk = [], lv = [], la = [];
          for (const k of [1, 2, 4, 8, 16, 32]) {
            const sums = []; let run = 0, n = 0, seg = -1;
            for (const b of bars) { if (b.seg !== seg) { seg = b.seg; run = 0; n = 0; } run += b.r; if (++n === k) { sums.push(run); run = 0; n = 0; } }
            if (sums.length >= 30) { lk.push(Math.log(k)); lv.push(Math.log(mean(sums.map((x) => x * x)))); la.push(Math.log(mean(sums.map(Math.abs)))); }
          }
          const H = slope(lk, lv) / 2, z1 = slope(lk, la); out.scaling[name] = { H: r4(H), zeta1: r4(z1), multifractal_gap: r4(H - z1), points: lk.length };
        }
      }
      if (s === UNEQ) {
        const cv = byClock.clock.map((b) => b.v), med = quant(cv, 0.5), tm = byClock.tau.map((b) => b.n);
        out.unequal = { clock_bar_volume_over_median: { p5: r4(quant(cv, 0.05) / med), p95: r4(quant(cv, 0.95) / med), max: r4(Math.max(...cv) / med) }, tau_bar_minutes: { min: Math.min(...tm), p5: quant(tm, 0.05), p50: quant(tm, 0.5), p95: quant(tm, 0.95), max: Math.max(...tm) } };
      }
      if (s === RATE) { // clock rate rho against the next bar's realised variance
        const b = byClock.clock, rho = [], own = [], next = [];
        for (let i = 1; i < b.length; i++) if (b[i].seg === b[i - 1].seg && b[i - 1].rv > 0 && b[i].rv > 0 && b[i - 1].w > 0) { rho.push(b[i - 1].v / b[i - 1].w); own.push(b[i - 1].rv); next.push(b[i].rv); }
        const a = spearman(rho, next), o = spearman(own, next), ro = spearman(rho, own);
        out.clock_rate = { pairs: rho.length, rho_vs_next_rv: r4(a), own_rv_vs_next_rv: r4(o), rho_vs_own_rv: r4(ro), partial_rho_given_own_rv: r4((a - o * ro) / Math.sqrt((1 - o * o) * (1 - ro * ro))) };
      }
    }

    // directional change on the 1m closes
    const dc = {}, ln = [], lc = [];
    for (const th of DC) {
      const os = [], durM = [], durV = [];
      for (const sg of segs) {
        let mode = 0, hi = sg.closes[0], lo = sg.closes[0], cumV = 0, ext = null, conf = null; // ext/conf: [minute, price, cumV]
        for (const [m, c, v] of sg.closes) {
          cumV += v; const pt = [m, c, cumV];
          if (mode === 0) { if (c > hi[1]) hi = pt; if (c < lo[1]) lo = pt;
            if (c >= lo[1] * (1 + th)) { mode = 1; ext = pt; conf = pt; } else if (c <= hi[1] * (1 - th)) { mode = -1; ext = pt; conf = pt; } continue; }
          if (mode * (c - ext[1]) > 0) { ext = pt; continue; }
          if (mode * (ext[1] - c) >= th * ext[1]) { // the reversal is confirmed: the event ran from its confirmation to this one
            os.push(Math.abs(ext[1] - conf[1]) / (th * conf[1])); durM.push(m - conf[0]); durV.push(cumV - conf[2]); mode = -mode; ext = pt; conf = pt;
          }
        }
      }
      dc[th] = { events: os.length, overshoot_over_threshold: r4(mean(os)), length_cv_minutes: r4(sd(durM) / mean(durM)), length_cv_tau: r4(sd(durV) / mean(durV)) };
      if (os.length >= 10) { ln.push(Math.log(th)); lc.push(Math.log(os.length)); }
    }
    dc.count_exponent = r4(-slope(ln, lc));

    // verdicts
    const below = (c, key) => SCALES.filter((s) => scales[s][c][key].hi < 0).length, neg = (c, key) => SCALES.filter((s) => scales[s][c][key].diff < 0).length;
    const need = Math.ceil((SCALES.length * 2) / 3);
    const tauBetter = below("tau_minus_clock", "excess_kurtosis") >= need && below("tau_minus_clock", "abs_r_lag1") >= need;
    const liveInfo = below("tau_minus_seasonal", "excess_kurtosis") >= need && below("tau_minus_seasonal", "abs_r_lag1") >= need;
    let h = 2166136261; for (const [m, c, v] of rows) for (const x of [m, Math.round(c * 1000), v]) { h ^= x & 0xffff; h = Math.imul(h, 16777619); h ^= (x / 65536) & 0xffff; h = Math.imul(h, 16777619); }
    return {
      name: set.name, rows: rows.length, increments: all.length, segments: segs.length, trading_days: days.length,
      first_minute: rows[0][0], last_minute: rows[rows.length - 1][0], data_fnv: (h >>> 0).toString(16), mean_volume_per_minute: r4(sumV / sumT),
      scales, directional_change: dc,
      verdict: { tau_better: tauBetter, live_info: liveInfo, label: tauBetter ? (liveInfo ? "tau_better+live_info" : "tau_better") : "not_shown",
        same_sign_scales: { kurtosis: neg("tau_minus_clock", "excess_kurtosis"), abs_r_lag1: neg("tau_minus_clock", "abs_r_lag1") } },
    };
  }

  const out = { study: TAU_STUDY_ID, options: { max_gap_minutes: MAX_GAP, scales: SCALES, boot: BOOT, seed: SEED, dc_thresholds: DC, slot: SLOT, rate_scale: RATE, unequal_scale: UNEQ }, sets: sets.map(one), cross_venue: [] };
  for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) {
    const slot = (rows) => { const m = new Map(); for (const [t, , v] of rows) if (v > 0) { const k = Math.floor(t / 15); const e = m.get(k) ?? [0, 0]; e[0] += v; e[1]++; m.set(k, e); } return m; };
    const a = slot(sets[i].rows), b = slot(sets[j].rows), x = [], y = [];
    for (const [k, e] of a) { const f = b.get(k); if (f && e[1] >= 12 && f[1] >= 12) { x.push(e[0]); y.push(f[0]); } }
    if (x.length >= 30) out.cross_venue.push({ a: sets[i].name, b: sets[j].name, common_15m_slots: x.length, volume_spearman: r4(spearman(x, y)) });
  }
  return out;
}
