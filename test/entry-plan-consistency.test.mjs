// Entry-plan consistency (owner screenshot of the War Room, 2026-12-02 14:34Z; the orchestrator's diagnosis): the 14:00Z
// BUY was decided 708 s after its close with a limit above price (EP1, record only), the Signal Ledger kept that limit
// "awaiting entry" while Omega's paper policy called it open (EP2), the chart drew the 14:30 decision's plan beside the
// card's locked 14:11 setup and "confirmed x2" counted decisions with other zones (EP3), and the 14:30 summary cited the
// close as the entry while the trade was orb_breakout's limit (EP4). Levels are the incident's, rounded; bars synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { simulateSignal, omegaEntry, setupLifecycle, activeSetups, ensureLedgerSchema, resetLedgerSchemaCacheForTests, limitWrongSide, entryZoneOfDecision, LIMIT_WRONG_SIDE } from "../src/signal-ledger.mjs";
import { decidePriceCheck, decidePriceCheckMode, summaryForeignPrices, summaryPlanNote, buildDecisionRecord, DECIDE_PRICE_MAX_AGE_MS, DECISION_SCHEMA_SQL } from "../src/decision-engine.mjs";
import { latestM1Close } from "../src/feed.mjs";
import { chartPlan, chartPlans, liveSetup, setupPlan, setupZoneOf, wrongSideOmega } from "../workers/xauusd-nexus-dashboard/ui/src/lib/entryZone.ts";

const M = 15 * 60_000;
const OPEN = Date.parse("2026-12-02T13:45:00Z"); // the 14:00Z decision's bar
const CLOSE = OPEN + M;
const DECIDED = CLOSE + 708_000; // 14:11:48
const key = (open) => `OANDA:XAUUSD:15:${open}`;
const iso = (ms) => new Date(ms).toISOString();
const min = (start, rows) => rows.map(([open, high, low, close], i) => ({ open_time: iso(start + i * 60_000), close_time: iso(start + (i + 1) * 60_000), open, high, low, close }));
const ui = (p) => readFileSync(new URL(`../workers/xauusd-nexus-dashboard/ui/src/${p}`, import.meta.url), "utf8");

// The 14:00Z BUY: an ENTER_LIMIT at 3655.97 (zone 3655.51-3660.35), stop 3638.84, TP1 3675.32, TP2 3688.75.
const ROW = { id: "decision:" + key(OPEN), source: "decision", candle_key: key(OPEN), opened_at: iso(DECIDED), side: "BUY", entry: 3655.97, stop: 3638.84, tp1: 3675.32, tp2: 3688.75, entry_action: "ENTER_LIMIT", trading_mode: "scalp" };
const FIRST = Math.ceil(DECIDED / 60_000) * 60_000; // the first 1m bar after the decision (14:12)
// Price under the limit at the decision, then a rally back up through the entry and on to TP1.
const BARS = min(FIRST, [[3652.0, 3653.0, 3650.5, 3652.5], [3652.5, 3653.5, 3651.0, 3653.0], [3653.0, 3654.0, 3648.0, 3649.0], [3649.0, 3657.0, 3648.5, 3656.5], [3656.5, 3676.0, 3656.0, 3675.5]]);
const AFTER = FIRST + BARS.length * 60_000;

test("EP2-1 a BUY limit above price at the decision is cancelled at once (limit_wrong_side), never filled by a later rally", () => {
  const old = simulateSignal(ROW, BARS, { now: AFTER, limitSide: false });
  assert.equal(old.status, "open", "before EP2: the rally back through the entry filled it like a stop order");
  const s = simulateSignal(ROW, BARS, { now: AFTER });
  assert.deepEqual(s, { status: "cancelled", exit_reason: LIMIT_WRONG_SIDE, closed_at: BARS[0].open_time });
  // While it waited (the incident's state at 14:34): "pending" before, cancelled now.
  assert.equal(simulateSignal(ROW, BARS.slice(0, 3), { now: FIRST + 3 * 60_000, limitSide: false }).status, "pending");
  assert.equal(simulateSignal(ROW, BARS.slice(0, 3), { now: FIRST + 3 * 60_000 }).exit_reason, LIMIT_WRONG_SIDE);
});

