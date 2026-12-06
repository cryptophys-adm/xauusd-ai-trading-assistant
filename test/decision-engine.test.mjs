import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  witnessCards, quorumOf, guardrailsFor, modeThresholds, tradeFor, validateCouncil, decide, assess, buildDecisionRecord, councilEvidence, councilMessages,
  runDecisionEngine, runPendingDecision, readLatestDecision, readDecisions, decisionKeyFor, keyCloseMs, notifyDecision, decisionMessage,
  resetDecisionSchemaCacheForTests, decisionEngineEnabled, WITNESS_WEIGHTS, DECISION_LATEST_KEY, askCouncil, COUNCIL_MAX_TOKENS, heartbeatMinutes, MT5_FALLBACK_CAUTION, MT5_EXECUTOR_CAUTION
} from "../src/decision-engine.mjs";
import { sessionAt, regimeOf, macroDriversOf, sentimentOf, contextCautions, marketContextOf } from "../src/decision-engine.mjs";
import { eaSignalFromDecision } from "../src/ea-signal.mjs";
import { ingestDecision, ensureLedgerSchema, resetLedgerSchemaCacheForTests, SOURCES } from "../src/signal-ledger.mjs";

const CLOSE = "2026-11-09T13:15:00.000Z";
const NOW = Date.parse(CLOSE) + 70_000;

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const wrap = (sql, params = []) => ({
    bind: (...args) => wrap(sql, args.map((v) => (v === undefined ? null : v))),
    run: async () => { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) })
  });
  return { prepare: (sql) => wrap(sql), raw: db };
}
function kv() {
  const m = new Map();
  return { m, async get(k) { return m.get(k) ?? null; }, async put(k, v) { m.set(k, v); } };
}
const row = (key, lean, action = "WAIT", over = {}) => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: CLOSE, stale: false, ...over });
function globalOf(over = {}) {
  return {
    timeframes: [
      row("D1", 0.5), row("H4", 0.4), row("H1", 0.3), row("M15", 0.35, "BUY"), row("NEWS", 0.2), row("MACRO", 0.1),
      ...[]
    ].map((r) => ({ ...r, ...(over[r.key] || {}) }))
  };
}
// Price 4000, 1H ATR 10: support 3995–3998 (at the level for a long), resistance 4030–4032 and 4050.
const ZONES = [
  { low: 3995, high: 3998, price: 3996.5, candidate: true, label: "S1" },
  { low: 3980, high: 3980, price: 3980, candidate: true, label: "S2" },
  { low: 4030, high: 4032, price: 4031, candidate: true, label: "R1" },
  { low: 4050, high: 4050, price: 4050, candidate: true, label: "R2" }
];
const STRATEGY = { decision: "WAIT", state: "SETUP_READY", direction: "LONG", confidence: 0.6, alignment: 0.5, headline: "The long setup is ready.", price: 4000, atr_h1: 10, key_levels: { zones: ZONES }, plan: { at_level: true } };
const loadedOf = (over = {}) => ({ inputs: { calendar: { events: [] } }, strategy: STRATEGY, global: globalOf(over.global), correlations: null, regime: "normal-trending", ...over.loaded });

test("witnesses: every room, the news, the macro room and the strategy, weighted; stale ones drop out", () => {
  const cards = witnessCards({ global: globalOf(), strategy: STRATEGY });
  assert.deepEqual(cards.map((c) => c.key), ["D1", "H4", "H1", "M15", "NEWS", "MACRO", "STRATEGY", "STRATEGY_AGENTS"]);
  assert.equal(cards.at(-1).available, false, "the strategy agents' witness does not count while no agent speaks");
  assert.equal(Object.values(WITNESS_WEIGHTS).reduce((a, b) => a + b, 0).toFixed(6), "1.000000");
  assert.equal(cards.find((c) => c.key === "STRATEGY").lean, 0.6, "the strategy leans its direction by its confidence");
  const q = quorumOf(cards, { now: NOW });
  assert.equal(q.long_share, 1, "all directional witnesses lean bullish (G-06: neutral excluded from denominator)");
  assert.equal(q.short_share, 0);
  const stale = quorumOf(witnessCards({ global: globalOf({ D1: { stale: true }, H4: { available: false, lean: null } }), strategy: STRATEGY }), { now: NOW });
  assert.equal(stale.weight, 0.5, "a stale or missing witness drops out and the rest renormalise (D1, 4H and the silent strategy agents are out)");
  assert.equal(quorumOf([]).score, null);
});

test("guardrails: the long passes; the short fails quorum; stale rooms and vetoes block; the candle is the entry trigger", () => {
  const { guards } = assess(loadedOf(), { now: NOW });
  assert.equal(guards.long.allowed, true, JSON.stringify(guards.long.checks));
  // Owner 2026-11-11: the confirmation candle is the entry trigger, not a gate of the decision.
  assert.deepEqual(guards.long.checks.map((c) => c.id), ["market_open", "fresh", "quorum", "no_veto", "levels", "reward", "room"]);
  assert.equal(guards.long.plan.entry, 4000);
  assert.equal(guards.short.allowed, false);
  assert.deepEqual(guards.short.checks.filter((c) => !c.pass).map((c) => c.id), ["quorum"]);
  const stale = assess(loadedOf({ global: { M15: { stale: true } } }), { now: NOW }).guards.long;
  assert.equal(stale.checks.find((c) => c.id === "fresh").pass, false, "a stale 15m room never trades");
  const noConfirm = assess(loadedOf({ global: { M15: { action: "WAIT" } } }), { now: NOW }).guards.long;
  assert.equal(noConfirm.allowed, true, "no candle does not block the decision");
  assert.equal(noConfirm.entry_trigger.fired, false);
  assert.match(noConfirm.entry_trigger.note, /waiting for a verified 5m/);
  const confirm5m = assess(loadedOf({ global: { M15: { action: "WAIT" } }, loaded: { inputs: { calendar: { events: [] }, confirmations: { m5_prophet_r38: { verified: true, buy_confirmed: true } } } } }), { now: NOW }).guards.long;
  assert.deepEqual([confirm5m.entry_trigger.fired, confirm5m.entry_trigger.source], [true, "5m"], "a verified 5m confirmation fires the trigger");
  const unverified = assess(loadedOf({ loaded: { inputs: { calendar: { events: [] }, confirmations: { m5_prophet_r38: { verified: false, buy_confirmed: true } } } } }), { now: NOW }).guards.long;
  assert.equal(unverified.entry_trigger.fired, false, "an unverified 5m confirmation does not");
  assert.deepEqual(guards.long.entry_trigger.rooms_agree, ["M15"], "the rooms that decided the side are kept for the record");
  // Prophet t_enc 4 (RUTHLESS CUT LOSS, a bearish structure break) blocks a long only, and supports a short
  // (owner 2026-11-12: production 07:01-08:46 held eight bearish decisions at WAIT when it vetoed both sides).
  const cut = assess(loadedOf({ loaded: { inputs: { calendar: { events: [] }, h1Snapshot: { huds: { prophet: { fields: { t_enc: 4 } } } } } } }), { now: NOW }).guards;
  assert.equal(cut.long.allowed, false, "a strategy veto blocks the side");
  assert.match(cut.long.checks.find((c) => c.id === "no_veto").detail, /ruthless cut loss .* so no long/);
  assert.equal(cut.short.checks.find((c) => c.id === "no_veto").pass, true, "it never blocks a short");
  assert.deepEqual(cut.short.supports, ["Prophet signals a ruthless cut loss for longs on the 1-hour chart: the structure broke down, which supports a short"]);
  assert.deepEqual(cut.long.supports, []);
  const noLevels = assess(loadedOf({ loaded: { strategy: { ...STRATEGY, atr_h1: null } } }), { now: NOW }).guards.long;
  assert.deepEqual(noLevels.checks.filter((c) => !c.pass).map((c) => c.id), ["levels", "reward"], "no price without a key-level plan");
});

