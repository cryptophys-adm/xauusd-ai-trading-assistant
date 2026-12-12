// ICT setup layer (src/ict-setup.mjs): ICT as confirmation and context (ICT_SETUP_MODE off | record | on), the
// position-management hints, and the entry model as the SHADOW strategy agent ict_sweep_mss.
//
// The byte-equality proofs run on the frozen production capture of 2026-11-20 22:00 (test/fixtures/z2-capture-*.mjs, as
// test/amd-guard.test.mjs): at its own clock (Friday's close: every council answer a WAIT) and at 20:45 the same day with
// the room check off (the market open, so the council's SELL trades). Each runs with the capture's own 15m bars (no live
// ICT setup) and with a textbook bullish and bearish setup scaled to its price and ATR (test/support/ict-setup-bars.mjs),
// at every stage, so record is proven equal to off where a setup is live and the shadow agent plans.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import { planIntents, OMEGA_DEFAULTS } from "../src/omega-engine.mjs";
import {
  ICT_SETUP_MODES, ICT_STATES, ICT_LIVE_STATES, ICT_RULES, ICT_KILL_ZONES, ICT_AGENT, ictSetupMode, analyzeIctSetup, ictSetupReading, ictAgreement,
  ictConflictCaution, ictConfluenceNote, ictSetupRecord, killZoneAt, killZoneWindows, findDisplacement, htfBiasOf, trigger5m
} from "../src/ict-setup.mjs";
import { SMC_V1, smcBars } from "../src/smc-structure.mjs";
import { SESSIONS, sessionOpenMs } from "../src/market-hours.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { STRATEGY_AGENTS, AGENT_IDS, agentStatuses, agentPlans } from "../src/strategy-agents.mjs";
import { ENGINE_CODE, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ERA_SWITCHES, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";
import { gunzipJson, slimInputs } from "../src/strategy-inputs.mjs";
import { datasetFeatures } from "../src/model-dataset.mjs";
import { PRICE_LIKE } from "../src/public-projection.mjs";
import { ictSetupPart, decisionPart } from "../src/gating-view.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";
import { ictSetupBars } from "./support/ict-setup-bars.mjs";

const M15 = 15 * 60_000;
const OFF = Object.freeze({ ICT_SETUP_MODE: "off" });
const RECORD = Object.freeze({ ICT_SETUP_MODE: "record" });
const ON = Object.freeze({ ICT_SETUP_MODE: "on" });
const BASE_ENV = Object.freeze({ TRADING_MODE: "intraday", STRATEGY_EXECUTION: "off", AMD_MODE: "record", MODEL_RATE_LIMIT_RETRY_MS: "0" });

const SLIM = await gunzipJson(CAPTURE_2026_11_20_22);
const STRATEGY = se.buildStrategy(SLIM);
const UNIT = STRATEGY.atr_h1 / 8;
const row = (key, lean, action, at) => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at, stale: false });
const globalAt = (at) => ({ timeframes: [row("D1", -0.5, "WAIT", at), row("H4", -0.45, "WAIT", at), row("H1", -0.4, "WAIT", at), row("M15", -0.35, "SELL", at), row("NEWS", -0.2, "WAIT", at), row("MACRO", -0.1, "WAIT", at)] });
const CLOCKS = [
  { name: "capture", close: "2026-11-20T22:00:00.000Z", now: SLIM.now, env: {} },
  { name: "open", close: "2026-11-20T20:45:00.000Z", now: Date.parse("2026-11-20T20:45:30Z"), env: { SQUEEZE_GUARD: "off" } }
];
const answer = (stance) => ({ answer: { stance, bias: stance === "BUY" ? "BULLISH" : stance === "SELL" ? "BEARISH" : "NEUTRAL", confidence: 0.7, entry_type: "limit", target: "tp1", summary: `Decision ${stance}: the witnesses lean bearish.`, reasons: ["The witnesses lean bearish."], risks: [], weighed: [] } });
const COUNCILS = [answer("SELL"), answer("BUY"), answer("WAIT"), { answer: null, reason: "no answer", errors: [] }];
const setupOf = (clock, dir, stage) => ictSetupBars({ price: STRATEGY.price, unit: UNIT, close: clock.close, dir, stage });
/** The 15m series variants: the capture's own, and a bullish and bearish setup at its live stages. */
const VARIANTS = (clock) => [
  { name: "own", amdBars: null },
  ...[1, -1].flatMap((dir) => ["mss", "retrace"].map((stage) => ({ name: `${dir > 0 ? "bull" : "bear"} ${stage}`, amdBars: setupOf(clock, dir, stage) })))
];
const loadedOf = (clock, amdBars) => ({ inputs: { ...SLIM, ...(amdBars ? { amdBars } : {}) }, strategy: STRATEGY, global: globalAt(clock.close), correlations: null, regime: "normal-trending" });
const keyOf = (close) => `OANDA:XAUUSD:15:${Date.parse(close) - M15}`;
const EXECUTOR = (price) => ({
  connected: true, received_ms: 0,
  account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
  symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: price, ask: price + 0.2, spread_points: 20, atr_value: 6 },
  positions: []
});
function run(clock, amdBars, env) {
  const loaded = loadedOf(clock, amdBars);
  const fullEnv = { ...BASE_ENV, ...clock.env, ...env };
  const assessment = de.assess(loaded, { now: clock.now, env: fullEnv });
  const evidence = de.councilEvidence({ barClose: clock.close, cards: assessment.cards, quorum: assessment.quorum, guards: assessment.guards });
  return COUNCILS.map((council) => {
    const record = de.buildDecisionRecord({ key: keyOf(clock.close), barClose: clock.close, loaded, assessment, council, now: clock.now, decidedAt: clock.close, env: fullEnv });
    const signalNow = Date.parse(clock.close) + 60_000;
    const signal = ea.eaSignalFromDecision({ decision: record, now: signalNow });
    const executor = { ...EXECUTOR(signal.entry || STRATEGY.price), received_ms: signalNow - 2_000 };
    const omega = planIntents({ signal, control: { mode: "active" }, settings: { ...OMEGA_DEFAULTS, enabled: true }, executor, now: signalNow, engineEnabled: true });
    return { assessment, evidence, messages: de.councilMessages(evidence), record, signal, omega, management: ea.managementFields(record) };
  });
}
const BEHAVIOUR = (x) => ({
  stance: x.record.stance, bias: x.record.bias, confidence: x.record.confidence, source: x.record.source, trade: x.record.trade, overruled: x.record.overruled,
  selection: x.record.selection, guardrails: x.record.guardrails, vetoes: x.record.vetoes, cautions: x.record.cautions, supports: x.record.supports,
  signal: x.signal, management: x.management, omega: x.omega, evidence: x.evidence, messages: x.messages
});
/** strategy_plans without the shadow agent's entries (its plan is record's only addition there). */
const withoutIctPlans = (sp) => (sp ? Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([id]) => id !== ICT_AGENT))])) : sp);