test("EP2-2 the SELL mirror: a SELL limit at or below the bid is cancelled; above it, it rests as before", () => {
  const sell = { ...ROW, side: "SELL", entry: 3640, stop: 3650, tp1: 3620, tp2: 3610 };
  const up = min(FIRST, [[3645, 3646, 3644, 3645], [3645, 3645.5, 3639, 3640]]);
  assert.equal(simulateSignal(sell, up, { now: FIRST + 2 * 60_000 }).exit_reason, LIMIT_WRONG_SIDE);
  const below = min(FIRST, [[3636, 3637, 3635, 3636], [3636, 3641, 3635.5, 3640.5]]);
  assert.deepEqual(simulateSignal(sell, below, { now: FIRST + 2 * 60_000 }), simulateSignal(sell, below, { now: FIRST + 2 * 60_000, limitSide: false }));
  assert.equal(simulateSignal(sell, below, { now: FIRST + 2 * 60_000 }).status, "open");
});

test("EP2-3 unchanged: a limit on the right side, a market plan, a row without entry_action, the spread allowance", () => {
  const right = min(FIRST, [[3660, 3661, 3658, 3659], [3659, 3659.5, 3655.5, 3657]]);
  assert.deepEqual(simulateSignal(ROW, right, { now: AFTER }), simulateSignal(ROW, right, { now: AFTER, limitSide: false }));
  for (const r of [{ ...ROW, entry_action: "ENTER_MARKET" }, { ...ROW, entry_action: null }, (({ entry_action, ...x }) => x)(ROW)]) {
    assert.deepEqual(simulateSignal(r, BARS, { now: AFTER }), simulateSignal(r, BARS, { now: AFTER, limitSide: false }), JSON.stringify(r.entry_action));
  }
  // The EA places a BuyLimit below the ask: a feed open 0.1 under the entry still has the ask (open + 0.2) above it.
  assert.equal(limitWrongSide("BUY", 3655.97, 3655.87), false);
  assert.equal(limitWrongSide("BUY", 3655.97, 3655.77), true);
  assert.equal(limitWrongSide("SELL", 3640, 3640), true);
  assert.equal(limitWrongSide("SELL", 3640, 3639.99), false);
  assert.equal(limitWrongSide("BUY", NaN, 3650), false);
});

test("EP2-4 Omega's paper policy (v3) on the same row still trades it: Omega's market path, inside 0.35 x the stop distance", () => {
  // planIntents enters an ENTER_LIMIT plan at market while the ask is within 0.35 x the stop distance of the entry, on
  // either side (src/omega-engine.mjs); omegaEntry replays that. The ledger's limit and Omega answer different questions.
  const e = omegaEntry(ROW, BARS, { now: AFTER });
  assert.equal(e.status, "filled");
  const card = setupLifecycle({ ...ROW, status: "cancelled", exit_reason: LIMIT_WRONG_SIDE, closed_at: BARS[0].open_time, omega_status: "open" }, { now: AFTER });
  assert.deepEqual([card.phase, card.steps.cancelled.reason], ["cancelled", LIMIT_WRONG_SIDE]);
  assert.equal(wrongSideOmega(card), true, "the card says Omega traded it at market under its own rule");
  assert.equal(wrongSideOmega({ ...card, omega: { status: "skipped" } }), false);
  assert.equal(wrongSideOmega({ ...card, steps: { cancelled: { reason: "unfilled" } } }), false);
  const sl = ui("components/SetupLifecycle.tsx");
  assert.match(sl, /limit_wrong_side: "limit on the wrong side of price when given"/);
  assert.match(sl, /wrongSideOmega\(s\) \? " · at market inside its band \(Omega's rule; the EA refuses this limit\)"/);
});