test("the trade: market only at the level, a limit at the pullback otherwise; the target must pay 1.5R", () => {
  const { guards } = assess(loadedOf(), { now: NOW });
  const long = tradeFor("BUY", guards.long.plan, { entryType: "market", target: "tp1" });
  assert.deepEqual([long.action, long.entry, long.stop, long.target, long.tp], ["ENTER_MARKET", 4000, 3993, "tp1", 4030]);
  const short = tradeFor("SELL", guards.short.plan, { entryType: "market", target: "tp1" });
  assert.equal(short.action, "ENTER_LIMIT", "away from the level: a limit at the planned pullback");
  assert.equal(short.target, "tp2", "TP1 pays under 1.5R, so the other target");
  assert.ok(short.rrr >= 1.5);
  assert.equal(tradeFor("BUY", { ...guards.long.plan, rrr: { tp1: 1, tp2: 1.2 } }), null);
});

test("the council answer: validated in plain words; guardrails overrule it; the fallback decides without it", () => {
  const ok = { stance: "buy", bias: "bullish", confidence: 0.66, entry_type: "market", target: "tp2", summary: "Decision BUY, bias bullish: the higher rooms and the 15m room agree at support.", reasons: ["Every room leans up."], risks: ["A late reversal at resistance."], weighed: ["d1", "m15", "nobody"] };
  assert.deepEqual(validateCouncil(ok), { valid: true, errors: [] });
  assert.equal(ok.stance, "BUY");
  assert.deepEqual(ok.weighed, ["D1", "M15"]);
  assert.ok(validateCouncil({ ...ok, summary: "buy_confirmed is true" }).errors.includes("not_natural_language:field_name"));
  assert.ok(validateCouncil({ ...ok, stance: "HOLD" }).errors.includes("stance_invalid"));
  const { guards, quorum } = assess(loadedOf(), { now: NOW });
  const buy = decide({ answer: ok, guards, strategy: STRATEGY, quorum });
  assert.equal(buy.stance, "BUY");
  assert.equal(buy.trade.target, "tp2");
  const sell = decide({ answer: { ...ok, stance: "SELL" }, guards, strategy: STRATEGY, quorum });
  assert.equal(sell.stance, "WAIT", "the council cannot break the guardrails");
  assert.equal(sell.overruled.wanted, "SELL");
  assert.deepEqual(sell.overruled.failed.map((f) => f.check), ["quorum"]);
  assert.equal(decide({ answer: { ...ok, confidence: 0.3 }, guards, strategy: STRATEGY, quorum }).stance, "WAIT", "below the confidence floor");
  assert.equal(decide({ answer: null, guards, strategy: STRATEGY, quorum }).stance, "WAIT", "fallback: the strategy said WAIT");
  const fb = decide({ answer: null, guards, strategy: { ...STRATEGY, decision: "BUY" }, quorum });
  assert.deepEqual([fb.stance, fb.source], ["BUY", "fallback"], "fallback: the strategy's BUY passes every guardrail");
});

test("QE-1 the council's evidence states the quorum the guardrail applies: the mode's quorum_min and its lean path, per mode and with a knob", () => {
  const loaded = loadedOf();
  for (const mode of ["scalp", "intraday", "swing", "range"]) {
    const env = { TRADING_MODE: mode };
    const t = modeThresholds(mode);
    const a = assess(loaded, { now: NOW, env });
    const ev = councilEvidence({ barClose: CLOSE, cards: a.cards, quorum: a.quorum, guards: a.guards, context: {}, thresholds: t });
    assert.equal(ev.quorum.share_needed_above, t.quorum_min, mode);
    assert.equal(ev.quorum.or_lean_at_least, t.lean, mode);
    // The guardrail compares the same number: its quorum check passes exactly above it (or on the lean path).
    for (const [dir, share, opp] of [[1, 0.47, 0.9], [1, 0.52, 0.9], [1, 0.62, 0.9]]) {
      const q = { ...a.quorum, long_share: share, short_share: Math.min(opp, 1 - share), score: 0 };
      const g = guardrailsFor(dir, { cards: a.cards, quorum: q, strategy: loaded.strategy, inputs: loaded, now: NOW, env });
      assert.equal(g.checks.find((c) => c.id === "quorum").pass, share > ev.quorum.share_needed_above, `${mode} ${share}`);
    }
  }
  // A knob on the mode's quorum reaches the evidence the same way.
  const knobbed = modeThresholds("swing", { "decision.quorum_min.swing": 0.55 });
  const a = assess(loaded, { now: NOW });
  assert.equal(councilEvidence({ barClose: CLOSE, cards: a.cards, quorum: a.quorum, guards: a.guards, context: {}, thresholds: knobbed }).quorum.share_needed_above, 0.55);
  // Without thresholds: the default mode's (intraday 0.5, lean 0.15), as before; the prompt names no fixed number.
  const ev = councilEvidence({ barClose: CLOSE, cards: a.cards, quorum: a.quorum, guards: a.guards, context: {} });
  assert.deepEqual([ev.quorum.share_needed_above, ev.quorum.or_lean_at_least], [0.5, 0.15]);
  const text = councilMessages(ev).map((m) => m.content).join("\n");
  assert.match(text, /never compare it with quorum\.share_needed_above/);
  assert.match(text, /quorum\.or_lean_at_least/);
});

test("the evidence carries both sides' plans; the prompt names the guardrails; the record keeps no size", () => {
  const loaded = loadedOf();
  const a = assess(loaded, { now: NOW });
  const ev = councilEvidence({ barClose: CLOSE, cards: a.cards, quorum: a.quorum, guards: a.guards, context: {} });
  assert.equal(ev.long.allowed, true);
  assert.equal(ev.long.plan.entry, 4000);
  assert.equal(ev.witnesses.length, 8);
  const text = councilMessages(ev).map((m) => m.content).join("\n");
  assert.match(text, /only when long\.allowed is true/);
  assert.equal(ev.quorum.bullish_share, 1);
  assert.equal(ev.quorum.share_needed_above, 0.5);
  assert.match(text, /weighted_lean is the strength/, "production 13:15: the lean is never read as the quorum");
  const rec = buildDecisionRecord({ key: decisionKeyFor(CLOSE), barClose: CLOSE, loaded, assessment: a, now: NOW });
  assert.equal(rec.source, "fallback");
  assert.match(rec.summary, /^Decision WAIT, bias bullish/);
  assert.doesNotMatch(JSON.stringify(rec), /lot|position_size|volume/i);
});

function aiAnswering(answer) {
  const calls = [];
  return {
    calls,
    run: async (model, request) => {
      calls.push({ model, text: request.messages.map((m) => m.content).join("\n") });
      return { choices: [{ message: { content: typeof answer === "function" ? answer(calls.length) : JSON.stringify(answer) }, finish_reason: "stop" }], usage: { total_tokens: 30 } };
    }
  };
}
const BUY_ANSWER = { stance: "BUY", bias: "BULLISH", confidence: 0.7, entry_type: "market", target: "tp1", summary: "Decision BUY, bias bullish: every room leans up and the 15m room confirmed at support.", reasons: ["The daily and four-hour rooms lean bullish."], risks: [], weighed: ["D1", "H4", "M15"] };

test("one decision per 15m bar: stored in D1 and KV, sent once, recorded in the ledger once", async () => {
  resetDecisionSchemaCacheForTests(); resetLedgerSchemaCacheForTests();
  const env = { DB: fakeD1(), SIGNAL_CACHE: kv(), AI: aiAnswering(BUY_ANSWER), MODEL_RATE_LIMIT_RETRY_MS: "0" };
  const sent = [];
  const send = async (t) => { sent.push(t); };
  const recordSignal = async (d) => { await ensureLedgerSchema(env.DB); return ingestDecision(env, d, { now: NOW }); };
  const r = await runDecisionEngine(env, { barClose: CLOSE, now: NOW, clock: () => NOW, send, recordSignal, loaded: loadedOf() });
  assert.equal(r.status, "decided", JSON.stringify(r));
  assert.deepEqual([r.stance, r.source, r.ledger], ["BUY", "council", 1]);
  assert.equal(r.decision_key, "OANDA:XAUUSD:15:" + (Date.parse(CLOSE) - 900_000));
  assert.equal(r.latency_seconds, 70);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /DECISION ENGINE · BUY/);
  assert.match(sent[0], /Market BUY at 4000\.00, stop 3993\.00, target TP1 4030\.00/);
  assert.equal(env.AI.calls.length, 1, "one council call");
  assert.match(env.AI.calls[0].text, /AI Decision Council/);
  const again = await runDecisionEngine(env, { barClose: CLOSE, now: NOW, clock: () => NOW, send, recordSignal, loaded: loadedOf() });
  assert.equal(again.status, "already_decided");
  assert.equal(env.AI.calls.length, 1, "a decided bar never spends again");
  const latest = await readLatestDecision(env);
  assert.equal(latest.stance, "BUY");
  assert.ok(env.SIGNAL_CACHE.m.has(DECISION_LATEST_KEY));
  // The next bar, still BUY: decided, not sent again, not a second ledger row while the first is open.
  const next = "2026-11-09T13:30:00.000Z";
  const r2 = await runDecisionEngine(env, { barClose: next, now: Date.parse(next) + 60_000, clock: () => Date.parse(next) + 60_000, send, recordSignal, loaded: loadedOf() });
  assert.deepEqual([r2.stance, r2.telegram.sent, r2.ledger], ["BUY", false, 0]);
  assert.equal((await readDecisions(env)).length, 2);
  assert.ok(SOURCES.includes("decision"));
  const rows = env.DB.raw.prepare("SELECT source, side, entry, stop, tp1, tp2 FROM signal_ledger").all();
  assert.deepEqual(rows.map((x) => ({ ...x })), [{ source: "decision", side: "BUY", entry: 4000, stop: 3993, tp1: 4030, tp2: 4050 }]);
});

