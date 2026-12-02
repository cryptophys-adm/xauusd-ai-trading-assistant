import test from "node:test";
import assert from "node:assert/strict";
import {
  AMD_STRUCTURE_STUDY, runStructureStudy, smokeInput, freshAgainst, earlyEntrySignals, decisionSignals, evaluateSignals, renderMarkdown,
  pedLookup, locate, locationAgrees, locationOpposes, amdActiveDir, htfTag, pboOf, completeSplits, PROMOTE_BAR, PROMOTE_MIN_OOS_EVENTS
} from "../scripts/studies/amd/amd-structure-replay.mjs";
import { replayAmdStructure, htfBiasLookup } from "../scripts/studies/amd/amd-replay.mjs";
import { priceKeysIn, assertPriceFree, priceFreeTrades } from "../scripts/quant-replay-cli.mjs";

const fresh = { state: "DISTRIBUTION", mss_confirmed: true, score: 0.72, bars_since_mss: 10, direction: 1 };

test("AMD structure study: rule A blocks only a decision against a fresh, confirmed, strong enough structure", () => {
  const c = { score: 0.7, fresh: 16 };
  assert.equal(freshAgainst(fresh, -1, c), true, "a SELL against a fresh bullish DISTRIBUTION");
  assert.equal(freshAgainst(fresh, 1, c), false, "a BUY with it");
  assert.equal(freshAgainst({ ...fresh, score: 0.64 }, -1, c), false, "score below the threshold");
  assert.equal(freshAgainst({ ...fresh, bars_since_mss: 17 }, -1, c), false, "MSS older than the freshness");
  assert.equal(freshAgainst({ ...fresh, state: "MANIPULATION" }, -1, c), false, "not DISTRIBUTION");
  assert.equal(freshAgainst({ ...fresh, mss_confirmed: false }, -1, c), false, "MSS not confirmed");
  assert.equal(freshAgainst(null, -1, c), false);
});

test("AMD structure study: decisions become ledger signals with their own entry, stop and chosen target", () => {
  const sigs = decisionSignals([
    { bar_close: "2026-12-01T10:00:00.000Z", stance: "WAIT" },
    { bar_close: "2026-12-01T10:15:00.000Z", stance: "SELL", side: "SELL", entry: 100, stop: 101, tp: 98, tp1: 97 },
    { bar_close: "2026-12-01T10:30:00.000Z", stance: "BUY", side: "BUY", entry: 100, stop: 101, tp: 102 }
  ]);
  assert.equal(sigs.length, 1, "WAIT and a disordered plan are dropped");
  assert.equal(sigs[0].tp1, 98, "the chosen target (trade.tp) wins over tp1");
});

test("AMD structure study: rule B enters on the first DISTRIBUTION bar of a structure, with the draw or the 1.5R floor", () => {
  const m15 = [
    { open: 100, high: 101, low: 99, close: 100 },
    { open: 100, high: 101, low: 99, close: 100 },
    { open: 100.2, high: 101, low: 99, close: 100 }
  ];
  const base = { state: "DISTRIBUTION", mss_confirmed: true, direction: 1, score: 0.8, close_ms: 1, identity: "x" };
  const readings = [
    { ...base, bar_idx: 0, geometry: { extreme: 98, draw: 100.8, fvg: null, atr1h: 2 } },
    { ...base, bar_idx: 1, close_ms: 2, geometry: { extreme: 98, draw: 100.8, fvg: null, atr1h: 2 } }
  ];
  const draw = earlyEntrySignals(readings, m15, { expiry: 8, target: "draw" });
  assert.equal(draw.length, 1, "one signal per structure identity");
  assert.equal(draw[0].entry, 100, "no FVG: the next bar's open");
  assert.ok(Math.abs(draw[0].stop - 97.8) < 1e-9, "beyond the manipulation extreme by 0.1 x 1H ATR");
  assert.equal(draw[0].tp1, 100.8, "the AMD draw");
  const floor = earlyEntrySignals(readings, m15, { expiry: 8, target: "floor15" });
  assert.ok(Math.abs(floor[0].tp1 - (100 + 1.5 * 2.2)) < 1e-9, "the draw (0.36R) floored at 1.5R");
  const withFvg = earlyEntrySignals([{ ...readings[0], geometry: { ...readings[0].geometry, fvg: { low: 99, high: 99.6 } } }], m15, { expiry: 4, target: "floor15" });
  assert.ok(Math.abs(withFvg[0].entry - 99.3) < 1e-9, "the displacement FVG's middle");
  assert.equal(withFvg[0].fillWindowMs, 4 * 900_000, "the limit expires after N bars");
});

