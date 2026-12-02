import test from "node:test";
import assert from "node:assert/strict";
import {
  RFC1_STUDY, RFC1_RULES, PROMOTE_BAR, HORIZON_TARGETS, CONTINUATION_AGENTS, REVERSAL_AGENTS, agentClass, horizonWeights, requorum,
  quorumPasses, calibration, consensusOf, ownPlanSetups, setupFillWindow, pearson, verdictOf, reversalConfirm5m, bosConfirm5m,
  decisionRows, baselineSignals, recordsAt, runRfc1Study, smokeInput, renderMarkdown
} from "../scripts/studies/rfc1/rfc1-replay.mjs";
import { AGENT_IDS, agentsConsensus } from "../src/strategy-agents.mjs";
import { WITNESS_WEIGHTS, EXTENDED_WITNESS_WEIGHTS, quorumOf } from "../src/decision-engine.mjs";
import { priceKeysIn } from "../scripts/quant-replay-cli.mjs";
import { replayAmdStructure, generateSeededAmdSmokeBars } from "../scripts/studies/amd/amd-replay.mjs";

const cardsOf = (weights, lean = () => 0.3) => Object.entries(weights).map(([key, weight], i) => ({ key, weight, available: true, stale: false, lean: lean(key, i), at: null }));

test("RFC1: the pre-registered bar has six conditions and the verdict rule", () => {
  assert.equal(RFC1_STUDY, "cryptophys.rfc1-replay.v1");
  assert.equal(PROMOTE_BAR.filter((l) => /^\d\./.test(l)).length, 6);
  assert.equal(RFC1_RULES.isRatio, 0.6);
  assert.equal(RFC1_RULES.folds, 5);
  assert.equal(RFC1_RULES.minOosEvents, 20);
  const pass = [1, 2, 3, 4, 5, 6].map((id) => ({ id, pass: true }));
  assert.equal(verdictOf({ conditions: pass, events: 25 }).verdict, "promote_candidate");
  assert.deepEqual(verdictOf({ conditions: pass.map((c) => (c.id === 4 ? { ...c, pass: false } : c)), events: 25 }), { verdict: "hold", failed: [4] });
  assert.equal(verdictOf({ conditions: pass, events: 19 }).verdict, "insufficient_n", "under 20 OOS events");
  assert.equal(verdictOf({ conditions: pass, events: 99, synthetic: true }).verdict, "synthetic_input");
});

test("RFC1: every agent id has a class; the RFC's named continuation and reversal agents are where the task puts them", () => {
  for (const id of AGENT_IDS) assert.ok(["continuation", "reversal"].includes(agentClass(id)), id);
  for (const id of ["zone_pullback", "breakout_retest", "orb_breakout"]) assert.equal(agentClass(id), "continuation", id);
  for (const id of ["sweep_reversal", "range_fade", "amd_distribution", "amd_distribution_15r", "harmonic_prz"]) assert.equal(agentClass(id), "reversal", id);
  assert.equal(agentClass("pattern_gaps"), "reversal", "island reversals");
  assert.equal(agentClass("pattern_event"), "continuation", "Bulkowski's release patterns enter on the break");
  assert.equal(CONTINUATION_AGENTS.filter((id) => REVERSAL_AGENTS.includes(id)).length, 0);
});

test("RFC1: horizon weights scale each bucket to the RFC's share and keep the members' proportions", () => {
  for (const [weights, label] of [[WITNESS_WEIGHTS, "static"], [EXTENDED_WITNESS_WEIGHTS, "extended"]]) {
    const cards = cardsOf(weights);
    for (const mode of ["scalp", "intraday", "swing"]) {
      const w = horizonWeights(cards, mode), t = HORIZON_TARGETS[mode];
      const total = Object.values(w).reduce((s, x) => s + x, 0);
      assert.ok(Math.abs(total - 1) < 1e-9, `${label} ${mode} sums to 1 (${total})`);
      if (mode !== "swing") assert.ok(Math.abs(w.H1 - t.h1) < 1e-9, `${label} ${mode} H1 = ${t.h1}`);
      const htf = ["D1", "H4", "NEWS", "MACRO", "TREND_TF", "MACRO_DRIVERS", "CALENDAR"].reduce((s, k) => s + (w[k] ?? 0), 0);
      assert.ok(Math.abs(htf - t.htf) < 1e-9, `${label} ${mode} HTF = ${t.htf}`);
      assert.ok(Math.abs(w.D1 / w.H4 - weights.D1 / weights.H4) < 1e-9, "D1 : H4 kept");
      assert.ok(w.M15 > 0 && w.STRATEGY_AGENTS > 0, "the core bucket is weighted");
    }
    const sw = horizonWeights(cards, "swing");
    assert.ok(Math.abs(sw.H1 / sw.M15 - weights.H1 / weights.M15) < 1e-9, "swing: H1 sits in the core with M15");
  }
});