test("a model failure or an invalid answer falls back; a plain-words slip gets one correction", async () => {
  resetDecisionSchemaCacheForTests();
  const failing = { DB: fakeD1(), SIGNAL_CACHE: kv(), AI: { run: async () => { throw new Error("model down"); } }, MODEL_RATE_LIMIT_RETRY_MS: "0" };
  const r = await runDecisionEngine(failing, { barClose: CLOSE, now: NOW, clock: () => NOW, loaded: loadedOf() });
  assert.deepEqual([r.status, r.source, r.stance], ["decided", "fallback", "WAIT"]);
  assert.match((await readLatestDecision(failing)).council_note, /model failed/);
  resetDecisionSchemaCacheForTests();
  const slip = aiAnswering((n) => JSON.stringify(n === 1 ? { ...BUY_ANSWER, summary: "buy_confirmed fired" } : BUY_ANSWER));
  const env = { DB: fakeD1(), SIGNAL_CACHE: kv(), AI: slip, MODEL_RATE_LIMIT_RETRY_MS: "0" };
  const r2 = await runDecisionEngine(env, { barClose: CLOSE, now: NOW, clock: () => NOW, loaded: loadedOf() });
  assert.deepEqual([r2.source, r2.stance], ["council", "BUY"]);
  assert.equal(slip.calls.length, 2);
  assert.match(slip.calls[1].text, /reads like code/);
});

test("the kill switch, the sweep fallback and the weekend", async () => {
  assert.equal(decisionEngineEnabled({}), true, "on by default (owner: switch now)");
  assert.equal(decisionEngineEnabled({ DECISION_ENGINE: "off" }), false);
  assert.deepEqual(await runDecisionEngine({ DECISION_ENGINE: "off" }, { barClose: CLOSE }), { status: "disabled" });
  assert.deepEqual(await runPendingDecision({ DB: fakeD1() }, { now: Date.parse(CLOSE) + 60_000 }), { status: "too_soon" });
  assert.deepEqual(await runPendingDecision({ DB: fakeD1() }, { now: Date.parse("2026-11-07T12:10:00Z") }), { status: "market_closed" }, "Saturday");
  resetDecisionSchemaCacheForTests();
  const env = { DB: fakeD1(), SIGNAL_CACHE: kv() };
  const r = await runPendingDecision(env, { now: Date.parse(CLOSE) + 10 * 60_000, loaded: loadedOf() });
  assert.equal(r.status, "decided", "the sweep decides a bar the 15m room did not");
  assert.equal(r.source, "fallback", "no model binding");
  assert.equal(decisionKeyFor("2026-11-09T13:15:30Z"), "OANDA:XAUUSD:15:" + Date.parse("2026-11-09T13:00:00Z"));
  assert.equal(keyCloseMs(decisionKeyFor(CLOSE)), Date.parse(CLOSE));
});

test("Telegram: a new stance is sent, the same stance on the next bar is not; WAIT after WAIT never", async () => {
  const env = { SIGNAL_CACHE: kv() };
  const sent = [];
  const send = async (t) => { sent.push(t); };
  const d = (key, stance) => ({ decision_key: key, stance, bias: "BULLISH", confidence: 0.5, source: "council", bar_close: CLOSE, summary: `Decision ${stance}.`, trade: null, overruled: null });
  assert.equal((await notifyDecision(env, d("a", "WAIT"), send)).sent, false, "the first WAIT is not sent");
  assert.equal((await notifyDecision(env, d("b", "BUY"), send)).sent, true);
  assert.equal((await notifyDecision(env, d("c", "BUY"), send)).sent, false);
  assert.equal((await notifyDecision(env, d("c", "BUY"), send)).reason, "already_handled");
  assert.equal((await notifyDecision(env, d("d", "WAIT"), send)).sent, true, "BUY -> WAIT is a change");
  assert.equal(sent.length, 2);
  assert.match(decisionMessage({ ...d("e", "WAIT"), overruled: { wanted: "SELL", failed: [{ check: "quorum" }] } }), /Guardrail: SELL held back \(quorum\)/);
});

test("the EA signal from the decision: the chosen target, issued at the 15m close, expiring at the next", () => {
  const key = decisionKeyFor(CLOSE);
  const trade = { side: "BUY", action: "ENTER_MARKET", entry: 4000, stop: 3993, target: "tp2", tp: 4050, tp1: 4030, tp2: 4050, rrr: 7.14 };
  const s = eaSignalFromDecision({ decision: { decision_key: key, stance: "BUY", confidence: 0.7, trade }, now: NOW });
  assert.deepEqual([s.signal_id, s.side, s.action, s.entry, s.stop, s.tp1], [key, "BUY", "ENTER_MARKET", 4000, 3993, 4050]);
  assert.equal(s.issued_ms, Date.parse(CLOSE));
  assert.equal(s.expires_ms, Date.parse(CLOSE) + 900_000);
  assert.ok(Object.values(s).every((v) => ["string", "number", "boolean"].includes(typeof v)), "flat");
  assert.equal(eaSignalFromDecision({ decision: { decision_key: key, stance: "WAIT", trade: null } }).side, "NONE");
  assert.equal(eaSignalFromDecision({ decision: { decision_key: key, stance: "BUY", trade: { ...trade, stop: 4010 } } }).side, "NONE", "levels on the wrong side are never sent");
  assert.equal(eaSignalFromDecision({ decision: null }).side, "NONE");
});

test("the entry trigger: a market entry waits for the confirmation candle, a limit at the key level does not", () => {
  const key = decisionKeyFor(CLOSE);
  const trade = { side: "BUY", action: "ENTER_MARKET", entry: 4000, stop: 3993, target: "tp1", tp: 4030, tp1: 4030, tp2: 4050, rrr: 4.3 };
  const noCandle = { fired: false, source: null, note: "waiting for a verified 5m (or 15m) Prophet buy confirmation" };
  const decision = { decision_key: key, stance: "BUY", confidence: 0.7, decided_at: new Date(Date.parse(CLOSE) + 90_000).toISOString(), trade, guardrails: { long: { entry_trigger: noCandle }, short: { entry_trigger: noCandle } } };
  const waiting = eaSignalFromDecision({ decision, now: NOW });
  assert.equal(waiting.side, "NONE", "nothing to execute before the candle");
  assert.deepEqual([waiting.awaiting_signal_id, waiting.awaiting_side], [key, "BUY"]);
  assert.match(waiting.awaiting_reason, /waiting for a verified 5m/);
  assert.ok(Object.values(waiting).every((v) => ["string", "number", "boolean"].includes(typeof v)), "flat for the EA");
  const unverified = eaSignalFromDecision({ decision, now: NOW, liveM5: { verified: false, buy_confirmed: true, candle_time: "2026-11-09T13:25:00.000Z" } });
  assert.equal(unverified.side, "NONE", "an unverified 5m candle does not fire it");
  const wrongSide = eaSignalFromDecision({ decision, now: NOW, liveM5: { verified: true, sell_confirmed: true, candle_time: "2026-11-09T13:25:00.000Z" } });
  assert.equal(wrongSide.side, "NONE", "a candle on the other side does not fire it");
  const live = eaSignalFromDecision({ decision, now: NOW, liveM5: { verified: true, buy_confirmed: true, candle_time: "2026-11-09T13:25:00.000Z" } });
  assert.deepEqual([live.side, live.action, live.trigger_required, live.trigger_source], ["BUY", "ENTER_MARKET", true, "5m"]);
  assert.equal(live.decided_ms, Date.parse("2026-11-09T13:25:00.000Z"), "as fresh as the candle that fired it");
  assert.ok(Object.values(live).every((v) => ["string", "number", "boolean"].includes(typeof v)), "flat for the EA");
  const recorded = eaSignalFromDecision({ decision: { ...decision, guardrails: { long: { entry_trigger: { fired: true, source: "15m", note: "a 15m Prophet buy confirmation" } } } }, now: NOW });
  assert.deepEqual([recorded.side, recorded.trigger_source], ["BUY", "15m"], "the candle the decision saw counts");
  const limit = eaSignalFromDecision({ decision: { ...decision, trade: { ...trade, action: "ENTER_LIMIT" } }, now: NOW });
  assert.deepEqual([limit.side, limit.action, limit.trigger_required], ["BUY", "ENTER_LIMIT", false], "a limit at the key level waits only for price");
});

