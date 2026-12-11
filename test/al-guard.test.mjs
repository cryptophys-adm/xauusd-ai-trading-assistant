// RFC #943 stage G (src/al-guard.mjs, AL_INTEGRATION guard): Algo Labs' veto_side and per-side hard blocks as a
// decision-time guardrail. off and record are today's decision byte for byte (record adds only decision.al_guard); on
// holds the vetoed or hard-blocked side before the council and never opens one; closed bars only, no lookahead.
import { parseAlIntegration } from "../src/al-integration.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import * as ag from "../src/al-guard.mjs";
import { alGuardSnapshotFrom } from "../src/al-guard-snapshot.mjs";
import { AL_INTEGRATION_SURFACES, AL_INTEGRATION_ON_BUILT, alIntegrationEffective, alIntegrationEffectiveValue } from "../src/al-integration.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { checkWords } from "../src/decision-text.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";
import { readFileSync } from "node:fs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";

const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000, M5 = 300_000;
const RFC2C_OFF = { SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off" };

test("ALG-1 the surface: guard in AL_INTEGRATION, code default off, on-path built; no engine module, both hashes as pinned", () => {
  // The full list is pinned in ALI0-1 and ALS-2; here only this surface's place in it.
  assert.ok(AL_INTEGRATION_SURFACES.includes("guard"));
  assert.ok(AL_INTEGRATION_ON_BUILT.includes("guard"));
  assert.deepEqual([ag.alGuardMode({}), ag.alGuardMode({ AL_INTEGRATION: "guard=record" }), ag.alGuardMode({ AL_INTEGRATION: "pm_shadow=record, guard=ON" }), ag.alGuardMode({ AL_INTEGRATION: "guard=bogus" })], ["off", "record", "on", "off"]);
  // on is in effect on (built); the other surfaces' on still reads record.
  const eff = alIntegrationEffective("guard=on,signal_stamp=on");
  assert.deepEqual([eff.guard.effective, eff.guard.on_path_built, eff.signal_stamp.effective], ["on", true, "record"]);
  assert.equal(alIntegrationEffectiveValue("guard=on,signal_stamp=on"), "signal_stamp=record,guard=on");
  const row = switchByKey("AL_INTEGRATION");
  assert.equal(row.default_value, "off");
  assert.equal(parseAlIntegration(row.config_value).guard, "record", "wrangler records the guard; on is the owner's flip");
  assert.equal(parseAlIntegration(row.config_value).pm_shadow, "record");
  const w = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").match(/^\s*"AL_INTEGRATION":\s*"([^"]*)"/m);
  assert.equal(ag.alGuardMode({ AL_INTEGRATION: w?.[1] }), "record", "the wrangler value parses to guard=record");
  assert.ok(row.values.includes("guard=on") && row.values.includes("pm_shadow=record,guard=record,filter=record"));
  assert.equal(Object.keys(ENGINE_CODE).some((m) => /al-guard|algo-labs|decision-engine/.test(m)), false);
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["e240305d", "88a589e8"]);
  assert.deepEqual([...ag.AL_GUARD_CHECK_IDS], ["al_veto_side", "al_hard_block"]);
  // MS2's rule version: on adds "+al_guard@1" (the mode evidence restarts); off and record add nothing.
  assert.equal(ruleVersionOf({ AL_INTEGRATION: "guard=record" }), ruleVersionOf({}));
  assert.equal(ruleVersionOf({ AL_INTEGRATION: "guard=off" }), ruleVersionOf({}));
  assert.match(ruleVersionOf({ AL_INTEGRATION: "guard=on" }), /\+al_guard@1/);
  assert.doesNotMatch(ruleVersionOf({}), /al_guard/);
  assert.deepEqual([checkWords("al_veto_side"), checkWords("al_hard_block")], ["Algo Labs veto", "Algo Labs hard block"]);
});

// A frame the validators can read (the hard blocks need only the context; the frame must be available).
const frame = { available: true, atr: 1, price: 100, primary_zones: [] };
const healthy = { lensB: { measured: true }, amd: { phase: "ACCUMULATION", direction: 0 } };

test("ALG-2 the snapshot: veto_side as Algo Labs gives it, hard blocks per side from the run's own frame; price-free", () => {
  const at = Date.UTC(2026, 11, 11, 10, 15);
  const none = alGuardSnapshotFrom({ evalRes: { reason: "no_5m_ob_volume_signal" }, frame5m: frame, validatorsCtx: healthy, barCloseMs: at, now: at + 8_000 });
  assert.deepEqual([none.veto_side, none.hard_blocks], [null, { BUY: [], SELL: [] }]);
  const veto = alGuardSnapshotFrom({ evalRes: { veto_side: "SELL", reason: "counter_trend_bullish_divergence_veto_only" }, frame5m: frame, validatorsCtx: healthy, barCloseMs: at });
  assert.equal(veto.veto_side, "SELL");
  // Liquidity Lens B unhealthy holds both sides.
  const lens = alGuardSnapshotFrom({ evalRes: {}, frame5m: frame, validatorsCtx: { ...healthy, lensB: { spread_spike: true } }, barCloseMs: at });
  assert.deepEqual(lens.hard_blocks, { BUY: ["liquidity:lens_b_health_block"], SELL: ["liquidity:lens_b_health_block"] });
  // An active manipulation sweeping down (direction -1): the SELL chases it and is held; the BUY (aligned) is caution only.
  const amd = alGuardSnapshotFrom({ evalRes: {}, frame5m: frame, validatorsCtx: { ...healthy, amd: { phase: "MANIPULATION_ACTIVE", direction: 1 } }, barCloseMs: at });
  assert.deepEqual(amd.hard_blocks, { BUY: [], SELL: ["amd:amd_manipulation_chasing_sweep"] });
  const amdUnknown = alGuardSnapshotFrom({ evalRes: {}, frame5m: frame, validatorsCtx: { ...healthy, amd: { phase: "MANIPULATION_ACTIVE", direction: 0 } }, barCloseMs: at });
  assert.deepEqual(amdUnknown.hard_blocks, { BUY: ["amd:amd_manipulation_active"], SELL: ["amd:amd_manipulation_active"] });
  // No frame: the validators were not read (null), which is not "no block".
  assert.deepEqual(alGuardSnapshotFrom({ evalRes: {}, frame5m: { available: false }, barCloseMs: at }).hard_blocks, { BUY: null, SELL: null });
  assert.equal(alGuardSnapshotFrom({ evalRes: { veto_side: "BUY" } }), null, "no bar close: no snapshot");
  assert.equal(alGuardSnapshotFrom({ evalRes: { veto_side: "LONG" }, barCloseMs: at }).veto_side, null);
  for (const s of [none, veto, lens, amd]) assert.doesNotMatch(JSON.stringify(s), PRICE_LIKE);
});

test("ALG-3 closed bars only: the newest snapshot at or before the decision's close, at most two 5m bars old; the ring keeps four", () => {
  const close = Date.UTC(2026, 11, 11, 10, 15);
  const snap = (ms, veto = null) => ({ schema: ag.AL_GUARD_SCHEMA, bar_close_ms: ms, at_ms: ms + 8_000, veto_side: veto, hard_blocks: { BUY: [], SELL: [] }, reason: null });
  let ring = [];
  for (let i = -5; i <= 1; i++) ring = ag.alGuardRingWith(ring, snap(close + i * M5, i === 1 ? "BUY" : "SELL"));
  assert.equal(ring.length, ag.AL_GUARD_RING);
  assert.deepEqual(ring.map((s) => (s.bar_close_ms - close) / M5), [-2, -1, 0, 1]);
  // The bar after the close (a late decision run) is never read: no lookahead.
  assert.equal(ag.alGuardSnapshotAt(ring, close).bar_close_ms, close);
  assert.equal(ag.alGuardSnapshotAt(ring, close).veto_side, "SELL");
  // The same bar written twice keeps one.
  assert.equal(ag.alGuardRingWith(ring, snap(close, "BUY")).filter((s) => s.bar_close_ms === close).length, 1);
  // Stale: the newest bar at or before the close is over ten minutes old.
  assert.equal(ag.alGuardSnapshotAt([snap(close - 3 * M5)], close), null);
  assert.equal(ag.alGuardSnapshotAt([snap(close - 2 * M5)], close).bar_close_ms, close - 2 * M5);
  assert.equal(ag.alGuardSnapshotAt([snap(close + M5)], close), null);
  assert.equal(ag.alGuardSnapshotAt([], close), null);
  assert.equal(ag.alGuardSnapshotAt(ring, NaN), null);
});

const sides = () => ({ long: { allowed: true, checks: [{ id: "quorum", pass: true, detail: "" }] }, short: { allowed: true, checks: [{ id: "quorum", pass: true, detail: "" }] } });

test("ALG-4 veto only: on closes the held side with a named check and never opens one; off and record leave the guards as they are", () => {
  const close = Date.UTC(2026, 11, 11, 10, 15);
  const r = ag.alGuardChecks({ bar_close_ms: close - M5, veto_side: "SELL", hard_blocks: { BUY: [], SELL: ["amd"] }, reason: "mtf_counter_trend" }, { closeMs: close });
  assert.deepEqual([r.available, r.age_ms, r.held], [true, M5, { long: [], short: ["al_veto_side", "al_hard_block"] }]);
  assert.match(r.checks.short[0].detail, /Algo Labs vetoes the SELL side/);
  const g = sides();
  assert.equal(ag.withAlGuardChecks(g, r, "record"), g);
  assert.equal(ag.withAlGuardChecks(g, r, "off"), g);
  const on = ag.withAlGuardChecks(g, r, "on");
  assert.deepEqual([on.long, on.short.allowed, on.short.checks.map((c) => c.id)], [g.long, false, ["quorum", "al_veto_side", "al_hard_block"]]);
  assert.equal(g.short.allowed, true, "a copy: the input is untouched");
  // A side that was already blocked stays blocked; a side the guard does not hold is never made allowed.
  const blocked = { long: { allowed: false, checks: [{ id: "quorum", pass: false }] }, short: { allowed: false, checks: [] } };
  const onB = ag.withAlGuardChecks(blocked, r, "on");
  assert.deepEqual([onB.long.allowed, onB.short.allowed], [false, false]);
  // Unavailable: nothing held under on.
  const un = ag.alGuardChecks(null, { closeMs: close });
  assert.deepEqual([un.available, un.held], [false, { long: [], short: [] }]);
  assert.equal(ag.withAlGuardChecks(g, un, "on"), g);
  // The stamp and the line.
  const st = ag.alGuardStamp(r, { mode: "record", stance: "SELL" });
  assert.deepEqual([st.would_hold, st.applied, st.age_s, st.veto_side], [["al_veto_side", "al_hard_block"], false, 300, "SELL"]);
  assert.equal(ag.alGuardStamp(r, { mode: "record", stance: "BUY" }).would_hold, null);
  assert.equal(ag.alGuardLine(st), null, "record says nothing in the message");
  const so = ag.alGuardStamp(r, { mode: "on", stance: "WAIT" });
  assert.equal(so.applied, true);
  assert.equal(ag.alGuardLine(so), "Algo Labs guard: SELL (veto side, hard block) held before the council.");
  assert.equal(ag.alGuardStamp(r, { mode: "off" }), null);
  assert.doesNotMatch(JSON.stringify(st), PRICE_LIKE);
});

test("ALG-5 the store: off reads and writes nothing; record and on keep the ring at its KV key", async () => {
  const close = Date.UTC(2026, 11, 11, 10, 15);
  const snap = alGuardSnapshotFrom({ evalRes: { veto_side: "BUY" }, frame5m: frame, validatorsCtx: healthy, barCloseMs: close });
  let puts = 0, gets = 0;
  const store = new Map();
  const kvSpy = { get: async (k) => { gets += 1; return store.get(k) ?? null; }, put: async (k, v) => { puts += 1; store.set(k, v); } };
  assert.equal(await ag.writeAlGuardSnapshot({ SIGNAL_CACHE: kvSpy }, snap), "off");
  assert.equal(await ag.readAlGuard({ SIGNAL_CACHE: kvSpy }, { closeMs: close }), null);
  assert.deepEqual([puts, gets], [0, 0]);
  const env = { SIGNAL_CACHE: kvSpy, AL_INTEGRATION: "guard=record" };
  assert.equal(await ag.writeAlGuardSnapshot(env, snap), "written");
  assert.equal(JSON.parse(store.get(ag.AL_GUARD_SNAPSHOT_KEY)).length, 1);
  const r = await ag.readAlGuard(env, { closeMs: close + 2 * 60_000 });
  assert.deepEqual([r.available, r.held.long], [true, ["al_veto_side"]]);
  // An unreadable store: unavailable, never a throw.
  const broken = { AL_INTEGRATION: "guard=on", SIGNAL_CACHE: { get: async () => { throw new Error("kv down"); }, put: async () => { throw new Error("kv down"); } } };
  assert.equal((await ag.readAlGuard(broken, { closeMs: close })).available, false);
  assert.equal(await ag.writeAlGuardSnapshot(broken, snap), "failed");
});

// The frozen production capture of 2026-11-20 through runDecisionEngine (as PCG-5).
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
    let calls = 0;
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => { calls += 1; return { response: JSON.stringify(ans) }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", COUNCIL_SKIP_BLOCKED: "on", ...RFC2C_OFF, ...(sw ? { AL_INTEGRATION: `guard=${sw}` } : {}) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
    if (snaps.length) await env.SIGNAL_CACHE.put(ag.AL_GUARD_SNAPSHOT_KEY, JSON.stringify(snaps));
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
    const signal = ea.eaSignalFromDecision({ decision: stored, now: now + 6_000 });
    const intents = oe.planIntents({ signal, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor: executor(now + 60_000), now: now + 60_000, engineEnabled: true });
    return { stored, signal, intents, calls, sent };
  };
  const snap = (veto, hb = { BUY: [], SELL: [] }, ms = closeMs) => ({ schema: ag.AL_GUARD_SCHEMA, bar_close_ms: ms, at_ms: ms + 8_000, veto_side: veto, hard_blocks: hb, reason: "test" });
  return { run, answer, snap, closeMs };
}

