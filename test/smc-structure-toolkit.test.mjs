// The SMC Toolkit profile (owner 2026-12-02, after comparing /#/structure 5m with a price action toolkit's premium /
// discount): SMC_V1 stays main's SMC_DEFAULTS byte for byte; SMC_TOOLKIT (internal 5, a 50-bar trailing swing leg for
// P/E/D, 500 analysed bars) is read by the view only; structureEvents is one forward pass with main's output; the view
// re-bases what it draws to the newest 160 bars. Pure, no network, no KV/D1.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  SMC_DEFAULTS, SMC_TOOLKIT, SMC_V1, SMC_VIEW_BARS, analyzeBars, analyzeSmc, knownPivots, pivotTracker, premiumDiscount,
  smcBars, structureEvents, swingKOf, trailingLeg
} from "../src/smc-structure.mjs";
import { SMC_CHARTS, SMC_VIEW_PROFILE, readSmcStructureView, smcChart, smcProfileInfo } from "../src/smc-structure-view.mjs";
import { NOW as SEED_NOW, legBars, smcSeries, smcSeriesV1 } from "./support/nexus-smc-seed.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const NOW = Date.UTC(2026, 11, 2, 4, 0, 0), BASE = 2600;

/** A seeded random walk of `n` closed bars of `intervalS`, the last one closing at `endMs`. */
function walk(n, intervalS = 900, endMs = NOW - 900_000, seed = 7, step = 4) {
  let s = seed, p = 0;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const close = endMs - (n - 1 - i) * intervalS * 1000;
    const o = p; p += (rnd() - 0.5) * step;
    const h = Math.max(o, p) + rnd() * 1.5, l = Math.min(o, p) - rnd() * 1.5;
    out.push({ open_time: new Date(close - intervalS * 1000).toISOString(), close_time: new Date(close).toISOString(), open: BASE + o, high: BASE + h, low: BASE + l, close: BASE + p, volume: 50 + i, src: "mt5" });
  }
  return out;
}

/** Bars from closes (offsets from BASE): each opens at the previous close, wicks 0.1 beyond the body. 15m, oldest first. */
function fromCloses(closes) {
  const T0 = Date.parse("2026-11-20T00:00:00Z"), M15 = 900_000;
  return closes.map((c, i) => {
    const o = i ? closes[i - 1] : c;
    return { open_time: new Date(T0 + i * M15).toISOString(), close_time: new Date(T0 + (i + 1) * M15).toISOString(), open: BASE + o, high: BASE + Math.max(o, c) + 0.1, low: BASE + Math.min(o, c) - 0.1, close: BASE + c, volume: 100, src: "mt5" };
  });
}

/**
 * The owner's case: a range (bars 0..59), a spike to a 50-bar swing high (60), a decline into a 50-bar swing low (120),
 * a 60-point rally (121..180) and a 13-bar pause at its top (181..193) whose 5-bar pivots are all V1 sees.
 */
const PAUSE = [48, 46, 44.5, 45.5, 47.5, 48.5, 47, 45, 44, 45.5, 47.5, 48, 47];
function ownerCase() {
  const closes = [];
  for (let i = 0; i < 60; i += 1) closes.push(0.5 * Math.sin(i));
  closes.push(8);
  for (let i = 61; i <= 120; i += 1) closes.push(8 - (18 * (i - 60)) / 60);
  for (let i = 121; i <= 180; i += 1) closes.push(i - 130);
  closes.push(...PAUSE);
  return closes;
}
/** The owner's case, then a decline to a higher low at 223 (25) and a rally to 60 by bar 278 (a new 50-bar swing low at 273). */
function ownerCaseLonger() {
  const closes = ownerCase();
  for (let i = 194; i <= 223; i += 1) closes.push(47 + ((25 - 47) * (i - 193)) / 30);
  for (let i = 224; i <= 290; i += 1) closes.push(Math.min(60, 25 + (35 * (i - 223)) / 55));
  return closes;
}