// ---------------------------------------------------------------- the switch

test("IS-1 the switch: off | record | on, code default off, wrangler.jsonc record; an FS1 row in plans, no era, no mode-evidence restart", () => {
  assert.deepEqual(ICT_SETUP_MODES, ["off", "record", "on"]);
  assert.equal(ictSetupMode({}), "off");
  assert.equal(ictSetupMode({ ICT_SETUP_MODE: " On " }), "on");
  assert.equal(ictSetupMode({ ICT_SETUP_MODE: "RECORD" }), "record");
  assert.equal(ictSetupMode({ ICT_SETUP_MODE: "bogus" }), "off");
  const e = switchByKey("ICT_SETUP_MODE");
  assert.deepEqual([e.group, e.default_value, e.config_value, e.era_switch, e.restarts_mode_evidence, e.emergency_stop, e.read_only, e.write], ["plans", "off", "record", false, false, false, false, "feature-switch"]);
  assert.deepEqual([...e.values], ["on", "record", "off"]);
  for (const raw of [undefined, null, "", "on", "record", "off", " ON ", "x"]) assert.equal(readSwitch(e, raw), ictSetupMode(raw === undefined ? {} : { ICT_SETUP_MODE: raw }));
  const w = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(w, /"ICT_SETUP_MODE": "record"/);
  // SMC_CONFIRM_MODE stays off (RFC1 §D): this layer never touches it.
  assert.doesNotMatch(w, /"SMC_CONFIRM_MODE": "(on|record)"/);
});

