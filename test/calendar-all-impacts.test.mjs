// Owner 2026-12-20 (relayed: "ya, teruskan ke orchestrator xauusd"; answers "Semua ikut", "Bobot impact", "Kolom baru"):
// the council's calendar (context.market.calendar) reads every USD impact, as the Macro card's calendar part has since SW2.
// Its leans weigh each event by impact (High 1, Medium 0.5, Low 0.25), its released and next lists and its summary follow,
// `high` keeps the High-only leans, and the dataset keeps calendar_*_lean High-only beside new calendar_*_lean_all columns.
// The event window, the session lean and the agents keep the High events. No network.
import test from "node:test";
import assert from "node:assert/strict";
import * as de from "../src/decision-engine.mjs";
import { calendarOutlook, CALENDAR_PART_IMPACTS, CALENDAR_PART_IMPACT_WEIGHT } from "../src/calendar-agent.mjs";
import { datasetFeatures } from "../src/model-dataset.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";

const NOW = Date.parse("2026-12-21T10:00:00Z"), H = 3_600_000;
const INTEL = { releases: [], stats: {}, pre_stats: {} };
const at = (h) => new Date(NOW + h * H).toISOString();
// CPI above its previous reading leans gold one way, Retail Sales below its previous the other (the rule's direction).
const EVENTS = [
  { title: "CPI m/m", currency: "USD", impact: "High", time: at(3), forecast: "0.4%", previous: "0.3%" },
  { title: "Retail Sales m/m", currency: "USD", impact: "Medium", time: at(5), forecast: "0.1%", previous: "0.4%" },
  { title: "Crude Oil Inventories", currency: "USD", impact: "Low", time: at(7), forecast: "-1.2M", previous: "-1.2M" },
  { title: "German ZEW", currency: "EUR", impact: "High", time: at(4), forecast: "10", previous: "5" }
];
const high = () => calendarOutlook(EVENTS, NOW, { intel: INTEL });
const all = () => calendarOutlook(EVENTS, NOW, { intel: INTEL, impacts: CALENDAR_PART_IMPACTS });
const r2 = (x) => Math.round(x * 100) / 100;

test("CAI-1 High alone is the outlook it was: the plain mean (each weight 1), no impacts field, the high-impact summary", () => {
  const o = high();
  assert.deepEqual(o.events.map((p) => p.title), ["CPI m/m"], "USD High only");
  assert.equal(o.consensus_lean, r2(o.events[0].consensus_lean));
  assert.equal("impacts" in o, false);
  assert.match(o.summary, /^1 high-impact USD event in the next 24 hours; the consensus /);
  assert.equal(calendarOutlook([], NOW, { intel: INTEL }).summary, "No high-impact USD event in the next 48 hours.");
});

test("CAI-2 every impact: each event at its impact weight, sum(lean x w) / sum(w) over the next 24 hours; the summary counts the impacts", () => {
  const o = all();
  assert.deepEqual(o.events.map((p) => [p.title, p.impact]), [["CPI m/m", "High"], ["Retail Sales m/m", "Medium"], ["Crude Oil Inventories", "Low"]]);
  assert.deepEqual(o.impacts, ["High", "Medium", "Low"]);
  const w = (p) => CALENDAR_PART_IMPACT_WEIGHT[p.impact];
  const want = r2(o.events.reduce((s, p) => s + p.consensus_lean * w(p), 0) / o.events.reduce((s, p) => s + w(p), 0));
  assert.equal(o.consensus_lean, want);
  assert.ok(o.events[0].consensus_lean && o.events[1].consensus_lean, "the High and the Medium event both lean");
  // By hand: High 1 and Medium 0.5 leaning, Low 0.25 flat: (h + 0.5 m) / 1.75.
  const [h, m] = o.events.map((p) => p.consensus_lean);
  assert.equal(o.consensus_lean, r2((h + 0.5 * m) / 1.75));
  assert.notEqual(o.consensus_lean, high().consensus_lean, "the Medium event moves it");
  assert.match(o.summary, /^3 USD events in the next 24 hours \(1 high, 1 medium, 1 low impact\); the consensus, weighed by impact, /);
  assert.equal(calendarOutlook([], NOW, { intel: INTEL, impacts: CALENDAR_PART_IMPACTS }).summary, "No USD event (High, Medium, Low impact) in the next 48 hours.");
});

