import test from "node:test";
import assert from "node:assert/strict";
import { parseValue, ruleOf, projectEvent, calendarOutlook, consensusView } from "../src/calendar-agent.mjs";

test("calendar values parse, with units", () => {
  assert.equal(parseValue("0.3%"), 0.3);
  assert.equal(parseValue("-0.5%"), -0.5);
  assert.equal(parseValue("250K"), 250000);
  assert.equal(parseValue("1.2M"), 1200000);
  assert.equal(parseValue("4.50%"), 4.5);
  assert.equal(parseValue(""), null);
  assert.equal(parseValue(undefined), null);
});

test("event kinds: data above forecast lifts the dollar (gold down), except unemployment and claims", () => {
  const dir = (t) => projectEvent({ title: t, currency: "USD", time: "2026-11-10T13:30:00.000Z", impact: "High", forecast: "", previous: "" }, Date.parse("2026-11-09T00:00:00Z"));
  for (const t of ["CPI m/m", "Core PCE Price Index m/m", "Non-Farm Employment Change", "Average Hourly Earnings m/m", "Retail Sales m/m", "ISM Manufacturing PMI", "Advance GDP q/q", "Federal Funds Rate"]) {
    assert.equal(dir(t).gold_if_above_forecast, -1, t);
    assert.equal(dir(t).gold_if_below_forecast, 1, t);
  }
  for (const t of ["Unemployment Rate", "Unemployment Claims"]) assert.equal(dir(t).gold_if_above_forecast, 1, t);
  const fomc = dir("FOMC Statement");
  assert.equal(fomc.kind, "fed_speech");
  assert.equal(fomc.gold_if_above_forecast, null);
  assert.match(fomc.text, /hawkish tone means gold down/);
  assert.equal(ruleOf("Some New Index").kind, "other");
  assert.equal(projectEvent({ title: "CPI", currency: "EUR", time: "2026-11-10T10:00:00.000Z" }), null, "only USD events are projected");
});

test("the consensus lean and the status follow the forecast and the time", () => {
  const e = { title: "CPI m/m", currency: "USD", time: "2026-11-10T13:30:00.000Z", impact: "High", forecast: "0.4%", previous: "0.2%" };
  const t = Date.parse(e.time);
  const p = projectEvent(e, t - 5 * 3_600_000);
  assert.equal(p.consensus_lean, -1, "a hotter CPI is expected: the consensus leans gold down");
  assert.equal(p.status, "upcoming");
  assert.match(p.text, /Above forecast: gold down; below forecast: gold up/);
  assert.match(p.text, /consensus already leans gold down/);
  assert.equal(projectEvent(e, t - 3_600_000).status, "imminent");
  assert.equal(projectEvent(e, t + 3_600_000).status, "released");
  assert.match(projectEvent(e, t + 3_600_000).text, /read from the headlines/);
  assert.equal(projectEvent(e, t + 5 * 3_600_000).status, "past");
  assert.equal(projectEvent({ ...e, title: "Unemployment Rate", forecast: "4.3%", previous: "4.1%" }, t - 5 * 3_600_000).consensus_lean, 1);
  assert.equal(projectEvent({ ...e, forecast: "0.2%" }, t - 5 * 3_600_000).consensus_lean, 0, "unchanged forecast: no lean");
  assert.equal(projectEvent(e, t).horizon.to, "2026-11-10T17:30:00.000Z");
});

test("the outlook: high-impact USD events in the window and the net lean of the next 24 hours", () => {
  const now = Date.parse("2026-11-10T08:00:00Z");
  const ev = [
    { title: "CPI m/m", currency: "USD", time: "2026-11-10T13:30:00.000Z", impact: "High", forecast: "0.4%", previous: "0.2%" },
    { title: "Unemployment Claims", currency: "USD", time: "2026-11-10T13:30:00.000Z", impact: "High", forecast: "220K", previous: "220K" },
    { title: "German ZEW", currency: "EUR", time: "2026-11-10T10:00:00.000Z", impact: "High", forecast: "", previous: "" },
    { title: "Crude Oil Inventories", currency: "USD", time: "2026-11-10T15:30:00.000Z", impact: "Medium", forecast: "", previous: "" },
    { title: "Retail Sales m/m", currency: "USD", time: "2026-11-13T13:30:00.000Z", impact: "High", forecast: "", previous: "" }
  ];
  const o = calendarOutlook(ev, now);
  assert.deepEqual(o.events.map((e) => e.title), ["CPI m/m", "Unemployment Claims"]);
  assert.equal(o.next_24h, 2);
  assert.equal(o.consensus_lean, -0.5);
  assert.match(o.summary, /2 high-impact USD events in the next 24 hours; the consensus leans gold down/);
  assert.match(calendarOutlook([], now).summary, /No high-impact USD event/);
});

