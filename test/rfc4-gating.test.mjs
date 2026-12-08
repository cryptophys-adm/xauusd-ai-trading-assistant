import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  RFC4_GATING_VERSION,
  rfc4GatingMode,
  cautionHaircut,
  auctionExhaustionVeto,
  evaluateMetaExpectancy,
  evaluateTieredSizing,
  evaluateD6FastTrack,
  evaluatePostEntryTightening,
  assessRfc4Gating,
  rfc4GatingReading,
} from "../src/rfc4-gating.mjs";
import { priceKeysIn } from "../src/cfc-pack.mjs";

test("RFC4-1: rfc4GatingMode defaults to off, accepts record, and never returns on", () => {
  assert.equal(rfc4GatingMode({}), "off");
  assert.equal(rfc4GatingMode({ RFC4_GATING_MODE: "record" }), "record");
  assert.equal(rfc4GatingMode({ RFC4_GATING_MODE: "RECORD" }), "record");
  assert.equal(rfc4GatingMode({ RFC4_GATING_MODE: "on" }), "off");
  assert.equal(rfc4GatingMode({ RFC4_GATING_MODE: "garbage" }), "off");
});

test("RFC4-2: cautionHaircut scales deterministically (-20%..-25%, floor 0.50x) and forces WAIT at >=3 cautions", () => {
  const zero = cautionHaircut([], 1);
  assert.equal(zero.multiplier, 1);
  assert.equal(zero.should_wait, false);

  const one = cautionHaircut(["event_nearby"], 1);
  assert.equal(one.active_count, 1);
  assert.equal(one.multiplier, 0.8);
  assert.equal(one.should_wait, false);

  const two25 = cautionHaircut(["c1", "c2"], 1, {}, { step: 0.25 });
  assert.equal(two25.multiplier, 0.5);
  assert.equal(two25.should_wait, false);

  const threeWithSupplemental = cautionHaircut(["c1"], 1, {
    opposing_harmonic_prz_htf: true,
    smc_position_pct: 82, // BUY in Premium 70-95%
  });
  assert.equal(threeWithSupplemental.active_count, 3);
  assert.equal(threeWithSupplemental.multiplier, 0);
  assert.equal(threeWithSupplemental.should_wait, true);
  assert.equal(threeWithSupplemental.reason, "caution_threshold_exceeded");
});

test("RFC4-3: 3-of-3 Institutional Auction Exhaustion veto requires all 3 conditions simultaneously", () => {
  // 2 of 3: no veto
  const twoOfThree = auctionExhaustionVeto("BUY", {
    smc_position_pct: 97,
    gmi_absorption_dir: -1,
    harmonic_prz_dir: -1,
    harmonic_prz_state: "PRZ_PROJECTED", // not yet D_IN_PRZ / REVERSAL_CONFIRMED
  });
  assert.equal(twoOfThree.vetoed, false);
  assert.equal(twoOfThree.count, 2);

  // 3 of 3 for BUY
  const vetoBuy = auctionExhaustionVeto("BUY", {
    smc_position_pct: 96.5,
    gmi_absorption_dir: -1,
    harmonic_prz_dir: -1,
    harmonic_prz_state: "D_IN_PRZ",
  });
  assert.equal(vetoBuy.vetoed, true);
  assert.equal(vetoBuy.count, 3);
  assert.equal(vetoBuy.reason, "auction_exhaustion_3_of_3");

  // Mirror 3 of 3 for SELL with strong opposing demand zone
  const vetoSell = auctionExhaustionVeto("SELL", {
    smc_position_pct: 3.2,
    gmi_opposing_absorption: true,
    strong_opposing_zone: true,
  });
  assert.equal(vetoSell.vetoed, true);
  assert.equal(vetoSell.count, 3);
});

test("RFC4-4: Grade A++/A/B/WAIT tiered sizing and defensive 0.50x Dual-Chaotic cap", () => {
  const aPlus = evaluateTieredSizing({
    pillars: { order_flow_auction: true, structure_location: true, target_geometry: true, htf_macro: true },
    confidence: 0.78,
    mode: "intraday",
  });
  assert.equal(aPlus.grade, "A++");
  assert.equal(aPlus.final_multiplier, 1.25);

  const gradeA = evaluateTieredSizing({
    pillars: { order_flow_auction: true, structure_location: true, target_geometry: true, htf_macro: false },
    confidence: 0.65,
    mode: "intraday",
  });
  assert.equal(gradeA.grade, "A");
  assert.equal(gradeA.final_multiplier, 1.0);

  // Dual-Chaotic does NOT hard-block, caps at 0.50x and prefers limit_first
  const dualChaotic = evaluateTieredSizing({
    pillars: { order_flow_auction: true, structure_location: true, target_geometry: true, htf_macro: true },
    confidence: 0.80,
    h1_chaotic: true,
    m15_chaotic: true,
    mode: "intraday",
  });
  assert.equal(dualChaotic.grade, "B");
  assert.equal(dualChaotic.dual_chaotic, true);
  assert.equal(dualChaotic.final_multiplier, 0.5);
  assert.equal(dualChaotic.prefer_limit_first, true);

  // Counter-absorption or <2 pillars forces WAIT
  const waitCounter = evaluateTieredSizing({
    pillars: { order_flow_auction: true, structure_location: true, target_geometry: true, htf_macro: true },
    confidence: 0.80,
    counter_absorption: true,
  });
  assert.equal(waitCounter.grade, "WAIT");
  assert.equal(waitCounter.final_multiplier, 0);
});

