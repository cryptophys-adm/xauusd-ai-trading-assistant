// LR1 (owner 2026-12-04 "RR minimum 1R untuk limit"; src/limit-rr.mjs, LIMIT_RR_MODE off | record | on, LIMIT_TP_MAX_R).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as lr from "../src/limit-rr.mjs";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import { switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { ERA_SWITCHES, ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { simulateOmega, limitRrShadowOf } from "../src/signal-ledger.mjs";
import { gunzipJson } from "../src/strategy-inputs.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const M1 = 60_000, M15 = 900_000, DAY = 86_400_000;
const PRICE_LIKE = /\d{2,}\.\d/;
// A SELL limit at 100 with its stop at 102 (risk 2): TP1 at 99.3 pays 0.35R, TP2 at 96.2 pays 1.9R.
const SELL = { stance: "SELL", bias: "BEARISH", source: "council", summary: "Decision SELL, bias bearish: the witnesses lean short.", trade: { side: "SELL", action: "ENTER_LIMIT", entry: 100, stop: 102, target: "tp1", tp: 99.3, tp1: 99.3, tp2: 96.2, rrr: 0.35, tp_note: "a level" } };
const zone = (low, high) => ({ low, high, price: (low + high) / 2, candidate: true, label: "z" });
const priceFree = (st) => JSON.stringify({ ...st, from_r: 0, to_r: 0, max_r: 0, min_r: 0 });

test("LR-1 the switch and the knob: off by default, record in wrangler, FS1 rows in plans, not an era switch, no engine code", () => {
  assert.deepEqual([lr.limitRrMode({}), lr.limitRrMode({ LIMIT_RR_MODE: " ON " }), lr.limitRrMode({ LIMIT_RR_MODE: "record" }), lr.limitRrMode({ LIMIT_RR_MODE: "x" })], ["off", "on", "record", "off"]);
  assert.deepEqual([lr.limitTpMaxR({}), lr.limitTpMaxR({ LIMIT_TP_MAX_R: "6.5" }), lr.limitTpMaxR({ LIMIT_TP_MAX_R: "6.3" }), lr.limitTpMaxR({ LIMIT_TP_MAX_R: "25" }), lr.limitTpMaxR({ LIMIT_TP_MAX_R: "1" })], [10, 6.5, 10, 10, 10]);
  const e = switchByKey("LIMIT_RR_MODE"), k = switchByKey("LIMIT_TP_MAX_R");
  assert.deepEqual([e.group, e.default_value, e.config_value, k.group, k.default_value, k.config_value], ["plans", "off", "record", "plans", "10", null]);
  assert.deepEqual([readSwitch(e, undefined), readSwitch(e, "on"), String(readSwitch(k, "12.5")), String(readSwitch(k, "30"))], ["off", "on", "12.5", "10"]);
  assert.equal(ERA_SWITCHES.includes("LIMIT_RR_MODE"), false);
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"LIMIT_RR_MODE": "record"/);
  assert.equal(Object.keys(ENGINE_CODE).includes("limit-rr"), false, "no engine code reads it: Omega reads the decision's trade");
});

test("LR-2 the stamp: keep at 1R to the max, move under 1R to the nearest level at 1R or more, wait with none; price-free", () => {
  const keep = lr.limitRrStamp({ ...SELL, trade: { ...SELL.trade, tp: 97.6 } }, [], { mode: "record" });
  assert.deepEqual([keep.would, keep.from_r, keep.to_r, keep.source], ["keep", 1.2, 1.2000000000000028, "plan"]);
  // A key zone at 1.3R (its high 97.4 is a SELL's target edge) is nearer than TP2 (1.9R): it is taken.
  const move = lr.limitRrStamp(SELL, [zone(97, 97.4)], { mode: "on" });
  assert.deepEqual([move.would, move.from_r, Math.round(move.to_r * 1000) / 1000, move.source, move.min_r, move.max_r], ["move", 0.35, 1.3, "key_level", 1, 10]);
  const toTp2 = lr.limitRrStamp(SELL, [], { mode: "on" });
  assert.deepEqual([toTp2.would, Math.round(toTp2.to_r * 100) / 100, toTp2.source], ["move", 1.9, "tp2"]);
  // Under 1R everywhere (a zone at 0.6R, TP2 at 0.9R): no plan.
  const wait = lr.limitRrStamp({ ...SELL, trade: { ...SELL.trade, tp2: 98.2 } }, [zone(98.4, 98.8)], { mode: "on" });
  assert.deepEqual([wait.would, wait.to_r, wait.reason], ["wait", null, lr.LIMIT_RR_REASON]);
  // Beyond the max (a 25R target): the farthest level within it.
  const far = lr.limitRrStamp({ ...SELL, trade: { ...SELL.trade, tp: 50 } }, [zone(90, 91)], { mode: "on", maxR: 6 });
  assert.deepEqual([far.would, far.source, Math.round(far.to_r * 100) / 100], ["move", "key_level", 4.5]);
  // Levels behind the entry or on the stop's side are never targets.
  assert.deepEqual(lr.limitTargets(SELL.trade, [zone(103, 104)]).map((c) => c.kind), ["tp1", "tp2"]);
  for (const st of [keep, move, wait, far]) assert.doesNotMatch(priceFree(st), PRICE_LIKE, "R multiples and words only");
  assert.equal(lr.limitRrStamp(SELL, [], { mode: "off" }), null);
  assert.equal(lr.limitRrStamp({ ...SELL, trade: { ...SELL.trade, action: "ENTER_MARKET" } }, [], { mode: "on" }), null, "a market entry is never touched");
  assert.equal(lr.limitRrStamp({ ...SELL, stance: "WAIT" }, [], { mode: "on" }), null);
});

