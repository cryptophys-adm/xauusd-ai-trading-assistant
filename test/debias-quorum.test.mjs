import test from "node:test";
import assert from "node:assert/strict";
import {
  DEBIAS_QUORUM_VERSION, DEFAULT_REDUNDANCY_MATRIX, debiasQuorumMode, debiasWeights, detectDecisionBiases, debiasStamp
} from "../src/debias-quorum.mjs";
import { replayQuorum } from "../src/weighting-replay.mjs";
import { buildDecisionRecord, assess } from "../src/decision-engine.mjs";

test("DQ-1 switch modes & collinearity echo dampening reduce N_eff below N_raw", () => {
  assert.equal(debiasQuorumMode({}), "off");
  assert.equal(debiasQuorumMode({ DEBIAS_QUORUM_MODE: "RECORD" }), "record");
  assert.equal(debiasQuorumMode({ DEBIAS_QUORUM_MODE: "on" }), "on");
  assert.equal(debiasQuorumMode({ DEBIAS_QUORUM_MODE: "invalid" }), "off");
  assert.equal(DEFAULT_REDUNDANCY_MATRIX["H1|H4"], 0.53);
  // STRATEGY is context only since SW1 (quorum: false), so no pair names it (2026-12-15; test DQC-1). TECHNICAL counts.
  assert.equal(DEFAULT_REDUNDANCY_MATRIX["H1|STRATEGY"], undefined);

  const cards = [
    { key: "M15", available: true, stale: false, lean: -0.7, weight: 0.25 },
    { key: "H1", available: true, stale: false, lean: -0.8, weight: 0.25 },
    { key: "H4", available: true, stale: false, lean: -0.8, weight: 0.25 },
    { key: "TECHNICAL", available: true, stale: false, lean: -0.75, weight: 0.25 },
    { key: "MACRO", available: true, stale: false, lean: 0.4, weight: 0.25 }
  ];
  const stats = debiasWeights(cards);
  assert.equal(stats.n_raw, 5);
  assert.ok(stats.n_eff < stats.n_raw, `expected n_eff (${stats.n_eff}) < n_raw (${stats.n_raw})`);
  assert.ok(stats.redundancy_ratio > 0.3, `expected redundancy_ratio > 0.3, got ${stats.redundancy_ratio}`);
  assert.ok(stats.echo_pairs.some((p) => p.pair === "H1|H4" && p.direction === "BEARISH"));
  assert.ok(stats.echo_pairs.some((p) => p.pair === "H1|TECHNICAL" && p.direction === "BEARISH"));
  assert.ok(stats.factors.H1.factor < 0.5 && stats.factors.MACRO.factor === 1, "opposite independent macro stays undamped");
});

test("DQ-2 detectDecisionBiases flags echo chamber, single family dominance, overconfidence, latency, and quorum flip", () => {
  const cards = [
    { key: "M15", available: true, stale: false, lean: 0.8, weight: 0.25 },
    { key: "H1", available: true, stale: false, lean: 0.8, weight: 0.25 },
    { key: "H4", available: true, stale: false, lean: 0.8, weight: 0.25 },
    { key: "TECHNICAL", available: true, stale: false, lean: 0.8, weight: 0.25 }
  ];
  const stats = debiasWeights(cards);
  const flags = detectDecisionBiases({
    cards,
    debiasStats: stats,
    quorumRaw: { bias: "BULLISH", long_share: 0.60, short_share: 0.40, quorum_min: 0.50 },
    quorumDebiased: { bias: "NEUTRAL", long_share: 0.45, short_share: 0.55, quorum_min: 0.50 },
    calibration: { raw: 0.73, shrunk: 0.38 },
    latencySec: 250
  });
  const codes = new Set(flags.map((f) => f.code));
  assert.ok(codes.has("echo_chamber_high"));
  assert.ok(codes.has("overconfident_model"));
  assert.ok(codes.has("stale_latency_risk"));
  // The latency flag: warn above 240 s, critical above 300 s; nothing at or below 240 s (2026-12-15).
  const lat = (s) => detectDecisionBiases({ latencySec: s }).find((f) => f.code === "stale_latency_risk")?.severity ?? null;
  assert.deepEqual([lat(98), lat(185), lat(240), lat(241), lat(300), lat(301), lat(771)], [null, null, null, "warn", "warn", "critical", "critical"]);
  assert.doesNotMatch(flags.find((f) => f.code === "stale_latency_risk").detail, /DPG-1|120s/);
  assert.ok(codes.has("quorum_flip_on_debias"));

  const domFlags = detectDecisionBiases({
    cards: [
      { key: "MACRO", available: true, stale: false, lean: 0.8, weight: 0.85 },
      { key: "M15", available: true, stale: false, lean: 0.8, weight: 0.15 }
    ]
  });
  assert.ok(domFlags.some((f) => f.code === "single_family_dominance"));

  const stamp = debiasStamp({ mode: "record", stats, biasFlags: flags });
  assert.equal(stamp.version, DEBIAS_QUORUM_VERSION);
  assert.equal(stamp.mode, "record");
  assert.ok(Array.isArray(stamp.bias_flags) && stamp.bias_flags.length >= 4);
});

