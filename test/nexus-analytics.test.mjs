import test from "node:test";
import assert from "node:assert/strict";
import {
  computeDisparityMetrics,
  computeScorecardsMetrics,
  computeShadowMetrics,
  computeRegimeMetrics,
  deriveQuorumWeightingInput,
  collectNexusAnalytics,
  NEXUS_ANALYTICS_VERSION
} from "../src/nexus-analytics.mjs";
import { weightingReport } from "../src/aether-push.mjs";
import { quorumFor, agentWeight, WEIGHTING_DEFAULT } from "../src/weighting.mjs";
import { quorumOf } from "../src/decision-engine.mjs";
import { agentScores } from "../src/nexus-analytics.mjs";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { guardrailsFor } from "../src/decision-engine.mjs";
import { regimeMap, regimeAtClose } from "../src/market-regime.mjs";

test("computeDisparityMetrics calculates slippage, latency, fidelity and friction surcharge", () => {
  const bridge = {
    spread_points: 20,
    positions: [{ sl_locked: true, swap: -2 }, { sl_locked: true, swap: -1 }]
  };
  const intents = [
    { created_ms: 1000, updated_ms: 1300, payload: JSON.stringify({ price: 4000 }), result: JSON.stringify({ price: 4001.5 }) },
    { created_ms: 2000, updated_ms: 2200, payload: JSON.stringify({ price: 4010 }), result: JSON.stringify({ price: 4010.5 }) }
  ];

  const m = computeDisparityMetrics({ bridge, intents });
  assert.equal(m.avg_latency_ms, 250);
  assert.equal(m.avg_slippage_points, 1);
  assert.equal(m.max_slippage_points, 1.5);
  assert.equal(m.live_spread_points, 20);
  assert.equal(m.execution_fidelity_score, 0.92);
  assert.equal(m.friction_surcharge, 0);
  assert.equal(m.sl_plus_protection_active, true);
});

test("computeDisparityMetrics raises friction surcharge when broker execution deteriorates", () => {
  const bridge = {
    spread_points: 40,
    positions: [{ unprotected: true, sl_locked: false }]
  };
  const intents = [
    { created_ms: 1000, updated_ms: 2500, payload: JSON.stringify({ price: 4000 }), result: JSON.stringify({ price: 4016 }) }
  ];

  const m = computeDisparityMetrics({ bridge, intents });
  assert.ok(m.execution_fidelity_score < 0.80);
  assert.ok(m.friction_surcharge >= 0.05);
});

test("computeScorecardsMetrics penalizes disqualified stuck agents and compliance rule-breakers", () => {
  // outcome-scoring's scorecards shape: one card per subject and timeframe, the hit rate under directional.
  const cards = [
    { subject: "agent:trend_h1", timeframe: "60", n: 20, directional: { n: 20, hit: 13, miss: 7, hit_rate: 0.65 }, brier: 0.18 },
    { subject: "agent:vol_m15", timeframe: "15", n: 10, directional: { n: 10, hit: 4, miss: 6, hit_rate: 0.4 }, brier: 0.32 }
  ];
  const stuck = [{ field: "stuck_engine.signal", status: "open" }];
  const compliance = {
    total: { rate_per_100: 8 },
    agents: [{ agent: "unruly_agent", rate_per_100: 25 }]
  };

  const sm = computeScorecardsMetrics({ cards, stuck, compliance });
  assert.equal(sm.agent_count, 2);
  assert.equal(sm.avg_accuracy, 0.525);
  assert.equal(sm.avg_brier, 0.25);
  assert.equal(sm.open_stuck_states, 1);
  assert.deepEqual(sm.disqualified_agents, ["stuck_engine"]);
  assert.equal(sm.agent_weight_discounts["stuck_engine"], 0, "disqualified agent voting weight set to 0");
  assert.equal(sm.agent_weight_discounts["unruly_agent"], 0.75, "rule-breaker discounted proportionally");
});

test("deriveQuorumWeightingInput produces clamped, unified quorum tuning targets", () => {
  const input = deriveQuorumWeightingInput({
    disparity: { friction_surcharge: 0.05, execution_fidelity_score: 0.78 },
    scorecards: { agent_weight_discounts: { bad_bot: 0.5 }, disqualified_agents: ["stuck_bot"] },
    shadow: { aa_noise_baseline_rate: 0.09 },
    regime: { volatility_surcharge: 0.05 },
    baseQuorumShare: 0.50
  });

  assert.equal(input.base_quorum_share, 0.50);
  assert.equal(input.friction_surcharge, 0.05);
  assert.equal(input.volatility_surcharge, 0.05);
  assert.equal(input.recommended_quorum_min, 0.60);
  assert.equal(input.agent_weight_discounts.bad_bot, 0.5);
  assert.deepEqual(input.disqualified_agents, ["stuck_bot"]);
});

