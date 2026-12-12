// RFC #943 stage C (src/al-witness.mjs, AL_INTEGRATION witness; owner 2026-12-11 "jangan replace semua bobot"): the Algo
// Labs 5m evaluation as one ADDITIONAL witness card. off and record are today's decision byte for byte (record adds only
// decision.al_witness, and the council's prompt is the same); on counts the card at w <= 0.10 and scales every other
// witness by exactly 1 - w; the tuner can neither raise nor zero it; closed bars only, no lookahead, no frame built.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import * as aw from "../src/al-witness.mjs";
import { alWitnessSnapshotFrom, patternDirOf, blockedByOf } from "../src/al-witness-snapshot.mjs";
import { AL_INTEGRATION_ON_BUILT, alIntegrationEffective } from "../src/al-integration.mjs";
import { CARD_MAX_WEIGHT } from "../src/composite-witness.mjs";
import { OUTSIDE_TUNER, witnessWeightsProblems, replayDecision, TUNED_WITNESSES } from "../src/witness-tuning.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000, M5 = 300_000;
const RFC2C_OFF = { SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off" };
const W = aw.AL_WITNESS_WEIGHT;
const r4 = (x) => Math.round(x * 10_000) / 10_000;

test("ALW-1 the surface: witness on-path built, code default off, w = the 0.10 cap; outside the tuner and ENGINE_CODE; import isolation", () => {
  assert.ok(AL_INTEGRATION_ON_BUILT.includes("witness"), "the full list is pinned in ALS-2");
  assert.deepEqual(alIntegrationEffective("witness=on").witness, { requested: "on", effective: "on", on_path_built: true, note: null });
  assert.deepEqual([aw.alWitnessMode({}), aw.alWitnessMode({ AL_INTEGRATION: "witness=record" }), aw.alWitnessMode({ AL_INTEGRATION: "pm_shadow=record, witness=ON" }), aw.alWitnessMode({ AL_INTEGRATION: "witness=bogus" })], ["off", "record", "on", "off"]);
  assert.equal(aw.AL_WITNESS_WEIGHT_CAP, 0.1);
  assert.ok(W > 0 && W <= aw.AL_WITNESS_WEIGHT_CAP);
  assert.ok(OUTSIDE_TUNER.has(aw.AL_WITNESS_KEY), "replayed at its recorded weight, never tuned");
  assert.equal(TUNED_WITNESSES.includes(aw.AL_WITNESS_KEY), false);
  assert.equal(Object.keys(ENGINE_CODE).some((m) => /al-witness|algo-labs|decision-engine/.test(m)), false);
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["7f9523d8", "88a589e8"]);
  // The mode evidence restarts only under on.
  assert.equal(ruleVersionOf({ AL_INTEGRATION: "witness=record" }), ruleVersionOf({}));
  assert.match(ruleVersionOf({ AL_INTEGRATION: "witness=on" }), /\+al_witness@1/);
  // The reader the decision engine imports reaches no Algo Labs engine or frame; only the Algo Labs run imports the builder.
  const src = new URL("../src/", import.meta.url);
  const reader = readFileSync(new URL("al-witness.mjs", src), "utf8");
  assert.doesNotMatch(reader, /from\s+["'][^"']*(algo-labs-engine|algo-structure-frame|algo-labs-noise)/);
  assert.deepEqual([...reader.matchAll(/from\s+["']\.\/([^"']+)["']/g)].map((m) => m[1]), ["al-integration.mjs", "composite-witness.mjs"]);
  const importers = readdirSync(src).filter((f) => /\.(mjs|ts)$/.test(f) && /from\s+["']\.\/al-witness-snapshot(\.mjs)?["']/.test(readFileSync(new URL(f, src), "utf8")));
  assert.deepEqual(importers, ["algo-labs-view.mjs"]);
});

// An evaluation result as evaluateAlgoLabs5m gives it (price fields dropped by the builder).
const vals = (over = {}) => ({
  liquidity: { pass: true, hard_block: false, boost: false }, amd: { pass: true, hard_block: false, boost: false, caution: false },
  trend: { pass: true, hard_block: false, boost: true }, harmonic: { pass: true, hard_block: false, boost: true },
  orb_classic: { pass: true, hard_block: false, boost: false }, chart_pattern: { pass: true, hard_block: false, boost: false },
  price_projection: { pass: true, hard_block: false, boost: false }, ...over
});
const evBuy = (over = {}) => ({ schema: "cryptophys.algo-labs.v1", action: "BUY", direction: 1, candidate_pattern: "support_confluence", sd_confirmed: true, rel_vol_ratio: 1.8, mtf: { aligned: true, allowed: true, regime_tag: "with_trend" }, boost_count: 2, validators: vals(), plan: { entry: 4123.45, stop: 4110.1 }, reason: "support_confluence:with_trend", ...over });
const frameUp = { available: true, trend: { swing_dir: 1 } };
const noiseOf = (cls) => ({ tf: { "5m": { available: true, class: cls }, "15m": { available: true, class: "stable" } } });

test("ALW-2 the snapshot builder: the run's evaluation, frames and noise, price-free; the WAIT's cause; null without a bar close", () => {
  const at = Date.UTC(2026, 11, 11, 10, 15);
  const s = alWitnessSnapshotFrom({ evalRes: evBuy(), frame5m: frameUp, frame15m: { available: true, trend: { swing_dir: -1 } }, frame1h: { available: false }, noise: noiseOf("stable"), barCloseMs: at, now: at + 8_000 });
  assert.deepEqual([s.action, s.pattern_dir, s.blocked_by, s.trend, s.noise, s.ob], ["BUY", 1, null, { dir_5m: 1, dir_15m: -1, dir_1h: null }, { "5m": "stable", "15m": "stable" }, { pattern: "support_confluence", is_divergence: false, sd_confirmed: true, rel_vol_ratio: 1.8 }]);
  assert.deepEqual(s.validators.trend, { p: true, b: true, h: false, c: false });
  assert.doesNotMatch(JSON.stringify(s), PRICE_LIKE, "no price: the plan is never copied");
  assert.equal("plan" in s, false);
  // The WAIT's cause, and its pattern direction from the OB volume pattern.
  assert.deepEqual([patternDirOf("bullish_divergence"), patternDirOf("resistance_confluence"), patternDirOf("neutral")], [1, -1, 0]);
  const exec = { action: "WAIT", direction: 0, candidate_pattern: "bearish_divergence", reason: "session_rollover_blocked", ea_guard: { allowed: false, blocks: ["session_rollover_blocked"] }, validators: vals(), mtf: { aligned: true } };
  assert.deepEqual([blockedByOf(exec), alWitnessSnapshotFrom({ evalRes: exec, barCloseMs: at }).pattern_dir], ["execution", -1]);
  assert.equal(blockedByOf({ action: "WAIT", reason: "below_min_net_rrr" }), "rrr");
  assert.equal(blockedByOf({ action: "WAIT", reason: "liquidity:lens_b_health_block", hard_blocks: ["liquidity:lens_b_health_block"], ea_guard: { allowed: false, blocks: ["session_rollover_blocked"] } }), "hard_block");
  assert.equal(blockedByOf({ action: "WAIT", reason: "counter_trend_requires_divergence", ea_guard: { allowed: true, blocks: [] } }), "other");
  assert.equal(blockedByOf(evBuy()), null);
  // Turbulent noise is carried; an unavailable timeframe is null.
  assert.deepEqual(alWitnessSnapshotFrom({ evalRes: evBuy(), noise: { tf: { "5m": { available: true, class: "turbulent" }, "15m": { available: false, reason: "insufficient_bars" } } }, barCloseMs: at }).noise, { "5m": "turbulent", "15m": null });
  assert.equal(alWitnessSnapshotFrom({ evalRes: evBuy() }), null, "no bar close: no snapshot");
  assert.equal(alWitnessSnapshotFrom({ barCloseMs: at }), null, "no evaluation: no snapshot");
});

const snapOf = (ev, { at = Date.UTC(2026, 11, 11, 10, 15), frame = frameUp, noise = noiseOf("stable") } = {}) => alWitnessSnapshotFrom({ evalRes: ev, frame5m: frame, noise, barCloseMs: at, now: at + 8_000 });

test("ALW-3 the reduction: stance from the action or the blocked setup, the lean's formula and caps, holds to 0, confidence from validators and noise", () => {
  const R = aw.AL_WITNESS_RULES;
  // Entry, 2 boosts, aligned, 5m trend agrees, rel vol 1.8, S&D: 0.25 + 0.10 + 0.15 + 0.10 + 0.05 + 0.05 = 0.70.
  const e = aw.alWitnessReading(snapOf(evBuy()));
  assert.deepEqual([e.available, e.basis, e.dir, e.lean, e.confidence, e.held_by], [true, "entry", 1, 0.7, 0.95, []]);
  // The cap: every term at its top reads 0.75.
  const all = vals(Object.fromEntries(Object.keys(vals()).map((k) => [k, { pass: true, hard_block: false, boost: k !== "price_projection" }])));
  assert.equal(aw.alWitnessReading(snapOf(evBuy({ validators: all }))).lean, R.lean_max);
  // A SELL against the 5m trend, counter-trend, no boost, no volume: the floor 0.15 (0.25 - 0.10), signed.
  const sell = aw.alWitnessReading(snapOf({ action: "SELL", direction: -1, candidate_pattern: "bearish_divergence", mtf: { aligned: false, regime_tag: "counter_trend_extreme_divergence" }, validators: vals({ trend: { pass: true, boost: false }, harmonic: { pass: true, boost: false } }) }));
  assert.deepEqual([sell.dir, sell.lean], [-1, -R.lean_min]);
  // A WAIT held only by execution or the RRR floor reads the setup's direction.
  for (const reason of ["position_already_open", "below_min_net_rrr"]) {
    const w = aw.alWitnessReading(snapOf({ action: "WAIT", direction: 0, candidate_pattern: "resistance_confluence", reason, ea_guard: reason === "below_min_net_rrr" ? { allowed: true, blocks: [] } : { allowed: false, blocks: [reason] }, mtf: { aligned: true, regime_tag: "with_trend" }, validators: vals() }, { frame: { available: true, trend: { swing_dir: -1 } } }));
    assert.deepEqual([w.basis, w.dir, w.lean], ["setup", -1, -0.6], reason);
  }
  // A hard block on the setup's side, or Algo Labs' own veto on it: the lean is held at 0, the card still speaks.
  const hb = aw.alWitnessReading(snapOf({ action: "WAIT", direction: 0, candidate_pattern: "support_confluence", reason: "amd:amd_manipulation_chasing_sweep", hard_blocks: ["amd:amd_manipulation_chasing_sweep"], validators: vals({ amd: { pass: false, hard_block: true, boost: false } }) }));
  assert.deepEqual([hb.available, hb.basis, hb.lean, hb.held_by, hb.confidence], [true, "held", 0, ["hard_block"], 0.86]);
  assert.equal(aw.alWitnessCard(hb).decision, "WAIT");
  const veto = aw.alWitnessReading({ ...snapOf(evBuy()), veto_side: "BUY" });
  assert.deepEqual([veto.lean, veto.held_by], [0, ["veto_side"]]);
  assert.equal(aw.alWitnessReading({ ...snapOf(evBuy()), veto_side: "SELL" }).lean, 0.7, "a veto of the other side holds nothing");
  // No direction: unavailable (drops out of the quorum).
  for (const ev of [{ action: "WAIT", direction: 0, reason: "no_5m_ob_volume_signal", validators: vals() }, { action: "WAIT", direction: 0, candidate_pattern: "support_confluence", reason: "counter_trend_requires_divergence", ea_guard: { allowed: true, blocks: [] } }, { action: "WAIT", direction: 0, reason: "frame5m_unavailable" }]) {
    const u = aw.alWitnessReading(snapOf(ev));
    assert.deepEqual([u.available, u.lean, aw.alWitnessCard(u)], [false, null, null], ev.reason);
  }
  assert.equal(aw.alWitnessReading(null).why, "no_snapshot");
  // Confidence: the validators passing x the 5m noise factor x the caution factor.
  assert.equal(aw.alWitnessReading(snapOf(evBuy(), { noise: noiseOf("turbulent") })).confidence, 0.7);
  assert.equal(aw.alWitnessReading(snapOf(evBuy(), { noise: noiseOf("transition") })).confidence, 0.85);
  assert.equal(aw.alWitnessReading(snapOf(evBuy({ validators: vals({ amd: { pass: true, boost: false, caution: true } }) }))).confidence, 0.8);
  assert.equal(aw.alWitnessReading(snapOf(evBuy({ validators: vals({ trend: { pass: false, boost: false } }) }))).confidence, 0.86);
  // The card's shape is the witnesses' own; summary and card are price-free.
  const card = aw.alWitnessCard(e);
  assert.deepEqual(Object.keys(card), ["key", "label", "role", "weight", "available", "stale", "lean", "side", "decision", "confidence", "summary", "at"]);
  assert.deepEqual([card.key, card.weight, card.side, card.decision, card.stale], ["ALGO_LABS", W, "BULLISH", "BUY", false]);
  assert.equal(aw.alWitnessCard(e, { weight: 0.5 }).weight, aw.AL_WITNESS_WEIGHT_CAP, "never above the cap");
  for (const x of [e, sell, hb, veto, card]) assert.doesNotMatch(JSON.stringify(x), PRICE_LIKE);
});

test("ALW-4 closed bars only: the newest snapshot at or before the close, at most two 5m bars old; the ring keeps four; off reads and writes nothing", async () => {
  const close = Date.UTC(2026, 11, 11, 10, 15);
  let ring = [];
  for (let i = -5; i <= 1; i++) ring = aw.alWitnessRingWith(ring, snapOf(i === 1 ? evBuy({ action: "SELL", direction: -1 }) : evBuy(), { at: close + i * M5 }));
  assert.equal(ring.length, aw.AL_WITNESS_RING);
  assert.deepEqual(ring.map((s) => (s.bar_close_ms - close) / M5), [-2, -1, 0, 1]);
  assert.equal(aw.alWitnessSnapshotAt(ring, close).action, "BUY", "the bar after the close is never read");
  assert.equal(aw.alWitnessRingWith(ring, snapOf(evBuy(), { at: close })).filter((s) => s.bar_close_ms === close).length, 1);
  assert.equal(aw.alWitnessSnapshotAt([snapOf(evBuy(), { at: close - 3 * M5 })], close), null, "stale");
  assert.equal(aw.alWitnessSnapshotAt([snapOf(evBuy(), { at: close - 2 * M5 })], close).bar_close_ms, close - 2 * M5);
  assert.equal(aw.alWitnessSnapshotAt([snapOf(evBuy(), { at: close + M5 })], close), null, "lookahead");
  assert.equal(aw.alWitnessSnapshotAt(ring, NaN), null);
  // The store.
  let puts = 0, gets = 0;
  const store = new Map();
  const kvSpy = { get: async (k) => { gets += 1; return store.get(k) ?? null; }, put: async (k, v) => { puts += 1; store.set(k, v); } };
  assert.equal(await aw.writeAlWitnessSnapshot({ SIGNAL_CACHE: kvSpy }, snapOf(evBuy(), { at: close })), "off");
  assert.equal(await aw.readAlWitness({ SIGNAL_CACHE: kvSpy }, { closeMs: close }), null);
  assert.deepEqual([puts, gets], [0, 0]);
  const env = { SIGNAL_CACHE: kvSpy, AL_INTEGRATION: "witness=record" };
  assert.equal(await aw.writeAlWitnessSnapshot(env, snapOf(evBuy(), { at: close })), "written");
  assert.equal(JSON.parse(store.get(aw.AL_WITNESS_SNAPSHOT_KEY)).length, 1);
  const r = await aw.readAlWitness(env, { closeMs: close + 2 * 60_000 });
  assert.deepEqual([r.available, r.lean, r.age_ms], [true, 0.7, 120_000]);
  const broken = { AL_INTEGRATION: "witness=on", SIGNAL_CACHE: { get: async () => { throw new Error("kv down"); }, put: async () => { throw new Error("kv down"); } } };
  assert.equal((await aw.readAlWitness(broken, { closeMs: close })).available, false);
  assert.equal(await aw.writeAlWitnessSnapshot(broken, snapOf(evBuy(), { at: close })), "failed");
});

// The frozen production capture of 2026-11-20 through runDecisionEngine (as PCG-5 and ALG-6).
async function captureRun() {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, closeMs = Math.floor(now / M15) * M15, close = new Date(closeMs).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const answer = (stance, entry) => ({ stance, bias: stance === "BUY" ? "BULLISH" : "BEARISH", confidence: 0.7, entry_type: entry, target: "tp1", summary: `Decision ${stance}, the witnesses lean that way.`, reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] });
  const executor = (t) => ({
    connected: true, received_ms: t - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: strategy.price, ask: strategy.price + 0.2, spread_points: 20 },
    positions: [], orders: []
  });
  const run = async ({ mode = "intraday", ans, sw, snaps = [] }) => {
    de.resetDecisionSchemaCacheForTests();
    const prompts = [];
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async (model, input) => { prompts.push(JSON.stringify([model, input])); return { response: JSON.stringify(ans) }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", COUNCIL_SKIP_BLOCKED: "on", ...RFC2C_OFF, ...(sw ? { AL_INTEGRATION: `witness=${sw}` } : {}) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
    if (snaps.length) await env.SIGNAL_CACHE.put(aw.AL_WITNESS_SNAPSHOT_KEY, JSON.stringify(snaps));
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
    const signal = ea.eaSignalFromDecision({ decision: stored, now: now + 6_000 });
    const intents = oe.planIntents({ signal, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor: executor(now + 60_000), now: now + 60_000, engineEnabled: true });
    return { stored, signal, intents, prompts, sent };
  };
  const snap = (ev, ms = closeMs) => snapOf(ev, { at: ms });
  return { run, answer, snap, closeMs, loaded, now, slim };
}

const evSell = (over = {}) => evBuy({ action: "SELL", direction: -1, candidate_pattern: "resistance_confluence", ...over });

test("ALW-5 the real capture: off is unset, and record is off byte for byte but its own al_witness (decision, council prompt, EA signal, Omega, message)", async () => {
  const { run, answer, snap } = await captureRun();
  for (const mode of ["scalp", "intraday"]) {
    for (const ans of [answer("SELL", "market"), answer("SELL", "limit"), answer("BUY", "market")]) {
      for (const snaps of [[], [snap(evBuy())], [snap(evSell())]]) {
        const tag = `${mode} ${ans.stance} ${ans.entry_type} ${JSON.stringify(snaps.map((s) => s.action))}`;
        const base = await run({ mode, ans, snaps }), off = await run({ mode, ans, sw: "off", snaps }), rec = await run({ mode, ans, sw: "record", snaps });
        assert.equal("al_witness" in base.stored, false, `${tag}: unset adds nothing`);
        assert.equal("al_witness" in off.stored, false, `${tag}: off adds nothing`);
        assert.deepEqual([off.stored, off.signal, off.intents, off.prompts, off.sent], [base.stored, base.signal, base.intents, base.prompts, base.sent], `${tag}: off is today's`);
        const { al_witness: p, ...recRest } = rec.stored;
        assert.deepEqual([recRest, rec.signal, rec.intents, rec.sent], [off.stored, off.signal, off.intents, off.sent], `${tag}: record changes nothing`);
        assert.ok(off.prompts.length > 0, `${tag}: the council was asked`);
        assert.deepEqual(rec.prompts, off.prompts, `${tag}: the council's prompt is off's, byte for byte`);
        assert.doesNotMatch(rec.prompts.join("\n"), /ALGO_LABS|Algo Labs/, `${tag}: the council never sees the card under record`);
        assert.equal(p.available, snaps.length > 0, tag);
        assert.equal(p.weight_in_effect, 0, `${tag}: weight 0 in effect`);
        assert.equal(p.share, snaps.length ? W : 0, `${tag}: the share it would have`);
        assert.ok(p.weight <= W && (snaps.length ? p.weight > 0 : p.weight === 0), `${tag}: the weight it would have (w x the counting weight)`);
        assert.equal(rec.stored.witnesses.some((c) => c.key === "ALGO_LABS"), false, `${tag}: not in the quorum`);
        if (snaps.length) assert.ok(p.quorum_with && p.quorum_without, `${tag}: the would-quorum`);
        assert.doesNotMatch(JSON.stringify(p), PRICE_LIKE, `${tag}: price-free`);
      }
    }
  }
});

test("ALW-6 on: the card counts at w, every other witness at exactly (1 - w) of off's, the council reads it; no, stale or later snapshot: off's decision", async () => {
  const { run, answer, snap, closeMs } = await captureRun();
  const ans = answer("SELL", "market");
  const off = await run({ ans, sw: "off" });
  const on = await run({ ans, sw: "on", snaps: [snap(evBuy())] });
  const card = on.stored.witnesses.find((c) => c.key === "ALGO_LABS");
  assert.ok(card, "the card is in the decision's witnesses");
  assert.deepEqual([card.lean, card.available, card.share_cap], [0.7, true, W]);
  assert.ok(card.weight <= aw.AL_WITNESS_WEIGHT_CAP);
  // The owner's bound is on the share: w of the counting weight in force, exactly (the others' counting weight S is below 1
  // on the capture, so the card's weight is w x S, not a flat w).
  const othersOn = on.stored.witnesses.filter((c) => c.key !== "ALGO_LABS");
  const sOn = aw.countingWeightOf(othersOn);
  assert.ok(Math.abs(card.weight / (card.weight + sOn) - W) < 0.001, `share ${card.weight / (card.weight + sOn)}`);
  assert.ok(Math.abs(card.weight - W * aw.countingWeightOf(off.stored.witnesses)) < 0.0002);
  const offBy = Object.fromEntries(off.stored.witnesses.map((c) => [c.key, c]));
  for (const c of on.stored.witnesses.filter((x) => x.key !== "ALGO_LABS")) assert.equal(c.weight, r4(offBy[c.key].weight * (1 - W)), `${c.key} scaled by 1 - w`);
  assert.equal(on.stored.witnesses.length, off.stored.witnesses.length + 1, "an ADDITIONAL card: none replaced");
  // The TECHNICAL composite's cap holds after the scaling.
  const tech = on.stored.witnesses.find((c) => c.key === "TECHNICAL");
  assert.ok(tech && tech.weight <= CARD_MAX_WEIGHT);
  // The counting weights still sum as before: (1 - w) x off's + w (1 within rounding when off's is 1).
  const sum = (ws) => ws.filter((c) => c.quorum !== false && typeof c.weight === "number").reduce((s, c) => s + c.weight, 0);
  assert.ok(Math.abs(sum(on.stored.witnesses) - (sum(off.stored.witnesses) * (1 - W) + card.weight)) < 0.002);
  // The quorum reads it: a BUY lean against SELL-leaning witnesses lowers the short share.
  assert.ok(on.stored.quorum.short_share < off.stored.quorum.short_share);
  assert.deepEqual([on.stored.al_witness.applied, on.stored.al_witness.weight_in_effect, on.stored.al_witness.share, on.stored.al_witness.others_factor], [true, card.weight, W, 0.9]);
  assert.deepEqual(on.stored.al_witness.quorum_without.short_share, off.stored.quorum.short_share);
  // The council reads it with the other witnesses; the tuner's set is recorded as it was (the scaling is not a tuned set).
  assert.match(on.prompts.join("\n"), /ALGO_LABS/);
  assert.deepEqual(on.stored.weights, off.stored.weights);
  // Unavailable: no snapshot, a stale one, one after the close, or a WAIT without a setup: off's decision exactly.
  const none = { action: "WAIT", direction: 0, reason: "no_5m_ob_volume_signal", validators: vals() };
  for (const [label, snaps] of [["none", []], ["stale", [snap(evBuy(), closeMs - 3 * M5)]], ["lookahead", [snap(evBuy(), closeMs + M5)]], ["no setup", [snap(none)]]]) {
    const u = await run({ ans, sw: "on", snaps });
    const { al_witness: p, ...rest } = u.stored;
    assert.deepEqual([rest, u.signal, u.intents, u.prompts, u.sent], [off.stored, off.signal, off.intents, off.prompts, off.sent], label);
    assert.deepEqual([p.counted, p.applied, p.weight_in_effect], [false, false, 0], label);
  }
});

test("ALW-7 the tuner cannot move it: a tuned set giving ALGO_LABS 0.5 still yields w, the others keep their ratios; the tuner refuses and replays it fixed", async () => {
  const { loaded, now, snap } = await captureRun();
  const reading = aw.alWitnessReading(snap(evSell()), { closeMs: Math.floor(now / M15) * M15 });
  const base = de.EXTENDED_WITNESS_WEIGHTS;
  for (const weights of [{ ...base, ALGO_LABS: 0.5 }, { ...Object.fromEntries(Object.entries(base).map(([k, v]) => [k, r4(v * 0.5)])), ALGO_LABS: 0.5 }, { ...base, ALGO_LABS: 0 }]) {
    const tuned = { weights, source: "auto", id: "ww:test" };
    const env = { GLOBAL_DECISION_WEIGHTED: "true", TRADING_MODE: "intraday", SQUEEZE_GUARD: "off", ...RFC2C_OFF };
    const off = de.assess({ ...loaded(), al_witness: reading }, { now, env, witnessWeights: tuned });
    const on = de.assess({ ...loaded(), al_witness: reading }, { now, env: { ...env, AL_INTEGRATION: "witness=on" }, witnessWeights: tuned });
    const card = on.cards.find((c) => c.key === "ALGO_LABS");
    const sOn = aw.countingWeightOf(on.cards.filter((c) => c.key !== "ALGO_LABS"));
    assert.ok(Math.abs(card.weight / (card.weight + sOn) - W) < 0.001, `${weights.ALGO_LABS}: the card's share is the constant w, never the tuned key`);
    assert.ok(card.weight <= W);
    const offBy = Object.fromEntries(off.cards.map((c) => [c.key, c.weight]));
    for (const c of on.cards.filter((x) => x.key !== "ALGO_LABS")) assert.equal(c.weight, r4(offBy[c.key] * (1 - W)), c.key);
    // Ratios: any two other cards keep their ratio (within the 4-decimal rounding).
    const [a, b] = on.cards.filter((c) => c.key === "D1" || c.key === "H4");
    assert.ok(Math.abs(a.weight / b.weight - offBy[a.key] / offBy[b.key]) < 0.002);
    assert.ok(on.cards.find((c) => c.key === "TECHNICAL").weight <= CARD_MAX_WEIGHT);
    assert.deepEqual(on.witness_weights, off.witness_weights, "the recorded tuned set is not rewritten");
  }
  // The tuner never stores or proposes the key, and replays a recorded card at its recorded weight in every arm.
  assert.ok(witnessWeightsProblems({ ...base, ALGO_LABS: 0.5 }).includes("unknown_witness:ALGO_LABS"));
  const d = { witnesses: [{ key: "D1", available: true, stale: false, lean: -0.5 }, { key: "H4", available: true, stale: false, lean: -0.5 }, { key: "ALGO_LABS", available: true, stale: false, lean: 0.75, weight: W }], checks: { long: [{ id: "quorum", pass: false }], short: [{ id: "quorum", pass: true }] }, mode: "intraday", decided_ms: now };
  const r1 = replayDecision(d, { ...base, ALGO_LABS: 0.9 }), r2 = replayDecision(d, base);
  assert.deepEqual(r1, r2, "a tuned ALGO_LABS key changes no replay");
});

test("ALW-8 the stamp: record and on price-free, off none; would_change from the tuner's replay rule", () => {
  const reading = aw.alWitnessReading(snapOf(evBuy()), { closeMs: Date.UTC(2026, 11, 11, 10, 20) });
  const card = aw.alWitnessCard(reading);
  const q = (l, s) => ({ score: l - s, bias: "NEUTRAL", long_share: l, short_share: s, witnesses: 9, weight: 1 });
  assert.equal(aw.alWitnessStamp({ mode: "off", reading, card }), null);
  const rec = aw.alWitnessStamp({ mode: "record", reading, card, without: q(0.3, 0.6), withIt: q(0.35, 0.55), replay: { without: "SELL", with: "WAIT" } });
  assert.deepEqual([rec.counted, rec.applied, rec.weight, rec.weight_in_effect, rec.others_factor, rec.would_change, rec.age_s, rec.basis], [true, false, W, 0, 0.9, true, 300, "entry"]);
  const on = aw.alWitnessStamp({ mode: "on", reading, card, without: q(0.3, 0.6), withIt: q(0.35, 0.55), replay: { without: "SELL", with: "SELL" } });
  assert.deepEqual([on.applied, on.weight_in_effect, on.would_change], [true, W, false]);
  const none = aw.alWitnessStamp({ mode: "on", reading: aw.alWitnessReading(null) });
  assert.deepEqual([none.available, none.counted, none.weight, none.others_factor, none.why], [false, false, 0, 1, "no_snapshot"]);
  for (const s of [rec, on, none]) assert.doesNotMatch(JSON.stringify(s), PRICE_LIKE);
});
