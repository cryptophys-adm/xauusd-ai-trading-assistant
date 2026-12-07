import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  LEI_CONTEXT_VERSION,
  leiContextMode,
  detectH4ReclaimContext,
  leiContextReading,
} from "../src/liquidity-lens.mjs";
import { priceKeysIn } from "../src/cfc-pack.mjs";
import { engineCodeSource, ENGINE_CODE_HASH } from "../src/ledger-omega4.mjs";

function makeFlatH4Bars(count, base = 2600, t0 = Date.UTC(2026, 9, 1, 0, 0, 0)) {
  const H4 = 4 * 3600_000;
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const jitter = (i % 2 === 0 ? 1 : -1) * 2;
    const open = base + jitter;
    const close = base - jitter;
    bars.push({
      open_time: t0 + i * H4,
      close_time: t0 + (i + 1) * H4,
      open,
      high: base + 5,
      low: base - 5,
      close,
    });
  }
  return bars;
}

test("LEI-C1: leiContextMode defaults to off, accepts record, and never returns on (LEI-D4)", () => {
  assert.equal(leiContextMode({}), "off");
  assert.equal(leiContextMode({ LEI_CONTEXT_MODE: "record" }), "record");
  assert.equal(leiContextMode({ LEI_CONTEXT_MODE: "RECORD" }), "record");
  assert.equal(leiContextMode({ LEI_CONTEXT_MODE: "on" }), "off");
  assert.equal(leiContextMode({ LEI_CONTEXT_MODE: "invalid" }), "off");
});

test("LEI-C2: closed-bar filter prevents lookahead and returns insufficient_bars during warmup", () => {
  const shortBars = makeFlatH4Bars(20);
  const insufficient = detectH4ReclaimContext(shortBars);
  assert.equal(insufficient.available, false);
  assert.equal(insufficient.reason, "insufficient_bars");

  const bars = makeFlatH4Bars(35);
  const cutoff = bars[29].close_time;
  const base = detectH4ReclaimContext(bars, { nowMs: cutoff });
  assert.equal(base.available, true);
  assert.equal(base.bar_count, 30);

  const mutated = bars.map((b, i) => (i > 29 ? { ...b, low: b.low - 100, close: b.close + 50 } : b));
  assert.deepEqual(detectH4ReclaimContext(mutated, { nowMs: cutoff }), base);
});

test("LEI-C3: detects H4 sell_side_low and buy_side_high reclaim sweeps and excludes continuation (LEI-D2)", () => {
  const H4 = 4 * 3600_000;
  const base = makeFlatH4Bars(25, 2600);
  const lastT = base.at(-1).close_time;

  // Continuation bar (breaks low and closes BELOW priorLow 2595) -> must be ignored!
  const contBar = {
    open_time: lastT,
    close_time: lastT + H4,
    open: 2599,
    high: 2600,
    low: 2585,
    close: 2588,
  };
  const afterCont = detectH4ReclaimContext([...base, contBar]);
  assert.equal(afterCont.available, true);
  assert.equal(afterCont.active, false);
  assert.equal(afterCont.reclaim_count, 0);
  assert.equal(afterCont.ignored_continuations, 1);

  // Reclaim bar (sweeps below priorLow 2595, closes back inside > 2595) -> bullish reclaim!
  const bullReclaimBar = {
    open_time: lastT,
    close_time: lastT + H4,
    open: 2599,
    high: 2603,
    low: 2587,
    close: 2601,
  };
  const afterBull = detectH4ReclaimContext([...base, bullReclaimBar]);
  assert.equal(afterBull.active, true);
  assert.equal(afterBull.reclaim_count, 1);
  assert.equal(afterBull.recent_reclaim.sweep_side, "sell_side_low");
  assert.equal(afterBull.recent_reclaim.bias, "bullish");
  assert.equal(afterBull.recent_reclaim.bars_ago, 0);

  // Bearish reclaim bar (sweeps above priorHigh 2605, closes back inside < 2605)
  const bearReclaimBar = {
    open_time: lastT,
    close_time: lastT + H4,
    open: 2601,
    high: 2614,
    low: 2599,
    close: 2602,
  };
  const afterBear = detectH4ReclaimContext([...base, bearReclaimBar]);
  assert.equal(afterBear.active, true);
  assert.equal(afterBear.recent_reclaim.sweep_side, "buy_side_high");
  assert.equal(afterBear.recent_reclaim.bias, "bearish");
});

test("LEI-C4: maxAgeBars marks stale reclaims inactive", () => {
  const H4 = 4 * 3600_000;
  const base = makeFlatH4Bars(25, 2600);
  const t1 = base.at(-1).close_time;
  const bullReclaimBar = {
    open_time: t1,
    close_time: t1 + H4,
    open: 2599,
    high: 2603,
    low: 2587,
    close: 2601,
  };
  const trailingQuiet = makeFlatH4Bars(5, 2600, t1 + H4);
  const res = detectH4ReclaimContext([...base, bullReclaimBar, ...trailingQuiet], { maxAgeBars: 3 });
  assert.equal(res.reclaim_count, 1);
  assert.equal(res.active, false);
  assert.equal(res.recent_reclaim, null);
  assert.equal(res.last_reclaim_bars_ago, 5);
});

test("LEI-C5: detectH4ReclaimContext and leiContextReading are strictly price-free", () => {
  const H4 = 4 * 3600_000;
  const base = makeFlatH4Bars(25, 2600);
  const t1 = base.at(-1).close_time;
  const bullReclaimBar = {
    open_time: t1,
    close_time: t1 + H4,
    open: 2599,
    high: 2603,
    low: 2587,
    close: 2601,
  };
  const ctx = detectH4ReclaimContext([...base, bullReclaimBar]);
  assert.deepEqual(priceKeysIn(ctx), []);

  const reading = leiContextReading(ctx, { LEI_CONTEXT_MODE: "record" });
  assert.equal(reading.schema, LEI_CONTEXT_VERSION);
  assert.equal(reading.mode, "record");
  assert.equal(reading.applied, false);
  assert.equal(reading.active, true);
  assert.equal(reading.bias, "bullish");
  assert.deepEqual(priceKeysIn(reading), []);
});

test("LEI-C6: zero standalone strategy agent (LEI-D1), unwired from live paths, and ENGINE_CODE_HASH unchanged", () => {
  const hash = crypto.createHash("sha256").update(engineCodeSource()).digest("hex");
  assert.equal(hash, ENGINE_CODE_HASH);

  const liveFiles = [
    "src/strategy-agents.mjs",
    "src/decision-engine.mjs",
    "src/ea-signal.mjs",
    "src/omega-engine.mjs",
  ];
  for (const rel of liveFiles) {
    const content = fs.readFileSync(path.resolve(rel), "utf8");
    assert.equal(content.includes("detectH4ReclaimContext"), false, `${rel} must not call unwired detectH4ReclaimContext`);
    assert.equal(content.includes("leiContextReading"), false, `${rel} must not call unwired leiContextReading`);
  }
});
