// The tau clock study's method on synthetic series (scripts/studies/tau-clock/tau-core.mjs): it must find the activity
// clock when the price is a random walk in volume time, and must not find one when volume is unrelated to volatility.
import test from "node:test";
import assert from "node:assert/strict";
import { analyzeTau } from "../scripts/studies/tau-clock/tau-core.mjs";

const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const gauss = (u) => Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u());

// 12 trading days of 1m bars with a daily break; the activity has a session shape and slow random bursts.
function series(seed, subordinated) {
  const u = rng(seed), rows = [];
  let p = 4000, burst = 0;
  for (let d = 0; d < 12; d++) for (let i = 0; i < 1380; i++) {
    const m = 20_833 * 1440 + d * 1440 + 22 * 60 + 60 + i;
    burst = 0.97 * burst + 0.25 * gauss(u);
    const act = Math.exp(0.9 * Math.sin((2 * Math.PI * i) / 1380) + burst);
    const v = Math.max(1, Math.round(300 * act * (0.9 + 0.2 * u())));
    p *= Math.exp(0.0002 * Math.sqrt(subordinated ? v / 300 : 1) * gauss(u));
    rows.push([m, p, subordinated ? v : Math.max(1, Math.round(300 * (0.5 + u())))]);
  }
  return rows;
}

test("TAU-1 a walk in volume time: tau is the better clock, beyond the time of day", () => {
  const out = analyzeTau([{ name: "sub", rows: series(7, true) }], { boot: 200 });
  const s = out.sets[0];
  assert.equal(s.trading_days, 12);
  assert.equal(s.verdict.tau_better, true);
  assert.equal(s.verdict.live_info, true);
  for (const k of [5, 15, 60]) assert.ok(Math.abs(s.scales[k].tau.excess_kurtosis) < s.scales[k].clock.excess_kurtosis, `scale ${k}`);
  assert.ok(Math.abs(s.scales[5].scaling.tau.H - 0.5) < 0.06);
});

test("TAU-2 volume unrelated to volatility: no clock is shown", () => {
  const s = analyzeTau([{ name: "null", rows: series(11, false) }], { boot: 200 }).sets[0];
  assert.equal(s.verdict.tau_better, false);
  assert.equal(s.verdict.label, "not_shown");
});

test("TAU-3 nothing is measured across a gap, and the output carries no price", () => {
  const rows = series(3, true), out = analyzeTau([{ name: "a", rows }, { name: "b", rows: rows.map(([m, c, v]) => [m, c, v * 2]) }], { boot: 50 });
  assert.equal(out.sets[0].segments, 12);
  assert.equal(out.cross_venue[0].volume_spearman, 1);
  assert.ok(!/"(price|close|open|high|low)"/.test(JSON.stringify(out)));
  assert.ok(out.sets[0].directional_change["0.001"].events > 20);
});

test("TAU-4 coarser rows (v2): the same walk in 15m rows is still found, with the caller's scales", () => {
  const m1 = series(7, true), rows = [];
  for (let i = 0; i + 15 <= m1.length; i += 15) { const part = m1.slice(i, i + 15); if (part[14][0] - part[0][0] === 14) rows.push([part[0][0], part[14][1], part.reduce((s, r) => s + r[2], 0)]); }
  const s = analyzeTau([{ name: "m15", rows }], { boot: 200, scales: [30, 60, 240], maxGap: 30, rateScale: 60, unequalScale: 240, dc: [0.002, 0.004, 0.008] }).sets[0];
  assert.equal(s.verdict.tau_better, true);
  assert.ok(s.scales[60].clock_rate.pairs > 100 && s.scales[240].unequal.tau_bar_minutes.p50 > 0);
});

test("TAU-5 the MT5 bar export: server time becomes UTC from the daily break, across the daylight-saving change", async () => {
  const { parseMt5Csv } = await import("../scripts/studies/tau-clock/mt5-csv.mjs");
  // a server on New York-close time (UTC+3 in EDT, UTC+2 in EST): two weeks around 2026-11-01
  const lines = ["<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>"], utc = [];
  const p2 = (n) => String(n).padStart(2, "0");
  for (let ms = Date.UTC(2026, 9, 26); ms < Date.UTC(2026, 10, 7); ms += 60_000) {
    const edt = ms < Date.UTC(2026, 10, 1, 6), brk = edt ? 21 : 22, d = new Date(ms), day = d.getUTCDay(), h = d.getUTCHours();
    if (h === brk || day === 6 || (day === 0 && h < brk + 1) || (day === 5 && h >= brk)) continue;
    const s = new Date(ms + (edt ? 3 : 2) * 3_600_000);
    lines.push(`${s.getUTCFullYear()}.${p2(s.getUTCMonth() + 1)}.${p2(s.getUTCDate())}\t${p2(s.getUTCHours())}:${p2(s.getUTCMinutes())}:00\t4000\t4001\t3999\t4000.5\t${100 + (ms / 60_000) % 7}\t0\t20`);
    utc.push(ms / 60_000);
  }
  const out = parseMt5Csv(lines.join("\r\n"));
  assert.equal(out.rows.length, utc.length);
  assert.deepEqual(out.rows.map((r) => r[0]), utc);
  assert.ok(out.weeks.every((w) => w.break_hour === 0));
  assert.equal(out.rows[0][2], 100 + utc[0] % 7);
});