test("the market context: the session with day, date and market state; regime; macro drivers; sentiment", () => {
  const mon = sessionAt(Date.parse("2026-11-09T13:20:00Z"));
  assert.deepEqual([mon.day, mon.date, mon.market_open, mon.liquidity], ["Monday", "2026-11-09", true, "high"]);
  assert.deepEqual(mon.active, ["London", "New York"]);
  assert.deepEqual([mon.next_change.to, mon.next_change.at], ["closed", "2026-11-13T22:00:00.000Z"], "the weekly close, Friday 17:00 New York (22:00 UTC in November)");
  const sat = sessionAt(Date.parse("2026-11-07T10:00:00Z"));
  // The reopen is Sunday 18:00 New York: 23:00 UTC in US standard time (from 2026-11-01), not a fixed 22:00 UTC.
  assert.deepEqual([sat.day, sat.market_open, sat.liquidity, sat.next_change.at], ["Saturday", false, "closed", "2026-11-08T23:00:00.000Z"]);
  assert.equal(sessionAt(Date.parse("2026-11-09T22:30:00Z")).liquidity, "thin", "after New York, before Tokyo");
  const reg = regimeOf({ huds: { prophet: { fields: { hurst: 0.7, efficiency_ratio: 0.6, kww_zscore: 2.8 } }, kinetic_engine: { fields: { is_chaos: false, entropy: 0.4 } } } }, "high-trending");
  assert.deepEqual([reg.label, reg.character, reg.chaos, reg.stretch_z], ["high-trending", "trending", false, 2.8]);
  assert.equal(regimeOf(null).character, null);
  const MON = Date.parse("2026-11-09T13:20:00Z"), DXY_AT = "2026-11-09T12:00:00.000Z";
  const macro = macroDriversOf({ gold: { change_24h_percent: 0.8 }, dollar: { change_24h_percent: -0.42, as_of: DXY_AT }, oil: { change_24h_percent: 1.1 } }, null, MON);
  assert.deepEqual(macro.change_24h_percent, { gold: 0.8, dollar: -0.42, oil: 1.1, usdt_dominance: null });
  assert.equal(macro.gold_dollar_link, "inverse (usual)");
  assert.equal(macro.lean, 0.84, "a falling dollar pulls gold up");
  // 2026-11-12: a dollar change whose last DXY bar closed over 8 hours ago (or at an unknown time) is left out.
  const old = macroDriversOf({ gold: { change_24h_percent: 0.8 }, dollar: { change_24h_percent: -0.42, as_of: DXY_AT } }, null, MON + 9 * 3_600_000);
  assert.deepEqual([old.change_24h_percent.dollar, old.dollar_stale, old.lean, old.gold_dollar_link], [null, true, null, null]);
  assert.equal(macroDriversOf({ dollar: { change_24h_percent: -0.42 } }, null, MON).dollar_stale, true, "no time: stale");
  assert.deepEqual(sentimentOf({ quorum: { score: 0.42, bias: "BULLISH" }, news: { counts: { bullish: 5, bearish: 2 } } }).headlines, { bullish: 5, bearish: 2, neutral: 0 });
  const fri = { session: sessionAt(Date.parse("2026-11-13T21:00:00Z")), regime: { h1: { stretch_z: -2.6 } }, macro_drivers: macroDriversOf({ dollar: { change_24h_percent: -0.42, as_of: "2026-11-13T20:00:00.000Z" } }, null, Date.parse("2026-11-13T21:00:00Z")) };
  const cautions = contextCautions(-1, fri);
  assert.equal(cautions.length, 3, JSON.stringify(cautions));
  assert.match(cautions.join(" | "), /closes for the weekend in 60 minutes/);
  assert.match(cautions.join(" | "), /stretched 2\.6 standard deviations below/);
  assert.match(cautions.join(" | "), /dollar fell 0\.42%/);
  assert.deepEqual(contextCautions(1, { session: mon, regime: { h1: { stretch_z: -2.6 } }, macro_drivers: macro }), [], "with the trade: no caution");
});