test("DQ-3 replayQuorum excludeNeutral eliminates H1 neutral-dilution bias while holding low participation to WAIT", () => {
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const rows = [];
  const rooms = [
    {
      candle_key: "OANDA:XAUUSD:60:1",
      close_ms: t0,
      bias: "BULLISH",
      regime: "trending",
      entries: [
        { agent: "decision_matrix", bias: "NEUTRAL" },
        { agent: "risk", bias: "NEUTRAL" },
        { agent: "chronos_matrix", bias: "BULLISH" },
        { agent: "order_blocks", bias: "BULLISH" }
      ]
    },
    {
      candle_key: "OANDA:XAUUSD:60:2",
      close_ms: t0 + 3600_000,
      bias: "BULLISH",
      regime: "trending",
      entries: [
        { agent: "a1", bias: "NEUTRAL" },
        { agent: "a2", bias: "NEUTRAL" },
        { agent: "a3", bias: "NEUTRAL" },
        { agent: "a4", bias: "NEUTRAL" },
        { agent: "a5", bias: "BULLISH" }
      ]
    }
  ];

  const legacy = replayQuorum({}, rows, rooms);
  assert.equal(legacy.get("OANDA:XAUUSD:60:1").stance, "WAIT", "legacy quorum diluted to 50% by NEUTRAL seats");

  const debiased = replayQuorum({}, rows, rooms, { excludeNeutral: true, minActiveShare: 0.25 });
  assert.equal(debiased.get("OANDA:XAUUSD:60:1").stance, "BUY", "active consensus 2/2 bullish passes once NEUTRAL dilution removed");
  assert.equal(debiased.get("OANDA:XAUUSD:60:2").stance, "WAIT", "1/5 active share (20%) < 25% minActiveShare safely holds WAIT");
});

test("DQ-4 buildDecisionRecord stamps debias_audit in record/on mode and leaves off untouched", () => {
  const loaded = {
    inputs: { m5Feed: "mt5", m15Bars: [], h1Bars: [], h4Bars: [] },
    strategy: { decision: "WAIT", state: "WAIT", direction: "NEUTRAL", confidence: 0, atr_h1: 15, key_levels: { zones: [], candidates: [] } },
    h1Room: { available: true, stale: false, lean: 0.7, weight: 0.3, decision: "BUY" },
    m15Room: { available: true, stale: false, lean: 0.7, weight: 0.3, decision: "BUY" },
    h4Room: { available: true, stale: false, lean: 0.7, weight: 0.2, decision: "BUY" },
    d1Room: { available: true, stale: false, lean: 0.7, weight: 0.2, decision: "BUY" }
  };
  const offRec = buildDecisionRecord({ key: "k1", barClose: "2026-12-14T12:00:00Z", loaded, env: {} });
  assert.equal(offRec.debias_audit, undefined);

  const envRec = { DEBIAS_QUORUM_MODE: "record" };
  const aRec = assess(loaded, { env: envRec });
  const rec = buildDecisionRecord({ key: "k1", barClose: "2026-12-14T12:00:00Z", loaded, assessment: aRec, env: envRec });
  assert.equal(rec.debias_audit.mode, "record");
  assert.equal(rec.debias_audit.version, DEBIAS_QUORUM_VERSION);
});

test("DQ-5 DEBIAS_QUORUM_MODE is live in wrangler.jsonc and registered in FS1", async () => {
  const { readFileSync } = await import("node:fs");
  const { switchByKey } = await import("../src/feature-switches.mjs");
  const { councilMessages } = await import("../src/decision-engine.mjs");
  const row = switchByKey("DEBIAS_QUORUM_MODE");
  assert.equal(row.config_value, "on");
  assert.deepEqual(row.values, ["on", "record", "off"]);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"DEBIAS_QUORUM_MODE":\s*"on"/);
  const recMsgs = councilMessages({ witnesses: [], long: { checks: [] }, short: { checks: [] }, quorum: {} }, { antiBias: false });
  const onMsgs = councilMessages({ witnesses: [], long: { checks: [] }, short: { checks: [] }, quorum: {} }, { antiBias: true });
  assert.doesNotMatch(recMsgs[0].content, /Anti-bias discipline/);
  assert.match(onMsgs[0].content, /Anti-bias discipline/);
});