test("AMD structure study: the portfolio keeps at most one open signal per side", () => {
  const t0 = Date.parse("2026-12-01T00:00:00.000Z");
  const bars = Array.from({ length: 12 }, (_, i) => ({
    open_time: new Date(t0 + i * 900_000).toISOString(), close_time: new Date(t0 + (i + 1) * 900_000).toISOString(),
    open: 100, high: 100.5 + (i > 8 ? 3 : 0), low: 99.5, close: 100
  }));
  const s = (ms) => ({ kind: "decision", side: "BUY", entry: 100, stop: 98, tp1: 103, opened_ms: ms, fillWindowMs: 8 * 3_600_000 });
  const ev = evaluateSignals([s(t0), s(t0 + 900_000)], bars, Date.parse(bars.at(-1).close_time));
  assert.equal(ev.outcomes.filter((o) => o.taken).length, 1, "the second BUY waits for the first to close");
  assert.equal(ev.trades.length, 1);
});

test("AMD structure study: the replay is point-in-time and the HTF bias reads closed bars only", () => {
  const { m15Raw, h1Raw, h4Raw } = smokeInput();
  const biasAt = htfBiasLookup(h1Raw, h4Raw);
  assert.equal(biasAt(Date.parse(h4Raw[0].open_time)), "NEUTRAL", "nothing closed yet");
  const full = replayAmdStructure(m15Raw.slice(0, 260), h1Raw, { biasAt });
  const prefix = replayAmdStructure(m15Raw.slice(0, 200), h1Raw, { biasAt });
  const key = (r) => `${r.state}|${r.direction}|${r.score}|${r.bars_since_mss}|${r.htf_bias}`;
  assert.deepEqual(prefix.map(key), full.slice(0, prefix.length).map(key), "later bars never change an earlier reading");
});

test("AMD structure study: the smoke report is price-free, checks lookahead, and never promotes synthetic input", async () => {
  const { report, experiments } = await runStructureStudy({ ...smokeInput(), synthetic: true, dataSource: "synthetic_smoke", runValidator: true, python: "/nonexistent/python" });
  assert.equal(report.schema, AMD_STRUCTURE_STUDY);
  assert.equal(report.live_change, "none");
  assert.equal(report.no_lookahead.passed, true);
  assert.deepEqual(priceKeysIn(report), []);
  for (const e of Object.values(experiments)) {
    assert.deepEqual(priceKeysIn(e), [], "experiments carry R, times and labels only");
    assert.equal(e.meta.synthetic, true);
  }
  for (const k of ["rule_a", "rule_b", "rule_ab"]) assert.equal(report[k].verdict, "synthetic_input");
  assert.equal(report.rule_a.grid.length, 9, "score 0.6/0.7/0.8 x freshness 8/16/24");
  assert.equal(report.rule_b.grid.length, 6);
  assert.equal(report.baseline.stress_ladder.length, 3);
  assert.equal(report.inputs_not_rebuilt.lens_b_sweep, null);
  const md = renderMarkdown(report);
  assert.match(md, /SYNTHETIC/);
  assert.doesNotMatch(md, /\b\d{3,4}\.\d{2}\b/, "no price-like number in the markdown");
});

