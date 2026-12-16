// The owner 2026-12-16 via the orchestrator: "8 aktif, 5 breaker" for Algo Labs' 5m frame. orderBlocks() keeps the newest
// obMaxActive active OBs and obMaxBreakers breakers per side; the 5m frame (ALGO_FRAME_5M_SMC) keeps 8 and 5, while
// SMC_DEFAULTS / SMC_V1 / SMC_TOOLKIT, the 15m and 1H frames and the Structure view keep 4 and 3.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALGO_FRAME_5M_SMC, ALGO_FRAME_5M_MAX_BARS, buildMarketStructureFrame } from "../src/algo-structure-frame.mjs";
import { SMC_DEFAULTS, SMC_V1, SMC_TOOLKIT } from "../src/smc-structure.mjs";
import { readAlgoLabsView } from "../src/algo-labs-view.mjs";

/** A steady 5m uptrend: `up` rising bars, then `down` small falling bars. Every pullback stays above the previous one, so
 * each break's order block (the last down bar before the impulse) is never traded again and stays active. */
function staircase(cycles, { up = 8, down = 6, stepUp = 2, stepDown = 1 } = {}) {
  const bars = [];
  const t0 = Date.UTC(2026, 10, 2, 0, 0, 0);
  let p = 3000;
  const push = (o, c) => {
    const i = bars.length;
    bars.push({
      time: Math.floor((t0 + i * 300_000) / 1000),
      open_time: new Date(t0 + i * 300_000).toISOString(),
      close_time: new Date(t0 + (i + 1) * 300_000).toISOString(),
      open: o, high: Math.max(o, c) + 0.3, low: Math.min(o, c) - 0.3, close: c, volume: 100, src: "mt5",
    });
  };
  for (let k = 0; k < cycles; k += 1) {
    for (let j = 0; j < up; j += 1) { push(p, p + stepUp); p += stepUp; }
    for (let j = 0; j < down; j += 1) { push(p, p - stepDown); p -= stepDown; }
  }
  return bars;
}
const perSide = (zones) => zones.reduce((m, z) => ({ ...m, [z.side]: (m[z.side] ?? 0) + 1 }), {});

test("OBC-1 the 5m profile keeps 8 active OBs and 5 breakers per side; the shared profiles keep 4 and 3", () => {
  assert.equal(ALGO_FRAME_5M_SMC.obMaxActive, 8);
  assert.equal(ALGO_FRAME_5M_SMC.obMaxBreakers, 5);
  assert.ok(Object.isFrozen(ALGO_FRAME_5M_SMC));
  // everything else is SMC_TOOLKIT's
  const { obMaxActive: _a, obMaxBreakers: _b, ...rest } = ALGO_FRAME_5M_SMC;
  const { obMaxActive: _c, obMaxBreakers: _d, ...toolkitRest } = SMC_TOOLKIT;
  assert.deepEqual(rest, toolkitRest);
  for (const [name, p] of [["SMC_DEFAULTS", SMC_DEFAULTS], ["SMC_V1", SMC_V1], ["SMC_TOOLKIT", SMC_TOOLKIT]]) {
    assert.equal(p.obMaxActive, 4, `${name}.obMaxActive`);
    assert.equal(p.obMaxBreakers, 3, `${name}.obMaxBreakers`);
  }
});

