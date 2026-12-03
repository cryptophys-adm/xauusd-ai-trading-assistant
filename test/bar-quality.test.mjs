// Thin-bar guard (the orchestrator 2026-12-01; per-value design approved 2026-12-02): the writer marks a bar built from
// too few of its bucket's minutes `partial`, and the readers refuse only the values that read a gap or a partial bar.
// The shape of 2026-12-01 (the feed terminal down 00:31-13:10Z): the 00:00 4h bucket partial (31 minutes), 04:00 and
// 08:00 missing, 12:00 partial (from 13:10).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bucketQuality, gapBetween, withGaps, stepFlaw, barMsOfKey, BAR_MIN_COVERAGE } from "../src/bar-quality.mjs";
import { withQuality } from "../market-data-ingestion/src/mt5-fallback.mjs";
import { aggregateCandles } from "../market-data-ingestion/src/derived-series.mjs";
import { buildCorrelations, closes, WINDOWS } from "../src/correlations.mjs";
import { marketContext, windowFlaw } from "../src/news-daily.mjs";
import { macroDriversLean } from "../src/decision-engine.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { goldPausedMsBetween } from "../src/market-hours.mjs";

const M = 60_000, H = 3_600_000, H4 = 4 * H;
const T0 = Date.parse("2026-12-01T00:00:00Z"); // a Tuesday: gold trades from 00:00Z
const minutes = (fromMs, toMs) => { const out = []; for (let t = fromMs; t < toMs; t += M) out.push(t); return out; };

test("TB-1. bucketQuality: whole, thin, late, across the daily break, and a closed bucket", () => {
  assert.deepEqual(bucketQuality(minutes(T0, T0 + H), T0, 3600), { partial: false, coverage: 1, late_ms: 0 });
  const thin = bucketQuality(minutes(T0, T0 + 31 * M), T0, 3600);
  assert.equal(thin.partial, true);
  assert.equal(thin.coverage, 0.52);
  const late = bucketQuality(minutes(T0 + 10 * M, T0 + H), T0, 3600);
  assert.equal(late.partial, true, "10 minutes late");
  assert.equal(late.late_ms, 10 * M);
  assert.equal(bucketQuality(minutes(T0 + 4 * M, T0 + H), T0, 3600).partial, false, "4 minutes late, 93% covered");
  // 2026-12-01 22:00Z is the daily break (17:00-18:00 New York, US standard time): a 4h bucket 20:00-24:00 trades 3 hours.
  const b = Date.parse("2026-12-01T20:00:00Z");
  const traded = [...minutes(b, b + 2 * H), ...minutes(b + 3 * H, b + 4 * H)];
  assert.deepEqual(bucketQuality(traded, b, 14_400), { partial: false, coverage: 1, late_ms: 0 }, "the break is not missing");
  // A bucket gold does not trade at all (Saturday) is never partial.
  assert.equal(bucketQuality([], Date.parse("2026-12-05T12:00:00Z"), 14_400).partial, false);
  assert.equal(BAR_MIN_COVERAGE, 0.8);
});

test("TB-2. the writer: 2026-12-01's 4h shape gives 00:00 and 12:00 partial, 04:00 and 08:00 missing, 16:00 whole", () => {
  const ms = [...minutes(T0, T0 + 31 * M), ...minutes(T0 + 13 * H + 10 * M, T0 + 20 * H)];
  const candles = ms.map((t, i) => ({ time: t / 1000, open: 2 + i * 1e-4, high: 2.1 + i * 1e-4, low: 1.9 + i * 1e-4, close: 2 + i * 1e-4, volume: null }));
  const bars = aggregateCandles(candles, { seconds: 14_400, sourceSeconds: 60, nowSec: (T0 + 21 * H) / 1000 })
    .map((c) => withQuality({ ...c, src: "mt5" }, ms, 14_400));
  assert.deepEqual(bars.map((b) => [b.open_time.slice(11, 16), b.partial === true, b.coverage ?? null]), [
    ["00:00", true, 0.13], ["12:00", true, 0.71], ["16:00", false, null]
  ]);
  assert.equal("partial" in bars[2], false, "a whole bar carries no new field");
});

