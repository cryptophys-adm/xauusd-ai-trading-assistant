import test from "node:test";
import assert from "node:assert/strict";
import { QUANT_DATASET_SCHEMA, validateQuantBars, buildDatasetManifest, verifyNoLookahead } from "../src/quant-dataset.mjs";

const M15_MS = 15 * 60_000;

function makeBars(startIso, count, { skipIndices = new Set(), startPrice = 2650 } = {}) {
  const startMs = Date.parse(startIso);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    if (skipIndices.has(i)) continue;
    const tMs = startMs + i * M15_MS;
    const o = startPrice + i * 0.25;
    out.push({
      time: Math.floor(tMs / 1000),
      open_time: new Date(tMs).toISOString(),
      close_time: new Date(tMs + M15_MS).toISOString(),
      open: o,
      high: o + 1.2,
      low: o - 0.8,
      close: o + 0.5,
      volume: 100 + i
    });
  }
  return out;
}

test("Q1: validateQuantBars enforces closed-candle settle window, dedupe, OHLC validity, and hole detection", async () => {
  // Monday 2026-11-16T08:00:00Z.. with one hole (index 2 skipped), one duplicate, one invalid OHLC, one forming bar
  const base = makeBars("2026-11-16T08:00:00Z", 6, { skipIndices: new Set([2]) });
  const duplicate = { ...base[0] };
  const invalid = { ...base[1], high: base[1].low - 1 };
  const lastCloseMs = Date.parse(base.at(-1).close_time);
  // Set asOfMs so the last bar closed only 30s ago (< 60s settleSeconds) and is treated as forming
  const asOfMs = lastCloseMs + 30_000;

  const res = validateQuantBars([duplicate, invalid, ...base], { timeframe: "M15", asOfMs, settleSeconds: 60 });
  assert.equal(res.bars.length, 4, "5 original - 1 forming; invalid and duplicate excluded");
  assert.equal(res.stats.invalid_dropped, 1);
  assert.equal(res.stats.duplicates_dropped, 1);
  assert.equal(res.stats.forming_excluded, 1);
  assert.equal(res.stats.holes_count, 1);
  assert.equal(res.stats.holes[0].missing_bars, 1);

  const m1 = await buildDatasetManifest({ symbol: "XAUUSD", brokerSource: "mt5:oanda_global-live-1:XAUUSD.SML", timeframe: "M15", bars: base, asOfMs });
  const m2 = await buildDatasetManifest({ symbol: "XAUUSD", brokerSource: "mt5:oanda_global-live-1:XAUUSD.SML", timeframe: "M15", bars: [...base].reverse(), asOfMs });
  assert.equal(m1.schema, QUANT_DATASET_SCHEMA);
  assert.equal(m1.closed_only, true);
  assert.equal(m1.bar_count, 4);
  assert.match(m1.dataset_sha256, /^[a-f0-9]{64}$/);
  assert.equal(m1.dataset_sha256, m2.dataset_sha256, "manifest hash is invariant to input row order");
});

test("Q1: validateQuantBars does not flag weekend closures as holes", () => {
  // Friday 2026-11-20 21:45 UTC (16:45 NY, just before Friday 17:00 NY close) -> Sunday 2026-11-22 23:00 UTC (18:00 NY reopen)
  const fri = {
    open_time: "2026-11-20T21:45:00.000Z",
    close_time: "2026-11-20T22:00:00.000Z",
    open: 2680, high: 2682, low: 2679, close: 2681, volume: 50
  };
  const sun = {
    open_time: "2026-11-22T23:00:00.000Z",
    close_time: "2026-11-22T23:15:00.000Z",
    open: 2681, high: 2683, low: 2680, close: 2682, volume: 60
  };
  const res = validateQuantBars([fri, sun], { timeframe: "M15", asOfMs: Date.parse("2026-11-23T00:00:00Z") });
  assert.equal(res.bars.length, 2);
  assert.equal(res.stats.holes_count, 0);
});

test("Q1: verifyNoLookahead passes causal series and catches future leakage", () => {
  const bars = makeBars("2026-11-16T08:00:00Z", 30);
  const causalSma3 = (series) => series.map((_, i) => {
    if (i < 2) return null;
    return (series[i].close + series[i - 1].close + series[i - 2].close) / 3;
  });
  const pass = verifyNoLookahead(bars, causalSma3, { warmup: 5 });
  assert.equal(pass.passed, true);
  assert.equal(pass.checked, 25);
  assert.equal(pass.mismatches.length, 0);

  const leakyCenteredAvg = (series) => series.map((b, i) => {
    const next = series[i + 1]?.close ?? b.close;
    return (b.close + next) / 2;
  });
  const fail = verifyNoLookahead(bars, leakyCenteredAvg, { warmup: 5, checkpoints: [10, 15] });
  assert.equal(fail.passed, false);
  assert.equal(fail.mismatches.length, 2);
});

test("Q1b (#720 review): a declared later close_time keeps a still-open bar out; a gap is judged on its trading time", () => {
  // a 15m bar opened at 08:00 that declares its close at 08:30: at 08:20 it is still open
  const bar = makeBars("2026-11-16T08:00:00Z", 1)[0];
  const late = { ...bar, close_time: "2026-11-16T08:30:00.000Z" };
  const atMid = Date.parse("2026-11-16T08:20:00Z");
  assert.equal(validateQuantBars([late], { timeframe: "M15", asOfMs: atMid, settleSeconds: 0 }).bars.length, 0, "not closed at its own close time");
  assert.equal(validateQuantBars([late], { timeframe: "M15", asOfMs: Date.parse("2026-11-16T08:31:00Z"), settleSeconds: 0 }).bars.length, 1);

  // Friday 10:00 to Monday 10:00: the weekend is excused, Friday 10:15-21:00 and Monday 00:00-09:45 are not
  const fri = makeBars("2026-11-20T10:00:00Z", 1), mon = makeBars("2026-11-23T10:00:00Z", 1);
  const gap = validateQuantBars([...fri, ...mon], { timeframe: "M15", asOfMs: Date.parse("2026-11-23T12:00:00Z") });
  assert.equal(gap.stats.holes.length, 1, "a gap across the weekend that also misses trading hours is a hole");
  assert.ok(gap.stats.holes[0].missing_bars > 40, JSON.stringify(gap.stats.holes[0]));
  // Friday's last bar before the close and Monday's first after the reopen: only the pause between them, no hole
  const friLast = makeBars("2026-11-20T21:45:00Z", 1), monFirst = makeBars("2026-11-22T23:00:00Z", 1);
  assert.deepEqual(validateQuantBars([...friLast, ...monFirst], { timeframe: "M15", asOfMs: Date.parse("2026-11-23T12:00:00Z") }).stats.holes, []);
});