// Owner 2026-12-15: "perbaiki agar lean consensus selalu muncul", "seperti sebelumnya". The page's consensus is the
// forecast against the previous reading, each event whole, whether or not the measured pre-release drift holds it.
const CC_NOW = Date.parse("2026-12-15T12:00:00Z");
const CC_PPI = { title: "PPI m/m", currency: "USD", time: "2026-12-15T13:30:00.000Z", impact: "High", forecast: "-0.1%", previous: "0.3%" };
const CC_RETAIL = { title: "Retail Sales m/m", currency: "USD", time: "2026-12-16T13:30:00.000Z", impact: "High", forecast: "0.0%", previous: "0.2%" };
const CC_NOT_HELD = { samples: 57, horizon_hours: 0, hit_rate: null, mean_atr: null, contrarian_hours: 0 };
const CC_HELD = { samples: 38, horizon_hours: 1, hit_rate: 0.553, mean_atr: 0.06, contrarian_hours: null };

test("CC-1 an event carries its consensus direction whole, beside the weighed lean", () => {
  // Measured without a horizon: held at the floor 0.2 (owner 2026-12-10 "strength minimum jangan nol", 0.2 on 2026-12-16).
  const unheld = projectEvent(CC_PPI, CC_NOW, { pre: CC_NOT_HELD });
  assert.equal(unheld.consensus_lean, 0.2, "the floor, the consensus way");
  assert.equal(unheld.consensus_direction, 1, "a softer PPI is expected: gold up");
  assert.equal(unheld.consensus_strength, 0.2);
  const held = projectEvent(CC_RETAIL, CC_NOW, { pre: CC_HELD });
  assert.equal(held.consensus_direction, 1);
  assert.equal(held.consensus_lean, 0.21);
  assert.equal(held.consensus_strength, 0.21);
  const unmeasured = projectEvent(CC_PPI, CC_NOW);
  assert.deepEqual([unmeasured.consensus_direction, unmeasured.consensus_lean, unmeasured.consensus_strength], [1, 1, 1], "unmeasured: whole, as before");
  const flat = projectEvent({ ...CC_PPI, forecast: "0.3%" }, CC_NOW, { pre: CC_NOT_HELD });
  assert.deepEqual([flat.consensus_direction, flat.consensus_strength, flat.consensus_lean], [0, null, 0], "forecast equals previous: no consensus");
  assert.equal(projectEvent({ ...CC_PPI, title: "Fed Chair Powell Speaks", forecast: "", previous: "" }, CC_NOW).consensus_direction, 0, "no number: no consensus");
});

test("CC-2 the outlook's consensus: a kind measured without a horizon weighs at the floor, and the view and the lean agree", () => {
  const intel = { pre_stats: { inflation: CC_NOT_HELD, growth: CC_HELD } };
  const o = calendarOutlook([CC_PPI, { ...CC_PPI, title: "Core PPI m/m", forecast: "0.2%" }, CC_RETAIL], CC_NOW, { intel });
  assert.equal(o.consensus_lean, 0.2, "the floor (was 0 before 2026-12-16)");
  assert.match(o.summary, /the consensus leans gold up/);
  assert.deepEqual(o.consensus, { scope_hours: 24, n_events: 2, n_with_consensus: 2, direction: 1, raw_lean: 1, weighed_lean: 0.2, state: "weighed" });
  // With no kind measured without a horizon, "not_weighed" remains reachable: forecast equal to previous gives no consensus at all.
  // After the PPI release only Retail Sales is inside the next 24 hours: the held lean and the shown direction agree.
  const later = calendarOutlook([CC_PPI, CC_RETAIL], Date.parse("2026-12-15T14:00:00Z"), { intel });
  assert.equal(later.consensus_lean, 0.21);
  assert.deepEqual(later.consensus, { scope_hours: 24, n_events: 1, n_with_consensus: 1, direction: 1, raw_lean: 1, weighed_lean: 0.21, state: "weighed" });
});

