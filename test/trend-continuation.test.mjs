// TC1 (owner 2026-12-04 "Lanjutan trend", stop "Swing struktur 5m"; src/trend-continuation.mjs, TREND_CONTINUATION_MODE).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as tc from "../src/trend-continuation.mjs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as oe from "../src/omega-engine.mjs";
import { eaSignal, EA_SERIES_KEY, resetCarriedDecisionMemoForTests } from "../src/ea-signal.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ERA_SWITCHES, ENGINE_CODE, ENGINE_BEHAVIOUR_HASH, DECISION_SQL, decisionFromRow } from "../src/ledger-omega4.mjs";
import { trendContinuationShadowOf } from "../src/signal-ledger.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv as kvDb } from "./fixtures/mode-shadow.mjs";

const M1 = 60_000, M5 = 300_000, M15 = 900_000, DAY = 86_400_000;
const T0 = Date.parse("2026-12-01T00:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
/** The seeded zigzag of test/smc-confirm-live.test.mjs: 120 closed 5m bars, then the given closes. */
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
const CLOSE = T0 + 120 * M5, KEY = `OANDA:XAUUSD:15:${CLOSE - M15}`;
// A SELL limit above price (entry 101.5, stop 103.5: risk 2). The fall: 99.5 (left behind, 1R past), then 97 breaks the
// 5m structure down (BOS), then 95.
const FALL = [99.5, 97, 95, 94.5];
const TRADE = { side: "SELL", action: "ENTER_LIMIT", entry: 101.5, stop: 103.5, target: "tp1", tp: 100.9, tp1: 100.9, tp2: 98, rrr: 0.3 };
const STAMP = { mode: "on", eligible: true, share: 0.8, min_share: 0.7, decided_ms: CLOSE - M1, expires_ms: CLOSE + 60 * M1, wrong_side: false, targets_r: [4.75, 6], max_r: 10 };
const NOW = CLOSE + 4 * M5 + 1000;
const PRICE_LIKE = /\d{2,}\.\d/;

test("TC-1 the switch: off by default, record in wrangler, an FS1 row in plans, not an era switch; the module is engine code", () => {
  assert.deepEqual([tc.trendContinuationMode({}), tc.trendContinuationMode({ TREND_CONTINUATION_MODE: " ON " }), tc.trendContinuationMode({ TREND_CONTINUATION_MODE: "record" }), tc.trendContinuationMode({ TREND_CONTINUATION_MODE: "y" })], ["off", "on", "record", "off"]);
  const e = switchByKey("TREND_CONTINUATION_MODE");
  assert.deepEqual([e.group, e.default_value, e.config_value, readSwitch(e, undefined), readSwitch(e, "on")], ["plans", "off", "record", "off", "on"]);
  assert.equal(ERA_SWITCHES.includes("TREND_CONTINUATION_MODE"), false);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"TREND_CONTINUATION_MODE": "record"/);
  assert.ok(ENGINE_CODE["trend-continuation"] && ENGINE_CODE["ea-signal"][1].includes("continuationSignal"));
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8", "the behaviour hash holds");
  assert.deepEqual(TC_RULE_OF(), { min_share: 0.7, behind_r: 0.5, buffer_atr: 0.1 });
});
const TC_RULE_OF = () => ({ ...tc.TC_RULE });

test("TC-2 the stamp: eligible at a 70% share, the limit's life, the swing/intraday targets as exact R of the plan; price-free", () => {
  const zones = [{ low: 91.5, high: 92, price: 91.75, candidate: true, label: "4H swing low", members: [{ price: 91.75, label: "4H swing low" }] }, { low: 99, high: 99.5, price: 99.2, label: "15m swing low", members: [{ price: 99.2, label: "15m swing low" }] }];
  const rec = { decision_key: KEY, stance: "SELL", decided_at: iso(CLOSE + 30_000), trading_mode: "intraday", quorum: { long_share: 0.25, short_share: 0.75 }, trade: TRADE };
  const st = tc.trendContinuationStamp(rec, zones, { mode: "record", maxR: 8 });
  assert.deepEqual([st.mode, st.eligible, st.share, st.decided_ms, st.expires_ms, st.wrong_side, st.max_r], ["record", true, 0.75, CLOSE + 30_000, CLOSE + 30_000 + 60 * M1, false, 8]);
  assert.deepEqual(st.targets_r, [4.75], "only the 4H level, at its SELL target edge (its high), as R of the plan");
  assert.equal(TRADE.entry - st.targets_r[0] * 2, 92, "entry - r x risk rebuilds the price");
  assert.equal(tc.trendContinuationStamp({ ...rec, quorum: { short_share: 0.69 } }, zones, { mode: "on" }).eligible, false);
  const ls = { mode: "on", would_place: "place", signal_id: KEY, expires_ms: CLOSE + 99 * M1 };
  assert.equal(tc.trendContinuationStamp({ ...rec, limit_signal: ls }, zones, { mode: "on" }).expires_ms, CLOSE + 99 * M1, "LS1's life when it has one");
  assert.equal(tc.trendContinuationStamp({ ...rec, decide_price_check: { wrong_side: true } }, zones, { mode: "on" }).wrong_side, true);
  assert.doesNotMatch(JSON.stringify({ ...st, decided_ms: 0, expires_ms: 0 }), PRICE_LIKE);
  assert.equal(tc.trendContinuationStamp(rec, zones, { mode: "off" }), null);
  assert.equal(tc.trendContinuationStamp({ ...rec, trade: { ...TRADE, action: "ENTER_MARKET" } }, zones, { mode: "on" }), null);
});