test("IS-2 the shadow agent: registered last, never in STRATEGY_AGENTS_LIVE (shadow in production), no plan without a live setup on its side", () => {
  assert.equal(AGENT_IDS.at(-1), ICT_AGENT);
  const w = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const live = w.match(/"STRATEGY_AGENTS_LIVE": "([^"]*)"/)[1].split(",");
  assert.ok(!live.includes(ICT_AGENT), "never live: only the owner promotes it, from evidence");
  assert.equal(agentStatuses({ STRATEGY_AGENTS_LIVE: live.join(",") })[ICT_AGENT], "suspended");
  const agent = STRATEGY_AGENTS.find((a) => a.id === ICT_AGENT);
  assert.doesNotMatch(agent.fits, PRICE_LIKE);
  const ctx = { price: STRATEGY.price, atr: STRATEGY.atr_h1, levels: [], strategy: STRATEGY };
  assert.equal(agent.plan(1, ctx), null, "no ctx.ict (the switch off): no plan");
  const clock = CLOCKS[1];
  for (const [dir, stage, plans] of [[1, "retrace", true], [1, "mss", true], [-1, "retrace", true], [1, "swept", false], [1, "displaced", false], [1, "invalidated", false], [1, "expired", false]]) {
    const a = analyzeIctSetup(setupOf(clock, dir, stage), { now: clock.now, d1Bars: SLIM.d1Bars, h1Bars: SLIM.h1Bars, h4Bars: SLIM.h4Bars });
    const c = { ...ctx, price: a.last_close, ict: a };
    const own = agent.plan(dir, c), other = agent.plan(-dir, c);
    assert.equal(other, null, `${stage}: never the other side`);
    assert.equal(Boolean(own), plans, `${dir} ${stage}`);
    if (own) {
      assert.equal(own.agent, ICT_AGENT);
      assert.ok(dir * (own.entry - own.stop) > 0 && dir * (own.tp1 - own.entry) > 0);
      assert.ok(dir * (a.invalidation - own.stop) > 0, "the stop beyond the sweep extreme");
    }
  }
});

// ---------------------------------------------------------------- the state machine

test("IS-3 the state machine: none -> liquidity_swept -> displacement -> mss_confirmed -> in_fvg_or_ote, invalidated and expired, both sides", () => {
  assert.deepEqual(ICT_STATES, ["none", "liquidity_swept", "displacement", "mss_confirmed", "in_fvg_or_ote", "invalidated", "expired"]);
  assert.deepEqual(ICT_LIVE_STATES, ["mss_confirmed", "in_fvg_or_ote"]);
  const clock = CLOCKS[1];
  const want = { swept: "liquidity_swept", displaced: "displacement", mss: "mss_confirmed", continued: "mss_confirmed", retrace: "in_fvg_or_ote", invalidated: "invalidated", expired: "expired" };
  for (const dir of [1, -1]) {
    for (const [stage, state] of Object.entries(want)) {
      const a = analyzeIctSetup(setupOf(clock, dir, stage), { now: clock.now, d1Bars: SLIM.d1Bars, h1Bars: SLIM.h1Bars, h4Bars: SLIM.h4Bars });
      assert.equal(a.state, state, `${dir} ${stage}`);
      assert.equal(a.side, dir > 0 ? "BUY" : "SELL");
      assert.equal(a.sweep.source, dir > 0 ? "EQL" : "EQH", "the equal pool swept");
      // The capture's 1H and 4H structure is bearish: the bullish setup is counter-trend, the bearish one with it.
      assert.deepEqual(a.htf, { h1: "down", h4: "down", bias: "down" });
      assert.equal(a.with_trend, dir < 0);
      if (["mss", "retrace", "continued"].includes(stage)) {
        assert.equal(a.displacement.kind, "candle");
        assert.ok(a.displacement.body_atr >= ICT_RULES.displacement.body_atr);
        assert.ok(["BOS", "CHoCH", "CHoCH+"].includes(a.mss.kind));
        assert.ok(a.ote, "the OTE band from the MSS on");
        assert.equal(Boolean(a.fvg), stage !== "mss", "the gap is known on its third candle, the bar after the displacement");
        assert.ok(dir * (a.ote.high - a.ote.low) !== 0);
      }
      if (stage === "retrace") assert.equal(a.zone.kind, "fvg");
      if (stage === "invalidated") assert.equal(a.reason, "closed_beyond_sweep_extreme");
      if (stage === "expired") assert.equal(a.reason, "no_retrace");
      const r = ictSetupReading(a);
      assert.doesNotMatch(JSON.stringify(r), PRICE_LIKE, `${dir} ${stage}: the reading is price-free`);
      assert.equal(r.live, ICT_LIVE_STATES.includes(state));
    }
  }
  const own = analyzeIctSetup(SLIM.m15Bars, { now: SLIM.now, d1Bars: SLIM.d1Bars, h1Bars: SLIM.h1Bars, h4Bars: SLIM.h4Bars });
  assert.equal(own.state, "none", "the capture's own 15m bars: no live setup at its close");
  assert.equal(analyzeIctSetup([], { now: SLIM.now }).reason, "insufficient_bars");
  assert.equal(analyzeIctSetup(null).state, "none");
  // The invalidation and the target: beyond the sweep extreme, the next opposing liquidity beyond the leg.
  const bull = analyzeIctSetup(setupOf(clock, 1, "retrace"), { now: clock.now, d1Bars: SLIM.d1Bars, h1Bars: SLIM.h1Bars, h4Bars: SLIM.h4Bars });
  assert.ok(bull.invalidation <= bull.sweep.extreme && bull.invalidation < bull.ote.low);
  assert.ok(bull.target && bull.target.price > bull.leg.to);
});

