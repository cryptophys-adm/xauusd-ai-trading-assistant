import test from "node:test";
import assert from "node:assert/strict";
import { LEI_SCHEMA, sessionOfUtcHour, detectLiquiditySweeps, runLeiStudy } from "../scripts/lei-study.mjs";
import { verifyNoLookahead } from "../src/quant-dataset.mjs";

const M15_MS = 900_000;
const BASE_MS = Date.parse("2026-10-01T00:00:00Z");

function makeSeries(count = 160) {
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const t = BASE_MS + i * M15_MS;
    const base = 2650 + Math.sin(i / 6) * 2.5;
    let o = base;
    let h = base + 1.2;
    let l = base - 1.2;
    let c = base + 0.2;

    // Inject deterministic sell-side sweep & bullish reclaim events in IS (idx 40) and OOS (idx 115)
    if (i === 40 || i === 115) {
      h = base + 0.8;
      l = base - 8.0;
      c = base + 0.6;
    } else if (i === 41 || i === 116) {
      o = base + 0.6;
      l = base + 0.1;
      h = base + 9.0;
      c = base + 7.5;
    }
    bars.push({
      open_time: new Date(t).toISOString(),
      close_time: new Date(t + M15_MS).toISOString(),
      open: o,
      high: h,
      low: l,
      close: c
    });
  }
  return bars;
}

test("LEI (#724): sessionOfUtcHour classifies asian, london, ny, rollover cleanly", () => {
  assert.equal(sessionOfUtcHour(2), "asian");
  assert.equal(sessionOfUtcHour(9), "london");
  assert.equal(sessionOfUtcHour(15), "ny");
  assert.equal(sessionOfUtcHour(22), "rollover");
});

test("LEI (#724): detectLiquiditySweeps passes strict verifyNoLookahead and spots reclaim sweeps", () => {
  const bars = makeSeries(160);
  const events = detectLiquiditySweeps(bars, { lookback: 20, minSweepAtr: 0.15 });
  const at40 = events.find((e) => e.bar_index === 40);
  const at115 = events.find((e) => e.bar_index === 115);
  assert.ok(at40 && at40.sweep_side === "sell_side_low" && at40.outcome === "reclaim" && at40.direction === "BUY");
  assert.ok(at115 && at115.sweep_side === "sell_side_low" && at115.outcome === "reclaim" && at115.direction === "BUY");

  const nla = verifyNoLookahead(
    bars,
    (prefix) => {
      const evMap = new Map(detectLiquiditySweeps(prefix, { lookback: 20, minSweepAtr: 0.15 }).map((e) => [e.bar_index, `${e.sweep_side}:${e.outcome}`]));
      return prefix.map((_, idx) => evMap.get(idx) ?? "none");
    },
    { warmup: 25 }
  );
  assert.equal(nla.passed, true);
});

test("LEI (#724): runLeiStudy preserves chronological IS/OOS splits, sessions, and monotonic cost stress", () => {
  const bars = makeSeries(160);
  const study = runLeiStudy(bars, { timeframe: "M15", asOfMs: BASE_MS + 200 * M15_MS, oosRatio: 0.4 });
  assert.equal(study.schema, LEI_SCHEMA);
  assert.ok(study.events_detected >= 2);
  assert.ok(study.is_summary.n_trades >= 1);
  assert.ok(study.oos_summary.n_trades >= 1);
  assert.equal(study.trades.filter((t) => t.split === "is").length, study.is_summary.n_trades);
  assert.equal(study.trades.filter((t) => t.split === "oos").length, study.oos_summary.n_trades);
  assert.equal(Object.keys(study.by_session).length, 4);
  assert.equal(study.stress_ladder.length, 3);
  assert.ok(study.stress_ladder[0].summary.net_r >= study.stress_ladder[1].summary.net_r);
  assert.ok(study.stress_ladder[1].summary.net_r >= study.stress_ladder[2].summary.net_r);
});