test("RFC4-5: D6 Fast-Track requires reclaimed sweep <=15m + GMI absorption/squeeze at OB/LVN/PRZ and obeys D8 spread guard", () => {
  const pass = evaluateD6FastTrack("BUY", {
    lens_b_reclaimed_sweep: true,
    lens_b_sweep_dir: 1,
    lens_b_sweep_age_min: 10,
    gmi_absorption: true,
    gmi_dir: 1,
    key_level_kind: "OB",
  });
  assert.equal(pass.qualified, true);
  assert.equal(pass.blocked_by_d8, false);

  const blockedSpread = evaluateD6FastTrack("BUY", {
    lens_b_spread_spike: true,
    lens_b_reclaimed_sweep: true,
    lens_b_sweep_dir: 1,
    lens_b_sweep_age_min: 5,
    gmi_absorption: true,
    gmi_dir: 1,
    key_level_kind: "PRZ",
  });
  assert.equal(blockedSpread.qualified, false);
  assert.equal(blockedSpread.blocked_by_d8, true);
  assert.equal(blockedSpread.reason, "d8_spread_spike");

  const staleSweep = evaluateD6FastTrack("SELL", {
    lens_b_reclaimed_sweep: true,
    lens_b_sweep_dir: -1,
    lens_b_sweep_age_min: 20,
    gmi_squeeze: true,
    gmi_dir: -1,
    key_level_kind: "LVN",
  });
  assert.equal(staleSweep.qualified, false);
});

test("RFC4-6: Post-entry telemetry tightening only fires when profit is locked (#734 / ADR-0020 am.4)", () => {
  const notLocked = evaluatePostEntryTightening("BUY", { profit_locked: false, unrealized_r: 1.5 }, {
    climax_exit: "long_exit",
    opposing_prz_active: true,
  });
  assert.equal(notLocked.tighten_advisory, false);
  assert.equal(notLocked.reason, "profit_not_locked");

  const locked = evaluatePostEntryTightening("BUY", { profit_locked: true, unrealized_r: 1.2 }, {
    climax_exit: "long_exit",
    opposite_choch_plus: true,
  });
  assert.equal(locked.tighten_advisory, true);
  assert.equal(locked.action, "tighten_trail_or_partial_tp");
  assert.deepEqual(locked.signals, ["wilder_rsi12_exit_cross", "opposite_choch_plus"]);
});

test("RFC4-7: Meta-labeling expectancy gate fails closed when uncalibrated and evaluates E[R] when calibrated", () => {
  assert.equal(evaluateMetaExpectancy({ calibrated: false, ece: 0.02, pbo: 0.1, p_win: 0.6, r_net: 2 }).eligible, false);
  assert.equal(evaluateMetaExpectancy({ calibrated: true, ece: 0.12, pbo: 0.1, p_win: 0.6, r_net: 2 }).eligible, false);

  const ok = evaluateMetaExpectancy({ calibrated: true, ece: 0.03, pbo: 0.20, p_win: 0.55, r_net: 1.8 });
  assert.equal(ok.eligible, true);
  assert.equal(ok.pass, true);
  assert.equal(ok.expected_r, 0.54);

  const neg = evaluateMetaExpectancy({ calibrated: true, ece: 0.03, pbo: 0.20, p_win: 0.30, r_net: 1.5 });
  assert.equal(neg.eligible, true);
  assert.equal(neg.pass, false);
  assert.equal(neg.expected_r, -0.25);
});

test("RFC4-8: assessRfc4Gating & rfc4GatingReading are strictly price-free and never wired into live paths", () => {
  const full = assessRfc4Gating({
    direction: "BUY",
    confidence: 0.68,
    trading_mode: "intraday",
    cautions: ["event_nearby"],
    caution_ctx: { trend_strength_r2: 0.32, playbook: "zone_pullback" },
    pillars: { order_flow_auction: true, structure_location: true, target_geometry: true, htf_macro: false },
    exhaustion_ctx: { smc_position_pct: 60 },
    meta: { calibrated: false },
    fast_track_ctx: { lens_b_reclaimed_sweep: true, lens_b_sweep_dir: 1, lens_b_sweep_age_min: 8, gmi_absorption: true, gmi_dir: 1, key_level_kind: "OB" },
    position: { profit_locked: true, unrealized_r: 0.8 },
    post_entry_telemetry: { opposing_prz_active: true },
  }, { RFC4_GATING_MODE: "record" });

  assert.equal(full.schema, RFC4_GATING_VERSION);
  assert.equal(full.applied, false);
  assert.deepEqual(priceKeysIn(full), []);

  const reading = rfc4GatingReading(full);
  assert.equal(reading.available, true);
  assert.equal(reading.applied, false);
  assert.deepEqual(priceKeysIn(reading), []);

  // Record-only guard (AGENTS.md): no live decision/execution module imports src/rfc4-gating.mjs
  const liveFiles = [
    "src/decision-engine.mjs",
    "src/ea-signal.mjs",
    "src/omega-engine.mjs",
    "src/position-manager.mjs",
    "src/strategy-agents.mjs",
    "src/ledger-omega4.mjs",
  ];
  for (const rel of liveFiles) {
    const content = fs.readFileSync(path.resolve(rel), "utf8");
    assert.equal(content.includes("rfc4-gating"), false, `${rel} must not import record-only rfc4-gating.mjs`);
  }
});