test("IS-4 closed bars only, no lookahead: the setup at every prefix is the same with the future bars present (any future), and a forming bar is never read", () => {
  const clock = CLOCKS[1];
  for (const dir of [1, -1]) {
    for (const stage of ["invalidated", "expired"]) {
      const full = setupOf(clock, dir, stage);
      for (let t = 20; t < full.length; t += 1) {
        const at = Date.parse(full[t].close_time);
        const opts = { now: at, d1Bars: SLIM.d1Bars, h1Bars: SLIM.h1Bars, h4Bars: SLIM.h4Bars };
        const prefix = analyzeIctSetup(full.slice(0, t + 1), opts);
        assert.deepEqual(analyzeIctSetup(full, opts), prefix, `${dir} ${stage} t=${t}: future bars present`);
        const scrambled = [...full.slice(0, t + 1), ...full.slice(t + 1).map((b) => ({ ...b, high: b.high + 50, low: b.low - 50, close: b.open - 40 }))];
        assert.deepEqual(analyzeIctSetup(scrambled, opts), prefix, `${dir} ${stage} t=${t}: any future`);
        // The bar forming at `now` (its close after now) is never read.
        assert.deepEqual(analyzeIctSetup(full.slice(0, t + 2), { ...opts, now: at + 60_000 }), prefix, `${dir} ${stage} t=${t}: the forming bar`);
      }
    }
  }
});

test("IS-5 displacement, pre-registered: one candle (body >= 1.0 ATR15, closing wick <= 25%) or a 2-3 candle impulse (bodies >= 1.5 ATR) that leaves an FVG", () => {
  assert.deepEqual({ ...ICT_RULES.displacement }, { within_bars: 6, body_atr: 1.0, close_wick_max: 0.25, impulse_min_bars: 2, impulse_max_bars: 3, impulse_body_atr: 1.5, fvg_min_atr: SMC_V1.fvgMinAtr });
  assert.deepEqual([...ICT_RULES.ote], [0.62, 0.79]);
  const flat = Array.from({ length: 20 }, (_, i) => ({ o: 100, h: 101, l: 99, c: 100 + (i % 2 ? 0.5 : -0.5), t: i }));
  const atr = 2; // every flat bar's true range
  const withBars = (...xs) => [...flat, ...xs.map((x, i) => ({ ...x, t: 20 + i }))];
  // One candle: a body of 1 ATR, closing wick 0: yes; a long closing wick: no.
  assert.equal(findDisplacement(withBars({ o: 100, h: 102.6, l: 99.8, c: 102.6 }), 1, 19, 25)?.kind, "candle");
  assert.equal(findDisplacement(withBars({ o: 100, h: 104.5, l: 99.8, c: 102.6 }), 1, 19, 25), null, "the closing wick is over 25%");
  assert.equal(findDisplacement(withBars({ o: 100, h: 101.2, l: 99.9, c: 101.1 }), 1, 19, 25), null, "a small body");
  // A 3-candle impulse whose bodies sum over 1.5 ATR and that leaves an FVG.
  const imp = findDisplacement(withBars({ o: 100, h: 101.3, l: 99.9, c: 101.2 }, { o: 101.2, h: 102.5, l: 101.1, c: 102.4 }, { o: 102.4, h: 103.6, l: 101.9, c: 103.5 }), 1, 19, 25);
  assert.deepEqual([imp?.kind, imp?.fvg, imp?.start_idx], ["impulse", true, 20]);
  assert.ok(imp.body_atr >= 1.5 && atr > 0);
  // Mirrored for a bearish displacement.
  assert.equal(findDisplacement(withBars({ o: 100, h: 100.2, l: 97.4, c: 97.4 }), -1, 19, 25)?.kind, "candle");
  assert.equal(findDisplacement(withBars({ o: 100, h: 100.2, l: 97.4, c: 97.4 }), 1, 19, 25), null);
});

