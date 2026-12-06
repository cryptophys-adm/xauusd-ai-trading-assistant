// SW2 (owner 2026-12-06): the Macro card is the one fundamental voice. "concensus lean dari economic calendar akan terlibat
// witness ... calendar lean harusnya selalu update dengan data data fundamental jadi tidak hanya yang high impact saja. Bobotnya
// sekitar 2% nanti dituning oleh aether", "Calendar masuk ke kartu Macro", "Setuju B" (the room's narrative is context, its
// weight to the hard data), NEWS joins Macro. No network: pure cards, the live stored set's fixture and the frozen capture.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as de from "../src/decision-engine.mjs";
import * as cw from "../src/composite-witness.mjs";
import { calendarOutlook, calendarPartLean, CALENDAR_PART_IMPACTS } from "../src/calendar-agent.mjs";
import { riskChecks } from "../src/strategy-engine.mjs";
import { eventRisk } from "../src/econ-calendar.mjs";
import { withCurrentWitnesses, ownerWeightsOf, witnessWeightsProblems, replayDecision, WITNESS_KEYS } from "../src/witness-tuning.mjs";
import { validateWitnessWeights } from "../src/witness-weighting.mjs";
import { withoutStrategyWitness } from "../src/strategy-witness.mjs";

const LIVE = JSON.parse(readFileSync(new URL("./fixtures/witness-state-live-2026-12-04.json", import.meta.url), "utf8")).active;
const NOW = Date.parse("2026-12-04T14:00:00Z"), H = 3_600_000;
const r2 = (x) => Math.round(x * 100) / 100;
const ON = { GLOBAL_DECISION_WEIGHTED: "true" };
const row = (key, lean, extra = {}) => ({ key, label: key, available: lean != null, lean, action: "WAIT", confidence: 0.6, summary: `${key} reads.`, at: new Date(NOW - 15 * 60_000).toISOString(), stale: false, ...extra });
const cardsAt = ({ rows = [], md = undefined, calendar_all = null, env = ON, now = NOW } = {}) => de.witnessCards({ global: { timeframes: rows }, strategy: null, context: { calendar_all, now, independent: md === undefined ? {} : { macro_drivers: md } }, env });

test("SM-1 the weights from the live stored set: the room to the drivers, CALENDAR to a 0.02 part and the rest spread; the runtime table", () => {
  const s = cw.sw2Weights(LIVE);
  assert.deepEqual([s.MACRO, s.CALENDAR, s.MACRO_CALENDAR], [undefined, undefined, 0.02]);
  assert.ok(Math.abs(Object.values(s).reduce((a, b) => a + b, 0) - 1) < 1e-9, "the sum is kept");
  assert.deepEqual(witnessWeightsProblems(s), []);
  // The runtime weights (SW1: STRATEGY's weight to the TF rooms), in %: the orchestrator's table to the rounding of 0.01 pt.
  const tf = ["D1", "H4", "H1", "M15"], f = 1 + s.STRATEGY / tf.reduce((a, k) => a + s[k], 0);
  const pct = (k) => r2((tf.includes(k) ? s[k] * f : s[k]) * 100);
  // The Technical card (addendum: "sertakan agent technical"): its total 18.24 kept, the six new parts at 1.00 each (zones on
  // KEY_LEVELS: 3.69 + 1.00), the four of before scaled x 0.6711.
  const want = { STRATEGY_AGENTS: 17.59, MACRO_DRIVERS: 16.22, MACRO_CALENDAR: 2.0, NEWS: 4.75, H1: 12.62, M15: 11.36, D1: 10.23, H4: 7.01, TREND_TF: 3.26, KEY_LEVELS: 4.69, REGIME: 3.84, SESSION: 1.45, TECH_STRUCTURE: 1, TECH_LIQUIDITY: 1, TECH_AMD: 1, TECH_PATTERNS: 1, TECH_HARMONICS: 1 };
  for (const [k, v] of Object.entries(want)) assert.ok(Math.abs(pct(k) - v) <= 0.02, `${k} ${pct(k)} vs ${v}`);
  assert.ok(Math.abs(pct("MACRO_DRIVERS") + pct("MACRO_CALENDAR") + pct("NEWS") - 22.97) <= 0.03, "the Macro card 22.97");
  assert.ok(Math.abs(Object.values(cw.TECHNICAL_PARTS).reduce((t, k) => t + pct(k), 0) - 18.24) <= 0.03, "the Technical card 18.24");
  // Every reader of a stored set folds it the same way, and a folded set is never folded again (no retired key comes back).
  for (const set of [de.activeWitnessWeights({ ...ON, DYNAMIC_WITNESS_WEIGHTS: LIVE }), withCurrentWitnesses(LIVE), ownerWeightsOf(LIVE), validateWitnessWeights(LIVE).normalised]) {
    assert.deepEqual([set.MACRO, set.CALENDAR, set.MACRO_CALENDAR, set.MACRO_DRIVERS], [undefined, undefined, 0.02, s.MACRO_DRIVERS]);
  }
  assert.equal(cw.sw2Weights(s), s);
  assert.deepEqual(withCurrentWitnesses(withCurrentWitnesses(LIVE)), withCurrentWitnesses(LIVE));
  assert.deepEqual([...WITNESS_KEYS].sort(), Object.keys(s).sort(), "the tuner's keys are the folded set's: every part key kept");
  assert.equal(cw.sw2Weights(de.WITNESS_WEIGHTS), de.WITNESS_WEIGHTS, "the base set is left as it is");
});