test("RFC1: requorum reproduces quorumOf and replaces only what it is given", () => {
  const cards = cardsOf(WITNESS_WEIGHTS, (k, i) => (i % 3 ? 0.4 : -0.5));
  const now = Date.parse("2026-12-01T10:01:30Z");
  assert.deepEqual(requorum(cards, now), quorumOf(cards, { now }));
  const q = requorum(cards, now, { agentsLean: -0.9 });
  assert.notDeepEqual(q, quorumOf(cards, { now }));
  const gone = requorum(cards, now, { agentsLean: null });
  assert.equal(gone.witnesses, quorumOf(cards, { now }).witnesses - 1, "a null lean takes the card out");
  assert.equal(quorumPasses({ long_share: 0.51, short_share: 0.2, score: 0 }, 1, { quorum_min: 0.5, lean: 0.15 }), true);
  assert.equal(quorumPasses({ long_share: 0.45, short_share: 0.2, score: 0.2 }, 1, { quorum_min: 0.5, lean: 0.15 }), true, "lean path");
  assert.equal(quorumPasses({ long_share: 0.45, short_share: 0.5, score: 0.2 }, 1, { quorum_min: 0.5, lean: 0.15 }), false);
  assert.equal(quorumPasses({ long_share: 0.2, short_share: 0.6, score: -0.3 }, -1, { quorum_min: 0.5, lean: 0.15 }), true);
});

test("RFC1: calibration bins, ECE and Brier", () => {
  const pairs = [{ conf: 0.8, win: true }, { conf: 0.8, win: false }, { conf: 0.5, win: false }, { conf: 0.5, win: false }];
  const c = calibration(pairs);
  assert.equal(c.n, 4);
  // bin 0.8: conf 0.8, win 0.5 (|0.3| x 2/4); bin 0.5: conf 0.5, win 0 (|0.5| x 2/4) -> 0.4
  assert.equal(c.ece, 0.4);
  assert.equal(c.brier, Number(((0.04 + 0.64 + 0.25 + 0.25) / 4).toFixed(4)));
  assert.equal(c.bins.reduce((s, b) => s + b.n, 0), 4);
  assert.equal(calibration([]).ece, null);
});

test("RFC1: consensusOf is agentsConsensus on the recorded plans, with one agent left out", () => {
  const plan = (at = false) => ({ status: "live", entry: 1, stop: 0, tp1: 2, at_level: at });
  const plans = { long: { zone_pullback: plan(true), breakout_retest: plan() }, short: { sweep_reversal: plan(), range_fade: { ...plan(), status: "shadow" } } };
  const full = consensusOf(plans);
  const direct = agentsConsensus({ long: { zone_pullback: { status: "live", plan: plans.long.zone_pullback }, breakout_retest: { status: "live", plan: plans.long.breakout_retest } }, short: { sweep_reversal: { status: "live", plan: plans.short.sweep_reversal }, range_fade: { status: "shadow", plan: plans.short.range_fade } } });
  assert.equal(full.lean, direct.lean);
  assert.equal(full.lean, Number(((2 - 1) / (3 + 1)).toFixed(2)), "a shadow agent does not speak");
  const without = consensusOf(plans, { exclude: "breakout_retest" });
  assert.equal(without.lean, 0, "one buy voice against one sell voice");
  const recs = recordsAt([{ agent: "sweep_reversal", source: "live", resolved_ms: 5, control_r: 0.4 }, { agent: "sweep_reversal", source: "shadow", resolved_ms: 5, control_r: -1 }, { agent: "sweep_reversal", source: "live", resolved_ms: 50, control_r: -1 }], 10);
  assert.deepEqual(recs, [{ agent: "sweep_reversal", setups: 1, mean_r: 0.4 }], "live records resolved by the bar only");
});

test("RFC1: own-plan setups join a repeated plan and split on a new stop or a gap", () => {
  const t0 = Date.parse("2026-12-01T10:00:00Z"), M = 900_000;
  const row = (k, stop, side = "long") => ({ close_ms: t0 + k * M, atr_h1: 10, plans: { [side]: { range_fade: { status: "live", entry: 100, stop, tp1: 110 } } } });
  const setups = ownPlanSetups([row(0, 95), row(1, 95.2), row(2, 95.1), row(3, 92), row(8, 92), row(9, 92, "short")]);
  assert.equal(setups.length, 4, "the same plan for three bars; a moved stop; a 75-minute gap; the other side");
  assert.equal(setups[0].bars, 3);
  assert.equal(setupFillWindow(setups[0]), 3 * M, "the fill window runs while the plan is repeated");
  assert.equal(setupFillWindow(setups[1]), M, "at least one bar");
});

test("RFC1: pearson", () => {
  assert.equal(pearson([1, 2, 3, 4], [2, 4, 6, 8]), 1);
  assert.equal(pearson([1, 2, 3, 4], [8, 6, 4, 2]), -1);
  assert.equal(pearson([1, 1, 1], [1, 2, 3]), null, "a constant series");
});

