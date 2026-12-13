// Metric interpretations, not prose (owner 2026-11-14): the menu each agent may cite, the grounding of its answer, the
// price rule, and the live metric opening (Order Blocks). The shadow arm (openings, rebuttals, scoring) was terminated
// with every model-calling shadow (owner 2026-12-13: "yg diterminate semua shadow yang menggunakan Ai Worker").
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as metric from "../src/metric-shadow.mjs";
import { metricMenu, checkMetricAnswer, noLevels } from "../src/metric-shadow.mjs";

const candles = Array.from({ length: 25 }, (_, i) => ({ o: 4000 + i, h: 4003 + i, l: 3998 + i, c: 4001 + i }));

test("the menu holds the agent's own data: statements as L1..Ln, fields by path, candles as distances and ratios, never a price level", () => {
  const menu = metricMenu({ candles_15m: candles, ranges_15m: [5, 5, 5], confirmations: { chart_prophet_r38: { buy_confirmed: true } } });
  const ids = menu.map((m) => m.id);
  assert.ok(ids.includes("candles_15m.change_4") && ids.includes("candles_15m.range_ratio") && ids.includes("confirmations.chart_prophet_r38.buy_confirmed"));
  assert.ok(!ids.some((id) => /\.(close|high_20|low_20)$/.test(id)), ids.join(", "));
  assert.ok(menu.every((m) => !(typeof m.value === "number" && Math.abs(m.value) >= 1000)));
  const hud = metricMenu({ hud: "Supertrend", reading: ["Verified by parity: trend up since 4,012.5", "Not yet calibrated: flip soon"] });
  assert.deepEqual(hud.filter((m) => /^L\d/.test(m.id)).map((m) => m.value), ["Verified by parity: trend up since [level]", "Not yet calibrated: flip soon"]);
  assert.equal(noLevels(4012.5), null);
  assert.equal(noLevels(0.62), 0.62);
});

test("an answer is valid in form, and grounded by the share of its metrics on the menu", () => {
  const menu = metricMenu({ candles_15m: candles });
  const answer = { stance: "BUY", confidence: 0.6, metrics: [
    { id: "candles_15m.change_4", value: 4, reading: "rising_4_bars", implication: "bullish", weight: 0.6 },
    { id: "rsi_14", value: 71, reading: "overbought", implication: "bearish", weight: 0.4 }
  ] };
  const check = checkMetricAnswer(answer, menu);
  assert.deepEqual([check.valid, check.cited, check.grounded], [true, 2, 1]);
  assert.equal(checkMetricAnswer({ stance: "BUY", confidence: 0.6, metrics: [{ id: "x", reading: "a sentence that is far too long to be a reading label at all, really", implication: "bullish", weight: 1 }] }, menu).valid, false);
  assert.equal(checkMetricAnswer({ stance: "MAYBE", confidence: 0.6, metrics: answer.metrics }, menu).valid, false);
});

test("terminated 2026-12-13: the metric shadow arm, its rebuttals and their switches are gone; the live helpers stay", () => {
  for (const name of ["metricShadowEnabled", "metricRebuttalEnabled", "runMetricShadow", "runMetricRebuttals", "scoreMetricShadow", "compareMetricShadow", "readMetricShadow", "readMetricShadowBar", "METRIC_SHADOW_SCHEMA_SQL"]) {
    assert.equal(name in metric, false, `${name} left with the shadow arm`);
  }
  for (const name of ["METRIC_OPENING_SCHEMA", "metricMenu", "checkMetricAnswer", "metricToOpening", "metricLiveAgents", "metricMessages", "METRIC_LIVE_AGENTS"]) {
    assert.ok(name in metric, `${name}: the live Order Blocks opening uses it`);
  }
  const cfg = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  for (const v of ["METRIC_SHADOW", "METRIC_REBUTTAL", "MODEL_ARENA"]) assert.doesNotMatch(cfg, new RegExp(`^\\s*"${v}":`, "m"), `${v}: no reader left`);
});

test("promotion (owner 2026-11-19): Order Blocks opens live in metric form; the answer becomes a plain room opening", async () => {
  const { metricLiveAgents, metricToOpening, METRIC_LIVE_AGENTS } = await import("../src/metric-shadow.mjs");
  assert.deepEqual([...METRIC_LIVE_AGENTS], ["order_blocks"]);
  assert.deepEqual(metricLiveAgents({}), ["order_blocks"]);
  assert.deepEqual(metricLiveAgents({ METRIC_LIVE: "off" }), []);
  assert.deepEqual(metricLiveAgents({ METRIC_LIVE: "order_blocks, prophet" }), ["order_blocks", "prophet"]);
  const o = { stance: "BUY", confidence: 0.6, metrics: [{ id: "ob.nearest", value: "4100", reading: "bull_ob_retest", implication: "bullish", weight: 0.7 }, { id: "L2", reading: "volume_rising", implication: "bullish", weight: 0.3 }] };
  assert.deepEqual(metricToOpening(o, "order_blocks", [{ id: "L2" }]), { valid: true, errors: [] });
  assert.equal(o.agent, "order_blocks");
  assert.equal(o.bias, "BULLISH");
  assert.equal(o.claim, "My readings: bull ob retest, bullish; volume rising, bullish.");
  assert.equal(o.metric_table[0].value, "[level]", "no price level in the table");
  assert.deepEqual(metricToOpening(o, "order_blocks", []), { valid: true, errors: [] }, "idempotent");
  assert.deepEqual(metricToOpening({ stance: "BUY", confidence: 2, metrics: [] }, "order_blocks", []), { valid: false, errors: ["metric_answer_invalid"] });
  const neutral = { stance: "WAIT", confidence: 0.4, metrics: [{ id: "a", reading: "x_up", implication: "bullish", weight: 0.5 }, { id: "b", reading: "y_down", implication: "bearish", weight: 0.5 }] };
  metricToOpening(neutral, "order_blocks", []);
  assert.equal(neutral.bias, "NEUTRAL");
});
