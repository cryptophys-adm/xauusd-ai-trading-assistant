// Athena (Nexus Local, RFC #1064): the copy holds to the live version's settings (the owner on #1064, 2026-12-17, item 2),
// so the port cannot drift from it unnoticed. LIVE is what the live version loads, taken from the tag
// nexus-local-live-2026-12-17 (f8c341a) of cryptophys-adm/cryptophys-algo-labs-local: `loadConfig({ envPath:
// "deploy/nexus-local.live.env" })` of its src/config.mjs (the file's keys, the loader's defaults for the keys the file
// leaves out), its engine's LOCAL_RULES and LOCAL_WEIGHTS, its entry step's NEXUS_DEFAULTS, and the executor's bar
// buffers of docs/NEXUS_LOCAL.md "The version in use" (BarsM15, BarsH1, BarsH4). Read from the tag by hand; the private
// repository is not reachable from CI. A new dated tag changes this table and this test together.
import test from "node:test";
import assert from "node:assert/strict";
import { ATHENA_RULES, ATHENA_WEIGHTS, ATHENA_SOURCE, ATHENA_TFS } from "../src/athena-engine.mjs";
import { ATHENA_PAPER_RULES, ATHENA_ARMS, ATHENA_BASE_SPREAD } from "../src/athena-paper.mjs";

const LIVE = Object.freeze({
  tag: "nexus-local-live-2026-12-17", commit: "f8c341a",
  // deploy/nexus-local.live.env, then src/config.mjs defaults
  nexusLocalPlan: "burst", // NEXUS_LOCAL_PLAN=burst
  nexusBurstTrend: "d1", // NEXUS_BURST_TREND=d1: daily, 4H, 1H and 15m asked
  nexusBurstConfirm: false, // NEXUS_BURST_CONFIRM=false: the 15m candle is not asked
  nexusBurstEntry: "m15", // default: no 1m entry
  nexusMaxPositions: 1, // NEXUS_BURST_MAX_POSITIONS=1
  nexusBurstTp: 60, nexusBurstStop: 60, // defaults, 1R each
  nexusBurstLocks: [[8, 1], [20, 8], [40, 25]], // default NEXUS_BURST_LOCKS
  nexusBurstHours: [7, 20], // default NEXUS_BURST_HOURS=7-20 (UTC)
  maxDailyLossR: 3, // ALGO_MAX_DAILY_LOSS_R=3
  nexusMaxSignalAgeMin: 10, // NEXUS_MAX_SIGNAL_AGE_MIN=10
  nexusMaxChaseFraction: 0.5, // NEXUS_MAX_CHASE_FRACTION=0.5
  nexusHoldMaxHours: 72, // NEXUS_HOLD_MAX_HOURS=72
  nexusCloseOnOpposite: true, // NEXUS_CLOSE_ON_OPPOSITE=true
  selfDefense: "off", nexusRiskFit: "off", // ALGO_SELF_DEFENSE=off, NEXUS_RISK_FIT=off: they block nothing
  // src/nexus-local-engine.mjs LOCAL_RULES and LOCAL_WEIGHTS
  lean: 0.15, quorum_min: 0.5, min_h1_bars: 480, min_h4_bars: 120, pivot_k_h4: 3, pivot_k_h1: 5,
  weights: { D1: 0.1263, H4: 0.1263, H1: 0.1263, M15: 0.0947, KEY_LEVELS: 0.0395, REGIME: 0.0395, TREND_TF: 0.0395 },
  // the executor's inputs (BarsM15, BarsH1, BarsH4)
  buffers: { m15: 520, h1: 520, h4: 140 },
});

test("ALV-1 the copy is pinned to the live tag", () => {
  assert.equal(ATHENA_SOURCE.live_tag, LIVE.tag);
  assert.equal(ATHENA_SOURCE.engine_commit, LIVE.commit);
});

test("ALV-2 the plan: the burst plan with the daily trend asked, no candle, a 15m entry from 07:00 to 20:00 UTC, 1R each way, the live locks", () => {
  assert.equal(LIVE.nexusLocalPlan, "burst");
  assert.deepEqual([...ATHENA_TFS], LIVE.nexusBurstTrend === "d1" ? ["D1", "H4", "H1", "M15"] : ["H4", "H1", "M15"]);
  assert.equal(LIVE.nexusBurstConfirm, false, "the port has no candle check: it holds only while the live setting is false");
  assert.equal(LIVE.nexusBurstEntry, "m15", "the port has no 1m entry: it holds only while the live setting is m15");
  assert.deepEqual([ATHENA_RULES.burst_tp, ATHENA_RULES.burst_stop], [LIVE.nexusBurstTp, LIVE.nexusBurstStop]);
  assert.deepEqual(ATHENA_RULES.burst_locks.map((l) => [...l]), LIVE.nexusBurstLocks);
  assert.deepEqual([ATHENA_RULES.burst_from_hour, ATHENA_RULES.burst_to_hour], LIVE.nexusBurstHours);
});

test("ALV-3 the engine: the mark, the quorum, the history it waits for, the swings, the weights and the buffers", () => {
  assert.deepEqual([ATHENA_RULES.lean, ATHENA_RULES.quorum_min, ATHENA_RULES.min_h1_bars, ATHENA_RULES.min_h4_bars, ATHENA_RULES.pivot_k_h4, ATHENA_RULES.pivot_k_h1],
    [LIVE.lean, LIVE.quorum_min, LIVE.min_h1_bars, LIVE.min_h4_bars, LIVE.pivot_k_h4, LIVE.pivot_k_h1]);
  assert.deepEqual({ ...ATHENA_WEIGHTS }, LIVE.weights);
  assert.deepEqual({ ...ATHENA_RULES.buffers }, LIVE.buffers);
});

test("ALV-4 the positions: the entry window (10 minutes, half a stop), 72 hours, the 3R day limit, 1 position as the live arm", () => {
  assert.equal(ATHENA_PAPER_RULES.max_signal_age_ms, LIVE.nexusMaxSignalAgeMin * 60_000);
  assert.equal(ATHENA_PAPER_RULES.max_chase_fraction, LIVE.nexusMaxChaseFraction);
  assert.equal(ATHENA_PAPER_RULES.hold_ms, LIVE.nexusHoldMaxHours * 3_600_000);
  assert.equal(ATHENA_PAPER_RULES.day_cap_r, LIVE.maxDailyLossR);
  assert.equal(LIVE.nexusCloseOnOpposite, true, "the port always closes on an opposite plan");
  const live = ATHENA_ARMS.filter((a) => a.live);
  assert.deepEqual(live.map((a) => [a.arm, a.max_positions, a.plan]), [["p1", LIVE.nexusMaxPositions, "athena"]], "one arm is the live version: 1 position, at the default cost");
  assert.deepEqual([LIVE.selfDefense, LIVE.nexusRiskFit], ["off", "off"], "both off live: the port has neither");
  assert.equal(ATHENA_BASE_SPREAD, 0.22);
});
