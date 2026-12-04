// LS1 (owner 2026-12-04 "Limit tanpa konfirmasi 5m"; src/limit-signal.mjs, LIMIT_SIGNAL_MODE off | record | on).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as ls from "../src/limit-signal.mjs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as oe from "../src/omega-engine.mjs";
import { eaSignal, EA_SERIES_KEY, resetCarriedDecisionMemoForTests } from "../src/ea-signal.mjs";
import { validateEntryPlanBoundary } from "../src/omega-plan-guard.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ERA_SWITCHES, ENGINE_CODE, DECISION_SQL, decisionFromRow } from "../src/ledger-omega4.mjs";
import { omegaEntry, simulateOmega, limitShadowOf } from "../src/signal-ledger.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv as kvDb } from "./fixtures/mode-shadow.mjs";

const PRICE_LIKE = /\d{2,}\.\d/;
const M1 = 60_000, M5 = 300_000, M15 = 900_000, DAY = 86_400_000;
const T0 = Date.parse("2026-12-01T00:00:00.000Z");
const keyAt = (closeMs) => `OANDA:XAUUSD:15:${closeMs - M15}`;
const CLOSE = T0 + 120 * M5;
const KEY = keyAt(CLOSE);
const iso = (ms) => new Date(ms).toISOString();
const LIMIT = { decision_key: KEY, stance: "BUY", decided_at: iso(CLOSE + 90_000), trading_mode: "intraday", confidence: 0.6, trade: { side: "BUY", action: "ENTER_LIMIT", entry: 100.5, stop: 99, target: "tp2", tp: 104, rrr: 2.3 } };
const WAIT = (closeMs, extra = {}) => ({ decision_key: keyAt(closeMs), stance: "WAIT", decided_at: iso(closeMs + 60_000), trading_mode: "intraday", trade: null, ...extra });

/** The same seeded zigzag as test/smc-confirm-live.test.mjs: 120 closed 5m bars, then the given closes. */
function series(count = 120, tail = []) {
  const bars = [];
  let price = 100;
  for (let i = 0; i < count + tail.length; i += 1) {
    const open = price;
    const close = i < count ? 100 + 2 * Math.sin((i * Math.PI) / 6) : tail[i - count];
    bars.push({ open_time: iso(T0 + i * M5), close_time: iso(T0 + (i + 1) * M5), open, high: Math.max(open, close) + 0.1, low: Math.min(open, close) - 0.1, close });
    price = close;
  }
  return bars;
}
const kv = (entries = []) => { const store = new Map(entries); return { store, get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); } }; };
/** An env whose latest decision is `latest`; D1 answers the carried decision's row by key from `rows`. */
const envOf = (latest, { bars = null, rows = [], extra = {} } = {}) => ({
  SIGNAL_CACHE: kv([["decision-engine:latest", JSON.stringify(latest)], ...(bars ? [[EA_SERIES_KEY, JSON.stringify({ candles: bars })]] : [])]),
  DB: { prepare: (sql) => ({ bind: (...a) => ({ first: async () => { const d = /WHERE decision_key = \?/.test(sql) ? rows.find((r) => r.decision_key === a[0]) : null; return d ? { decision_json: JSON.stringify(d) } : null; }, all: async () => ({ results: [] }) }), first: async () => null, all: async () => ({ results: [] }) }) },
  ...extra
});
const stamped = (d, prev, mode) => ({ ...d, limit_signal: ls.limitSignalStamp(d, prev, mode) });

test("LS-1 the switch: off by default, record in wrangler, an FS1 row in plans, not an era switch; AGENTS.md records the owner's scope", () => {
  assert.deepEqual([ls.limitSignalMode({}), ls.limitSignalMode({ LIMIT_SIGNAL_MODE: " ON " }), ls.limitSignalMode({ LIMIT_SIGNAL_MODE: "record" }), ls.limitSignalMode({ LIMIT_SIGNAL_MODE: "yes" })], ["off", "on", "record", "off"]);
  const e = switchByKey("LIMIT_SIGNAL_MODE");
  assert.deepEqual([e.group, e.default_value, e.config_value], ["plans", "off", "record"]);
  assert.deepEqual([readSwitch(e, undefined), readSwitch(e, "on"), readSwitch(e, "x")], ["off", "on", "off"]);
  assert.equal(ERA_SWITCHES.includes("LIMIT_SIGNAL_MODE"), false);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"LIMIT_SIGNAL_MODE": "record"/);
  const agents = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8");
  assert.match(agents, /owner-decided scope \(2026-12-04, "Limit tanpa konfirmasi 5m"\): under `LIMIT_SIGNAL_MODE` "on"[^\n]*the SMC 5m confirmation covers market entries \(ENTER_MARKET\); a limit entry \(ENTER_LIMIT\) keeps limit_first and every Omega check/);
  assert.ok(ENGINE_CODE["limit-signal"], "the module is part of the engine's code hash");
  assert.deepEqual([ls.limitLifeMin("scalp"), ls.limitLifeMin("intraday"), ls.limitLifeMin("swing"), ls.limitLifeMin("range"), ls.limitLifeMin(null)], [30, 60, 240, 60, 60]);
});