/** Main's structureEvents (f37ed56), copied as the reference: knownPivots(b, t, k) re-derived for every t (O(n^2)). */
function structureEventsMain(b, { k, tier }) {
  const events = [];
  let trend = null, top = null, btm = null;
  let prevHighs = [], prevLows = [];
  for (let t = 0; t < b.length; t += 1) {
    const piv = knownPivots(b, t, k);
    const highs = piv.filter((p) => p.t === "H"), lows = piv.filter((p) => p.t === "L");
    const lastH = highs.at(-1), lastL = lows.at(-1);
    if (lastH && (!top || top.i !== lastH.i || top.p !== lastH.p)) top = { i: lastH.i, p: lastH.p, crossed: false };
    if (lastL && (!btm || btm.i !== lastL.i || btm.p !== lastL.p)) btm = { i: lastL.i, p: lastL.p, crossed: false };
    prevHighs = highs; prevLows = lows;
    const c = b[t].c;
    const ev = (pivot, direction, kind) => events.push({ tier, kind, direction, price: pivot.p, pivot_idx: pivot.i, pivot_time: b[pivot.i].t ?? null, break_idx: t, break_time: b[t].t ?? null });
    if (top && !top.crossed && t > top.i && c > top.p) {
      top.crossed = true;
      if (trend === "down") {
        const failed = prevLows.length >= 2 && prevLows.at(-1).p > prevLows.at(-2).p;
        ev(top, 1, failed ? "CHoCH+" : "CHoCH");
      } else ev(top, 1, "BOS");
      trend = "up";
    }
    if (btm && !btm.crossed && t > btm.i && c < btm.p) {
      btm.crossed = true;
      if (trend === "up") {
        const failed = prevHighs.length >= 2 && prevHighs.at(-1).p < prevHighs.at(-2).p;
        ev(btm, -1, failed ? "CHoCH+" : "CHoCH");
      } else ev(btm, -1, "BOS");
      trend = "down";
    }
  }
  return { events, trend };
}

test("TK-1. profiles: SMC_V1 is SMC_DEFAULTS (main's values, the same frozen object); SMC_TOOLKIT spreads it with internal 5, a 50-bar swing, 500 bars", () => {
  assert.equal(SMC_V1, SMC_DEFAULTS);
  assert.ok(Object.isFrozen(SMC_V1) && Object.isFrozen(SMC_TOOLKIT));
  assert.deepEqual(SMC_V1, {
    internalK: 2, swingK: 5, atrPeriod: 14, eqTolAtr: 0.12, eqMinGap: 3, pedBand: 0.05, obWickAtr: 1.5, obMaxActive: 4, obMaxBreakers: 3,
    fvgMinAtr: 0.15, fvgMaxPerSide: 8, sweepWickRatio: 0.35, maxSweeps: 12
  });
  assert.deepEqual(SMC_TOOLKIT, { ...SMC_V1, internalK: 5, swingLookback: 50, analyzeBars: 500 });
  assert.equal(swingKOf(SMC_V1), 5);
  assert.equal(swingKOf(SMC_TOOLKIT), 50, "the Toolkit's swing tier never reads swingK");
  assert.equal(SMC_VIEW_PROFILE, SMC_TOOLKIT);
  assert.deepEqual(smcProfileInfo(), { name: "toolkit", internal_k: 5, swing_lookback: 50, analysis_bars: 500, drawn_bars: 160 });
  assert.deepEqual(smcProfileInfo(SMC_V1), { name: "v1", internal_k: 2, swing_lookback: 5, analysis_bars: 160, drawn_bars: 160 });
  // Every default is V1: the same answer with and without the profile named.
  const b = smcBars(walk(300), { maxBars: Infinity });
  assert.deepEqual(analyzeBars(b), analyzeBars(b, { opts: SMC_V1 }));
  assert.deepEqual(premiumDiscount(b), premiumDiscount(b, SMC_V1));
  assert.ok(!("start_idx" in premiumDiscount(b)), "V1's range carries no Toolkit field");
});