test("ALG-6 the real capture: off and record are today's decision byte for byte but record's own al_guard (stance, trade, EA signal, Omega)", async () => {
  const { run, answer, snap } = await captureRun();
  for (const mode of ["scalp", "intraday"]) {
    for (const ans of [answer("SELL", "market"), answer("SELL", "limit"), answer("BUY", "market")]) {
      for (const snaps of [[], [snap("SELL")], [snap("BUY", { BUY: ["liquidity"], SELL: ["liquidity"] })]]) {
        const tag = `${mode} ${ans.stance} ${ans.entry_type} ${JSON.stringify(snaps.map((s) => s.veto_side))}`;
        const base = await run({ mode, ans, snaps }), off = await run({ mode, ans, sw: "off", snaps }), rec = await run({ mode, ans, sw: "record", snaps });
        assert.equal("al_guard" in base.stored, false, `${tag}: unset adds nothing`);
        assert.equal("al_guard" in off.stored, false, `${tag}: off adds nothing`);
        const { al_guard: p, ...recRest } = rec.stored;
        assert.deepEqual([off.stored, off.signal, off.intents, off.calls], [base.stored, base.signal, base.intents, base.calls], `${tag}: off is today's`);
        assert.deepEqual([recRest, rec.signal, rec.intents, rec.calls], [off.stored, off.signal, off.intents, off.calls], `${tag}: record changes nothing`);
        assert.deepEqual(rec.sent, off.sent, `${tag}: record's message is off's`);
        assert.equal(p.available, snaps.length > 0, tag);
        assert.doesNotMatch(JSON.stringify(p), PRICE_LIKE, `${tag}: price-free`);
      }
    }
  }
  // record names what on would hold.
  const rec = await run({ ans: answer("SELL", "market"), sw: "record", snaps: [snap("SELL")] });
  assert.deepEqual([rec.stored.stance, rec.stored.al_guard.would_hold, rec.stored.al_guard.applied], ["SELL", ["al_veto_side"], false]);
});

