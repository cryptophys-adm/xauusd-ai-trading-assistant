// The owner 2026-12-16 via the orchestrator: "tambah Struktur pasar (swing, BOS/CHoCH, order block) 5m hingga 1500".
// Algo Labs' 5m market-structure frame reads up to 1500 closed bars; the 15m and 1H frames and the shared
// SMC_TOOLKIT.analyzeBars (key-level-set, smc-zone-ahead, the Structure view) stay at 500.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALGO_FRAME_5M_MAX_BARS, ALGO_FRAME_MAX_BARS, buildMarketStructureFrame } from "../src/algo-structure-frame.mjs";
import { ALGO_LABS_HTF_BARS } from "../src/algo-labs-view.mjs";
import { SMC_TOOLKIT } from "../src/smc-structure.mjs";
import { generateSynthetic5mBars } from "../scripts/algo-labs-study.mjs";

test("F5M-1 the 5m cap is 1500; the shared cap, the 15m / 1H cap and the toolkit's analysis window stay 500", () => {
  assert.equal(ALGO_FRAME_5M_MAX_BARS, 1500);
  assert.equal(ALGO_FRAME_MAX_BARS, 500);
  assert.equal(SMC_TOOLKIT.analyzeBars, 500);
  assert.equal(ALGO_LABS_HTF_BARS, 500);
});

test("F5M-2 the frame analyses up to its maxBars: 1500 when given, 500 by default", () => {
  const bars = generateSynthetic5mBars(1600);
  const now = Date.parse(bars.at(-1).close_time ?? bars.at(-1).time ?? new Date().toISOString()) + 1;
  const wide = buildMarketStructureFrame(bars, { timeframe: "5m", nowMs: Number.isFinite(now) ? now : Infinity, maxBars: ALGO_FRAME_5M_MAX_BARS });
  const dflt = buildMarketStructureFrame(bars, { timeframe: "5m", nowMs: Number.isFinite(now) ? now : Infinity });
  assert.equal(wide.available, true);
  assert.equal(wide.bar_count, 1500);
  assert.equal(dflt.bar_count, 500, "without maxBars the frame keeps the shared 500");
  // the last bar is the same; only the history behind it grows
  assert.equal(wide.last_close_ms, dflt.last_close_ms);
});

test("F5M-3 the Algo Labs run builds the 5m frame with 1500 (slice and maxBars); 15m and 1H keep ALGO_LABS_HTF_BARS", () => {
  const src = readFileSync(new URL("../src/algo-labs-view.mjs", import.meta.url), "utf8");
  assert.match(src, /const frame5m = buildMarketStructureFrame\(raw5m\.slice\(-ALGO_FRAME_5M_MAX_BARS\), \{\s*timeframe: "5m",\s*maxBars: ALGO_FRAME_5M_MAX_BARS,/);
  assert.match(src, /const frame15m = buildMarketStructureFrame\(raw15m\.slice\(-ALGO_LABS_HTF_BARS\), \{ timeframe: "15m", nowMs: now, detectPatterns: false \}\);/);
  assert.match(src, /const frame1h = buildMarketStructureFrame\(raw1h\.slice\(-ALGO_LABS_HTF_BARS\), \{ timeframe: "1H", nowMs: now, detectPatterns: false \}\);/);
  assert.doesNotMatch(src, /raw5m\.slice\(-500\)/, "no 5m frame on the old 500 window");
  // the market-data feed keeps enough 5m history for the window
  const ingest = readFileSync(new URL("../market-data-ingestion/src/tradingview-source.mjs", import.meta.url), "utf8");
  const retain = Number(ingest.match(/key: "OANDA:XAUUSD\|5m"[^}]*retain: (\d+)/)?.[1]);
  assert.ok(retain >= ALGO_FRAME_5M_MAX_BARS, `the 5m series keeps ${retain} bars`);
});