test("IS-6 kill zones: London 02:00-05:00 and New York 07:00-10:00 New York time, an hour before to two after the session clock's opens, DST-aware, none while gold is closed", () => {
  for (const z of ICT_KILL_ZONES) assert.ok(SESSIONS.some((s) => s.name === z.session), `${z.id} hangs off the Opening Range sessions`);
  const at = (iso) => killZoneAt(Date.parse(iso))?.id ?? null;
  // US standard time (November): London 07:00-10:00 UTC, New York 12:00-15:00 UTC.
  assert.deepEqual(["2026-11-19T06:59:00Z", "2026-11-19T07:00:00Z", "2026-11-19T09:59:00Z", "2026-11-19T10:00:00Z", "2026-11-19T12:00:00Z", "2026-11-19T14:59:00Z", "2026-11-19T15:00:00Z"].map(at), [null, "london", "london", null, "new_york", "new_york", null]);
  // US daylight time (July): one hour earlier in UTC.
  assert.deepEqual(["2026-07-14T06:00:00Z", "2026-07-14T08:59:00Z", "2026-07-14T09:00:00Z", "2026-07-14T11:00:00Z", "2026-07-14T13:59:00Z", "2026-07-14T14:00:00Z"].map(at), ["london", "london", null, "new_york", "new_york", null]);
  assert.equal(at("2026-11-21T08:00:00Z"), null, "Saturday: gold is closed");
  const w = killZoneWindows(Date.parse("2026-11-19T00:00:00Z"), Date.parse("2026-11-19T23:59:00Z"));
  assert.deepEqual(w.map((x) => [x.id, new Date(x.from_ms).toISOString(), new Date(x.to_ms).toISOString()]), [
    ["london", "2026-11-19T07:00:00.000Z", "2026-11-19T10:00:00.000Z"], ["new_york", "2026-11-19T12:00:00.000Z", "2026-11-19T15:00:00.000Z"]
  ]);
  for (const x of w) assert.equal(x.from_ms + 3_600_000, sessionOpenMs(x.id === "london" ? "London" : "New York", x.from_ms + 3_600_000), "an hour before the session clock's open");
  assert.deepEqual(killZoneWindows(NaN, 1), []);
});