test("CAI-3 the surprise lean weighs the live releases by impact too: a High release outweighs a Low one the other way", () => {
  const T = at(-1);
  const ev = [
    { title: "CPI m/m", currency: "USD", impact: "High", time: T, forecast: "0.3%", previous: "0.3%" },
    { title: "Unemployment Claims", currency: "USD", impact: "Low", time: T, forecast: "220K", previous: "220K" }
  ];
  // CPI above its forecast (gold down, pull -1); claims above theirs (gold up, pull 0.6 at 0.9 SD).
  const releases = [
    { title: "CPI m/m", time: T, kind: "inflation", actual: 0.4, forecast: 0.3, previous: 0.3, unit: "%", surprise: 0.1, surprise_z: 1.8, gold_direction: -1 },
    { title: "Unemployment Claims", time: T, kind: "claims", actual: 240, forecast: 220, previous: 220, unit: "K", surprise: 20, surprise_z: 0.9, gold_direction: 1 }
  ];
  const o = calendarOutlook(ev, NOW, { intel: { ...INTEL, releases }, impacts: CALENDAR_PART_IMPACTS });
  const live = o.events.filter((p) => p.status === "released" && p.release?.gold_direction);
  assert.deepEqual(live.map((p) => p.impact), ["High", "Low"], "both releases are live");
  const [hp, lp] = live.map((p) => (p.release.gold_direction || 0) * Math.min(1, Math.abs(p.release.surprise_z) / 1.5));
  assert.equal(o.surprise_lean, r2((hp + 0.25 * lp) / 1.25), "weighed by impact");
  assert.notEqual(o.surprise_lean, r2((hp + lp) / 2), "not the plain mean");
  // High alone over the same events: the High release's own pull.
  assert.equal(calendarOutlook(ev, NOW, { intel: { ...INTEL, releases } }).surprise_lean, r2(hp));
});

test("CAI-4 calendarContextOf: from the every-impact outlook it lists the impacts, names each event's impact and keeps the High leans in high; from High alone it is unchanged", () => {
  const H1 = high(), A = all();
  const c = de.calendarContextOf(A, { high: H1 });
  assert.deepEqual(c.impacts, ["High", "Medium", "Low"]);
  assert.deepEqual(c.high, { consensus_lean: H1.consensus_lean, surprise_lean: H1.surprise_lean });
  assert.equal(c.consensus_lean, A.consensus_lean);
  assert.deepEqual(c.next.map((p) => [p.title, p.impact]), [["CPI m/m", "High"], ["Retail Sales m/m", "Medium"], ["Crude Oil Inventories", "Low"]]);
  assert.equal(c.summary, A.summary);
  const old = de.calendarContextOf(H1);
  assert.deepEqual(Object.keys(old), ["summary", "consensus_lean", "surprise_lean", "released", "next"], "no new field on the High context");
  assert.equal("impact" in old.next[0], false);
});

test("CAI-5 marketContextOf: the council's calendar is the every-impact one when it was read; the High outlook alone otherwise", () => {
  const H1 = high(), A = all();
  const m = de.marketContextOf({ calendar: H1, calendar_all: A }, null, NOW);
  assert.deepEqual(m.calendar, de.calendarContextOf(A, { high: H1 }));
  assert.deepEqual(de.marketContextOf({ calendar: H1 }, null, NOW).calendar, de.calendarContextOf(H1));
});

test("CAI-6 the council's sentence is there only when the calendar context reads every impact", () => {
  const ev = (calendar) => ({ context: { market: { calendar } } });
  const sys = (e) => de.councilMessages(e)[0].content;
  assert.ok(sys(ev(de.calendarContextOf(all(), { high: high() }))).includes(de.CALENDAR_IMPACTS_PROMPT));
  assert.ok(!sys(ev(de.calendarContextOf(high()))).includes(de.CALENDAR_IMPACTS_PROMPT));
  assert.ok(!sys({}).includes(de.CALENDAR_IMPACTS_PROMPT));
  assert.match(de.CALENDAR_IMPACTS_PROMPT, /High 1, Medium 0\.5, Low 0\.25/);
});

test("CAI-7 the dataset: calendar_consensus_lean and calendar_surprise_lean stay High-only; the _all columns carry the every-impact leans; a decision from before keeps its columns", () => {
  const dec = (calendar) => ({ context: { market: { calendar } } });
  const now = datasetFeatures(dec({ consensus_lean: 0.42, surprise_lean: -0.2, impacts: ["High", "Medium", "Low"], high: { consensus_lean: 0.7, surprise_lean: 0 } }));
  assert.deepEqual([now.calendar_consensus_lean, now.calendar_surprise_lean, now.calendar_consensus_lean_all, now.calendar_surprise_lean_all], [0.7, 0, 0.42, -0.2]);
  const before = datasetFeatures(dec({ consensus_lean: 0.5, surprise_lean: 0.1 }));
  assert.deepEqual([before.calendar_consensus_lean, before.calendar_surprise_lean], [0.5, 0.1]);
  assert.equal("calendar_consensus_lean_all" in before, false);
  assert.equal("calendar_surprise_lean_all" in before, false);
});

test("CAI-8 the engine hashes stand", () => {
  assert.ok(String(ENGINE_CODE_HASH).startsWith("c4460dcd"));
  assert.ok(String(ENGINE_BEHAVIOUR_HASH).startsWith("88a589e8"));
});