test("TK-2. structureEvents is one forward pass with main's output: parity with main's O(n^2) function for k 2, 5 and 50 (random walks, the smc seeds)", () => {
  const inputs = [];
  for (const [n, seed, step] of [[300, 3, 4], [420, 7, 4], [500, 11, 6], [500, 29, 2], [600, 41, 8]]) inputs.push([`walk ${n}/${seed}`, smcBars(walk(n, 900, NOW - 900_000, seed, step), { maxBars: Infinity })]);
  for (const [k, c] of Object.entries(smcSeries())) inputs.push([`seed ${k}`, smcBars(c, { now: SEED_NOW, maxBars: 500 })]);
  for (const [k, c] of Object.entries(smcSeriesV1())) inputs.push([`seed v1 ${k}`, smcBars(c, { now: SEED_NOW, maxBars: SMC_VIEW_BARS })]);
  inputs.push(["owner case", smcBars(fromCloses(ownerCaseLonger()), { maxBars: Infinity })]);
  let events = 0;
  for (const [name, b] of inputs) {
    for (const k of [2, 5, 50]) {
      for (const tier of ["internal", "swing"]) {
        const got = structureEvents(b, { k, tier }), want = structureEventsMain(b, { k, tier });
        assert.deepEqual(got, want, `${name} k ${k} ${tier}`);
        events += got.events.length;
      }
    }
  }
  assert.ok(events > 500, `the parity covers real events (${events})`);
  // The tracker is knownPivots, bar by bar.
  const b = inputs[1][1];
  for (const k of [2, 5, 50]) {
    const step = pivotTracker(b, k);
    for (let t = 0; t < b.length; t += 1) assert.deepEqual(step(t), knownPivots(b, t, k), `k ${k} t ${t}`);
  }
});

test("TK-3. the owner's case: a 13-bar pause at the top of a 60-point rally never resets Discount from the 50-bar swing low", () => {
  const b = smcBars(fromCloses(ownerCase()), { maxBars: Infinity });
  assert.equal(b.length, 194);
  const tk = premiumDiscount(b, SMC_TOOLKIT);
  assert.ok(tk);
  assert.equal(tk.swing_low, BASE - 10.1, "the leg's low is the 50-bar swing low at 120");
  assert.equal(tk.low_idx, 120);
  assert.equal(tk.swing_high, BASE + 50.1, "the leg's high trailed the rally to its top");
  assert.equal(tk.high_idx, 180);
  assert.ok(Math.abs(tk.range - 60.2) < 1e-9);
  assert.equal(tk.location, "premium");
  assert.ok(tk.pct_in_range > 0.9, `${tk.pct_in_range}`);
  assert.equal(tk.start_idx, 120);
  assert.equal(tk.lookback, 50);
  // V1 (5-bar swings) reads the pause only: a range of about 6 points, equilibrium (the owner's "equilibrium 49%").
  const v1 = premiumDiscount(b);
  assert.ok(v1.range < 7, `${v1.range}`);
  assert.equal(v1.location, "equilibrium");
  // Every bar of the pause reads the same leg low; none of the pause's own pivots resets it.
  for (let t = 181; t < b.length; t += 1) {
    const r = premiumDiscount(b.slice(0, t + 1), SMC_TOOLKIT);
    assert.equal(r.swing_low, BASE - 10.1, `bar ${t}`);
    assert.notEqual(r.location, "discount", `bar ${t}`);
  }
});