test("a closed market never trades; the record and the council carry the market context", () => {
  const loaded = loadedOf();
  const a = assess(loaded, { now: Date.parse("2026-11-07T10:00:00Z") });
  assert.equal(a.guards.long.allowed, false);
  assert.match(a.guards.long.checks[0].detail, /Saturday 2026-11-07 10:00 UTC: the market is closed/);
  const open = assess(loaded, { now: NOW });
  assert.deepEqual(Object.keys(open.market), ["sentiment", "calendar", "regime", "macro_drivers", "session"]);
  const rec = buildDecisionRecord({ key: decisionKeyFor(CLOSE), barClose: CLOSE, loaded, assessment: open, now: NOW });
  assert.equal(rec.context.market.session.day, "Monday");
  assert.ok(rec.context.market.sentiment && rec.context.market.regime && rec.context.market.macro_drivers);
  const text = councilMessages(councilEvidence({ barClose: CLOSE, cards: open.cards, quorum: open.quorum, guards: open.guards, context: rec.context })).map((m) => m.content).join("\n");
  assert.match(text, /macro drivers/);
  assert.match(text, /"session":\{"day":"Monday"/);
  assert.equal(marketContextOf(loaded, open.quorum, NOW).session.market_open, true);
  const weighted = witnessCards({ global: globalOf(), strategy: STRATEGY, context: { session: sessionAt(NOW), independent: { macro_drivers: { lean: 0.84, summary: "DXY -0.42% in 24h" } } }, env: { GLOBAL_DECISION_WEIGHTED: "true" } });
  // SW2: no SESSION card; the session is the Technical card's part (here without 15m bars: absent). The council still reads the
  // session clock in context.market.session (above).
  assert.equal(weighted.find((c) => c.key === "SESSION"), undefined);
  assert.deepEqual([weighted.find((c) => c.key === "TECHNICAL").parts.session.status, weighted.find((c) => c.key === "TECHNICAL").parts.session.key], ["absent", "SESSION"]);
  // SW1b: the dollar and yields are the MACRO witness's second part, no card of their own.
  assert.equal(weighted.find((c) => c.key === "MACRO").parts.drivers.lean, 0.84);
  assert.equal(weighted.find((c) => c.key === "MACRO_DRIVERS"), undefined);
  assert.equal(weighted.find((c) => c.key === "TECHNICAL").parts.regime.status, "absent", "SW2: no data of its own: the regime part drops out");
});

test("GLOBAL_DECISION_WEIGHTED: every witness takes its B-11 weight (sum 1), and production turns it on", async () => {
  const { activeWitnessWeights, EXTENDED_WITNESS_WEIGHTS } = await import("../src/decision-engine.mjs");
  const on = { GLOBAL_DECISION_WEIGHTED: "true" };
  const cards = witnessCards({ global: globalOf(), strategy: STRATEGY, context: { session: sessionAt(NOW), macroLean: 0.84, regime: "normal-trending" }, env: on });
  // SW2: a composite card weighs its counting parts; with every part key of the set the weights sum to 1.
  const macro = cards.find((c) => c.key === "MACRO");
  const absentParts = cards.filter((c) => c.parts).flatMap((c) => Object.values(c.parts)).filter((p) => !p.counts && p.status !== "context").reduce((t, p) => t + (EXTENDED_WITNESS_WEIGHTS[p.key] ?? 0), 0);
  assert.equal((cards.reduce((t, c) => t + c.weight, 0) + absentParts).toFixed(4), "1.0000", "the B-11 weights sum to 1");
  assert.equal(macro.weight, Object.values(macro.parts).filter((p) => p.counts).reduce((t, p) => t + p.weight, 0));
  assert.equal(cards.find((c) => c.key === "D1").weight, EXTENDED_WITNESS_WEIGHTS.D1);
  assert.equal(witnessCards({ global: globalOf(), strategy: STRATEGY }).find((c) => c.key === "D1").weight, WITNESS_WEIGHTS.D1, "off: the base weights");
  assert.equal(activeWitnessWeights({}), WITNESS_WEIGHTS);
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"), /"GLOBAL_DECISION_WEIGHTED": "true"/, "owner 2026-11-10: on in production");
});

test("the extended witnesses are independent: price vs zones, 1H trend quality, price vs averages, dollar and yields", async () => {
  const { keyLevelsLean, regimeLean, trendTfLean, macroDriversLean, independentWitnesses } = await import("../src/decision-engine.mjs");
  // Price 4000, ATR 10: support 3995-3998 (0.2 ATR away), resistance 4030 (3 ATR away): a bounce lean.
  const kl = keyLevelsLean({ price: 4000, zones: [{ low: 3995, high: 3998, price: 3996.5, role: "support", candidate: true }, { low: 4030, high: 4032, price: 4031, role: "resistance", candidate: true }], atrH1: 10 });
  assert.equal(kl.lean, 0.53, "0.6 x (30 - 2) / (30 + 2)");
  assert.match(kl.summary, /0\.2 ATR above support and 3 ATR below resistance/);
  assert.equal(keyLevelsLean({ price: 4029, zones: [{ low: 3995, high: 3998, role: "support", candidate: true }, { low: 4030, high: 4032, role: "resistance", candidate: true }], atrH1: 10 }).lean < 0, true, "under resistance: bearish");
  assert.equal(keyLevelsLean({ price: null, zones: [] }), null);
  const squeezed = keyLevelsLean({ price: 4040, zones: [{ low: 4036, high: 4041, price: 4038, role: "at price", candidate: true }, { low: 4041.8, high: 4044, price: 4043, role: "resistance", candidate: true }], atrH1: 20 });
  assert.ok(Math.abs(squeezed.lean) < 0.1, `production 15:00: in a zone 0.09 ATR under resistance there is no edge (${squeezed.lean})`);
  const up = Array.from({ length: 21 }, (_, i) => ({ close: 4000 + i * 2 + (i % 2 ? 1 : 0) }));
  const rg = regimeLean({ h1Bars: up, regime: { sensors: { trend: 0.62 }, chaos: false } });
  assert.ok(rg.lean > 0.5, JSON.stringify(rg));
  assert.equal(regimeLean({ h1Bars: up, regime: { sensors: { trend: 0.62 }, chaos: true } }).lean, 0, "chaos: no direction");
  assert.ok(regimeLean({ h1Bars: up, regime: { sensors: { trend: 0.4 } } }).lean < rg.lean, "mean-reverting: weaker");
  const bars = (n, slope) => Array.from({ length: n }, (_, i) => { const c = 4000 + i * slope; return { open: c, high: c + 3, low: c - 3, close: c }; });
  const tt = trendTfLean({ d1Bars: bars(30, 5), h4Bars: bars(30, 2), h1Bars: bars(30, -1) });
  assert.match(tt.summary, /^D1 \+1, 4H \+1, 1H -/);
  assert.ok(tt.lean > 0.5);
  assert.equal(trendTfLean({}), null);
  const T = Date.parse("2026-11-12T10:30:00Z"), BAR = "2026-11-12T08:00:00.000Z", OLD = "2026-11-11T12:00:00.000Z";
  const ctx = (as_of) => ({ dollar: { change_24h_percent: 0.25, as_of } });
  const us10 = (last_close_time) => ({ assets: [{ id: "us10y", available: true, last_close_time, change: { "1d": 5 } }] });
  const md = macroDriversLean({ newsContext: ctx(BAR), correlations: us10(BAR), now: T });
  assert.deepEqual([md.lean, md.stale, md.as_of], [-0.5, false, BAR], "a stronger dollar and higher yields weigh on gold");
  assert.equal(macroDriversLean({}), null);
  // Freshness (owner 2026-11-12): each input counts while its last 4-hour bar closed within 8 hours.
  const yieldsOnly = macroDriversLean({ newsContext: ctx(OLD), correlations: us10(BAR), now: T });
  assert.deepEqual([yieldsOnly.lean, yieldsOnly.stale], [-0.5, false], "the stale dollar drops out; the yields carry the lean");
  assert.match(yieldsOnly.summary, /^US 10-year \+5 bp in a day \(left out, stale: DXY last bar 2026-11-11T12:00:00.000Z\)$/);
  const both = macroDriversLean({ newsContext: ctx(OLD), correlations: us10(OLD), now: T });
  assert.deepEqual([both.lean, both.stale], [null, true], "both stale: the witness is stale");
  assert.equal(macroDriversLean({ newsContext: { dollar: { change_24h_percent: 0.25 } }, now: T }).stale, true, "no time: stale");
  const cards = witnessCards({ global: globalOf(), strategy: STRATEGY, context: { session: sessionAt(T), independent: { macro_drivers: both } }, env: { GLOBAL_DECISION_WEIGHTED: "true" } });
  // SW2: the stale drivers are the Macro card's part, shown stale and not counted; the room is the narrative (context, never
  // counted); News Daily carries the card here.
  const card = cards.find((c) => c.key === "MACRO");
  assert.deepEqual([card.parts.drivers.status, card.parts.drivers.counts, card.parts.drivers.share], ["stale", false, 0], "shown stale, not counted");
  assert.deepEqual([card.parts.room.status, card.parts.room.counts, card.parts.room.weight], ["context", false, 0]);
  assert.equal(card.lean, card.parts.news.lean);
  // Independence: flipping the strategy engine's direction changes none of them.
  const loaded = { inputs: { h1Bars: up, d1Bars: bars(30, 5), h4Bars: bars(30, 2), news: { context: { dollar: { change_24h_percent: -0.2 } } } }, strategy: { ...STRATEGY, direction: "LONG", alignment: 0.9 } };
  const a = independentWitnesses(loaded), b = independentWitnesses({ ...loaded, strategy: { ...loaded.strategy, direction: "SHORT", alignment: 0.1, plan: null } });
  assert.deepEqual(a, b, "no extended witness reads the strategy's direction");
});

test("Heartbeat to Cerebrum (owner 2026-11-17): a kernel failure is logged, never sent to Nexus, and the hour restarts", async () => {
  const env = { SIGNAL_CACHE: kv() };
  const nexus = [];
  const send = async (t) => { nexus.push(t); };
  const t0 = Date.parse("2026-11-11T01:32:00Z");
  const d = (key, stance, minutes) => ({ decision_key: key, stance, bias: "NEUTRAL", confidence: 0.38, source: "council", bar_close: new Date(t0 + minutes * 60_000).toISOString(), summary: `Decision ${stance}.`, trade: null, overruled: null });
  const errors = [];
  const orig = console.error;
  console.error = (m) => { errors.push(String(m)); };
  try {
    for (const [outcome, publish] of [["denied", async () => ({ outcome: "denied", reason: "rate_limit" })], ["failed", async () => { throw new Error("boom"); }], ["disabled", async () => ({ outcome: "disabled" })]]) {
      nexus.length = 0; errors.length = 0;
      await env.SIGNAL_CACHE.put("telegram:decision-engine:last:v1", "null");
      await notifyDecision(env, d(outcome + "a", "BUY", 0), send, { publish, now: t0 });
      assert.equal(nexus.length, 1, "the stance change goes to Nexus");
      const hb = await notifyDecision(env, d(outcome + "b", "BUY", 61), send, { publish, now: t0 + 61 * 60_000 });
      assert.deepEqual([hb.sent, hb.reason, hb.heartbeat.channel, hb.heartbeat.outcome], [false, "heartbeat", "cerebrum", outcome]);
      assert.equal(nexus.length, 1, `${outcome}: no fallback to Nexus`);
      assert.equal(errors.length, 1); assert.match(errors[0], /decision_heartbeat_relay_failed/);
      assert.equal((await notifyDecision(env, d(outcome + "c", "BUY", 76), send, { publish, now: t0 + 76 * 60_000 })).reason, "unchanged", `${outcome}: no retry every bar`);
    }
  } finally { console.error = orig; }
});

test("Telegram heartbeat (owner 2026-11-11): one message after an hour without a change, then hourly; \"0\" turns it off", async () => {
  const env = { SIGNAL_CACHE: kv() };
  const sent = [], nexus = [];
  // owner 2026-11-17: the heartbeat goes to Cerebrum (kernel report), never to the Nexus sender.
  const send = async (t) => { nexus.push(t); sent.push(t); };
  const reports = [];
  const publish = async (_env, agentId, report) => { reports.push({ agentId, report }); sent.push(report.body.text); return { outcome: "success", report_id: "r" + reports.length }; };
  const t0 = Date.parse("2026-11-11T01:32:00Z");
  const d = (key, stance, minutes) => ({ decision_key: key, stance, bias: "NEUTRAL", confidence: 0.38, source: "council", bar_close: new Date(t0 - 2 * 60_000 + minutes * 60_000).toISOString(), summary: `Decision ${stance}.`, trade: null, overruled: null });
  assert.equal((await notifyDecision(env, d("a", "SELL", 0), send, { publish, now: t0 })).reason, "changed");
  assert.equal((await notifyDecision(env, d("b", "WAIT", 15), send, { publish, now: t0 + 15 * 60_000 })).reason, "changed", "SELL -> WAIT");
  assert.equal((await notifyDecision(env, d("c", "WAIT", 30), send, { publish, now: t0 + 30 * 60_000 })).reason, "unchanged");
  assert.equal((await notifyDecision(env, d("d", "WAIT", 60), send, { publish, now: t0 + 60 * 60_000 })).reason, "unchanged", "45 minutes since the last message");
  const hb = await notifyDecision(env, d("e", "WAIT", 75), send, { publish, now: t0 + 75 * 60_000 });
  assert.deepEqual([hb.sent, hb.reason], [true, "heartbeat"]);
  assert.match(sent.at(-1), /still WAIT/);
  assert.match(sent.at(-1), /No change since the 15m bar of 01:45 UTC/, "since the bar the stance changed");
  assert.equal((await notifyDecision(env, d("f", "WAIT", 90), send, { publish, now: t0 + 90 * 60_000 })).reason, "unchanged", "the hour restarts at the heartbeat");
  assert.equal((await notifyDecision(env, d("g", "WAIT", 135), send, { publish, now: t0 + 135 * 60_000 })).reason, "heartbeat");
  assert.equal(sent.length, 4);
  assert.equal(nexus.length, 2, "only the two stance changes went to Nexus");
  assert.deepEqual(reports.map((r) => [r.agentId, r.report.kind, r.report.severity, r.report.body.telegram_topic]), [["xauusd-reasoner", "xauusd_digest", "info", "ea_heartbeat"], ["xauusd-reasoner", "xauusd_digest", "info", "ea_heartbeat"]]);
  assert.doesNotMatch(reports[0].report.body.text, /<[a-z]/i, "plain text for the kernel relay");
  assert.equal(hb.heartbeat.channel, "cerebrum");
  // Off, and a state written before the heartbeat existed (no sent_at) never sends a burst at deploy.
  const off = { SIGNAL_CACHE: kv(), DECISION_TELEGRAM_HEARTBEAT_MINUTES: "0" };
  await off.SIGNAL_CACHE.put("telegram:decision-engine:last:v1", JSON.stringify({ stance: "WAIT", decision_key: "x", at: "2026-11-10T00:00:00.000Z" }));
  assert.equal((await notifyDecision(off, d("h", "WAIT", 0), send, { publish, now: t0 })).reason, "unchanged");
  const legacy = { SIGNAL_CACHE: kv() };
  await legacy.SIGNAL_CACHE.put("telegram:decision-engine:last:v1", JSON.stringify({ stance: "WAIT", decision_key: "x", at: "2026-11-10T00:00:00.000Z" }));
  assert.equal((await notifyDecision(legacy, d("i", "WAIT", 0), send, { publish, now: t0 })).reason, "unchanged", "legacy state: the hour starts now");
  assert.equal(heartbeatMinutes({}), 60);
  assert.equal(heartbeatMinutes({ DECISION_TELEGRAM_HEARTBEAT_MINUTES: "bad" }), 60);
});

test("the council (owner 2026-11-11): a cut-off answer is asked once more, briefly, with twice the budget; a still invalid one once from the fallback model", async () => {
  const calls = [];
  const cutThenOk = { run: async (model, request) => {
    calls.push({ model, max: request.max_tokens, text: request.messages.map((m) => m.content).join("\n") });
    if (calls.length === 1) return { choices: [{ message: { content: '{"stance":"BUY","summary":"Decision BUY because' }, finish_reason: "length" }] };
    return { choices: [{ message: { content: JSON.stringify(BUY_ANSWER) }, finish_reason: "stop" }] };
  } };
  const ev = councilEvidence({ barClose: CLOSE, cards: [], quorum: { lean: 0, weight: 0 }, guards: { long: { allowed: false, checks: [] }, short: { allowed: false, checks: [] } }, context: {} });
  const r = await askCouncil({ AI: cutThenOk, MODEL_RATE_LIMIT_RETRY_MS: "0" }, ev, { clock: () => NOW });
  assert.equal(r.answer?.stance, "BUY", JSON.stringify(r));
  assert.equal(r.retries, 1);
  assert.equal(calls[0].max, COUNCIL_MAX_TOKENS);
  assert.equal(calls[1].max, COUNCIL_MAX_TOKENS * 2);
  assert.match(calls[1].text, /ran out of tokens before the JSON/);
  // An answer that stays invalid: one call on the moderator's fallback model, then the deterministic fallback.
  const models = [];
  const invalid = { run: async (model) => { models.push(model); return { choices: [{ message: { content: JSON.stringify({ stance: "MAYBE" }) }, finish_reason: "stop" }] }; } };
  const bad = await askCouncil({ AI: invalid, MODEL_RATE_LIMIT_RETRY_MS: "0" }, ev, { clock: () => NOW });
  assert.equal(bad.answer, null);
  assert.match(bad.reason, /^invalid answer/);
  assert.deepEqual(models, ["@cf/openai/gpt-oss-120b", "@cf/google/gemma-4-26b-a4b-it"]);
});

test("the MT5 fallback (owner 2026-11-11: trade as usual): the same guardrails, a caution and the feed on the record", () => {
  const usual = buildDecisionRecord({ key: "k", barClose: CLOSE, loaded: loadedOf(), now: NOW });
  assert.equal(usual.feed, "tradingview");
  assert.ok(!usual.cautions.includes(MT5_FALLBACK_CAUTION));
  const loaded = loadedOf({ loaded: { inputs: { calendar: { events: [] }, m5Feed: "mt5_fallback" } } });
  const a = assess(loaded, { now: NOW });
  assert.equal(a.guards.long.allowed, true, "no extra gate");
  assert.ok(a.guards.long.cautions.includes(MT5_FALLBACK_CAUTION) && a.guards.short.cautions.includes(MT5_FALLBACK_CAUTION));
  const r = buildDecisionRecord({ key: "k", barClose: CLOSE, loaded, assessment: a, now: NOW });
  assert.equal(r.feed, "mt5_fallback");
  assert.equal(r.cautions.filter((c) => c === MT5_FALLBACK_CAUTION).length, 1);
  assert.doesNotMatch(MT5_FALLBACK_CAUTION, /\d{3,}|\d\.\d/, "no price in the caution");
});

test("TV-exit #2: MT5 as the primary feed: no caution while the feed bridge serves, a truthful one when the executor's broker does", () => {
  for (const [feed, caution] of [["mt5", null], ["mt5_executor", MT5_EXECUTOR_CAUTION]]) {
    const loaded = loadedOf({ loaded: { inputs: { calendar: { events: [] }, m5Feed: feed } } });
    const a = assess(loaded, { now: NOW });
    assert.equal(a.guards.long.allowed, true, `${feed}: no extra gate`);
    for (const g of [a.guards.long, a.guards.short]) {
      assert.ok(!g.cautions.includes(MT5_FALLBACK_CAUTION), `${feed}: never the "TradingView sends no bars" caution`);
      assert.equal(g.cautions.includes(MT5_EXECUTOR_CAUTION), caution !== null, feed);
    }
    const r = buildDecisionRecord({ key: "k", barClose: CLOSE, loaded, assessment: a, now: NOW });
    assert.equal(r.feed, feed, "the record keeps the feed label");
  }
  assert.doesNotMatch(MT5_EXECUTOR_CAUTION, /\d/, "no number in the caution");
  assert.equal(buildDecisionRecord({ key: "k", barClose: CLOSE, loaded: loadedOf({ loaded: { inputs: { calendar: { events: [] }, m5Feed: "made-up" } } }), now: NOW }).feed, "tradingview");
});

test("setTradingMode: a person sets the stored mode; a server-pinned mode refuses rather than silently ignoring (owner 2026-11-13)", async () => {
  const { setTradingMode, tradingMode } = await import("../src/decision-engine.mjs");
  const m = new Map();
  const env = { SIGNAL_CACHE: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } } };
  assert.deepEqual(await setTradingMode(env, { mode: "Swing", actor: "owner@example.com" }), { ok: true, mode: "swing", previous: "intraday", changed: true });
  assert.equal(await tradingMode(env), "swing");
  assert.equal((await setTradingMode(env, { mode: "swing", actor: "o" })).changed, false);
  assert.equal((await setTradingMode(env, { mode: "turbo", actor: "o" })).ok, false);
  assert.equal((await setTradingMode(env, { mode: "scalp" })).ok, false, "a person makes this change");
  assert.deepEqual(await setTradingMode({ ...env, TRADING_MODE: "intraday" }, { mode: "scalp", actor: "o" }), { ok: false, error: "pinned_by_server", mode: "intraday" });
});