test("LS-2 the stamp: place for a limit, none for a market entry, price-free, null for off", () => {
  const at = Date.parse(LIMIT.decided_at);
  const s = ls.limitSignalStamp(LIMIT, null, "record");
  assert.deepEqual(s, { mode: "record", would_place: "place", signal_id: KEY, side: "BUY", decided_ms: at, life_min: 60, expires_ms: at + 60 * M1, trading_mode: "intraday", reason: ls.LIMIT_SIGNAL_REASONS.place });
  assert.equal(ls.limitSignalStamp({ ...LIMIT, trading_mode: "swing" }, null, "on").expires_ms, at + 240 * M1);
  const market = ls.limitSignalStamp({ ...LIMIT, trade: { ...LIMIT.trade, action: "ENTER_MARKET" } }, stamped(LIMIT, null, "on"), "on");
  assert.deepEqual([market.would_place, market.signal_id, market.reason], ["none", null, ls.LIMIT_SIGNAL_REASONS.market]);
  assert.equal(ls.limitSignalStamp(LIMIT, null, "off"), null);
  assert.equal(ls.limitSignalStamp(WAIT(CLOSE + M15), stamped(LIMIT, null, "on"), "off"), null);
  for (const st of [s, market, ls.limitSignalStamp(WAIT(CLOSE + M15), stamped(LIMIT, null, "on"), "on")]) assert.doesNotMatch(JSON.stringify({ ...st, decided_ms: 0, expires_ms: 0, signal_id: "" }), PRICE_LIKE, "price-free");
});

test("LS-3 WAIT carry: a WAIT within the life keeps the limit (a chain, same id and expiry); expiry, the other side's wish and a new signal end it", () => {
  const first = stamped(LIMIT, null, "on");
  const w1 = stamped(WAIT(CLOSE + M15), first, "on");
  assert.deepEqual([w1.limit_signal.would_place, w1.limit_signal.signal_id, w1.limit_signal.expires_ms], ["carry", KEY, first.limit_signal.expires_ms]);
  const w2 = stamped(WAIT(CLOSE + 2 * M15), w1, "on");
  assert.deepEqual([w2.limit_signal.would_place, w2.limit_signal.signal_id, w2.limit_signal.decided_ms], ["carry", KEY, first.limit_signal.decided_ms], "the chain keeps the limit's own decision time");
  // The previous decision written before the switch (no stamp): its own ENTER_LIMIT still carries.
  assert.equal(ls.limitSignalStamp(WAIT(CLOSE + M15), LIMIT, "on").would_place, "carry");
  // A missed decision ends nothing early: the WAIT two bars later reads the limit itself.
  assert.equal(ls.limitSignalStamp(WAIT(CLOSE + 2 * M15), first, "on").would_place, "carry");
  // The life: intraday 60 minutes from the decision. The WAIT decided at or after it carries nothing.
  assert.equal(ls.limitSignalStamp(WAIT(CLOSE + 4 * M15), w2, "on").would_place, "carry", "decided 30 s before the expiry: still carried");
  const late = ls.limitSignalStamp(WAIT(CLOSE + 4 * M15, { decided_at: iso(CLOSE + 4 * M15 + 2 * M1) }), w2, "on");
  assert.deepEqual([late.would_place, late.reason], ["none", ls.LIMIT_SIGNAL_REASONS.expired]);
  const against = ls.limitSignalStamp(WAIT(CLOSE + M15, { overruled: { by: "guardrails", wanted: "SELL" } }), first, "on");
  assert.deepEqual([against.would_place, against.reason], ["none", ls.LIMIT_SIGNAL_REASONS.against]);
  assert.equal(ls.limitSignalStamp(WAIT(CLOSE + M15, { overruled: { by: "guardrails", wanted: "BUY" } }), first, "on").would_place, "carry", "a held BUY keeps the BUY limit");
  const sell = { ...LIMIT, decision_key: keyAt(CLOSE + M15), stance: "SELL", decided_at: iso(CLOSE + M15 + 60_000), trade: { side: "SELL", action: "ENTER_LIMIT", entry: 101, stop: 102, tp: 98 } };
  assert.deepEqual([ls.limitSignalStamp(sell, first, "on").would_place, ls.limitSignalStamp(sell, first, "on").signal_id], ["place", sell.decision_key], "a new signal supersedes");
  const afterNew = ls.limitSignalStamp(WAIT(CLOSE + 2 * M15), stamped(sell, first, "on"), "on");
  assert.equal(afterNew.signal_id, sell.decision_key, "a later WAIT carries the newer limit, never the superseded one");
  const afterMarket = ls.limitSignalStamp(WAIT(CLOSE + 2 * M15), stamped({ ...sell, trade: { ...sell.trade, action: "ENTER_MARKET" } }, first, "on"), "on");
  assert.equal(afterMarket.would_place, "none", "a market signal ended the limit");
  assert.equal(ls.limitSignalStamp(WAIT(CLOSE + M15), null, "on").would_place, "none");
});