test("SM-2 the Macro card: drivers, calendar and news vote at their own weights, the room is context; its lean the blend", () => {
  const all = calendarOutlook([{ title: "CPI m/m", currency: "USD", impact: "High", time: new Date(NOW + 3 * H).toISOString(), forecast: "0.4%", previous: "0.3%" }], NOW, { impacts: CALENDAR_PART_IMPACTS, intel: { releases: [], stats: {}, pre_stats: {} } });
  const cards = cardsAt({ rows: [row("D1", 0.5), row("NEWS", 0.3), row("MACRO", -0.7)], md: { lean: -0.4, stale: false, as_of: new Date(NOW - H).toISOString(), summary: "DXY up." }, calendar_all: all, env: { ...ON, DYNAMIC_WITNESS_WEIGHTS: LIVE } });
  assert.deepEqual(cards.filter((c) => ["NEWS", "CALENDAR", "MACRO_DRIVERS"].includes(c.key)), [], "no NEWS, CALENDAR or MACRO_DRIVERS card");
  const m = cards.find((c) => c.key === "MACRO");
  const W = cw.sw2Weights(LIVE), cal = calendarPartLean(all, NOW);
  assert.deepEqual([m.label, m.parts.drivers.key, m.parts.calendar.key, m.parts.news.key, m.parts.room.key], ["Macro", "MACRO_DRIVERS", "MACRO_CALENDAR", "NEWS", "MACRO"]);
  assert.deepEqual([m.parts.drivers.weight, m.parts.calendar.weight, m.parts.news.weight, m.parts.room.weight, m.parts.room.counts, m.parts.room.status], [W.MACRO_DRIVERS, 0.02, W.NEWS, 0, false, "context"]);
  assert.equal(m.parts.room.lean, -0.7, "the room's conclusion is shown (the narrative)");
  assert.equal(m.weight, Math.round((W.MACRO_DRIVERS + 0.02 + W.NEWS) * 10000) / 10000);
  assert.equal(m.lean, r2((W.MACRO_DRIVERS * -0.4 + 0.02 * cal.lean + W.NEWS * 0.3) / (W.MACRO_DRIVERS + 0.02 + W.NEWS)));
  for (const p of Object.values(m.parts)) for (const f of ["lean", "side", "weight", "share", "status", "counts", "at", "reason", "tf", "refs", "key"]) assert.ok(f in p, f);
  assert.deepEqual([m.parts.calendar.impacts, m.parts.calendar.n_releases], [cal.impacts, cal.n_releases]);
  // The quorum reads the parts (each at its share and its own age): the room never counts.
  const q = de.quorumOf(cards, { now: NOW });
  const flat = [cards.find((c) => c.key === "D1"), ...["drivers", "calendar", "news"].map((n) => ({ key: n, weight: m.parts[n].weight, lean: m.parts[n].lean, available: true, stale: false, at: m.parts[n].at }))];
  assert.equal(q.score, de.quorumOf(flat, { now: NOW }).score);
  assert.doesNotMatch(JSON.stringify(m), /\d{3,}\.\d/, "no price");
});