test("EP1 decidePriceCheck: where price stood when the plan was handed out (record only)", () => {
  const trade = { side: "BUY", action: "ENTER_LIMIT", entry: 3655.97, stop: 3638.84, tp1: 3675.32 };
  const c = decidePriceCheck(trade, { close: 3652.0, bar_open_ms: DECIDED - 60_000 }, { decidedMs: DECIDED, barCloseMs: CLOSE });
  assert.deepEqual(c, { price: 3652.0, bar_open_ms: DECIDED - 60_000, latency_seconds: 708, away_r: -0.23, wrong_side: true });
  assert.equal(decidePriceCheck(trade, { close: 3657, bar_open_ms: DECIDED - 60_000 }, { decidedMs: DECIDED }).wrong_side, false, "price above a BUY limit: it rests");
  assert.equal(decidePriceCheck({ ...trade, action: "ENTER_MARKET" }, { close: 3652, bar_open_ms: DECIDED }, { decidedMs: DECIDED }).wrong_side, false, "a market plan is never a wrong-side limit");
  const sell = { side: "SELL", action: "ENTER_LIMIT", entry: 3640, stop: 3650, tp1: 3620 };
  assert.equal(decidePriceCheck(sell, { close: 3641, bar_open_ms: DECIDED }, { decidedMs: DECIDED }).wrong_side, true);
  assert.equal(decidePriceCheck(sell, { close: 3641, bar_open_ms: DECIDED }, { decidedMs: DECIDED }).away_r, -0.1);
  assert.equal(decidePriceCheck(trade, { close: 3652, bar_open_ms: DECIDED - DECIDE_PRICE_MAX_AGE_MS - 1 }, { decidedMs: DECIDED }), null, "a stale price says nothing");
  assert.equal(decidePriceCheck(null, { close: 3652, bar_open_ms: DECIDED }, { decidedMs: DECIDED }), null);
  assert.equal(decidePriceCheck(trade, null, { decidedMs: DECIDED }), null);
  assert.equal(decidePriceCheckMode({}), "record");
  assert.equal(decidePriceCheckMode({ DECIDE_PRICE_CHECK: "off" }), "off");
});