test("quant-replay-cli: the price guard finds forbidden keys at any depth and priceFreeTrades drops them", () => {
  assert.deepEqual(priceKeysIn({ a: [{ entry: 1 }], b: { geometry: {} } }), ["$.a[0].entry", "$.b.geometry"]);
  assert.throws(() => assertPriceFree({ x: { stop: 1 } }), /not price-free/);
  const t = priceFreeTrades([{ net_r: 1, gross_r: 1.1, cost_r: 0.1, side: "BUY", entry: 1, exit: 2, stop: 0, lots: 0.1, open_ms: 1, close_ms: 2 }], () => "oos");
  assert.deepEqual(priceKeysIn(t), []);
  assert.equal(t[0].split, "oos");
});

test("AMD x SMC: location in the premium/discount range, with the 5% equilibrium band", () => {
  const pd = { swing_low: 100, range: 10 };
  assert.equal(locate(pd, 101).location, "discount");
  assert.equal(locate(pd, 105.2).location, "equilibrium");
  assert.equal(locate(pd, 109).location, "premium");
  assert.equal(locate(null, 105), null);
  assert.equal(locationAgrees(locate(pd, 101), 1), true, "buy in discount");
  assert.equal(locationAgrees(locate(pd, 101), -1), false);
  assert.equal(locationAgrees(locate(pd, 104.9), 1, "zone"), false, "equilibrium is not discount");
  assert.equal(locationAgrees(locate(pd, 104.9), 1, "mid"), true, "but it is below the middle");
  assert.equal(locationOpposes(locate(pd, 109), 1), true, "buy in premium");
  assert.equal(locationOpposes(locate(pd, 101), -1), true, "sell in discount");
  assert.equal(locationOpposes(locate(pd, 105), -1), false);
  assert.equal(amdActiveDir({ state: "MANIPULATION", direction: -1 }), -1);
  assert.equal(amdActiveDir({ state: "EXPIRED", direction: -1 }), 0);
  assert.deepEqual([htfTag("BULLISH", 1), htfTag("NEUTRAL", 1), htfTag("BEARISH", 1)], ["agree", "neutral", "oppose"]);
});

test("AMD x SMC: the premium/discount range is point-in-time (later bars never change an earlier range)", () => {
  const { m15Raw, h1Raw } = smokeInput();
  const full = pedLookup(m15Raw, h1Raw), prefix = pedLookup(m15Raw.slice(0, 300), h1Raw.filter((b) => Date.parse(b.close_time) <= Date.parse(m15Raw[299].close_time)));
  for (const i of [120, 200, 299]) {
    const t = Date.parse(m15Raw[i].close_time);
    assert.deepEqual(prefix(t), full(t), `bar ${i}`);
  }
});

test("AMD x SMC: the smoke report carries the confluence cells, price-free, and never promotes", async () => {
  const { report } = await runStructureStudy({ ...smokeInput(), synthetic: true, dataSource: "synthetic_smoke", python: "/nonexistent/python" });
  const sm = report.smc;
  assert.deepEqual(Object.keys(sm.rule_c).sort(), ["h1_mid", "h1_zone", "m15_mid", "m15_zone"]);
  assert.deepEqual(Object.keys(sm.rule_a2).sort(), ["h1", "m15"]);
  assert.deepEqual(Object.keys(sm.location_only).sort(), ["h1", "m15"]);
  assert.deepEqual(Object.keys(sm.htf_split.b).sort(), ["agree", "neutral", "oppose"]);
  for (const v of [...Object.values(sm.rule_c), ...Object.values(sm.rule_a2), ...Object.values(sm.location_only)]) assert.equal(v.verdict, "synthetic_input");
  assert.deepEqual(priceKeysIn(sm), []);
  assert.match(renderMarkdown(report), /AMD x SMC premium \/ discount/);
});