test("TK-4. the trailing high and low extend with price and reset only when a new 50-bar swing on that side is confirmed (at i + 50)", () => {
  const b = smcBars(fromCloses(ownerCaseLonger()), { maxBars: Infinity });
  const leg = (t) => trailingLeg(b.slice(0, t + 1), 50);
  // Before the 50-bar low at 120 is confirmed (bar 170) there is no leg; from 170 on there is.
  assert.equal(leg(169), null);
  assert.equal(leg(170).low, BASE - 10.1);
  // On the rally the high trails each new high (the swing high at 60 was 8.1).
  for (let t = 171; t <= 180; t += 1) {
    const maxHigh = Math.max(...b.slice(60, t + 1).map((x) => x.h));
    assert.deepEqual([leg(t).high, leg(t).high_idx], [maxHigh, t], `bar ${t}`);
  }
  // The decline to 25 (bars 194..223) is not a swing low yet: the leg's low stays the old one through bar 272 ...
  for (let t = 194; t <= 272; t += 1) assert.equal(leg(t).low, BASE - 10.1, `bar ${t}`);
  // ... and resets to the new swing low at 223 exactly when it is confirmed, 50 bars later.
  assert.deepEqual([leg(273).low, leg(273).low_idx], [BASE + 24.9, 223]);
  // The top at 180 is confirmed as a swing high at 230 (the same price), then the new rally extends it bar by bar.
  assert.equal(leg(262).high, BASE + 50.1);
  for (let t = 264; t <= 278; t += 1) assert.equal(leg(t).high, b[t].h, `bar ${t}`);
  // The same through premiumDiscount (one pass over the whole series).
  const r = premiumDiscount(b, SMC_TOOLKIT);
  assert.deepEqual([r.swing_low, r.swing_high], [BASE + 24.9, Math.max(...b.slice(224).map((x) => x.h))]);
});