test("EP1 wiring: one read of the 1m close after the council, only onto a record with a trade; never the stance or the trade", async () => {
  const kv = { get: async () => JSON.stringify({ candles: [{ time: 1, close: 1 }, { time: DECIDED / 1000 - 60, close: 3652 }] }) };
  assert.deepEqual(await latestM1Close({ SIGNAL_CACHE: kv }), { close: 3652, bar_open_ms: DECIDED - 60_000 });
  assert.equal(await latestM1Close({ SIGNAL_CACHE: { get: async () => "not json" } }), null);
  assert.equal(await latestM1Close({}), null);
  const src = readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8");
  assert.match(src, /if \(record\.trade && decidePriceCheckMode\(env\) === "record"\) \{\n\s+try \{\n\s+const check = decidePriceCheck\(record\.trade, await latestM1Close\(env\), \{ decidedMs: Date\.parse\(record\.decided_at\), barCloseMs: Date\.parse\(closeIso\) \}\);\n\s+if \(check\) record\.decide_price_check = check;/);
  assert.doesNotMatch(src, /decide_price_check[^\n]*(stance|trade) =/, "it never writes the stance or the trade");
});

test("EP3 a same-side decision confirms the setup only with an overlapping entry zone", () => {
  const decisions = [
    { close_ms: CLOSE, stance: "BUY", entry: 3655.97, entry_low: 3655.51, entry_high: 3660.35 },
    { close_ms: CLOSE + M, stance: "BUY", entry: 3641.18, entry_low: 3638.5, entry_high: 3643.86 },
    { close_ms: CLOSE + 2 * M, stance: "BUY", entry: 3626.79, entry_low: 3624.11, entry_high: 3629.47 }
  ];
  const s = setupLifecycle({ ...ROW, status: "pending" }, { decisions, now: CLOSE + 2 * M + 60_000 });
  assert.deepEqual(s.decisions_since, { same: 0, same_other_zone: 2, opposite: 0, wait: 0 }, "the incident's 'confirmed x2' were other zones");
  assert.deepEqual(s.locked, { entry: 3655.97, stop: 3638.84, tp1: 3675.32, tp2: 3688.75, progressive_stop: null, entry_low: 3655.51, entry_high: 3660.35 });
  // Overlapping zones confirm; a decision without entry levels counts as before; no own decision: the entry alone.
  const more = [...decisions, { close_ms: CLOSE + 3 * M, stance: "BUY", entry: 3658, entry_low: 3657, entry_high: 3662 }, { close_ms: CLOSE + 4 * M, stance: "BUY" }, { close_ms: CLOSE + 5 * M, stance: "WAIT" }, { close_ms: CLOSE + 6 * M, stance: "SELL" }];
  assert.deepEqual(setupLifecycle({ ...ROW, status: "pending" }, { decisions: more, now: CLOSE + 7 * M }).decisions_since, { same: 2, same_other_zone: 2, opposite: 1, wait: 1 });
  const noOwn = setupLifecycle({ ...ROW, status: "pending" }, { decisions: more.slice(1), now: CLOSE + 7 * M });
  assert.deepEqual(noOwn.decisions_since, { same: 1, same_other_zone: 3, opposite: 1, wait: 1 }, "without its own decision, the entry alone (3655.97): 3657-3662 is outside it too; only the levelless decision confirms");
  assert.equal(noOwn.locked.entry_low, undefined);
  assert.deepEqual(entryZoneOfDecision({ entry: 3650 }), { low: 3650, high: 3650 });
  assert.equal(entryZoneOfDecision({ stance: "WAIT" }), null);
});

test("EP3 activeSetups reads each decision's entry levels from D1 (its own one included)", async () => {
  resetLedgerSchemaCacheForTests();
  const raw = new DatabaseSync(":memory:");
  for (const name of readdirSync(new URL("../migrations/", import.meta.url)).filter((n) => n.endsWith(".sql")).sort()) raw.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  for (const sql of DECISION_SCHEMA_SQL) raw.exec(sql);
  const db = { prepare(sql) { let p = []; const st = { bind(...a) { p = a; return st; }, async run() { raw.prepare(sql).run(...p); return { meta: { changes: 1 } }; }, async first() { return raw.prepare(sql).get(...p) ?? null; }, async all() { return { results: raw.prepare(sql).all(...p) }; } }; return st; } };
  await ensureLedgerSchema(db);
  raw.prepare("INSERT INTO signal_ledger (id, source, candle_key, opened_at, side, entry, stop, tp1, tp2, entry_action, status, updated_at) VALUES (?, 'decision', ?, ?, 'BUY', 3655.97, 3638.84, 3675.32, 3688.75, 'ENTER_LIMIT', 'pending', '')").run(ROW.id, ROW.candle_key, ROW.opened_at);
  const dec = raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, 'BUY', 0.5, 'council', ?)");
  dec.run(key(OPEN), iso(CLOSE), iso(DECIDED), JSON.stringify({ trade: { entry: 3655.97, entry_low: 3655.51, entry_high: 3660.35 } }));
  dec.run(key(OPEN + M), iso(CLOSE + M), iso(CLOSE + M), JSON.stringify({ trade: { entry: 3641.18, entry_low: 3638.5, entry_high: 3643.86 } }));
  dec.run(key(OPEN + 2 * M), iso(CLOSE + 2 * M), iso(CLOSE + 2 * M), JSON.stringify({ trade: { entry: 3626.79, entry_low: 3624.11, entry_high: 3629.47 } }));
  const [s] = await activeSetups({ DB: db }, { now: CLOSE + 2 * M + 4 * 60_000 });
  assert.deepEqual(s.decisions_since, { same: 0, same_other_zone: 2, opposite: 0, wait: 0 });
  assert.deepEqual([s.locked.entry_low, s.locked.entry_high, s.entry_action], [3655.51, 3660.35, "ENTER_LIMIT"]);
});

test("EP3 the chart draws a live setup's locked levels and labels the latest decision's other entry", () => {
  const setup = { id: ROW.id, side: "BUY", status: "pending", opened_at: ROW.opened_at, locked: { entry: 3655.97, stop: 3638.84, tp1: 3675.32, tp2: 3688.75, progressive_stop: null, entry_low: 3655.51, entry_high: 3660.35 } };
  const trade = { side: "BUY", entry: 3626.79, entry_low: 3624.11, entry_high: 3629.47, stop: 3617.94, tp1: 3639.9, tp2: 3652.9, at_level: false, progressive_stop: 3626.79, rrr_all: { tp1: 1.48, tp2: 2.95 } };
  const engine = { stance: "BUY", trade, bar_close: iso(CLOSE + 2 * M) };
  const { primary, latest } = chartPlans(null, engine, [setup]);
  assert.deepEqual(primary, { source: "setup", side: "BUY", opened_at: ROW.opened_at, entry: 3655.97, stop: 3638.84, tp1: 3675.32, tp2: 3688.75, at_level: false, progressive_stop: null, rrr: { tp1: 1.13, tp2: 1.91 }, zone: { low: 3655.51, high: 3660.35 } });
  assert.deepEqual(latest, chartPlan(null, engine), "the 14:30 plan, drawn only as its entry, labelled");
  // The setup is the latest decision: one plan. No live setup (closed, or none): chartPlan as before. A WAIT: nothing.
  assert.equal(chartPlans(null, { ...engine, trade: { ...trade, entry: 3655.97 } }, [setup]).latest, null);
  assert.deepEqual(chartPlans(null, engine, [{ ...setup, status: "closed" }]), { primary: chartPlan(null, engine), latest: null });
  assert.deepEqual(chartPlans(null, engine, []), { primary: chartPlan(null, engine), latest: null });
  assert.deepEqual(chartPlans({ decision: "WAIT" }, { stance: "WAIT", trade: null }, [setup]), { primary: null, latest: null });
  assert.deepEqual(chartPlans({ decision: "BUY", plan: { entry: 1, stop: 0, tp1: 2 } }, null, [setup]).primary, { entry: 1, stop: 0, tp1: 2 }, "the engine off: the strategy plan, no setup");
  assert.equal(liveSetup([{ status: "closed" }, setup]), setup);
  assert.equal(setupPlan({ locked: { entry: 1 } }), null);
  assert.equal(setupZoneOf({ entry_low: 2, entry_high: 2 }), null);
  const pc = ui("components/PriceChart.tsx");
  assert.match(pc, /const setupAt = p\.source === "setup" \? ` · setup \$\{String\(p\.opened_at \?\? ""\)\.slice\(11, 16\)\}` : "";/);
  assert.match(pc, /if \(plans\.latest\) line\(plans\.latest\.entry, `Latest decision entry/);
  const card = ui("components/SetupLifecycle.tsx");
  assert.match(card, /const zone = setupZoneOf\(s\.locked\) \?\? zoneAt\(levels, s\.locked\?\.entry\);/);
  assert.match(card, /ds\.same_other_zone \? `same side, other zone ×\$\{ds\.same_other_zone\}` : null/);
});

test("EP4 the summary's prices against the plan traded: a note when it cites others, never a rewrite", () => {
  const trade = { side: "BUY", action: "ENTER_LIMIT", entry: 3626.79, entry_low: 3624.11, entry_high: 3629.47, stop: 3617.94, target: "tp1", tp: 3639.9, tp1: 3639.9, tp2: 3652.9, progressive_stop: 3626.79, strategy: "orb_breakout", agent: "orb_breakout" };
  const summary = "Decision BUY, bias bullish: long side passes all guardrails, key level plan offers a clear entry at 3645.22 with a nearby target at 3652.9, and the overall weighted bullish share (77%) exceeds the required quorum.";
  assert.deepEqual(summaryForeignPrices(summary, trade), [3645.22]);
  const note = summaryPlanNote(summary, trade);
  assert.deepEqual(note.prices_not_in_plan, [3645.22]);
  assert.equal(note.text, "The plan traded is the orb breakout strategy's: a limit BUY at 3626.79 (zone 3624.11–3629.47), stop 3617.94, TP1 3639.90. The summary above also cites 3645.22, which is not in this plan.");
  assert.equal(summaryPlanNote("Decision BUY: a limit at 3626.79, target 3639.90 (1.48R, 77%).", trade), null, "agreeing text: no note");
  assert.equal(summaryPlanNote(summary, null), null, "no trade (a WAIT): no note");
  assert.equal(summaryPlanNote("Decision BUY: GMI v12.70 and R38 agree.", trade), null, "versions are not prices");
});

test("EP4 buildDecisionRecord keeps the council's summary and adds summary_plan_note only on a mismatch", () => {
  const src = readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8");
  assert.match(src, /summary: text\.summary, reasons: text\.reasons, risks: text\.risks, weighed: answer\?\.weighed \?\? \[\],\n\s+overruled: d\.overruled, trade: d\.trade,\n\s+\/\/ EP4[^\n]*\n\s+\.\.\.\(summaryPlanNote\(text\.summary, d\.trade\) \? \{ summary_plan_note: summaryPlanNote\(text\.summary, d\.trade\) \} : \{\}\),/);
  assert.equal(typeof buildDecisionRecord, "function");
  assert.match(ui("components/GlobalDecision.tsx"), /\{e\??\.summary_plan_note\?\.text \? <p [^>]*aria-label="Plan traded">\{e\.summary_plan_note\.text\}<\/p> : null\}/);
});

// EP5 (the orchestrator's pre-merge check, 2026-12-02): the stored record reaches model prompts only through field
// whitelists, so decide_price_check and summary_plan_note never enter a prompt. The council's previous_decision
// (councilContext), the entry and pending councils' decision facts (limit-council.mjs), the Position Manager's facts and
// the council messages are byte-equal with and without the two fields.
test("EP5 the new record fields never reach a prompt: council context, limit councils, Position Manager", async () => {
  const { councilContext, councilMessages } = await import("../src/decision-engine.mjs");
  const { entryFacts, entryCouncilMessages, pendingFacts } = await import("../src/limit-council.mjs");
  const { positionFacts } = await import("../src/position-manager.mjs");
  const { pmDecision, DECISION_SERIES, SELL, symAt, intentOf } = await import("./fixtures/change-thresholds.mjs");
  const extra = { decide_price_check: { price: 3652, bar_open_ms: DECIDED - 60_000, latency_seconds: 708, away_r: -0.23, wrong_side: true }, summary_plan_note: { prices_not_in_plan: [3645.22], text: "The plan traded is ..." } };
  const base = pmDecision(DECISION_SERIES.conf_noise);
  const withNew = { ...base, ...extra };
  const at = Date.parse("2026-12-02T14:30:00Z");
  const ctx = (previous) => councilContext({ previous, now: at });
  assert.deepEqual(ctx(withNew), ctx(base));
  assert.equal(JSON.stringify(councilMessages({ context: ctx(withNew) })), JSON.stringify(councilMessages({ context: ctx(base) })));
  const request = { side: "SELL", entry_order: "council", mode: "scalp", agent: "zone_pullback", action: "ENTER_LIMIT" };
  const ef = (decision) => entryFacts({ request, decision });
  assert.deepEqual(ef(withNew), ef(base));
  assert.equal(JSON.stringify(entryCouncilMessages(ef(withNew))), JSON.stringify(entryCouncilMessages(ef(base))));
  const pf = (decision) => pendingFacts({ order: { ticket: 1, type: "SELL_LIMIT", price_open: 4100 }, meta: { strategy: "zone_pullback" }, decision, sym: { bid: 4099, ask: 4099.2 }, now: at });
  assert.deepEqual(pf(withNew), pf(base));
  const pos = (decision) => positionFacts({ position: SELL, sym: symAt(3874), openIntent: intentOf("scalp"), levels: [], decision });
  assert.notEqual(pos(base), null, "the fixture gives facts");
  assert.deepEqual(pos(withNew), pos(base));
  // The whitelists themselves: what each one copies from the record.
  const src = readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8");
  assert.match(src, /previous_decision: previous \? \{ stance: previous\.stance, confidence: previous\.confidence, at: previous\.bar_close \} : null/);
});