test("RFC1: the 5m confirmations read only bars closed by the window's end", () => {
  const m15 = generateSeededAmdSmokeBars(3);
  const { series } = smokeInput();
  const c5 = series["5m"].bars;
  const closes = [150, 200, 260, 330, 400].map((i) => Date.parse(c5[i].close_time));
  for (const closeMs of closes) for (const side of ["BUY", "SELL"]) for (const n of [3, 6]) {
    const cut = c5.filter((b) => Date.parse(b.close_time) <= closeMs + n * 300_000);
    assert.deepEqual(bosConfirm5m(c5, { closeMs, side, n, tier: "internal" }), bosConfirm5m(cut, { closeMs, side, n, tier: "internal" }));
    assert.deepEqual(reversalConfirm5m(c5, { closeMs, side, n }), reversalConfirm5m(cut, { closeMs, side, n }));
    const r = reversalConfirm5m(c5, { closeMs, side, n });
    if (r.status === "confirmed") assert.ok(r.at_ms >= closeMs, "never acts before the decision's close");
  }
  assert.equal(reversalConfirm5m(c5.slice(0, 20), { closeMs: Date.parse(c5[10].close_time), side: "BUY" }).status, "unread", "too few bars");
  assert.equal(reversalConfirm5m(c5, { closeMs: closes[0], side: "HOLD" }).status, "unread");
  assert.ok(m15.length > 0);
});

test("RFC1: decision rows and baseline signals keep only a valid non-WAIT plan", () => {
  const base = { witnesses: [], plans: {}, rules: null };
  const rows = decisionRows([
    { ...base, decision_key: "a", bar_close: "2026-12-01T10:00:00.000Z", stance: "WAIT", confidence: 0.3 },
    { ...base, decision_key: "b", bar_close: "2026-12-01T10:15:00.000Z", stance: "SELL", confidence: 0.7, trade: { side: "SELL", entry: 100, stop: 101, tp: 98, tp1: 97, strategy: "range_fade" } },
    { ...base, decision_key: "c", bar_close: "2026-12-01T10:30:00.000Z", stance: "BUY", confidence: 0.7, trade: { side: "BUY", entry: 100, stop: 101, tp: 102 } }
  ], [{ k: "b", by: null, se: 1, cand: [{ id: "range_fade", eligible: true }] }]);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].agent, "range_fade");
  assert.equal(rows[1].strategy_execution, true);
  const sigs = baselineSignals(rows);
  assert.equal(sigs.length, 1, "WAIT and a disordered plan are dropped");
  assert.equal(sigs[0].tp1, 98, "the chosen target (trade.tp) wins over tp1");
  assert.equal(sigs[0].conf, 0.7);
});

test("RFC1: the AMD replay reading carries whether the manipulation was reclaimed", () => {
  const m15 = generateSeededAmdSmokeBars(4);
  const rs = replayAmdStructure(m15, []);
  assert.ok(rs.length > 0);
  assert.ok(rs.every((r) => typeof r.reclaimed === "boolean"));
});

test("RFC1: the smoke run is price-free and every verdict is synthetic_input", async () => {
  const { report, experiments } = await runRfc1Study({ ...smokeInput(), synthetic: true, dataSource: "synthetic_smoke", runValidator: false });
  assert.deepEqual(priceKeysIn(report), []);
  for (const e of Object.values(experiments)) assert.deepEqual(priceKeysIn(e), []);
  assert.equal(report.live_change, "none");
  const verdicts = [
    ...report.calibration.floors.filter((f) => f.bar).map((f) => f.bar.verdict), report.manipulation_active.bar.verdict,
    ...["all", "cont", "rev"].map((k) => report.smc_confirm[k].bar.verdict), ...Object.values(report.htf_weighting.sets).map((x) => x.bar.verdict),
    ...Object.values(report.order_blocks.variants).map((x) => x.bar.verdict), report.min_net_rrr_2.bar.verdict,
    ...Object.values(report.modes_by_timeframe.modes).map((x) => x.bar.verdict)
  ];
  assert.equal(verdicts.length, 4 + 1 + 3 + 4 + 3 + 1 + 3);
  assert.deepEqual(Object.keys(report.order_blocks.variants), ["F1", "F2", "F3"]);
  assert.deepEqual(report.order_blocks.grid, ["5m", "15m", "1h", "4h", "1D", "mode_matched"]);
  assert.ok(report.order_blocks.no_lookahead.passed, "OBs read on a prefix equal the full read");
  assert.equal(report.min_net_rrr_2.kept + report.min_net_rrr_2.dropped, report.data.signals);
  assert.deepEqual(Object.keys(report.modes_by_timeframe.modes), ["scalp", "intraday", "swing"]);
  assert.ok(verdicts.every((v) => v === "synthetic_input"), verdicts.join());
  assert.equal(Object.keys(report.agents.table).length, AGENT_IDS.length, "all 16 agents");
  assert.equal(Object.keys(report.agents.leave_one_out).length, AGENT_IDS.length);
  assert.equal(report.calibration.floors[0].min_confidence, 0.4);
  assert.ok(report.htf_weighting.replay_fidelity.quorum_checks > 0);
  assert.match(renderMarkdown(report), /SYNTHETIC/);
});