test("IS-7 the H1/H4 bias, the 5m trigger and the agreement", () => {
  assert.deepEqual([htfBiasOf("up", "up"), htfBiasOf("up", "down"), htfBiasOf(null, "down"), htfBiasOf(null, null)], ["up", "mixed", "down", null]);
  const clock = CLOCKS[1];
  // The 5m trigger: a bullish 5m BOS after the zone entry fires; none before; no bars says so.
  const m5 = setupOf({ close: clock.close }, 1, "retrace").map((b, i, all) => {
    const ct = Date.parse(clock.close) - (all.length - 1 - i) * 5 * 60_000;
    return { ...b, open_time: new Date(ct - 300_000).toISOString(), close_time: new Date(ct).toISOString() };
  });
  const fired = trigger5m(m5, 1, Date.parse(m5[40].close_time), { now: clock.now });
  assert.deepEqual([fired.status, fired.fired], ["fired", true]);
  assert.deepEqual(trigger5m(m5, 1, Date.parse(m5.at(-1).close_time), { now: clock.now }).status, "waiting");
  assert.deepEqual(trigger5m(null, 1, 0).status, "no_5m_bars");
  const a = analyzeIctSetup(setupOf(clock, 1, "retrace"), { now: clock.now, d1Bars: SLIM.d1Bars, h1Bars: SLIM.h1Bars, h4Bars: SLIM.h4Bars, m5Bars: m5 });
  assert.equal(a.trigger.status, "waiting", "the 5m chart has not broken again after the 15m retrace");
  assert.deepEqual([ictAgreement(a, "BUY"), ictAgreement(a, "SELL"), ictAgreement(a, "WAIT"), ictAgreement(null, "BUY")], ["agree", "conflict", "none", "none"]);
  const early = analyzeIctSetup(setupOf(clock, 1, "swept"), { now: clock.now });
  assert.equal(ictAgreement(early, "SELL"), "none", "a sweep alone is not a live setup");
  const caution = ictConflictCaution(-1, a), note = ictConfluenceNote(1, a);
  assert.match(caution, /^ICT conflict: a live bullish ICT setup on 15m \(equal lows swept, displacement and (BOS|CHoCH\+?); price back in its FVG or OTE\) stands against a SELL/);
  assert.match(note, /^ICT confluence: a live bullish ICT setup on 15m .*counter to the 1H\/4H structure/);
  assert.equal(ictConflictCaution(1, a), null);
  assert.equal(ictConfluenceNote(-1, a), null);
  for (const t of [caution, note]) assert.doesNotMatch(t, PRICE_LIKE);
  // The management hints: only for a trade on the setup's side.
  const atr = a.atr;
  const trade = { side: "BUY", entry: a.last_close, stop: a.invalidation - atr, tp: a.target.price - 2 * atr };
  const rec = ictSetupRecord({ mode: "record", analysis: a, stance: "BUY", trade });
  assert.deepEqual(rec.management, { stop_beyond_invalidation_atr: 1, target_beyond_tp1_atr: 2 });
  assert.equal(ictSetupRecord({ mode: "record", analysis: a, stance: "SELL", trade: { ...trade, side: "SELL" } }).management, undefined);
  assert.equal(rec.agreement, "agree");
});

// ---------------------------------------------------------------- record is byte-equal to off

test("IS-8 record leaves the stance, the trade, the EA signal, Omega and the council's evidence byte-equal to off on the real capture (no setup, live bullish and bearish setups)", () => {
  let traded = 0, shadowPlans = 0, conflicts = 0, agrees = 0, live = 0;
  for (const clock of CLOCKS) {
    for (const v of VARIANTS(clock)) {
      const off = run(clock, v.amdBars, OFF), unset = run(clock, v.amdBars, {}), rec = run(clock, v.amdBars, RECORD);
      for (let i = 0; i < COUNCILS.length; i++) {
        const label = `${clock.name} ${v.name} ${COUNCILS[i].answer?.stance ?? "fallback"}`;
        assert.equal(JSON.stringify(BEHAVIOUR(rec[i])), JSON.stringify(BEHAVIOUR(off[i])), label);
        // Off is today's engine: no new key, the record byte for byte as with the switch unset.
        assert.equal(JSON.stringify(off[i].record), JSON.stringify(unset[i].record), `${label}: off is unset`);
        assert.equal("ict_setup" in off[i].record, false);
        assert.equal("ict_setup" in off[i].assessment, false);
        for (const side of ["long", "short"]) assert.equal(ICT_AGENT in (off[i].record.strategy_plans?.[side] ?? {}), false, `${label}: off, no shadow plan`);
        // Record: only decision.ict_setup and the shadow agent's recorded plan are new.
        const { ict_setup: s, strategy_plans: spRec, ...restRec } = rec[i].record;
        const { strategy_plans: spOff, ...restOff } = off[i].record;
        assert.equal(JSON.stringify(restRec), JSON.stringify(restOff), `${label}: nothing else moved`);
        assert.equal(JSON.stringify(withoutIctPlans(spRec)), JSON.stringify(spOff), `${label}: the other plans as off's`);
        for (const side of ["long", "short"]) {
          const p = spRec?.[side]?.[ICT_AGENT];
          if (p) { assert.equal(p.status, "suspended", label); shadowPlans++; }
        }
        assert.equal(s.mode, "record");
        assert.deepEqual(datasetFeatures(rec[i].record), datasetFeatures(off[i].record), `${label}: the model's features unchanged`);
        // The council never sees the ICT words in record.
        assert.doesNotMatch(JSON.stringify(rec[i].messages), /ICT (conflict|confluence)/, label);
        assert.doesNotMatch(JSON.stringify({ ...s, fvg: null, ote: null, invalidation: null, target: s.target?.kind ?? null }), PRICE_LIKE, `${label}: price only in the levels`);
        if (v.amdBars) {
          assert.ok(ICT_LIVE_STATES.includes(s.state), label);
          live++;
          const want = ["BUY", "SELL"].includes(rec[i].record.stance) ? (rec[i].record.stance === s.side ? "agree" : "conflict") : "none";
          assert.equal(s.agreement, want, label);
          if (want === "conflict") conflicts++;
          if (want === "agree") agrees++;
        } else assert.equal(s.state, "none", label);
        if (rec[i].record.trade) traded++;
      }
    }
  }
  assert.ok(traded > 0, "some decisions trade (the open clock's SELL)");
  assert.ok(shadowPlans > 0, "the shadow agent records plans on the live setups");
  assert.ok(live > 0 && conflicts > 0 && agrees > 0, "agreement and conflict are both exercised on a traded decision");
});