test("council confidence (owner 2026-11-17, fixes b and c): defined as its own judgement; a WAIT shows no percentage on Telegram", async () => {
  const { confidenceText, COUNCIL_CONFIDENCE_PROMPT } = await import("../src/decision-engine.mjs");
  const sys = councilMessages({ context: {} })[0].content;
  assert.match(sys, /confidence is your own judgement/);
  assert.match(sys, /It is not an input: no confidence value is given to you and none is missing/);
  assert.match(sys, /Never answer 0 because something is missing/);
  assert.equal(confidenceText({ stance: "WAIT", confidence: 0, source: "council" }), null);
  assert.equal(confidenceText({ stance: "SELL", confidence: 0.78, source: "council" }), "council confidence 78%");
  const msg = decisionMessage({ stance: "WAIT", bias: "BEARISH", confidence: 0, source: "council", bar_close: "2026-11-17T07:00:00.000Z", summary: "Decision WAIT, bias bearish: waiting for the trigger." });
  assert.doesNotMatch(msg, /confidence 0%/);
  assert.match(msg, /15m bar closed 07:00 UTC · bias bearish · AI council/);
  assert.match(decisionMessage({ stance: "SELL", bias: "BEARISH", confidence: 0.78, source: "council", bar_close: "2026-11-17T06:30:00.000Z", summary: "s" }), /council confidence 78%/);
  assert.equal(COUNCIL_CONFIDENCE_PROMPT, "v2", "recorded on each decision for the 7-day comparison");
});