test("CC-3 the consensus states: contrarian, mixed, none, and the 48-hour scope when nothing is within 24 hours", () => {
  const contrarian = calendarOutlook([{ ...CC_PPI, title: "Empire State Manufacturing Index", forecast: "10.4", previous: "7.8" }], CC_NOW,
    { intel: { contrarian: true, pre_stats: { surveys: { samples: 40, horizon_hours: 0, hit_rate: null, mean_atr: null, contrarian_hours: 4, against_rate: 0.725, against_p: 0.003, against_mean_atr: -0.594 } } } });
  assert.deepEqual([contrarian.consensus.direction, contrarian.consensus.weighed_lean, contrarian.consensus.state], [-1, 0.9, "contrarian"]);
  const mixed = calendarOutlook([CC_PPI, { ...CC_PPI, title: "Core PPI m/m", forecast: "0.5%" }], CC_NOW);
  assert.deepEqual([mixed.consensus.direction, mixed.consensus.raw_lean, mixed.consensus.state], [0, 0, "mixed"]);
  const none = calendarOutlook([{ ...CC_PPI, forecast: "0.3%" }], CC_NOW);
  assert.deepEqual([none.consensus.direction, none.consensus.n_with_consensus, none.consensus.state], [0, 0, "none"]);
  const far = calendarOutlook([CC_RETAIL], Date.parse("2026-12-15T08:00:00Z"), { intel: { pre_stats: { growth: CC_HELD } } });
  assert.equal(far.next_24h, 0);
  assert.equal(far.consensus_lean, 0, "outside the next 24 hours the weighed lean stays 0, as before");
  assert.deepEqual([far.consensus.scope_hours, far.consensus.direction, far.consensus.state], [48, 1, "weighed"]);
  assert.deepEqual(calendarOutlook([], CC_NOW).consensus, { scope_hours: 48, n_events: 0, n_with_consensus: 0, direction: 0, raw_lean: 0, weighed_lean: 0, state: "none" });
  assert.equal(consensusView([], 24).state, "none");
  // Two events with the same stated direction, one weighed with it and one against it by the same amount: the engine
  // weighs both, so the state is "offsetting", never "not_weighed".
  const pair = [{ consensus_direction: -1, consensus_lean: -0.6 }, { consensus_direction: -1, consensus_lean: 0.6 }];
  assert.deepEqual([consensusView(pair, 24).direction, consensusView(pair, 24).weighed_lean, consensusView(pair, 24).state], [-1, 0, "offsetting"]);
  assert.equal(consensusView([{ consensus_direction: -1, consensus_lean: 0 }, { consensus_direction: -1, consensus_lean: 0 }], 24).state, "not_weighed");
});

test("CC-4 nothing but the calendar page reads the consensus view: the council's context and the rooms keep their fields", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  for (const f of ["src/decision-engine.mjs", "src/macro-room.mjs", "src/news-daily.mjs", "src/timeframe-threads.mjs", "src/model-dataset.mjs"]) {
    const src = read(f);
    assert.ok(!/consensus_direction|consensus_strength|consensusView|\.consensus\.(?:direction|state|raw_lean|weighed_lean)/.test(src), f);
  }
  const page = read("workers/xauusd-nexus-dashboard/ui/src/pages/Calendar.tsx");
  assert.match(page, /export function consensusReading\(outlook: any\)/);
  assert.match(page, /<ConsensusBadge outlook=\{v\.outlook\} \/>/, "always rendered, beside the surprise badge");
  assert.ok(!/released\?\.length \? <Badge[^\n]*: <Badge[^\n]*consensus_lean/.test(page), "no longer either the surprise or the consensus");
});