test("IS-9 record through runDecisionEngine (the fallback council, a sqlite D1): the stored decision equals off's but for its stamp and the shadow plan", async () => {
  const stored = async (env, amdBars) => {
    de.resetDecisionSchemaCacheForTests();
    const clock = CLOCKS[1];
    const r = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => { throw new Error("model down"); } }, ...BASE_ENV, ...clock.env, ...env };
    await r.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, "intraday");
    await de.runDecisionEngine(r, { barClose: clock.close, now: clock.now, clock: () => clock.now + 5_000, loaded: loadedOf(clock, amdBars) });
    return JSON.parse(r.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
  };
  for (const amdBars of [null, setupOf(CLOCKS[1], 1, "retrace")]) {
    const off = await stored(OFF, amdBars), rec = await stored(RECORD, amdBars);
    const strip = ({ ict_setup, strategy_plans, ...rest }) => ({ ...rest, strategy_plans: withoutIctPlans(strategy_plans) });
    assert.equal(JSON.stringify(strip(rec)), JSON.stringify(strip(off)));
    assert.equal(rec.ict_setup.state, amdBars ? "in_fvg_or_ote" : "none");
    assert.equal("ict_setup" in off, false);
    if (amdBars) assert.equal(rec.strategy_plans.long[ICT_AGENT].status, "suspended");
  }
});

// ---------------------------------------------------------------- on

test("IS-10 on: a caution on the side against a live setup and a confluence note on its side reach the council; never a block (every check and allowed as off)", () => {
  const clock = CLOCKS[1];
  for (const dir of [1, -1]) {
    const bars = setupOf(clock, dir, "retrace");
    const off = run(clock, bars, OFF), on = run(clock, bars, ON);
    const against = dir > 0 ? "short" : "long", withIt = dir > 0 ? "long" : "short";
    for (let i = 0; i < COUNCILS.length; i++) {
      for (const side of ["long", "short"]) {
        assert.deepEqual(on[i].record.guardrails[side].checks, off[i].record.guardrails[side].checks, "no new check");
        assert.equal(on[i].record.guardrails[side].allowed, off[i].record.guardrails[side].allowed, "never a block");
      }
      assert.equal(on[i].record.stance, off[i].record.stance, "the same council answer: the same stance");
      assert.ok(on[i].evidence[against].cautions.some((t) => /^ICT conflict:/.test(t)));
      assert.ok(!on[i].evidence[withIt].cautions.some((t) => /^ICT/.test(t)));
      assert.ok(on[i].evidence[withIt].supports.some((t) => /^ICT confluence:/.test(t)));
      assert.ok(on[i].record.cautions.some((t) => /^ICT conflict:/.test(t)));
      assert.equal(on[i].record.ict_setup.mode, "on");
    }
  }
  // Without a live setup, on adds nothing.
  const offOwn = run(clock, null, OFF), onOwn = run(clock, null, ON);
  for (let i = 0; i < COUNCILS.length; i++) assert.equal(JSON.stringify(BEHAVIOUR(onOwn[i])), JSON.stringify(BEHAVIOUR(offOwn[i])));
});

// ---------------------------------------------------------------- hashes, inputs, Gating

test("IS-11 hash impact: none; ENGINE_CODE_HASH and ENGINE_BEHAVIOUR_HASH are main's, no ENGINE_CODE module reads the ICT switch, not an era switch", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "7f9523d84a32d03f5104729a36d6a9bdbb9983be693e0130b34dc7dd3e4d7f77");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
  assert.ok(!/ict_setup|ict-setup|ICT_SETUP_MODE|ict_sweep_mss/.test(engineCodeSource()));
  assert.equal("ict-setup" in ENGINE_CODE, false);
  for (const f of ["ea-signal", "omega-engine", "omega-broker", "position-manager"]) assert.doesNotMatch(readFileSync(new URL(`../src/${f}.mjs`, import.meta.url), "utf8"), /ict[-_]setup|ICT_SETUP/i, `${f} never reads it`);
  assert.ok(!ERA_SWITCHES.some((s) => /ict/i.test(s)));
});