test("SM-3 a stale or absent part drops out (the card weighs the rest); with no part counting the card does not count", () => {
  const stale = cardsAt({ rows: [row("NEWS", 0.3, { stale: true }), row("MACRO", -0.7)], md: { lean: -0.4, stale: false, summary: "x" } }).find((c) => c.key === "MACRO");
  assert.deepEqual([stale.parts.news.status, stale.parts.news.counts, stale.parts.calendar.status], ["stale", false, "absent"]);
  assert.deepEqual([stale.lean, stale.weight, stale.counts], [-0.4, de.EXTENDED_WITNESS_WEIGHTS.MACRO_DRIVERS, true], "the drivers alone");
  const none = cardsAt({ rows: [row("MACRO", -0.7)], md: { lean: null, stale: true, summary: "stale" } }).find((c) => c.key === "MACRO");
  assert.deepEqual([none.counts, none.weight, none.lean, none.stale], [false, 0, null, true]);
  assert.equal(de.quorumOf([none], { now: NOW }).witnesses, 0, "out of the quorum; the room alone never votes");
  // The card cap: parts above WITNESS_MAX_WEIGHT together are scaled down in proportion.
  const big = cw.compositeCard({ key: "MACRO", label: "Macro", role: "r", parts: { a: cw.partOf("MACRO_DRIVERS", 0.25, { lean: 0.5 }), b: cw.partOf("NEWS", 0.15, { lean: -0.5 }) } });
  assert.deepEqual([big.weight, big.parts.a.weight, big.parts.b.weight], [0.28, 0.175, 0.105]);
});

test("SM-4 the calendar part: every impact (High 1, Medium 0.5, Low 0.25), surprises decayed with age, consensus at half; always on", () => {
  const ev = (impact, t, extra = {}) => ({ title: `${impact} CPI m/m`, currency: "USD", impact, time: new Date(t).toISOString(), forecast: "0.4%", previous: "0.3%", ...extra });
  const release = (title, t) => ({ title, kind: "inflation", time: new Date(t).toISOString(), actual: 0.6, forecast: 0.4, previous: 0.3, surprise: 0.2, surprise_z: 1.5, gold_direction: -1 });
  const intel = (rels) => ({ releases: rels, stats: {}, pre_stats: {} });
  const one = (impact) => calendarPartLean(calendarOutlook([ev(impact, NOW - H)], NOW, { impacts: CALENDAR_PART_IMPACTS, intel: intel([release(`${impact} CPI m/m`, NOW - H)]) }), NOW);
  for (const i of ["High", "Medium", "Low"]) assert.deepEqual([one(i).lean, one(i).impacts, one(i).n_releases], [-1, [i], 1], i);
  // A High surprise against a Low one the other way: the High one weighs four times.
  const mix = calendarPartLean({ events: [{ impact: "High", time: new Date(NOW - H).toISOString(), release: { gold_direction: -1, surprise_z: 1.5 } }, { impact: "Low", time: new Date(NOW - H).toISOString(), release: { gold_direction: 1, surprise_z: 1.5 } }] }, NOW);
  assert.equal(mix.lean, r2((-1 * 1 + 1 * 0.25) / 1.25));
  // Decay: a surprise 6 hours old weighs half one just out (half-life 6 h), against a fresh one the other way.
  const decay = calendarPartLean({ events: [{ impact: "High", time: new Date(NOW - 6 * H).toISOString(), release: { gold_direction: 1, surprise_z: 1.5 } }, { impact: "High", time: new Date(NOW).toISOString(), release: { gold_direction: -1, surprise_z: 1.5 } }] }, NOW);
  assert.equal(decay.lean, r2((0.5 - 1) / 1.5));
  // Outside every release horizon the consensus still leans (an expectation counts half); with nothing leaning: 0, not null.
  const ahead = calendarPartLean({ events: [{ impact: "Medium", time: new Date(NOW + 20 * H).toISOString(), consensus_lean: -0.6 }] }, NOW);
  assert.deepEqual([ahead.lean, ahead.n_consensus], [-0.6, 1]);
  assert.equal(calendarPartLean({ events: [] }, NOW).lean, 0);
  assert.equal(calendarPartLean(null, NOW), null);
  assert.doesNotMatch(JSON.stringify(one("High")), /\d{3,}\.\d/, "no price");
});