test("CF-1 the consensus strength floor (owner 2026-12-10 \"strength minimum jangan nol\", 0.2 on 2026-12-16): measured kinds without a horizon hold at 0.2, contrarian kinds keep theirs, the zero cases stay zero, the surprise path is unchanged", async () => {
  const { consensusStrength, surpriseStrength, CONSENSUS_STRENGTH_FLOOR } = await import("../src/calendar-agent.mjs");
  assert.equal(CONSENSUS_STRENGTH_FLOOR, 0.2);
  // CPI-like measured kinds (production 2026-12-10: inflation 23/54 at 1h, no qualifying horizon): 0.2 times the direction.
  const inflation = { samples: 54, horizon_hours: 0, hit_rate: null, mean_atr: null, contrarian_hours: 0 };
  const cpi = { title: "CPI m/m", currency: "USD", impact: "High", time: "2026-12-15T13:30:00.000Z", forecast: "0.4%", previous: "0.3%" };
  const at = Date.parse("2026-12-15T12:30:00Z");
  const firm = projectEvent(cpi, at, { pre: inflation });
  assert.deepEqual([firm.consensus_direction, firm.consensus_strength, firm.consensus_lean], [-1, 0.2, -0.2], "firmer CPI expected: gold down at the floor");
  const soft = projectEvent({ ...cpi, forecast: "0.2%" }, at, { pre: inflation });
  assert.deepEqual([soft.consensus_direction, soft.consensus_lean], [1, 0.2]);
  // Contrarian kinds keep their negative strength.
  const surveys = { samples: 40, horizon_hours: 0, hit_rate: null, contrarian_hours: 4, against_rate: 0.725 };
  assert.equal(consensusStrength(surveys, { contrarian: true }), -0.9);
  // CALENDAR_CONTRARIAN off: a kind whose evidence is contrarian keeps 0, never the floor the consensus way
  // (the orchestrator 2026-12-16: the measurement says that direction is wrong).
  assert.equal(consensusStrength(surveys), 0);
  assert.equal(consensusStrength(surveys, { contrarian: false }), 0);
  const ism = { ...cpi, title: "ISM Manufacturing PMI", forecast: "49.5", previous: "48.0" };
  const off = projectEvent(ism, at, { pre: surveys, contrarian: false });
  assert.ok(off.consensus_direction !== 0, "the consensus still shows its direction");
  assert.deepEqual([off.consensus_strength, off.consensus_lean], [0, 0]);
  assert.match(off.text, /the consensus lean is not held \(the contrarian reading is off\)/);
  assert.doesNotMatch(off.text, /floor/);
  const on = projectEvent(ism, at, { pre: surveys, contrarian: true });
  assert.equal(on.consensus_lean, Math.round(-off.consensus_direction * 0.9 * 100) / 100, "on: the contrarian lean, as before");
  // The zero cases: no rule direction, forecast equal to previous, forecast missing (ADP weekly, an MQL5 row without an FF twin).
  assert.equal(projectEvent({ ...cpi, title: "Fed Chair Powell Speaks", forecast: "", previous: "" }, at, { pre: inflation }).consensus_lean, 0);
  assert.equal(projectEvent({ ...cpi, title: "FOMC Statement", forecast: "", previous: "" }, at, { pre: inflation }).consensus_lean, 0);
  assert.equal(projectEvent({ ...cpi, forecast: "0.3%" }, at, { pre: inflation }).consensus_lean, 0, "forecast equals previous");
  assert.equal(projectEvent({ ...cpi, forecast: "" }, at, { pre: inflation }).consensus_lean, 0, "forecast missing");
  // A held horizon and an unmeasured kind are as before; the surprise path keeps 0 without a horizon.
  assert.equal(consensusStrength({ horizon_hours: 2, hit_rate: 0.6 }), 0.4);
  assert.equal(consensusStrength(null), 1);
  assert.equal(surpriseStrength({ horizon_hours: 0, hit_rate: null }), 0, "a release's surprise measured without a horizon still weighs 0");
});