test("AU1D-1..5 councilSkipBlockedEnabled skips decision_council cleanly only when both sides fail guardrails", async () => {
  const { readFileSync } = await import("node:fs");
  const { councilSkipBlockedEnabled, COUNCIL_SKIP_REASON } = await import("../src/decision-engine.mjs");
  assert.equal(councilSkipBlockedEnabled({}), false, "off by default");
  assert.equal(councilSkipBlockedEnabled({ COUNCIL_SKIP_BLOCKED: "off" }), false);
  assert.equal(councilSkipBlockedEnabled({ COUNCIL_SKIP_BLOCKED: "on" }), true);

  // Loaded inputs with H1 and M15 stale so neither long nor short can pass guardrails (`fresh` fails).
  const blockedLoaded = loadedOf({ global: { H1: { stale: true }, M15: { stale: true } } });
  const aBlocked = assess(blockedLoaded, { now: NOW });
  assert.deepEqual([aBlocked.guards.long.allowed, aBlocked.guards.short.allowed], [false, false]);

  // AU1D-2: With COUNCIL_SKIP_BLOCKED="on" and neither side allowed -> 0 AI calls, WAIT, fallback_reason recorded.
  resetDecisionSchemaCacheForTests();
  const envOn = { DB: fakeD1(), SIGNAL_CACHE: kv(), AI: aiAnswering(BUY_ANSWER), COUNCIL_SKIP_BLOCKED: "on", MODEL_RATE_LIMIT_RETRY_MS: "0" };
  const rSkip = await runDecisionEngine(envOn, { barClose: CLOSE, now: NOW, clock: () => NOW, loaded: blockedLoaded });
  assert.equal(rSkip.status, "decided");
  assert.equal(rSkip.stance, "WAIT");
  assert.equal(envOn.AI.calls.length, 0, "0 AI calls when both sides blocked");
  const storedSkip = await readLatestDecision(envOn);
  assert.equal(storedSkip.stance, "WAIT");
  assert.equal(storedSkip.trade, null);
  assert.equal(storedSkip.fallback_reason, COUNCIL_SKIP_REASON);
  assert.equal(rSkip.shadow_job, undefined, "no council shadow_job on skipped bars");

  // AU1D-3: With COUNCIL_SKIP_BLOCKED="on" and long allowed -> calls council normally.
  resetDecisionSchemaCacheForTests();
  const envAllowed = { DB: fakeD1(), SIGNAL_CACHE: kv(), AI: aiAnswering(BUY_ANSWER), COUNCIL_SKIP_BLOCKED: "on", MODEL_RATE_LIMIT_RETRY_MS: "0" };
  const rAllowed = await runDecisionEngine(envAllowed, { barClose: CLOSE, now: NOW, clock: () => NOW, loaded: loadedOf() });
  assert.equal(rAllowed.stance, "BUY");
  assert.equal(envAllowed.AI.calls.length, 1, "still calls council when a side is allowed");

  // AU1D-4: With COUNCIL_SKIP_BLOCKED="off" and neither side allowed -> still calls council as before.
  resetDecisionSchemaCacheForTests();
  const envOff = { DB: fakeD1(), SIGNAL_CACHE: kv(), AI: aiAnswering({ ...BUY_ANSWER, stance: "WAIT", bias: "NEUTRAL", summary: "Decision WAIT, bias neutral." }), COUNCIL_SKIP_BLOCKED: "off", MODEL_RATE_LIMIT_RETRY_MS: "0" };
  await runDecisionEngine(envOff, { barClose: CLOSE, now: NOW, clock: () => NOW, loaded: blockedLoaded });
  assert.equal(envOff.AI.calls.length, 1);

  // AU1D-5: wrangler.jsonc enables COUNCIL_SKIP_BLOCKED="on".
  const cfg = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(cfg, /"COUNCIL_SKIP_BLOCKED": "on"/);
});