test("LS-4 eaSignal: no stamp, a record stamp and an off switch are byte-equal; on lets a limit pass the 5m confirmation with its limit life; a market entry is still gated", async () => {
  const flat = series(120, [100.1, 100.2, 100.1]);
  const now = Date.parse(flat.at(-1).close_time) + 1000;
  const smcOn = { SMC_CONFIRM_MODE: "on" };
  const base = JSON.stringify(await eaSignal(envOf(LIMIT, { bars: flat }), { now }));
  for (const d of [stamped(LIMIT, null, "record"), LIMIT]) {
    for (const extra of [{}, { LIMIT_SIGNAL_MODE: "off" }, { LIMIT_SIGNAL_MODE: "on" }]) assert.equal(JSON.stringify(await eaSignal(envOf(d, { bars: flat, extra }), { now })), base, "the stamp, not the env at read time, decides");
  }
  const gatedOff = await eaSignal(envOf(stamped(LIMIT, null, "record"), { bars: flat, extra: smcOn }), { now });
  assert.deepEqual([gatedOff.side, gatedOff.awaiting_reason], ["NONE", "smc_confirm_5m_missing"], "record: the limit is gated as today");
  const on = await eaSignal(envOf(stamped(LIMIT, null, "on"), { bars: flat, extra: smcOn }), { now });
  const at = Date.parse(LIMIT.decided_at);
  assert.deepEqual([on.side, on.action, on.signal_id, on.issued_ms, on.decided_ms, on.expires_ms, on.limit_life_ms, "smc_confirm" in on], ["BUY", "ENTER_LIMIT", KEY, CLOSE, at, at + 60 * M1, 60 * M1, false]);
  assert.deepEqual({ ...on, expires_ms: 0, limit_life_ms: undefined }, { ...JSON.parse(base), expires_ms: 0, limit_life_ms: undefined }, "on: the same signal with its limit life");
  const mkt = { ...LIMIT, trade: { ...LIMIT.trade, action: "ENTER_MARKET" }, guardrails: { long: { entry_trigger: { fired: true, source: "decision" } } } };
  const mktOn = await eaSignal(envOf(stamped(mkt, null, "on"), { bars: flat, extra: smcOn }), { now });
  assert.deepEqual([mktOn.side, mktOn.awaiting_reason, "limit_life_ms" in mktOn], ["NONE", "smc_confirm_5m_missing", false], "a market entry still needs the 5m confirmation");
});

test("LS-5 eaSignal WAIT carry: on trades the carried limit's own decision with its id and expiry; record and a missing row trade nothing", async () => {
  const first = stamped(LIMIT, null, "on");
  const w1 = stamped(WAIT(CLOSE + M15), first, "on");
  const now = CLOSE + M15 + 2 * M1;
  resetCarriedDecisionMemoForTests();
  const sig = await eaSignal(envOf(w1, { rows: [first] }), { now });
  assert.deepEqual([sig.side, sig.signal_id, sig.issued_ms, sig.expires_ms, sig.entry], ["BUY", KEY, CLOSE, first.limit_signal.expires_ms, 100.5], "the EA's issued_ms and Omega's id are the original signal's");
  resetCarriedDecisionMemoForTests();
  const rec = await eaSignal(envOf(stamped(WAIT(CLOSE + M15), stamped(LIMIT, null, "record"), "record"), { rows: [first] }), { now });
  resetCarriedDecisionMemoForTests();
  const plainWait = await eaSignal(envOf(WAIT(CLOSE + M15), { rows: [first] }), { now });
  assert.deepEqual([rec.side, JSON.stringify({ ...rec, server_ms: 0 })], ["NONE", JSON.stringify({ ...plainWait, server_ms: 0 })], "record: the WAIT's signal as today");
  resetCarriedDecisionMemoForTests();
  const lost = await eaSignal(envOf(w1, { rows: [] }), { now });
  assert.equal(lost.side, "NONE", "the carried row unreadable: nothing to trade (fail closed)");
  resetCarriedDecisionMemoForTests();
});