test("AMD x SMC: the pre-registered bar is in the report, applied to every rule, and PBO matches the validator's rule", async () => {
  assert.equal(PROMOTE_BAR.length, 8, "six conditions, the otherwise line and the correction for additive rules");
  assert.match(PROMOTE_BAR.at(-1), /^Correction /);
  assert.equal(PROMOTE_MIN_OOS_EVENTS, 20);
  // quant_validator.py's own PBO test case: 3 of 4 splits pick a config below the OOS median.
  assert.equal(pboOf({ is_scores_per_split: [[2, 1], [2, 1], [2, 1], [2, 1]], oos_scores_per_split: [[-0.5, 1.2], [-0.4, 1.1], [-0.3, 1.0], [1.1, 0.2]] }), 0.75);
  assert.equal(pboOf(null), null, "no grid: n/a, which fails condition 4");
  const { report } = await runStructureStudy({ ...smokeInput(), synthetic: true, dataSource: "synthetic_smoke", python: "/nonexistent/python" });
  const rules = [report.rule_a, report.rule_b, report.rule_ab, ...Object.values(report.smc.rule_a2), ...Object.values(report.smc.location_only), ...Object.values(report.smc.rule_c)];
  for (const r of rules) {
    assert.deepEqual(r.bar.conditions.map((c) => c.id), [1, 2, 3, 4, 5, 6]);
    assert.equal(r.verdict, "synthetic_input", "synthetic input is never promoted, whatever the bar says");
  }
  assert.equal(report.smc.no_lookahead.passed, true, "the SMC reading passes its own prefix check");
  assert.ok(Object.keys(report.smc.decision_buckets.m15.by_location_and_amd).length > 0);
  for (const k of Object.keys(report.smc.decision_buckets.m15.relative_to_side)) assert.match(k, /^(location_with|location_against|equilibrium|no_range)\|amd_(with|against|none)$/);
  const md = renderMarkdown(report);
  assert.match(md, /pre-registered by the orchestrator/);
  assert.match(md, /P \/ EQ \/ D x AMD direction/);
});

test("Rule D (5m confirmation) and rule E: present, price-free, 5m point-in-time, never promoted on synthetic input", async () => {
  const { report } = await runStructureStudy({ ...smokeInput(), synthetic: true, dataSource: "synthetic_smoke", python: "/nonexistent/python" });
  const c5 = report.confirm_5m;
  assert.ok(c5, "the 5m section runs when 5m bars are given");
  assert.equal(c5.no_lookahead.passed, true, "5m events from a prefix equal the full run's");
  for (const x of [c5.d1, c5.d2.m15, c5.d2.h1, c5.d3, report.rule_e]) {
    assert.equal(x.verdict, "synthetic_input");
    assert.deepEqual(x.bar.conditions.map((c) => c.id), [1, 2, 3, 4, 5, 6]);
  }
  assert.equal(c5.d1.grid.length, 6, "N 3/6/12 x internal/swing");
  assert.equal(report.rule_e.grid.length, 4);
  assert.equal(c5.d3.bar.judged_on, "baseline U rule (additive, corrected bar)", "D3 is additive");
  assert.ok(c5.d1.robustness.permutation.permutations > 0);
  assert.deepEqual(priceKeysIn(c5), []);
  assert.deepEqual(priceKeysIn(report.rule_e), []);
  const md = renderMarkdown(report);
  assert.match(md, /Rule D: 5m structure confirmation/);
  assert.match(md, /NOT tradable/);
  // Without 5m bars the section is absent, and the rest of the study is unchanged.
  const { m5Raw, ...rest } = smokeInput();
  const plain = await runStructureStudy({ ...rest, synthetic: true, dataSource: "synthetic_smoke", python: "/nonexistent/python" });
  assert.equal(plain.report.confirm_5m, null);
});