test("SM-5 one macro number: the composite sentiment and the swing check read the Macro card's lean; the event gate is unchanged", () => {
  const m = cardsAt({ rows: [row("NEWS", -0.9), row("MACRO", 0.9)], md: { lean: -0.8, stale: false, summary: "x" } });
  const lean = de.macroCardLean(m);
  assert.ok(lean < -0.6, String(lean));
  assert.equal(de.sentimentOf({ news: null, macro: { lean: 0.9 }, macroLean: lean }).composite, lean, "not the room's +0.9");
  assert.equal(de.macroCardLean(cardsAt({ rows: [row("MACRO", 0.9)], env: {} })), null, "the base set has no Macro card: as before");
  const swing = riskChecks(1, { h1Snapshot: null, m15Snapshot: null, news: null, macro: { lean: 0.9 }, composite: lean, mode: "swing", now: NOW });
  assert.match(swing.vetoes.join(" "), /composite sentiment leans strongly against/, "the card's bearish lean vetoes a swing long");
  // The event gate reads the High-impact calendar as before (CALENDAR_PART_IMPACTS feed only the part).
  const cpi = { title: "CPI m/m", currency: "USD", impact: "High", time: new Date(NOW + H).toISOString() };
  const med = { ...cpi, title: "Medium thing", impact: "Medium" };
  assert.deepEqual(eventRisk([cpi, med], NOW).active.map((e) => e.title), ["CPI m/m"]);
  assert.match(riskChecks(1, { h1Snapshot: null, m15Snapshot: null, news: null, calendar: { events: [cpi, med] }, mode: "intraday", now: NOW }).cautions.join(" "), /CPI/);
});