test("TK-5. the view analyses up to 500 closed bars and draws the newest 160; every drawn index is re-based; the range is the analysis's, trimmed or not", async () => {
  const series = smcSeries();
  const v = await readSmcStructureView({ SMC_STRUCTURE_MODE: "record", SIGNAL_CACHE: { async get(k) { return series[k] ? JSON.stringify({ candles: series[k] }) : null; } } }, { now: SEED_NOW });
  assert.deepEqual(v.profile, { name: "toolkit", internal_k: 5, swing_lookback: 50, analysis_bars: 500, drawn_bars: 160 });
  const r2 = (x) => Math.round(x * 100) / 100;
  let dropped = 0, clamped = 0;
  for (const c of SMC_CHARTS) {
    const ch = v.charts[c.tf];
    const b = smcBars(series[`market-data:v2:series:OANDA:XAUUSD|${c.interval}`], { now: SEED_NOW, maxBars: 500 });
    const off = b.length - SMC_VIEW_BARS;
    assert.deepEqual([ch.bars, ch.analysed_bars, ch.ohlcv.length, off], [160, 500, 160, 340], c.label);
    const a = analyzeBars(b, { timeframe: c.label, opts: SMC_TOOLKIT });
    const times = ch.ohlcv.map((x) => x.time);
    const at = (i) => times[i - off];
    // Re-based: a drawn object's time is ohlcv[i - off]; what starts earlier is clamped to ohlcv[0] or dropped.
    assert.deepEqual(ch.structure.map((e) => [e.break_time, e.pivot_time]), a.structure.filter((e) => e.break_idx >= off).map((e) => [at(e.break_idx), at(Math.max(off, e.pivot_idx))]), c.label);
    assert.deepEqual(ch.sweeps.map((s) => s.time), a.sweeps.filter((s) => s.bar_idx >= off).map((s) => at(s.bar_idx)));
    assert.deepEqual(ch.eq_pools.map((p) => [p.first_time, p.last_time, p.from_edge === true]), a.eq_pools.filter((p) => p.last_idx >= off).map((p) => [at(Math.max(off, p.first_idx)), at(p.last_idx), p.first_idx < off]));
    assert.deepEqual(ch.order_blocks.map((o) => [o.origin_time, o.break_time, o.from_edge === true]), a.order_blocks.map((o) => [at(Math.max(off, o.origin_idx)), at(Math.max(off, o.break_idx)), o.origin_idx < off]));
    assert.deepEqual(ch.breakers.map((o) => [o.breaker_time, o.from_edge === true]), a.breakers.map((o) => [at(Math.max(off, o.breaker_idx)), o.breaker_idx < off]));
    assert.deepEqual(ch.fvgs.map((f) => [f.born_time, f.from_edge === true]), a.fvgs.map((f) => [at(Math.max(off, f.born_idx)), f.born_idx < off]));
    dropped += a.structure.length - ch.structure.length + a.sweeps.length - ch.sweeps.length + a.eq_pools.length - ch.eq_pools.length;
    clamped += [...ch.eq_pools, ...ch.order_blocks, ...ch.breakers, ...ch.fvgs].filter((x) => x.from_edge).length + (ch.range?.from_edge ? 1 : 0);
    // The range is the whole analysis's (500 bars), never the drawn window's.
    assert.ok(a.range, c.label);
    assert.deepEqual([ch.range.swing_high, ch.range.swing_low, ch.range.mid, ch.range.location, ch.range.pct_in_range], [r2(a.range.swing_high), r2(a.range.swing_low), r2(a.range.mid), a.range.location, a.range.pct_in_range], c.label);
    assert.equal(ch.range.start_time, at(Math.max(off, a.range.start_idx)));
    assert.equal(ch.range.from_edge === true, a.range.start_idx < off);
    assert.deepEqual(ch.reading.range_location, a.range.location);
  }
  assert.ok(dropped > 0 && clamped > 0, `the seed exercises both (dropped ${dropped}, clamped ${clamped})`);
  // Trimming the input to the drawn bars would change the range (the 5m leg's swings lie before the window): the view never does.
  const b5 = smcBars(series["market-data:v2:series:OANDA:XAUUSD|5m"], { now: SEED_NOW, maxBars: 500 });
  assert.notDeepEqual(premiumDiscount(b5.slice(-SMC_VIEW_BARS), SMC_TOOLKIT), premiumDiscount(b5, SMC_TOOLKIT));
  // The 5m leg: the Toolkit spans the whole leg (premium); V1 on the drawn bars spans the pause.
  const r5 = v.charts["5"].range;
  assert.equal(r5.location, "premium");
  assert.ok(r5.swing_high - r5.swing_low > 55, `${r5.swing_high - r5.swing_low}`);
  assert.ok(premiumDiscount(b5.slice(-SMC_VIEW_BARS)).range < 10, "V1 reads the last 5-bar pivots");
  assert.equal(legBars().length, 500);
});

test("TK-6. closed bars only, per chart on the 500-bar input: a bar still open, or added after the read time, changes nothing; no lookahead in the Toolkit's events or leg", async () => {
  for (const c of SMC_CHARTS) {
    const key = `market-data:v2:series:OANDA:XAUUSD|${c.interval}`;
    const closed = walk(520, c.interval_s, NOW - c.interval_s * 1000, c.interval_s % 89);
    const open = { ...walk(1, c.interval_s, NOW + c.interval_s * 1000 - 1000, 5)[0], high: BASE + 900, low: BASE - 900 };
    const later = [1, 2, 3].map((i) => ({ ...walk(1, c.interval_s, NOW + i * c.interval_s * 1000, 9)[0], high: BASE + 900, low: BASE - 900 }));
    const view = async (candles) => (await readSmcStructureView({ SMC_STRUCTURE_MODE: "on", SIGNAL_CACHE: { async get(k) { return k === key ? JSON.stringify({ candles }) : null; } } }, { now: NOW })).charts[c.tf];
    const base = await view(closed);
    assert.equal(base.analysed_bars, 500, c.label);
    assert.deepEqual(await view([...closed, open]), base, `${c.label}: the forming bar is not read`);
    assert.deepEqual(await view([...closed, open, ...later]), base, `${c.label}: bars after now are not read`);
    assert.deepEqual(smcChart(closed, c, { now: NOW }), base);
  }
  // An event found on bars 0..m is the same on the whole series; the leg at m reads bars 0..m only.
  const all = walk(500, 900, NOW - 900_000, 13);
  const full = analyzeSmc(all, { maxBars: 500, opts: SMC_TOOLKIT });
  assert.ok(full.structure.filter((e) => e.tier === "swing").length > 0, "the 50-bar swing tier breaks on a 500-bar walk");
  const strip = (es) => es.map(({ pivot_time, break_time, ...e }) => e);
  for (const m of [200, 320, 450]) {
    const prefix = analyzeSmc(all.slice(0, m), { maxBars: 500, opts: SMC_TOOLKIT });
    assert.deepEqual(strip(prefix.structure), strip(full.structure.filter((e) => e.break_idx < m)), `bars 0..${m - 1}`);
    const spiked = [...all.slice(0, m), { ...all[m], high: BASE + 900, low: BASE - 900 }];
    assert.deepEqual(analyzeSmc(spiked, { maxBars: 500, opts: SMC_TOOLKIT }).structure.filter((e) => e.break_idx < m), prefix.structure);
  }
});