test("OBC-2 the 5m frame can return more than 4 active OBs on one side; the default (15m / 1H) frame still caps at 4", () => {
  const bars = staircase(80); // 1120 bars, about 80 unmitigated demand OBs
  const wide = buildMarketStructureFrame(bars, { timeframe: "5m", maxBars: ALGO_FRAME_5M_MAX_BARS, smcProfile: ALGO_FRAME_5M_SMC });
  const dflt = buildMarketStructureFrame(bars, { timeframe: "5m", maxBars: ALGO_FRAME_5M_MAX_BARS });
  const htf = buildMarketStructureFrame(bars, { timeframe: "15m" });
  assert.equal(perSide(wide.ob_volume_zones.filter((z) => z.state === "active")).demand, 8);
  assert.equal(perSide(dflt.ob_volume_zones.filter((z) => z.state === "active")).demand, 4, "SMC_TOOLKIT without smcProfile");
  assert.equal(perSide(htf.ob_volume_zones.filter((z) => z.state === "active")).demand, 4, "a 15m / 1H frame keeps SMC_TOOLKIT");
  // the extra four are the older boxes: the newest four are the same in both
  const newest = (f) => f.ob_volume_zones.filter((z) => z.side === "demand").sort((a, b) => b.origin_idx - a.origin_idx).slice(0, 4).map((z) => z.origin_open_ms);
  assert.deepEqual(newest(wide), newest(dflt));
});

test("OBC-3 only the Algo Labs 5m frame passes ALGO_FRAME_5M_SMC; 15m and 1H keep the default", () => {
  const src = readFileSync(new URL("../src/algo-labs-view.mjs", import.meta.url), "utf8");
  assert.match(src, /const frame5m = buildMarketStructureFrame\(raw5m\.slice\(-ALGO_FRAME_5M_MAX_BARS\), \{\s*timeframe: "5m",\s*maxBars: ALGO_FRAME_5M_MAX_BARS,\s*smcProfile: ALGO_FRAME_5M_SMC,/);
  assert.equal(src.match(/smcProfile:/g)?.length, 1, "one frame takes the profile");
  assert.match(src, /const frame15m = buildMarketStructureFrame\(raw15m\.slice\(-ALGO_LABS_HTF_BARS\), \{ timeframe: "15m", nowMs: now, detectPatterns: false \}\);/);
  assert.match(src, /const frame1h = buildMarketStructureFrame\(raw1h\.slice\(-ALGO_LABS_HTF_BARS\), \{ timeframe: "1H", nowMs: now, detectPatterns: false \}\);/);
  // no other module builds a frame with the 5m profile
  for (const f of ["../src/smc-structure-view.mjs", "../src/key-level-set.mjs", "../src/smc-zone-ahead.mjs", "../src/market-structure.mjs"]) {
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), "utf8"), /ALGO_FRAME_5M_SMC/, f);
  }
});

test("OBC-4 an OB older than the drawn chart pins to its left edge and keeps its real origin (origin_raw_s)", async () => {
  // 32-bar cycles: eight demand OBs span about 256 bars, more than the 220 the chart draws
  const bars5m = staircase(40, { up: 20, down: 12 });
  const kv = { async get(key) { return JSON.stringify(key.endsWith("|5m") ? bars5m : bars5m.filter((_, i) => i % 3 === 0)); } };
  const view = await readAlgoLabsView({ SIGNAL_CACHE: kv }, { now: Date.parse(bars5m.at(-1).close_time) + 1000 });
  const first = view.bars[0].time;
  const demand = view.ob_zones.filter((z) => z.side === "demand");
  assert.ok(demand.length > 4, `the view carries ${demand.length} demand OBs`);
  const old = demand.filter((z) => z.origin_in_view === false);
  assert.ok(old.length >= 1, "at least one OB formed before the drawn bars");
  for (const z of old) {
    assert.ok(z.origin_raw_s < first, "origin_raw_s is the real, earlier origin");
    assert.equal(z.origin_time_s, first, "the drawn origin pins to the chart's left edge");
  }
  for (const z of demand.filter((x) => x.origin_in_view === true)) assert.ok(z.origin_raw_s >= first);
  // the page labels a box drawn from after its origin with the origin's age (display only)
  const tsx = readFileSync(new URL("../workers/xauusd-nexus-dashboard/ui/src/pages/AlgoLabs.tsx", import.meta.url), "utf8");
  assert.match(tsx, /z\?\.origin_raw_s/);
  assert.match(tsx, /\$\{ageTag\}/);
});