test("TC-3 continuationOf: converted at the 5m break, stop at the leg's swing never wider than the plan, RR re-checked; every other status", () => {
  const bars = series(120, FALL);
  const c = tc.continuationOf(TRADE, STAMP, bars, { now: NOW, atrH1: 3 });
  assert.deepEqual(c, { status: "converted", at_ms: CLOSE + 2 * M5, kind: "BOS", entry: 97, stop: 99, tp: 92, r: 2.5 });
  // The leg's swing (the highest high from the broken pivot, 99.6, plus 0.1 ATR) lies 2.9 above the entry: capped at the plan's 2.
  // With a wider plan stop (risk 3.5) the structure's own stop holds: 99.6 + 0.1 x 0.5.
  const wide = tc.continuationOf({ ...TRADE, stop: 105 }, { ...STAMP, targets_r: [3] }, bars, { now: NOW, atrH1: 0.5 });
  assert.deepEqual([wide.status, wide.stop, wide.tp], ["converted", 99.65, 91]);
  assert.equal(tc.continuationOf(TRADE, { ...STAMP, targets_r: [] }, bars, { now: NOW, atrH1: 3 }).status, "rr_fail");
  assert.equal(tc.continuationOf(TRADE, { ...STAMP, targets_r: [2.5] }, bars, { now: NOW, atrH1: 3 }).status, "rr_fail", "a target under 1R from the new entry");
  assert.equal(tc.continuationOf(TRADE, { ...STAMP, eligible: false }, bars, { now: NOW }).status, "ineligible");
  assert.equal(tc.continuationOf({ ...TRADE, entry: 99.55, stop: 101.55 }, STAMP, bars, { now: NOW }).status, "filled_first", "a bar touched the entry: the limit fills");
  assert.equal(tc.continuationOf(TRADE, { ...STAMP, decided_ms: CLOSE }, series(120, [100.8, 100.9, 100.8, 100.9]), { now: NOW }).status, "not_left");
  assert.equal(tc.continuationOf(TRADE, STAMP, bars, { now: CLOSE + M5 + 1000 }).status, "waiting");
  assert.equal(tc.continuationOf(TRADE, STAMP, series(120, [99.5, 99.4, 99.5, 99.4]), { now: NOW + 16 * M1 }).status, "missing", "every window closed (or the feed stale) without a break");
  assert.equal(tc.continuationOf(TRADE, { ...STAMP, expires_ms: CLOSE + M5 }, bars, { now: NOW }).status, "missing", "the break after the life");
  // Past price at decide time (DPG's wrong side): left behind from the first bar, touches do not count (the EA refused it).
  assert.equal(tc.continuationOf({ ...TRADE, entry: 99, stop: 101, side: "SELL" }, { ...STAMP, wrong_side: true, targets_r: [3.5] }, bars, { now: NOW, atrH1: 3 }).status, "converted");
});

test("TC-4 v3's 5m buckets are the 5m bars: continuationOf on fiveMinuteBars(1m) equals it on the 5m series", () => {
  const five = series(120, FALL);
  const m1 = five.flatMap((b) => [0, 1, 2, 3, 4].map((i) => {
    const o = Date.parse(b.open_time) + i * M1, last = i === 4;
    return { open_time: iso(o), close_time: iso(o + M1), open: i === 0 ? b.open : b.close, high: i === 1 ? b.high : Math.max(b.open, b.close), low: i === 2 ? b.low : Math.min(b.open, b.close), close: last ? b.close : b.close };
  }));
  const agg = tc.fiveMinuteBars(m1);
  assert.equal(agg.length, five.length);
  assert.deepEqual(agg.map((b) => [b.close_time, b.high, b.low, b.close]), five.map((b) => [b.close_time, b.high, b.low, b.close]));
  assert.deepEqual(tc.continuationOf(TRADE, STAMP, agg, { now: NOW, atrH1: 3 }), tc.continuationOf(TRADE, STAMP, five, { now: NOW, atrH1: 3 }));
  assert.equal(tc.fiveMinuteBars(m1.slice(0, 7)).length, 1, "only complete buckets");
});

