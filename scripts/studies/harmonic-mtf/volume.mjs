// CTA alert volume estimate (price-free): per chart per UTC trading day, new D_IN_PRZ/REVERSAL_CONFIRMED events,
// new INVALIDATED and new PRZ_PROJECTED sightings, on bars closed before 2026-12-03T05:00Z only. Same detector and
// windows as HMTF (160 bars; 1m uses 240 as live). Full days only: 2026-11-18 .. 2026-12-02 with bars.
import { readFileSync } from "node:fs";
const [DIR, MAIN] = process.argv.slice(2);
const { detectHarmonicPatterns } = await import(`${MAIN}/src/harmonic-patterns.mjs`);
const CUT = 1796274000000, M = 60000;
const b1 = JSON.parse(readFileSync(`${DIR}/data/bars1m.json`)).filter((b) => b.minute_ms < CUT).map((b) => ({ t: b.minute_ms, ct: b.minute_ms + M, o: b.o, h: b.h, l: b.l, c: b.c }));
const s = JSON.parse(readFileSync(`${DIR}/data/series.json`));
function agg(src, ms) { const out = []; let cur = null, n = 0; for (const b of src) { const k = Math.floor(b.t / ms) * ms; if (!cur || cur.t !== k) { if (cur && n === ms / M) out.push(cur); cur = { t: k, ct: k + ms, o: b.o, h: b.h, l: b.l, c: b.c }; n = 1; } else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; n++; } } if (cur && n === ms / M) out.push(cur); return out; }
const feed = (a) => a.map((b) => ({ t: Date.parse(b.open_time), ct: Date.parse(b.close_time), o: b.open, h: b.high, l: b.low, c: b.close })).filter((b) => b.ct <= CUT);
const CH = [["1m", b1, 240], ["5m", agg(b1, 5 * M), 192], ["15m", feed(s.m15Bars), 160], ["1H", feed(s.h1Bars), 160], ["4H", feed(s.h4Bars), 160], ["1D", feed(s.d1Bars), 160]];
const days = []; for (let d = Date.parse("2026-11-18"); d <= Date.parse("2026-12-02"); d += 86400000) { const k = new Date(d).toISOString().slice(0, 10); if (b1.some((b) => b.t >= d && b.t < d + 86400000)) days.push(k); }
const out = { days: days.length, charts: {} };
for (const [tf, bars, W] of CH) {
  const seen = {}; const cnt = { live: {}, inval: {}, proj: {} };
  for (let t = 39; t < bars.length; t++) { const st = Math.max(0, t - W + 1);
    const det = detectHarmonicPatterns(bars.slice(st, t + 1).map((b) => ({ open: b.o, high: b.h, low: b.l, close: b.c }))); if (det.status !== "ok") continue;
    const day = new Date(bars[t].ct - 1).toISOString().slice(0, 10);
    for (const p of det.patterns) { if (!p.direction) continue; const g = (i) => bars[st + i].t;
      const id = `${p.pattern}:${p.direction}:${g(p.points.x_idx)}:${g(p.points.a_idx)}:${g(p.points.b_idx)}:${g(p.points.c_idx)}`; const z = (seen[id] ??= {});
      const k = p.state === "D_IN_PRZ" || p.state === "REVERSAL_CONFIRMED" ? "live" : p.state === "INVALIDATED" ? "inval" : p.state === "PRZ_PROJECTED" ? "proj" : null;
      if (k && !z[k]) { z[k] = 1; cnt[k][day] = (cnt[k][day] || 0) + 1; } } }
  const stat = (m) => { const v = days.map((d) => m[d] || 0); return { mean: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10, max: Math.max(...v), total: v.reduce((a, b) => a + b, 0) }; };
  out.charts[tf] = { d_in_prz_or_reversal: stat(cnt.live), invalidated: stat(cnt.inval), prz_projected: stat(cnt.proj) };
}
console.log(JSON.stringify(out));