test("ALG-7 on: a vetoed or hard-blocked side is a WAIT with the named check and no trade; the other side, no snapshot or a stale one change nothing", async () => {
  const { run, answer, snap, closeMs } = await captureRun();
  const ans = answer("SELL", "market");
  const off = await run({ ans, sw: "off" });
  assert.equal(off.stored.stance, "SELL");
  assert.ok(off.stored.trade, "the capture trades under off");
  // Held: the SELL is vetoed, or hard-blocked.
  for (const [check, snaps] of [["al_veto_side", [snap("SELL")]], ["al_hard_block", [snap(null, { BUY: [], SELL: ["amd"] })]]]) {
    const on = await run({ ans, sw: "on", snaps });
    assert.equal(on.stored.stance, "WAIT", check);
    assert.equal(on.stored.trade, null, `${check}: no trade, no Signal Ledger row`);
    assert.deepEqual([on.stored.guardrails.short.allowed, on.stored.guardrails.short.checks.at(-1).id], [false, check]);
    assert.equal(on.stored.al_guard.applied, true);
    assert.equal(on.signal.side ?? "NONE", "NONE", `${check}: no side to the EA`);
    assert.equal(on.intents.intents.some((i) => i.kind === "open" || i.kind === "place_limit"), false, `${check}: Omega opens nothing`);
    assert.match(de.decisionMessage(on.stored), /Algo Labs guard: SELL \((veto side|hard block)\) held before the council\./);
  }
  // Not held: the veto is on the other side, there is no snapshot, or the newest is stale or after the close.
  for (const [label, snaps] of [["other side", [snap("BUY", { BUY: ["amd"], SELL: [] })]], ["none", []], ["stale", [snap("SELL", undefined, closeMs - 3 * M5)]], ["lookahead", [snap("SELL", undefined, closeMs + M5)]]]) {
    const on = await run({ ans, sw: "on", snaps });
    const { al_guard: p, ...rest } = on.stored;
    // The other side's hold shows in its guardrails only; the SELL decision, its signal and Omega's plan are off's.
    if (label === "other side") {
      assert.deepEqual([rest.guardrails.long.allowed, rest.stance, on.signal, on.intents], [false, off.stored.stance, off.signal, off.intents], label);
      assert.equal(p.applied, true);
    } else {
      assert.deepEqual([rest, on.signal, on.intents, on.calls], [off.stored, off.signal, off.intents, off.calls], label);
      assert.deepEqual([p.available, p.applied], [false, false], label);
    }
  }
  // Veto only: a BUY answer while the SELL is vetoed is not made into anything new.
  const buyOff = await run({ ans: answer("BUY", "market"), sw: "off" });
  const buyOn = await run({ ans: answer("BUY", "market"), sw: "on", snaps: [snap("SELL")] });
  assert.deepEqual([buyOn.stored.stance, buyOn.stored.trade, buyOn.signal.side], [buyOff.stored.stance, buyOff.stored.trade, buyOff.signal.side]);
});