/**
 * The studies and the confirm code stay on V1 (reproducibility; the open quant PRs measured with it): every
 * scripts/*study*.mjs and src/smc-confirm*.mjs (also files that land later) names its profile at each call of
 * premiumDiscount / analyzeBars / analyzeSmc / studyEvents, never imports SMC_TOOLKIT, and defaults `opts` to SMC_V1
 * (or main's SMC_DEFAULTS, the same object). structureEvents has no default k, so each call must pass its pivot `k`
 * (pinned by value, e.g. src/smc-confirm.mjs's SMC_CONFIRM_TIER_K, or from a named profile).
 */
const SCANNED = /\b(premiumDiscount|structureEvents|analyzeBars|analyzeSmc|studyEvents)\s*\(/g;
const PROFILE = /\bopts\b|\bSMC_V1\b|\bSMC_DEFAULTS\b/;
const PIVOT_K = /\{[^}]*\bk\b\s*(:|,|\})/;
function profileFindings(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const out = [];
  if (/\bSMC_TOOLKIT\b/.test(text)) out.push("SMC_TOOLKIT");
  for (const m of text.matchAll(/\bopts\s*=\s*([A-Za-z_$][\w$.]*)/g)) if (!["SMC_V1", "SMC_DEFAULTS"].includes(m[1])) out.push(`opts defaults to ${m[1]}`);
  for (const m of text.matchAll(SCANNED)) {
    let depth = 1, j = m.index + m[0].length;
    for (; j < text.length && depth > 0; j += 1) { if (text[j] === "(") depth += 1; else if (text[j] === ")") depth -= 1; }
    const args = text.slice(m.index + m[0].length, j - 1);
    const named = m[1] === "structureEvents" ? PIVOT_K.test(args) || PROFILE.test(args) : PROFILE.test(args);
    if (!named) out.push(`${m[1]}(${args.trim().slice(0, 60)}) without a profile`);
  }
  return out;
}