test("IS-12 the 5m bars reach the ICT trigger only while the switch is not off (off: one read, the Technical card's harmonics alone; SW2) and are never stored with the inputs", async () => {
  const series = { candles: Array.from({ length: 200 }, (_, i) => ({ open_time: new Date(i * 300_000).toISOString(), close_time: new Date((i + 1) * 300_000).toISOString(), open: 1, high: 2, low: 0.5, close: 1.5 })) };
  const reads = [];
  const env = (mode) => ({ ICT_SETUP_MODE: mode, SIGNAL_CACHE: { get: async (k) => { reads.push(k); return k.endsWith("|5m") ? JSON.stringify(series) : null; }, put: async () => {} }, DB: null });
  const on = await se.loadStrategyInputs(env("record"), { now: 1e12 });
  assert.equal(on.ictM5Bars.length, 160);
  assert.equal(reads.filter((k) => k.endsWith("|5m")).length, 1, "on: one 5m read, shared with the Technical card (SW2)");
  assert.equal("technicalBars" in slimInputs(on), false, "the Technical card's bars are never stored either");
  reads.length = 0;
  const off = await se.loadStrategyInputs(env("off"), { now: 1e12 });
  assert.equal("ictM5Bars" in off, false);
  assert.equal(reads.filter((k) => k.endsWith("|5m")).length, 1, "off: one 5m read, for the Technical card's harmonics only (SW2)");
  assert.equal("ictM5Bars" in slimInputs(on), false, "never stored in strategy_inputs");
});

test("IS-13 the Gating node: decision.ict_setup passes price-masked (states, bars ago, ATR distances), null when absent", () => {
  const clock = CLOCKS[1];
  const a = analyzeIctSetup(setupOf(clock, -1, "retrace"), { now: clock.now, d1Bars: SLIM.d1Bars, h1Bars: SLIM.h1Bars, h4Bars: SLIM.h4Bars });
  const rec = ictSetupRecord({ mode: "record", analysis: a, stance: "BUY" });
  const part = ictSetupPart(rec);
  assert.deepEqual([part.state, part.side, part.with_trend, part.agreement, part.stance, part.zone.entered, part.sweep.source], ["in_fvg_or_ote", "SELL", true, "conflict", "BUY", "fvg", "EQH"]);
  assert.ok(part.atr_from_close.invalidation > 0);
  assert.doesNotMatch(JSON.stringify(part), PRICE_LIKE);
  for (const x of [null, undefined, 3, "x"]) assert.equal(ictSetupPart(x), null);
  const d = decisionPart({ decision_key: "OANDA:XAUUSD:15:1", bar_close: "2026-12-02T08:45:00.000Z", stance: "BUY", ict_setup: rec }, { now: Date.parse("2026-12-02T08:50:00Z") });
  assert.equal(d.ict_setup.state, "in_fvg_or_ote");
  assert.doesNotMatch(JSON.stringify(d.ict_setup), PRICE_LIKE);
  assert.equal(decisionPart({ decision_key: "k", stance: "WAIT" }).ict_setup, null);
});

test("IS-14 the agents' plans: off computes no ICT plan; record's shadow plan is recorded, never offered to the council", () => {
  const clock = CLOCKS[1];
  const bars = setupOf(clock, 1, "retrace");
  const rec = run(clock, bars, RECORD)[0];
  assert.ok(rec.assessment.guards.long.plans?.[ICT_AGENT], "the shadow plan is computed in record");
  assert.equal(rec.assessment.guards.long.plans[ICT_AGENT].status, "suspended");
  assert.doesNotMatch(JSON.stringify(rec.evidence), /ict_sweep_mss/, "a shadow agent is never among the council's strategies");
  const off = run(clock, bars, OFF)[0];
  assert.equal(off.assessment.guards.long.plans?.[ICT_AGENT], undefined);
  assert.deepEqual(Object.keys(agentPlans(1, { price: 1, atr: 1 }, {})), []);
  assert.ok(smcBars(bars, { now: clock.now }).length === bars.length);
});