test("LR-3 apply: on moves the TP to exactly the ledger's price (entry - to_r x risk) or holds the decision; record never applies", () => {
  const move = lr.limitRrStamp(SELL, [zone(97, 97.4)], { mode: "on" });
  const on = lr.applyLimitRr(SELL, move);
  assert.deepEqual([on.stance, on.trade.tp, on.trade.rrr, on.trade.tp1, on.trade.stop, on.trade.entry], ["SELL", 97.4, 1.3, 99.3, 102, 100]);
  assert.equal(on.trade.tp, lr.limitRrTp(SELL.trade, move), "the ledger's record-mode TP is the one on sets");
  const wait = lr.limitRrStamp({ ...SELL, trade: { ...SELL.trade, tp2: 98.2 } }, [], { mode: "on" });
  const held = lr.applyLimitRr({ ...SELL, summary_plan_note: { text: "x" } }, wait);
  assert.deepEqual([held.stance, held.trade, "summary_plan_note" in held], ["WAIT", null, false]);
  assert.deepEqual(held.overruled, { by: "limit_rr", wanted: "SELL", failed: [{ check: "reward", detail: "no target pays 1R for the limit" }] });
  assert.match(held.summary, /^Decision WAIT, bias bearish: the council's SELL was held back \(no target pays 1R for the limit\)\./);
  assert.equal(lr.applyLimitRr(SELL, { ...move, mode: "record" }), SELL);
  assert.equal(lr.applyLimitRr(SELL, { ...move, would: "keep" }), SELL);
});

test("LR-4 the ledger's shadow: the moved target replayed, R and times only", () => {
  const close = Date.parse("2026-12-04T08:00:00Z"), key = `OANDA:XAUUSD:15:${close - M15}`;
  const row = { candle_key: key, opened_at: new Date(close + M1).toISOString(), side: "SELL", entry: 100, stop: 102, tp1: 99.3, entry_action: "ENTER_LIMIT" };
  const bars = [];
  // Price rests at the limit, falls past the plan's 0.35R target and on to 1.3R.
  for (let i = 0; i < 90; i += 1) { const o = i < 2 ? 100 : 100 - Math.min(3, (i - 2) * 0.05); bars.push({ open_time: new Date(close + i * M1).toISOString(), close_time: new Date(close + (i + 1) * M1).toISOString(), open: o, high: o + 0.05, low: o - 0.05, close: o }); }
  const now = close + 90 * M1;
  const stamp = lr.limitRrStamp({ stance: "SELL", trade: { ...row, side: "SELL", action: "ENTER_LIMIT", tp: 99.3, tp2: 96.2 } }, [zone(97, 97.4)], { mode: "record" });
  const plain = simulateOmega(row, bars, { now });
  const moved = simulateOmega({ ...row, tp1: lr.limitRrTp(row, stamp) }, bars, { now });
  assert.equal(plain.omega_status, "closed");
  assert.ok(moved.r > plain.r, "the moved target pays more on the same bars");
  const sh = limitRrShadowOf(moved, stamp);
  assert.deepEqual(Object.keys(sh), ["mode", "would", "to_r", "source", "status", "gate", "filled_at", "r", "open_r"]);
  assert.doesNotMatch(JSON.stringify({ ...sh, filled_at: "" }), /\d{2,}\.\d{2,}/);
});

test("LR-5 the real capture: off is byte-equal to the unset switch; record adds only its stamp; on applies it", async () => {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const strategy = se.buildStrategy(slim);
  const now = slim.now - DAY, close = new Date(Math.floor(now / M15) * M15).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = () => ({ inputs: slim, strategy, global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const ans = { stance: "SELL", bias: "BEARISH", confidence: 0.7, entry_type: "limit", target: "tp1", summary: "Decision SELL, the witnesses lean that way.", reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] };
  const run = async (sw, extra = {}) => {
    de.resetDecisionSchemaCacheForTests();
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => ({ response: JSON.stringify(ans) }) }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off", ...(sw ? { LIMIT_RR_MODE: sw } : {}), ...extra };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, "intraday");
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: loaded(), send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    return { stored: JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json), sent };
  };
  const base = await run(null), off = await run("off"), rec = await run("record");
  assert.deepEqual([base.stored.stance, base.stored.trade.action], ["SELL", "ENTER_LIMIT"]);
  assert.equal("limit_rr" in off.stored, false);
  assert.deepEqual([off.stored, off.sent], [base.stored, base.sent], "off is the unset switch");
  const { limit_rr: st, ...rest } = rec.stored;
  assert.deepEqual([rest, rec.sent], [off.stored, off.sent], "record: the stored record but its own field, and the message");
  assert.equal(st.mode, "record");
  assert.doesNotMatch(priceFree(st), PRICE_LIKE);
  const fromR = Math.abs(off.stored.trade.tp - off.stored.trade.entry) / Math.abs(off.stored.trade.entry - off.stored.trade.stop);
  assert.equal(st.would, fromR >= 1 && fromR <= 10 ? "keep" : "move");
  // A max under this plan's target forces a move (or a wait): on applies exactly what the stamp says.
  const tight = await run("on", { LIMIT_TP_MAX_R: "2" }), tightRec = await run("record", { LIMIT_TP_MAX_R: "2" });
  const s2 = tightRec.stored.limit_rr;
  if (s2.would === "move") assert.equal(tight.stored.trade.tp, lr.limitRrTp(tightRec.stored.trade, s2));
  else if (s2.would === "wait") assert.deepEqual([tight.stored.stance, tight.stored.overruled.by], ["WAIT", "limit_rr"]);
  else assert.deepEqual(tight.stored.trade, tightRec.stored.trade);
});