test("TK-7. studies and confirm code name their profile (V1) and never import SMC_TOOLKIT: scripts/*study*.mjs and src/smc-confirm*.mjs, today's and later ones", () => {
  // The scan itself.
  assert.deepEqual(profileFindings("premiumDiscount(b, opts); structureEvents(b, { k: opts.swingK, tier: 'swing' }); studyEvents(b, SMC_V1); analyzeSmc(c, { now, opts });"), []);
  assert.deepEqual(profileFindings("// premiumDiscount(b) in a comment\nconst x = 1;"), []);
  assert.equal(profileFindings("premiumDiscount(b);").length, 1);
  // structureEvents takes its pivot k explicitly (no default): a pinned k passes, a call without one does not.
  assert.deepEqual(profileFindings("structureEvents(b, { k: 2, tier: 'internal' }); structureEvents(b, { k, tier: rule.tier });"), []);
  assert.equal(profileFindings("structureEvents(b, { tier: 'internal' });").length, 1);
  assert.equal(profileFindings("structureEvents(b);").length, 1);
  assert.equal(profileFindings("analyzeBars(b, { timeframe: tf });").length, 1);
  assert.equal(profileFindings("x.studyEvents(b)").length, 1);
  assert.deepEqual(profileFindings('import { SMC_TOOLKIT } from "../src/smc-structure.mjs";'), ["SMC_TOOLKIT"]);
  assert.deepEqual(profileFindings("export function f(b, opts = SMC_V1) {}"), []);
  assert.deepEqual(profileFindings("export function f(b, { opts = PROFILE_X } = {}) {}"), ["opts defaults to PROFILE_X"]);
  // The files (a glob: files that land later are scanned too).
  const files = [
    ...readdirSync(new URL("../scripts/", import.meta.url)).filter((f) => /study.*\.mjs$/.test(f)).map((f) => `scripts/${f}`),
    ...readdirSync(new URL("../src/", import.meta.url)).filter((f) => /^smc-confirm.*\.mjs$/.test(f)).map((f) => `src/${f}`)
  ];
  assert.ok(files.includes("scripts/smc-structure-study.mjs"), files.join(", "));
  for (const f of files) assert.deepEqual(profileFindings(read(f)), [], f);
  // The SMC study pins SMC_V1 by name: the import, the defaults, and the CLI's call.
  const study = read("scripts/smc-structure-study.mjs");
  assert.match(study, /import \{ SMC_V1, [^}]*\} from "\.\.\/src\/smc-structure\.mjs";/);
  assert.match(study, /export function studyEvents\(b, opts = SMC_V1\)/);
  assert.match(study, /opts = SMC_V1, study = STUDY_DEFAULTS \} = \{\}\)/);
  assert.match(study, /buildExperiment\(b, \{ input, timeframe: [^}]*, opts: SMC_V1 \}\)/);
});