test("TC-5 the signal: on converts with the same id, a fresh decided_ms and no zone fields, past the SMC gate; record and off as today", async () => {
  const bars = series(120, FALL);
  const dec = (mode) => ({ decision_key: KEY, stance: "SELL", decided_at: iso(CLOSE - M1), trading_mode: "intraday", confidence: 0.6, quorum: { long_share: 0.2, short_share: 0.8 }, strategy: { atr_h1: 3 }, trade: { ...TRADE, tp: 98, entry_low: 101.3, entry_high: 101.7 }, ...(mode ? { trend_continuation: { ...STAMP, mode } } : {}) });
  const envOf = (d, extra = {}) => ({ SIGNAL_CACHE: (() => { const m = new Map([["decision-engine:latest", JSON.stringify(d)], [EA_SERIES_KEY, JSON.stringify({ candles: bars })]]); return { get: async (k) => m.get(k) ?? null, put: async () => {} }; })(), DB: { prepare: () => ({ bind: () => ({ first: async () => null, all: async () => ({ results: [] }) }), first: async () => null, all: async () => ({ results: [] }) }) }, ...extra });
  resetCarriedDecisionMemoForTests();
  const plain = JSON.stringify({ ...(await eaSignal(envOf(dec(null)), { now: NOW })), server_ms: 0 });
  assert.equal(JSON.stringify({ ...(await eaSignal(envOf(dec("record")), { now: NOW })), server_ms: 0 }), plain, "record: the signal as today");
  const on = await eaSignal(envOf(dec("on"), { SMC_CONFIRM_MODE: "on" }), { now: NOW });
  assert.deepEqual([on.side, on.action, on.signal_id, on.issued_ms, on.entry, on.stop, on.tp1, on.decided_ms, on.expires_ms, on.trend_continuation, "entry_zone_low" in on, "smc_confirm" in on],
    ["SELL", "ENTER_MARKET", KEY, CLOSE, 97, 99, 92, CLOSE + 2 * M5, STAMP.expires_ms, true, false, false]);
  // Omega: the converted signal is fresh (not too old) and its id is the limit's: an open already sent for it holds it.
  const T = CLOSE + 2 * M5 + M1;
  const executor = { connected: true, received_ms: T - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 97, ask: 97.2, spread_points: 20 }, positions: [], orders: [] };
  const plan = (recent) => oe.planIntents({ signal: on, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor, now: T, engineEnabled: true, recentIntentIds: recent });
  assert.doesNotMatch(JSON.stringify(plan([]).notes ?? plan([])), /signal_too_old|expired/);
  const openId = plan([]).intents.find((i) => i.kind === "open")?.id;
  if (openId) assert.match(JSON.stringify(plan([openId]).notes ?? plan([openId])), /already_opened/, "no double entry");
  resetCarriedDecisionMemoForTests();
});

test("TC-6 v4 reads the stamp; the ledger's shadow is R and times only", () => {
  assert.match(DECISION_SQL, /json_extract\(decision_json, '\$\.trend_continuation'\) AS trend_continuation/);
  const row = { decision_key: KEY, stance: "SELL", decided_at: iso(CLOSE), trade: JSON.stringify(TRADE), quorum: null, key_levels: "[]" };
  assert.equal("trend_continuation" in decisionFromRow(row), false);
  assert.deepEqual(decisionFromRow({ ...row, trend_continuation: JSON.stringify(STAMP) }).trend_continuation, STAMP);
  const c = tc.continuationOf(TRADE, STAMP, series(120, FALL), { now: NOW, atrH1: 3 });
  const sh = trendContinuationShadowOf({ omega_status: "closed", r: 2.5, open_r: null }, c);
  assert.deepEqual(sh, { mode: "record", status: "converted", at: iso(CLOSE + 2 * M5), kind: "BOS", plan_r: 2.5, omega_status: "closed", gate: null, r: 2.5, open_r: null });
});

test("TC-7 the real capture: off is byte-equal to the unset switch; record and on add only the stamp to the stored record", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const ans = { stance: "SELL", bias: "BEARISH", confidence: 0.7, entry_type: "limit", target: "tp1", summary: "Decision SELL, the witnesses lean that way.", reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] };
  const run = async (sw) => {
    de.resetDecisionSchemaCacheForTests();
    const env = { DB: d1(), SIGNAL_CACHE: kvDb(), AI: { run: async () => ({ response: JSON.stringify(ans) }) }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off", ...(sw ? { TREND_CONTINUATION_MODE: sw } : {}) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, "intraday");
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    return { stored: JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json), sent };
  };
  const base = await run(null), off = await run("off"), rec = await run("record"), on = await run("on");
  assert.equal("trend_continuation" in off.stored, false);
  assert.deepEqual([off.stored, off.sent], [base.stored, base.sent]);
  for (const [mode, r] of [["record", rec], ["on", on]]) {
    const { trend_continuation: st, ...rest } = r.stored;
    assert.deepEqual([rest, r.sent], [off.stored, off.sent], `${mode}: only its own field`);
    assert.equal(st.mode, mode);
    assert.doesNotMatch(JSON.stringify({ ...st, decided_ms: 0, expires_ms: 0 }), PRICE_LIKE);
  }
});