test("nexus analytics payload adheres strictly to Aether leak check rules (no price, level, size, or balances)", () => {
  const disparity = computeDisparityMetrics({});
  const scorecards = computeScorecardsMetrics({});
  const shadow = computeShadowMetrics({});
  const regime = computeRegimeMetrics({});
  const qInput = deriveQuorumWeightingInput({ disparity, scorecards, shadow, regime });

  const digest = {
    version: NEXUS_ANALYTICS_VERSION,
    disparity,
    scorecards,
    shadow,
    regime,
    quorum_weighting_input: qInput
  };

  const jsonStr = JSON.stringify(digest);
  assert.doesNotMatch(jsonStr, /"(entry|stop|take_profit|price|position_size)/, "strictly no price, level or size keys");
});

test("weightingReport includes nexus_analytics without violating compliance regex", () => {
  const replay = {
    timeframe: "60",
    equation: "weighting@default",
    active: { id: "w1", params: WEIGHTING_DEFAULT },
    candidates: []
  };
  const nexusAnalytics = {
    version: NEXUS_ANALYTICS_VERSION,
    quorum_weighting_input: { recommended_quorum_min: 0.55 }
  };

  const report = weightingReport(replay, { now: Date.now(), nexusAnalytics });
  assert.equal(report.nexus_analytics.quorum_weighting_input.recommended_quorum_min, 0.55);
  assert.doesNotMatch(JSON.stringify(report), /"(entry|stop|take_profit|price|position_size)/);
});

test("weighting engine quorumFor and agentWeight seamlessly consume analytics inputs", () => {
  // Test quorumFor with analytics surcharge
  const qDefault = quorumFor(WEIGHTING_DEFAULT, "normal");
  assert.equal(qDefault, 0.5);

  const qAdapted = quorumFor(WEIGHTING_DEFAULT, "normal", {
    analytics: { quorum_weighting_input: { friction_surcharge: 0.05 } }
  });
  assert.equal(qAdapted, 0.55);

  // Test agentWeight with compliance discount and stuck disqualification
  const sampleRows = [{ close_ms: 1000, result: "hit", brier: 0.15 }];
  const normalW = agentWeight(sampleRows, WEIGHTING_DEFAULT, 1000 + 4 * 3600000);
  assert.ok(normalW.weight > 0.5);

  const discountedW = agentWeight(sampleRows, WEIGHTING_DEFAULT, 1000 + 4 * 3600000, { discount: 0.5 });
  assert.ok(discountedW.weight < normalW.weight);

  const stuckW = agentWeight(sampleRows, WEIGHTING_DEFAULT, 1000 + 4 * 3600000, { isStuck: true });
  assert.equal(stuckW.weight, WEIGHTING_DEFAULT.weight_range[0]);
  assert.equal(stuckW.stuck, true);
});

test("decision engine quorumOf adjusts share_needed_above when analytics is provided", () => {
  const cards = [
    { key: "D1", weight: 0.2, lean: 0.5, available: true, stale: false },
    { key: "H1", weight: 0.2, lean: 0.6, available: true, stale: false }
  ];

  const qBase = quorumOf(cards, { now: 1000 });
  assert.equal(qBase.share_needed_above, 0.5);

  const qTight = quorumOf(cards, {
    now: 1000,
    analytics: { quorum_weighting_input: { friction_surcharge: 0.05, volatility_surcharge: 0.05 } }
  });
  assert.equal(qTight.share_needed_above, 0.6);
});

test("NA-R1 agentScores reads the real scorecards: hits over hits + misses across an agent's timeframes, n-weighted brier, agents only", () => {
  const cards = [
    { subject: "agent:a", timeframe: "15", n: 10, directional: { hit: 6, miss: 4, hit_rate: 0.6 }, brier: 0.2 },
    { subject: "agent:a", timeframe: "60", n: 30, directional: { hit: 9, miss: 11, hit_rate: 0.45 }, brier: 0.3 },
    { subject: "agent:b", timeframe: "60", n: 5, directional: { hit: 0, miss: 0, hit_rate: null }, brier: null },
    { subject: "council", timeframe: "60", n: 50, directional: { hit: 40, miss: 10, hit_rate: 0.8 }, brier: 0.1 }
  ];
  const a = agentScores(cards);
  assert.deepEqual(a.map((x) => x.subject), ["agent:a", "agent:b"]);
  assert.equal(a[0].accuracy, 15 / 30);
  assert.equal(Math.round(a[0].brier * 1000) / 1000, 0.275);
  assert.equal(a[1].accuracy, null);
  assert.equal(a[1].brier, null);
  const sm = computeScorecardsMetrics({ cards });
  assert.equal(sm.agent_count, 1, "an agent with no directional hit or miss is not scored");
  assert.equal(sm.avg_accuracy, 0.5);
  assert.equal(sm.avg_brier, 0.275);
});

test("NA-R2 the bug: before the fix a card without a top-level accuracy dropped every agent (0 agents, 50%); now they count", () => {
  const cards = [{ subject: "agent:x", timeframe: "60", n: 4, directional: { hit: 3, miss: 1, hit_rate: 0.75 }, brier: 0.15 }];
  assert.equal(cards.some((c) => "accuracy" in c), false);
  const sm = computeScorecardsMetrics({ cards });
  assert.equal(sm.agent_count, 1);
  assert.equal(sm.avg_accuracy, 0.75);
  assert.equal(sm.avg_brier, 0.15);
  assert.deepEqual(sm.agent_weight_discounts, {}, "the discounts never come from the cards");
});

const fakeDb = () => {
  const stmt = { bind() { return stmt; }, first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) };
  return { prepare: () => stmt };
};
const hourBars = (n, { lastRange }) => {
  const t0 = Date.UTC(2026, 10, 2, 0, 0, 0);
  return Array.from({ length: n }, (_, i) => {
    const close = 4000 + (i % 2 ? 0.5 : -0.5), range = i === n - 1 ? lastRange : 1 + (i % 5) * 0.1;
    return { open: close, high: close + range / 2, low: close - range / 2, close, close_time: new Date(t0 + (i + 1) * 3600000).toISOString() };
  });
};

test("NA-R3 collectNexusAnalytics reads the 1h regime from SIGNAL_CACHE as the decision engine does (it was always \"normal\")", async () => {
  const bars = hourBars(200, { lastRange: 40 });
  const now = Date.parse(bars.at(-1).close_time);
  const expected = regimeAtClose(regimeMap(bars), now);
  assert.match(String(expected), /^high-/, "the fixture's last bar is a high-volatility one");
  const keys = [];
  const env = { DB: fakeDb(), SIGNAL_CACHE: { get: async (k) => { keys.push(k); return k.endsWith("|1h") ? JSON.stringify({ candles: bars }) : null; } } };
  const a = await collectNexusAnalytics(env, { now });
  assert.ok(keys.some((k) => k.endsWith("|1h")), "the 1h series is read");
  assert.equal(a.regime.regime, expected);
  assert.equal(a.regime.is_high_volatility, true);
  assert.equal(a.regime.volatility_surcharge, 0.05);
  assert.equal(a.quorum_weighting_input.volatility_surcharge, 0.05);
});

test("NA-R4 collectNexusAnalytics without a cached series still falls back to \"normal\" and no surcharge", async () => {
  const a = await collectNexusAnalytics({ DB: fakeDb(), SIGNAL_CACHE: { get: async () => null } }, { now: Date.UTC(2026, 11, 1) });
  assert.equal(a.regime.regime, "normal");
  assert.equal(a.regime.volatility_surcharge, 0);
});

// NA-R5: the regime fix changes the stored quorum.share_needed_above in "high-*" regimes; this pins that no gate path
// reads it. Every server-side mention of the name (src/, bridge/, workers/xauusd-omega, ea/, local-engines/) is listed
// here by what it is; the Nexus UI (display) is outside the scan.
test("NA-R5 no gate path reads quorum.share_needed_above: only key definitions, the liquidity pass-through and the two views name it", () => {
  const root = new URL("../", import.meta.url);
  const roots = ["src", "bridge", "workers/xauusd-omega", "ea", "local-engines"];
  const files = [];
  const walk = (rel) => {
    let st; try { st = statSync(new URL(rel, root)); } catch { return; }
    if (st.isDirectory()) { for (const n of readdirSync(new URL(rel + "/", root))) if (n !== "node_modules") walk(`${rel}/${n}`); }
    else if (/\.(mjs|js|ts|mts|mq5|mqh|py)$/.test(rel)) files.push(rel);
  };
  for (const r of roots) walk(r);
  const hits = [];
  for (const f of files) {
    readFileSync(new URL(f, root), "utf8").split("\n").forEach((line, i) => { if (line.includes("share_needed_above")) hits.push({ f, i: i + 1, line }); });
  }
  const allowed = (h) =>
    (h.f === "src/decision-engine.mjs" && (
      /^\s*share_needed_above: shareNeededAbove$/.test(h.line) ||                         // quorumOf's own result
      /share_needed_above: 0\.5 \};$/.test(h.line) ||                                     // quorumOf's empty result
      /share_needed_above: qt\.quorum_min,/.test(h.line) ||                               // the council prompt states quorum_min
      /^\s*`The quorum guardrail is already evaluated/.test(h.line) ||                     // the prompt's prose
      /share_needed_above: q\.share_needed_above, quorum_min: t\.quorum_min, long_met/.test(h.line))) || // liquidityQuorum pass-through
    (h.f === "src/gating-view.mjs" && (/^\/\//.test(h.line) || /share_needed_above: num\(q\.share_needed_above\)/.test(h.line))) ||
    (h.f === "src/liquidity-view.mjs" && /share_needed_above: n\(q\.share_needed_above\)/.test(h.line));
  const stray = hits.filter((h) => !allowed(h)).map((h) => `${h.f}:${h.i} ${h.line.trim().slice(0, 120)}`);
  assert.deepEqual(stray, [], "a new reader of share_needed_above: check it is not a gate before allowing it here");
  assert.ok(hits.length >= 7, `hits ${hits.length}`);
  // The guardrails (the gate) and liquidityQuorum's met compare with the mode's quorum_min.
  const g = guardrailsFor.toString();
  assert.equal(g.includes("share_needed_above"), false);
  assert.match(g, /quorum_min: QUORUM_MIN/);
  assert.match(readFileSync(new URL("src/decision-engine.mjs", root), "utf8"), /share > t\.quorum_min \|\|/);
});