test("TK-8. only the view, the SMC zone-ahead check and KEY_LEVEL_SET read the Toolkit; Omega never imports the core", () => {
  const src = readdirSync(new URL("../src/", import.meta.url)).filter((f) => /\.(mjs|ts)$/.test(f));
  const code = (f) => read(`src/${f}`).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const users = src.filter((f) => /\bSMC_TOOLKIT\b|SMC_VIEW_PROFILE/.test(code(f)));
  // PR-RFC2b-SMC (SMC_ZONE_AHEAD_MODE, the orchestrator's brief: "from analyzeSmc, the SMC_TOOLKIT profile used by the
  // Structure view"): smc-zone-ahead.mjs reads the view's own profile so its OBs are the ones the Structure page draws.
  // It is the only other reader, and only it imports the core for the Decision Engine (decision-engine.mjs never does).
  // KEY_LEVEL_SET (src/key-level-set.mjs; owner 2026-12-04: "Key Level terlalu noise, kita akan ubah hanya key level
  // supply/demmand yang sesuai SMC dan ICT saja yang akan ditampilkan di omega dan posting cta. sekaligus menjadi referensi
  // dan target posisi decision/signal/omega"): the Key Level set's SMC/ICT zones are the Structure view's own, so under
  // smc_ict the Decision Engine reads them; Omega reads them only through the signal's key_levels (no import below).
  // MS2 (src/market-structure.mjs latestStructureEvent, owner 2026-12-04 "kenapa tidak ada market structure di key level ?"):
  // each chart's latest SMC event for the display strip and the public analysis, on the view's own profile; display only.
  // PR-AL0 (src/algo-structure-frame.mjs, #903): unwired canonical single-pass frame for Algo Labs, on the view's own profile.
  assert.deepEqual(users.sort(), ["algo-structure-frame.mjs", "key-level-set.mjs", "market-structure.mjs", "smc-structure-view.mjs", "smc-structure.mjs", "smc-zone-ahead.mjs"]);
  const importers = src.filter((f) => /from "\.\/smc-structure(-view)?\.mjs"/.test(read(`src/${f}`)));
  // index.ts imports the view (its read route) only; smc-confirm.mjs (SMC_CONFIRM_MODE, #794) imports the pure core and
  // pins its pivot k by value to V1 (TK-7 scans it); harmonic-prz-levels.mjs (PR-RFC2b, xauusd#798: the 15m CHoCH+ of a
  // PRZ's microstructure) calls analyzeSmc on its V1 defaults, never with a profile; ict-setup.mjs (ICT_SETUP_MODE) imports
  // the pure core pinned to SMC_V1, never the Toolkit (the users check above).
  assert.deepEqual(importers.sort(), ["algo-structure-frame.mjs", "harmonic-prz-levels.mjs", "ict-setup.mjs", "index.ts", "key-level-set.mjs", "market-structure.mjs", "mss-witness.mjs", "smc-confirm.mjs", "smc-structure-view.mjs", "smc-zone-ahead.mjs", "trend-continuation.mjs"]);
  assert.match(read("src/algo-structure-frame.mjs"), /import \{ SMC_TOOLKIT, smcBars, analyzeBars \} from "\.\/smc-structure\.mjs";/);
  // trend-continuation.mjs (TC1, TREND_CONTINUATION_MODE) imports the pure core as smc-confirm.mjs does (smcConfirm5m's own
  // events, the rule's pinned k), never the Toolkit.
  assert.match(read("src/trend-continuation.mjs"), /import \{ smcBars, structureEvents \} from "\.\/smc-structure\.mjs";/);
  assert.match(read("src/market-structure.mjs"), /import \{ SMC_TOOLKIT, analyzeBars, smcBars \} from "\.\/smc-structure\.mjs";/);
  assert.match(read("src/key-level-set.mjs"), /import \{ smcBars, analyzeBars, SMC_TOOLKIT \} from "\.\/smc-structure\.mjs";/);
  for (const f of ["omega-engine.mjs", "omega-broker.mjs", "position-manager.mjs", "ea-signal.mjs", "limit-council.mjs"]) assert.doesNotMatch(read(`src/${f}`), /smc-structure|key-level-set|algo-structure-frame/, f);
  // mss-witness.mjs (MSS_WITNESS_MODE) reads the pure core pinned to SMC_V1 too, never the Toolkit.
  assert.match(read("src/mss-witness.mjs"), /import \{ SMC_V1, smcBars, analyzeBars \} from "\.\/smc-structure\.mjs";/);
  assert.match(read("src/ict-setup.mjs"), /import \{ SMC_V1, smcBars, analyzeBars, atrAt, wickSweep, knownPivots \} from "\.\/smc-structure\.mjs";/);
  assert.match(read("src/smc-zone-ahead.mjs"), /import \{ SMC_TOOLKIT, analyzeBars, smcBars \} from "\.\/smc-structure\.mjs";/);
  assert.match(read("src/harmonic-prz-levels.mjs"), /import \{ analyzeSmc \} from "\.\/smc-structure\.mjs";/);
  assert.match(read("src/harmonic-prz-levels.mjs"), /analyzeSmc\(m15Candles, \{ timeframe: "15m", now \}\)/, "V1: no opts");
  assert.match(read("src/smc-confirm.mjs"), /import \{ smcBars, structureEvents \} from "\.\/smc-structure\.mjs";/);
  assert.match(read("src/index.ts"), /import \{ readSmcStructureView \} from "\.\/smc-structure-view\.mjs";/);
  for (const f of src.filter((x) => /^(decision-engine|omega-)/.test(x))) assert.doesNotMatch(read(`src/${f}`), /smc-structure/, f);
});