test("LS-6 Omega: the limit life passes expired and signal_too_old for an ENTER_LIMIT that carries it, as the plan guard; nothing else moves", () => {
  const at = Date.parse(LIMIT.decided_at);
  const sig = { side: "BUY", action: "ENTER_LIMIT", signal_id: KEY, issued_ms: CLOSE, decided_ms: at, entry: 100.5, stop: 99, tp1: 104 };
  assert.equal(ls.signalMaxAgeMs(sig, 600_000), 600_000);
  assert.equal(ls.signalMaxAgeMs({ ...sig, limit_life_ms: 3_600_000 }, 600_000), 3_600_000);
  assert.equal(ls.signalMaxAgeMs({ ...sig, action: "ENTER_MARKET", limit_life_ms: 3_600_000 }, 600_000), 600_000);
  const now = at + 30 * M1;
  const executor = {
    connected: true, received_ms: now - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 100.6, ask: 100.8, spread_points: 20 },
    positions: [], orders: []
  };
  const run = (signal) => oe.planIntents({ signal: { ...signal, kill: false, paused: false, blackout: false }, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor, now, engineEnabled: true });
  const notes = (r) => JSON.stringify(r.notes ?? r);
  const old = run({ ...sig, expires_ms: CLOSE + M15 });
  assert.match(notes(old), /expired|signal_too_old/);
  const live = run({ ...sig, expires_ms: at + 60 * M1, limit_life_ms: 60 * M1 });
  assert.doesNotMatch(notes(live), /expired|signal_too_old/);
  const guard = (signal) => validateEntryPlanBoundary({ intent: { kind: "place_limit", id: `open:${CLOSE}:B`, side: "BUY", entry: 100.5, sl: 99, tp: 104 }, signal, executor, settings: oe.OMEGA_DEFAULTS, now });
  assert.match(JSON.stringify(guard({ ...sig, expires_ms: at + 60 * M1 })), /plan_stale/);
  assert.doesNotMatch(JSON.stringify(guard({ ...sig, expires_ms: at + 60 * M1, limit_life_ms: 60 * M1 })), /plan_stale|plan_expired/);
});