test("TB-3. gaps are trading time only: the weekend and the daily break are not gaps", () => {
  assert.equal(gapBetween(T0 + 4 * H, T0 + 12 * H, H4), true, "04:00-08:00 missing");
  assert.equal(gapBetween(T0 + 4 * H, T0 + 8 * H, H4), false, "adjacent");
  const fri = Date.parse("2026-12-04T22:00:00Z"), sun = Date.parse("2026-12-07T03:00:00Z");
  assert.equal(gapBetween(fri, sun, H4), false, "the weekend is a pause");
  assert.equal(barMsOfKey("TVC:DXY|4h"), H4);
  assert.equal(barMsOfKey("TVC:USOIL|1h"), H);
  assert.equal(barMsOfKey("nonsense"), null);
  const s = withGaps([{ t: T0 + H4 }, { t: T0 + 2 * H4, partial: true }, { t: T0 + 4 * H4 }], H4);
  assert.deepEqual(s.map((b) => b.gap_before), [false, false, true]);
  assert.equal(stepFlaw(s, 0, 1), "partial");
  assert.equal(stepFlaw(s, 1, 2), "gap");
  assert.equal(stepFlaw(s, 0, 0), null);
  assert.equal(stepFlaw(s, -1, 0), "gap");
});

// A 4h series over many trading days with yesterday's shape near its end: partial 00:00, 04:00 and 08:00 missing,
// partial 12:00, then whole bars.
function series4h({ endMs, bars = 200, missing = [], partial = [] }) {
  const out = [];
  for (let k = bars; k >= 1; k--) {
    const close = endMs - (k - 1) * H4;
    if (goldPausedMsBetween(close - H4, close) >= H4) continue; // a bucket gold does not trade at all has no bar
    if (missing.includes(close)) continue;
    out.push({ t: close, close: 100 + Math.sin(k / 3) + k * 0.01, ...(partial.includes(close) ? { partial: true } : {}) });
  }
  return out;
}

test("TB-4. correlations: a change across the gap or at a partial end is refused with its reason; the 120-bar correlation keeps its clean pairs", () => {
  const end = T0 + 24 * H; // the 20:00 bar closes at 2026-12-02 00:00
  const shape = { missing: [T0 + 8 * H, T0 + 12 * H], partial: [T0 + 4 * H, T0 + 16 * H] }; // close times of 04:00/08:00 bars missing, 00:00/12:00 partial
  const gold = series4h({ endMs: end }).map(({ t, close }) => ({ t, close: close * 20 }));
  const dxy = series4h({ endMs: end, ...shape });
  const clean = series4h({ endMs: end });
  const out = buildCorrelations({ gold, assets: [{ spec: { id: "dxy", name: "DXY", symbol: "TVC:DXY", key: "TVC:DXY|4h", unit: "pct" }, series: dxy }, { spec: { id: "silver", name: "Silver", symbol: "OANDA:XAGUSD", key: "OANDA:XAGUSD|4h", unit: "pct" }, series: clean }] });
  const [d, s] = out.assets;
  assert.equal(d.change["1d"], null, "the 1d change reads across the 08:00 gap");
  assert.equal(d.change_refused["1d"], "gap");
  assert.ok(Number.isFinite(d.change["4h"]), "the last step (16:00 to 20:00) is clean");
  assert.ok(Number.isFinite(d.correlation.long), "the long correlation still has its clean pairs");
  assert.ok(d.correlation.long_n < s.correlation.long_n, "the pairs across the gap and the partial bars are left out");
  assert.ok(d.correlation.long_n >= 10);
  assert.deepEqual(d.quality, { partial_bars: 2, gaps: 1 });
  assert.equal("change_refused" in s, false, "a clean series is unchanged");
  assert.deepEqual(s.quality, { partial_bars: 0, gaps: 0 });
  // A change whose end is the partial bar is refused as partial.
  const atPartial = buildCorrelations({ gold: gold.filter((g) => g.t <= T0 + 16 * H), assets: [{ spec: { id: "dxy", name: "DXY", symbol: "TVC:DXY", key: "TVC:DXY|4h", unit: "pct" }, series: dxy.filter((b) => b.t <= T0 + 16 * H) }] });
  assert.equal(atPartial.assets[0].change_refused["4h"], "gap", "12:00 (partial) follows the missing 08:00");
  const partialLast = series4h({ endMs: end, partial: [end] });
  const pl = buildCorrelations({ gold, assets: [{ spec: { id: "dxy", name: "DXY", symbol: "TVC:DXY", key: "TVC:DXY|4h", unit: "pct" }, series: partialLast }] }).assets[0];
  assert.deepEqual([pl.change["4h"], pl.change_refused["4h"], pl.change_refused["1d"]], [null, "partial", "partial"], "the last bar is partial");
  // closes() keeps the pull adapter's mark.
  assert.deepEqual(closes({ candles: [{ close: 1, close_time: "2026-12-01T04:00:00Z", partial: true }, { close: 2, close_time: "2026-12-01T08:00:00Z" }] }, end), [{ t: T0 + 4 * H, close: 1, partial: true }, { t: T0 + 8 * H, close: 2 }]);
  assert.ok(WINDOWS.long === 120);
});