test("SM-6 the tuner replays every record under today's rule: an SW1b card and a CALENDAR card become the Macro card's parts", () => {
  const ok = [{ id: "quorum", pass: true }, { id: "fresh", pass: true }];
  const base = { checks: { long: ok, short: ok }, mode: "intraday", decided_ms: NOW };
  const D1 = { key: "D1", lean: 0.5, available: true, stale: false, at: null };
  const sw1b = { key: "MACRO", weight: 0.0552, lean: -0.3, available: true, stale: false, at: null, parts: { room: { lean: 0.9, share: 0.57, at: null, available: true, stale: false }, drivers: { lean: -0.8, share: 0.43, available: true, stale: false } } };
  const before = { ...base, witnesses: [D1, { key: "NEWS", lean: -0.2, available: true, stale: false, at: null }, sw1b, { key: "CALENDAR", lean: -0.5, available: true, stale: false, at: null }] };
  const now = { ...base, witnesses: [D1, cw.compositeCard({ key: "MACRO", label: "Macro", role: "r", parts: { drivers: cw.partOf("MACRO_DRIVERS", 0.06, { lean: -0.8 }), calendar: cw.partOf("MACRO_CALENDAR", 0.02, { lean: -0.5 }), news: cw.partOf("NEWS", 0.07, { lean: -0.2 }), room: cw.partOf("MACRO", 0, { lean: 0.9, context: true }) } })] };
  const W = de.EXTENDED_WITNESS_WEIGHTS;
  assert.deepEqual(replayDecision(before, W), replayDecision(now, W), "the room's +0.9 votes in neither");
  const q = replayDecision(before, W).quorum;
  const expect = de.quorumOf(withoutStrategyWitness([{ ...D1, weight: W.D1 }, ...[["MACRO_DRIVERS", -0.8], ["MACRO_CALENDAR", -0.5], ["NEWS", -0.2]].map(([k, l]) => ({ key: k, weight: W[k], lean: l, available: true, stale: false, at: null }))]), { now: NOW });
  assert.deepEqual([q.long_share, q.short_share], [expect.long_share, expect.short_share]);
});

test("SM-7 the real decision path: the record's MACRO card carries the calendar and news parts; no NEWS or CALENDAR card", async () => {
  const L = { inputs: { calendar: { events: [] } }, strategy: null, global: { timeframes: [row("D1", 0.5), row("NEWS", 0.2), row("MACRO", -0.4)] }, calendar_all: calendarOutlook([], NOW, { impacts: CALENDAR_PART_IMPACTS }) };
  const a = de.assess(L, { now: NOW, env: ON });
  const m = a.cards.find((c) => c.key === "MACRO");
  assert.deepEqual(Object.keys(m.parts), ["drivers", "calendar", "news", "room"]);
  assert.deepEqual([m.parts.calendar.lean, m.parts.calendar.counts, m.parts.news.lean, m.parts.room.counts], [0, true, 0.2, false]);
  assert.deepEqual(a.cards.filter((c) => ["NEWS", "CALENDAR"].includes(c.key)), []);
  assert.equal(a.market.sentiment.composite, m.lean, "the right panel's composite is the card's lean");
});

test("SM-8 the swing sentiment veto keeps its old input (orchestrator 2026-12-06, conservative): the news and Macro room composite, never the Macro card's lean", async () => {
  const de = await import("../src/decision-engine.mjs");
  const quorum = { long_share: 0.9, short_share: 0.1, score: 0.4 };
  const strategy = { price: 4000, atr_h1: 10, key_levels: { zones: [] } };
  const macroCard = (lean) => [{ key: "MACRO", parts: { calendar: { lean: 0 }, drivers: { lean } }, lean, available: true, stale: false, counts: true }];
  const veto = (news, cards) => de.guardrailsFor(1, { cards, quorum, strategy, inputs: { news }, env: { TRADING_MODE: "swing" } }).checks.find((c) => c.id === "no_veto");
  // Old composite strongly bearish (News Daily -0.9 alone): a BUY is vetoed, though the Macro card leans bullish.
  const v = veto({ lean: -0.9 }, macroCard(0.8));
  assert.equal(v.pass, false);
  assert.match(v.detail, /composite sentiment leans strongly against the trade/);
  // Old composite mild: no sentiment veto, though the Macro card leans strongly bearish.
  assert.doesNotMatch(veto({ lean: -0.1 }, macroCard(-0.9)).detail, /composite sentiment/);
  // The intraday mode never reads it.
  assert.doesNotMatch(de.guardrailsFor(1, { cards: macroCard(-0.9), quorum, strategy, inputs: { news: { lean: -0.9 } }, env: { TRADING_MODE: "intraday" } }).checks.find((c) => c.id === "no_veto").detail, /composite sentiment/);
});