test("LS-7 the ledger: the window is the live signal's own (limitWindowEnd = the minute the latest decision stops carrying it); omegaEntry fills inside it only", () => {
  const first = stamped(LIMIT, null, "on");
  const w1 = stamped(WAIT(CLOSE + M15), first, "on");
  const w2 = stamped(WAIT(CLOSE + 2 * M15), w1, "on");
  const at = Date.parse(LIMIT.decided_at);
  const later = [w1, w2].map((d) => ({ ...d, at_ms: Date.parse(d.decided_at) }));
  assert.equal(ls.limitWindowEnd(LIMIT, later), at + 60 * M1, "carried to its expiry");
  const sell = stamped({ ...LIMIT, decision_key: keyAt(CLOSE + 2 * M15), stance: "SELL", decided_at: iso(CLOSE + 2 * M15 + 60_000), trade: { side: "SELL", action: "ENTER_LIMIT", entry: 101, stop: 102, tp: 98 } }, w1, "on");
  assert.equal(ls.limitWindowEnd(LIMIT, [w1, sell].map((d) => ({ ...d, at_ms: Date.parse(d.decided_at) }))), Date.parse(sell.decided_at), "a new signal cuts it");
  // Parity, minute by minute: the live signal (the latest decision at t, its carry) is this limit exactly while t < end.
  for (const seq of [[w1, w2], [w1, sell], [stamped(WAIT(CLOSE + M15, { overruled: { wanted: "SELL" } }), first, "on")]]) {
    const end = ls.limitWindowEnd(LIMIT, seq.map((d) => ({ ...d, at_ms: Date.parse(d.decided_at) })));
    for (let t = at; t < at + 90 * M1; t += M1) {
      const latest = [first, ...seq].filter((d) => Date.parse(d.decided_at) <= t).at(-1);
      const e = ls.entryDecisionOf(latest, (k) => (k === KEY ? first : null));
      const liveIsLimit = e.decision_key === KEY && t < first.limit_signal.expires_ms;
      assert.equal(liveIsLimit, t < end, `minute ${(t - at) / M1}`);
    }
  }
  // omegaEntry: a limit reached 40 minutes after its decision fills only under the longer window.
  const bars = [];
  for (let i = 0; i < 80; i += 1) { const o = 103 - (i >= 40 ? 2.4 : 0); bars.push({ open_time: iso(CLOSE + i * M1), close_time: iso(CLOSE + (i + 1) * M1), open: o, high: o + 0.1, low: o - 0.1, close: o }); }
  const row = { candle_key: KEY, opened_at: LIMIT.decided_at, side: "BUY", entry: 100.5, stop: 99, tp1: 104, entry_action: "ENTER_LIMIT" };
  const nowMs = CLOSE + 80 * M1;
  assert.deepEqual([omegaEntry(row, bars, { now: nowMs }).status, omegaEntry(row, bars, { now: nowMs }).gate], ["skipped", "waiting_for_pullback"]);
  const long = omegaEntry(row, bars, { now: nowMs, untilMs: at + 60 * M1 });
  assert.deepEqual([long.status, long.filled_at], ["filled", iso(CLOSE + 40 * M1)]);
  assert.deepEqual(omegaEntry(row, bars, { now: nowMs, untilMs: null }), omegaEntry(row, bars, { now: nowMs }), "no untilMs: as before");
  assert.equal(simulateOmega(row, bars, { now: nowMs, untilMs: at + 60 * M1 }).omega_status === "skipped", false);
  const shadow = limitShadowOf(simulateOmega(row, bars, { now: nowMs, untilMs: at + 60 * M1 }), at + 60 * M1);
  assert.deepEqual(Object.keys(shadow), ["mode", "window_end", "status", "gate", "filled_at", "r", "open_r"]);
  assert.doesNotMatch(JSON.stringify({ ...shadow, window_end: "", filled_at: "" }), /\d{2,}\.\d{2,}/, "R and times only");
});

test("LS-8 v4 reads the stamp: DECISION_SQL extracts it and decisionFromRow keeps it only when there is one", () => {
  assert.match(DECISION_SQL, /json_extract\(decision_json, '\$\.limit_signal'\) AS limit_signal/);
  const row = { decision_key: KEY, stance: "WAIT", decided_at: LIMIT.decided_at, trade: null, quorum: null, key_levels: "[]" };
  assert.equal("limit_signal" in decisionFromRow(row), false);
  const st = ls.limitSignalStamp(WAIT(CLOSE + M15), stamped(LIMIT, null, "on"), "on");
  assert.deepEqual(decisionFromRow({ ...row, limit_signal: JSON.stringify(st) }).limit_signal, st);
});

// The frozen production capture of 2026-11-20 through runDecisionEngine (as DPG-4): off is the unset switch; record adds
// only its stamp; on adds the stamp and nothing else to the record (its effect is at signal time).
test("LS-9 the real capture: off is byte-equal to the unset switch; record and on add only the stamp to the stored record", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const ans = { stance: "SELL", bias: "BEARISH", confidence: 0.7, entry_type: "limit", target: "tp1", summary: "Decision SELL, the witnesses lean that way.", reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] };
  const run = async (sw) => {
    de.resetDecisionSchemaCacheForTests();
    const env = { DB: d1(), SIGNAL_CACHE: kvDb(), AI: { run: async () => ({ response: JSON.stringify(ans) }) }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off", ...(sw ? { LIMIT_SIGNAL_MODE: sw } : {}) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, "intraday");
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    return { stored: JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json), sent };
  };
  const base = await run(null), off = await run("off"), rec = await run("record"), on = await run("on");
  assert.deepEqual([base.stored.stance, base.stored.trade.action], ["SELL", "ENTER_LIMIT"]);
  assert.equal("limit_signal" in off.stored, false);
  assert.deepEqual([off.stored, off.sent], [base.stored, base.sent], "off is the unset switch");
  for (const [mode, r] of [["record", rec], ["on", on]]) {
    const { limit_signal: st, ...rest } = r.stored;
    assert.deepEqual([rest, r.sent], [off.stored, off.sent], `${mode}: the stored record but its own field, and the message`);
    assert.deepEqual([st.mode, st.would_place, st.signal_id, st.side, st.life_min], [mode, "place", off.stored.decision_key, "SELL", 60]);
  }
});