test("TB-5. News Daily: the dollar's 24h change across the gap is null with stale 'gap'; a whole day keeps it", async () => {
  const now = T0 + 25 * H;
  const bar = (closeMs, close, extra = {}) => ({ open_time: new Date(closeMs - H4).toISOString(), close_time: new Date(closeMs).toISOString(), close, ...extra });
  const dxyGap = [bar(T0, 99), bar(T0 + 4 * H, 99.1, { partial: true }), bar(T0 + 16 * H, 99.3, { partial: true }), bar(T0 + 20 * H, 99.4), bar(T0 + 24 * H, 99.5)];
  const dxyWhole = [0, 4, 8, 12, 16, 20, 24].map((h, i) => bar(T0 + h * H, 99 + i * 0.1));
  const kv = (dxy) => ({ get: async (k) => (k.endsWith("TVC:DXY|4h") ? JSON.stringify({ candles: dxy }) : null) });
  const gapCtx = await marketContext({ SIGNAL_CACHE: kv(dxyGap) }, now);
  assert.equal(gapCtx.dollar.change_24h_percent, null);
  assert.equal(gapCtx.dollar.stale, "gap");
  assert.equal(gapCtx.dollar.as_of, new Date(T0 + 24 * H).toISOString(), "the last close and its time are still given");
  const wholeCtx = await marketContext({ SIGNAL_CACHE: kv(dxyWhole) }, now);
  assert.ok(Number.isFinite(wholeCtx.dollar.change_24h_percent));
  assert.equal("stale" in wholeCtx.dollar, false);
  // A partial end without a gap is "partial".
  const partialEnd = [0, 4, 8, 12, 16, 20, 24].map((h, i) => bar(T0 + h * H, 99 + i * 0.1, h === 24 ? { partial: true } : {}));
  assert.equal(windowFlaw(partialEnd, partialEnd[0], partialEnd.at(-1), H4), "partial");
});

test("TB-6. MACRO_DRIVERS drops a refused dollar and leans on the 10-year; with nothing else it is stale with the reason", () => {
  const now = T0 + 25 * H;
  const us10 = { id: "us10y", available: true, timeframe: "4h", change: { "1d": -5 }, last_close_time: new Date(T0 + 24 * H).toISOString() };
  const refused = { dollar: { change_24h_percent: null, stale: "gap", as_of: new Date(T0 + 24 * H).toISOString() } };
  const out = macroDriversLean({ newsContext: refused, correlations: { assets: [us10] }, now });
  assert.equal(out.stale, false);
  assert.equal(out.lean, 0.5, "the 10-year alone: -(-5)/10");
  assert.match(out.summary, /US 10-year -5 bp in a day \(left out, stale: DXY 24h change refused \(gap\)\)/);
  const alone = macroDriversLean({ newsContext: refused, correlations: { assets: [] }, now });
  assert.deepEqual(alone, { lean: null, stale: true, summary: "stale: DXY 24h change refused (gap)" });
  // Without a refusal and without inputs, as before: null.
  assert.equal(macroDriversLean({ newsContext: {}, correlations: { assets: [] }, now }), null);
});

test("TB-7. the ENGINE hashes do not move, and the Nexus readers already show a null change and a null correlation", () => {
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "48fa04d7");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
  const page = readFileSync(new URL("../workers/xauusd-nexus-dashboard/ui/src/pages/Correlations.tsx", import.meta.url), "utf8");
  assert.match(page, /const chg = \(x: number \| null \| undefined, unit: string\) => \(x == null \? "n\/a"/);
  assert.match(page, /a\.correlation\??\.short \?\? "n\/a"/);
  const card = readFileSync(new URL("../workers/xauusd-nexus-dashboard/ui/src/components/GlobalDecision.tsx", import.meta.url), "utf8");
  assert.match(card, /const sig = \(v: number \| null \| undefined\) => \(v == null \? "—"/);
});