test("AMD structure study: a rule's own limit expires after its window, even when the next bar touches it (Codex review of #786)", () => {
  const t0 = Date.parse("2026-12-01T00:00:00.000Z");
  const bars = Array.from({ length: 8 }, (_, i) => ({
    open_time: new Date(t0 + i * 900_000).toISOString(), close_time: new Date(t0 + (i + 1) * 900_000).toISOString(),
    open: 101, high: 101.5, low: i === 2 ? 99.8 : 100.5, close: 101
  }));
  const now = Date.parse(bars.at(-1).close_time);
  // The limit at 100 is first reached by bar 2; the window is 2 bars (bars 0 and 1).
  const sig = (kind) => ({ kind, side: "BUY", entry: 100, stop: 98, tp1: 104, opened_ms: t0, fillWindowMs: 2 * 900_000 });
  const early = evaluateSignals([sig("early")], bars, now);
  assert.equal(early.outcomes[0].res.status, "cancelled");
  assert.equal(early.outcomes[0].res.exit_reason, "unfilled", "a rule's entry touched after its window does not fill");
  const dec = evaluateSignals([sig("decision")], bars, now);
  assert.ok(dec.outcomes[0].res.filled_at, "an engine decision keeps the Signal Ledger's own rule");
});

test("AMD x SMC: a fold without trades has no score, and PBO is unavailable rather than fed a fabricated 0 (Codex review of #786)", () => {
  const split = completeSplits({ is_scores_per_split: [[0.5, null], [0.4, 0.2]], oos_scores_per_split: [[0.1, 0.3], [-0.2, 0.3]] });
  assert.equal(split.splits_total, 2);
  assert.equal(split.splits_dropped, 1, "the split where one config has no IS trades is dropped");
  assert.deepEqual(split.is_scores_per_split, [[0.4, 0.2]]);
  assert.equal(pboOf(split), 1, "the remaining split: the IS-best config is below the OOS median");
  const none = completeSplits({ is_scores_per_split: [[null, 1]], oos_scores_per_split: [[0, 1]] });
  assert.equal(pboOf(none), null, "no complete split: PBO n/a");
  assert.equal(pboOf({ is_scores_per_split: [[null, 1]], oos_scores_per_split: [[0, 1]] }), null, "a null score never counts as 0");
});

test("AMDS-PIN the study's SMC profile is pinned by value (SMC_V1: internalK 2, swingK 5, band 0.05, 160 bars)", async () => {
  const { STUDY_SMC, STUDY_SMC_BARS } = await import("../scripts/studies/amd/amd-structure-replay.mjs");
  assert.deepEqual([STUDY_SMC.internalK, STUDY_SMC.swingK, STUDY_SMC.pedBand, STUDY_SMC_BARS], [2, 5, 0.05, 160]);
  assert.ok(Object.isFrozen(STUDY_SMC));
});

test("AMDS-PROFILE the toolkit re-test switch: v1 is the default and unchanged; toolkit is labelled and runs price-free", async () => {
  const { runStructureStudy, smokeInput, STUDY_PROFILES } = await import("../scripts/studies/amd/amd-structure-replay.mjs");
  const strip = (r) => JSON.stringify({ ...r, created_at_utc: null });
  const base = { ...smokeInput(), synthetic: true, dataSource: "synthetic_smoke", python: "/nonexistent/python" };
  const a = (await runStructureStudy(base)).report, b = (await runStructureStudy({ ...base, profile: "v1" })).report;
  assert.equal(strip(a), strip(b), "no profile = v1, byte for byte");
  assert.equal(a.smc_profile, undefined, "the v1 report carries no profile field (unchanged shape)");
  const t = (await runStructureStudy({ ...base, profile: "toolkit" })).report;
  assert.deepEqual(t.smc_profile, { name: "toolkit", ped_bars: 500, swing_lookback: 50, ped_band: 0.05, tiers_5m: { internal: 5, swing: 5 } });
  assert.deepEqual(priceKeysIn(t), []);
  assert.equal(STUDY_PROFILES.v1.tiers.internal, 2);
  assert.deepEqual({ ...STUDY_PROFILES.toolkit_ped.tiers }, { ...STUDY_PROFILES.v1.tiers }, "toolkit_ped: the Toolkit P/E/D, V1 5m tiers");
  assert.equal(STUDY_PROFILES.toolkit_ped.ped, STUDY_PROFILES.toolkit.ped);
  await assert.rejects(() => runStructureStudy({ ...base, profile: "nope" }), /unknown SMC profile/);
});