test("CSE-1 shadow council hand-off: the queue path only stashes (no Anthropic call); off stashes nothing; the cron sweep decides the same as live", async () => {
  const Anthropic = (await import("@anthropic-ai/sdk")).default;
  const { runCouncilShadowSweep } = await import("../src/decision-engine.mjs");
  const { COUNCIL_SHADOW_PENDING_PREFIX, resetCouncilShadowSchemaForTests } = await import("../src/council-shadow.mjs");
  const { resetAiUsageSchemaCacheForTests } = await import("../src/ai-usage.mjs");
  const kvList = () => {
    const m = new Map();
    return { m, async get(k) { return m.get(k) ?? null; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); },
      async list({ prefix = "" } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })) }; } };
  };
  const pending = (e) => [...e.SIGNAL_CACHE.m.keys()].filter((k) => k.startsWith(COUNCIL_SHADOW_PENDING_PREFIX));
  const realFetch = globalThis.fetch, hits = [];
  globalThis.fetch = async (url, init) => { hits.push(String(url)); return realFetch(url, init); };
  try {
    // Off: nothing stashed, no shadow job from this hook.
    resetDecisionSchemaCacheForTests();
    const off = { DB: fakeD1(), SIGNAL_CACHE: kvList(), AI: aiAnswering(BUY_ANSWER), MODEL_RATE_LIMIT_RETRY_MS: "0" };
    const rOff = await runDecisionEngine(off, { barClose: CLOSE, now: NOW, clock: () => NOW, loaded: loadedOf() });
    assert.equal(rOff.stance, "BUY");
    if (typeof rOff.shadow_job === "function") assert.equal((await rOff.shadow_job()).council_shadow, undefined);
    assert.deepEqual(pending(off), []);

    // On: the queue path's job stashes and returns; it never reaches the Anthropic client.
    resetDecisionSchemaCacheForTests(); resetCouncilShadowSchemaForTests(); resetAiUsageSchemaCacheForTests();
    const on = { DB: fakeD1(), SIGNAL_CACHE: kvList(), AI: aiAnswering(BUY_ANSWER), MODEL_RATE_LIMIT_RETRY_MS: "0", COUNCIL_SHADOW_MODELS: "both", ANTHROPIC_API_KEY: ["test", "only"].join("-") };
    const rOn = await runDecisionEngine(on, { barClose: CLOSE, now: NOW, clock: () => NOW, loaded: loadedOf() });
    const jobs = await rOn.shadow_job();
    assert.deepEqual(jobs.council_shadow, { status: "stashed" });
    assert.equal(hits.filter((u) => /anthropic/i.test(u)).length, 0, "no Anthropic request on the queue path");
    assert.equal(pending(on).length, 1);
    // Redelivery overwrites the same key.
    const again = await runDecisionEngine(on, { barClose: CLOSE, now: NOW, clock: () => NOW, loaded: loadedOf() });
    if (typeof again.shadow_job === "function") await again.shadow_job();
    assert.equal(pending(on).length, 1);

    // The stashed inputs (a JSON round trip) give the live decision back through decide().
    const live = await readLatestDecision(on);
    const stash = JSON.parse(on.SIGNAL_CACHE.m.get(pending(on)[0]));
    const re = decide({ ...stash.decide, answer: BUY_ANSWER });
    assert.equal(re.stance, live.stance);
    assert.deepEqual(re.trade, live.trade);

    // The cron sweep: both models answered through the engine's decide(), the key gone, the lag recorded.
    const seen = [];
    const client = new Anthropic({ apiKey: "x", maxRetries: 0, fetch: async (url, init) => {
      const b = JSON.parse(init.body); seen.push(b.model);
      return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: b.model, stop_reason: "end_turn", stop_sequence: null, content: [{ type: "text", text: JSON.stringify(BUY_ANSWER) }], usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { "content-type": "application/json" } });
    } });
    const swept = await runCouncilShadowSweep(on, { client, clock: () => NOW + 240_000, log: () => {} });
    assert.equal(swept.status, "ok");
    assert.deepEqual(seen.sort(), ["claude-opus-5-5", "claude-sonnet-5-5"]);
    assert.deepEqual(pending(on), []);
    const rows = on.DB.raw.prepare("SELECT model, status, stance, agree, shadow_lag_s FROM council_shadow_outputs ORDER BY model").all();
    assert.deepEqual(rows.map((r) => [r.status, r.stance, r.agree]), [["ok", live.stance, 1], ["ok", live.stance, 1]]);
    for (const r of rows) assert.equal(r.shadow_lag_s, Math.round((NOW + 240_000 - Date.parse(live.decided_at)) / 1000));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("CCE-1 confidence calibration in the engine: off reads nothing and records nothing; record changes nothing; on holds a side only with a fit that applies", async () => {
  const { CALIBRATION_KV_KEY, fitCalibrations } = await import("../src/confidence-calibration.mjs");
  const run = async (over, fits = null) => {
    resetDecisionSchemaCacheForTests();
    const store = kv(), gets = [];
    const getOrig = store.get.bind(store);
    store.get = async (k) => { gets.push(k); return getOrig(k); };
    const e = { DB: fakeD1(), SIGNAL_CACHE: store, AI: aiAnswering(BUY_ANSWER), MODEL_RATE_LIMIT_RETRY_MS: "0", ...over };
    const pe = { ...e, DB: fakeD1(), SIGNAL_CACHE: kv() };
    await runDecisionEngine(pe, { barClose: CLOSE, now: NOW, clock: () => NOW, loaded: loadedOf() });
    const probe = await readLatestDecision(pe);
    resetDecisionSchemaCacheForTests();
    if (fits) store.m.set(CALIBRATION_KV_KEY, JSON.stringify(fits(probe)));
    const r = await runDecisionEngine(e, { barClose: CLOSE, now: NOW, clock: () => NOW, loaded: loadedOf() });
    return { r, rec: await readLatestDecision(e), gets };
  };
  // A model whose 0.70 wins about 20% (over-confident), fitted on 200 outcomes, and one with only 20.
  const outcomes = (model, n) => Array.from({ length: n }, (_, i) => ({ model, confidence: 0.7, win: i % 5 === 0 ? 1 : 0, at_ms: i }));
  const modelOf = (probe) => { assert.ok(probe?.model, "the council's model is recorded"); return probe.model; };

  const off = await run({ CONFIDENCE_CALIBRATION_MODE: "off" });
  assert.equal(off.rec.confidence_calibration, undefined, "off: nothing recorded");
  assert.ok(!off.gets.includes(CALIBRATION_KV_KEY), "off: the fit is never read");

  const rec = await run({}, (p) => fitCalibrations(outcomes(modelOf(p), 200)));
  assert.equal(rec.rec.confidence_calibration.mode, "record");
  assert.equal(rec.rec.confidence_calibration.applied, false);
  assert.equal(rec.rec.confidence_calibration.model, rec.rec.model);
  assert.equal(rec.rec.confidence_calibration.n, 200);
  assert.ok(typeof rec.rec.confidence_calibration.calibrated === "number" && rec.rec.confidence_calibration.calibrated < 0.4, "the calibrated value is recorded beside the raw one");
  assert.equal(rec.rec.confidence_calibration.raw, off.rec.confidence);
  for (const k of ["stance", "confidence", "trade", "overruled", "bias", "source", "summary"]) assert.deepEqual(rec.rec[k], off.rec[k], `record changes nothing: ${k}`);
  const { confidence_calibration: _cc, ...restRec } = rec.rec;
  assert.deepEqual(Object.keys(restRec), Object.keys(off.rec), "record adds one field and nothing else");

  const onApplies = await run({ CONFIDENCE_CALIBRATION_MODE: "on" }, (p) => fitCalibrations(outcomes(modelOf(p), 200)));
  assert.equal(off.rec.stance, "BUY");
  assert.equal(onApplies.rec.confidence_calibration.applies, true);
  assert.equal(onApplies.rec.confidence_calibration.applied, true);
  assert.equal(onApplies.rec.stance, "WAIT", "on: the calibrated value below 0.40 holds the side");
  assert.equal(onApplies.rec.overruled.failed[0].check, "confidence");
  assert.match(onApplies.rec.overruled.failed[0].detail, /calibrated confidence 20% is below 40%/);
  assert.equal(onApplies.rec.confidence, off.rec.confidence, "the recorded confidence stays raw");
  const onSmall = await run({ CONFIDENCE_CALIBRATION_MODE: "on" }, (p) => fitCalibrations(outcomes(modelOf(p), 20)));
  assert.equal(onSmall.rec.confidence_calibration.reason, "insufficient_n");
  assert.equal(onSmall.rec.stance, off.rec.stance, "on: a refused model keeps its raw confidence");
  assert.deepEqual(onSmall.rec.trade, off.rec.trade);
});
