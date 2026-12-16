import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { resetThreadSchemaCacheForTests } from "../src/agent-threads.mjs";
import {
  dueSessions, calendarBiasRule, validateMacroOpening, validateMacroRebuttal, validateMacroConclusion, macroMajorityBias,
  runMacroRoom, runPendingMacroRooms, readMacroRoom, macroDeskEvidence, MACRO_THREAD, MACRO_AGENTS, geopoliticalHeadlines
} from "../src/macro-room.mjs";
import { buildGlobalConclusion } from "../src/global-conclusion.mjs";
import { CALENDAR_KEY } from "../src/econ-calendar.mjs";
import { outboundBlock } from "../src/provider-router.mjs";
import { recordAiUsage, resetAiUsageSchemaCacheForTests } from "../src/ai-usage.mjs";

const H = 3_600_000;
const NOW = Date.parse("2026-11-10T08:25:00.000Z");

test("sessions: 20 minutes after a 1-hour close, 30 minutes after a high-impact USD event, each once", () => {
  const close = "2026-11-10T08:00:00.000Z";
  const ev = [
    { title: "CPI m/m", currency: "USD", impact: "High", time: "2026-11-10T07:30:00.000Z" },
    { title: "Core CPI m/m", currency: "USD", impact: "High", time: "2026-11-10T07:30:00.000Z" },
    { title: "ZEW", currency: "EUR", impact: "High", time: "2026-11-10T07:30:00.000Z" },
    { title: "Crude Oil Inventories", currency: "USD", impact: "Medium", time: "2026-11-10T07:30:00.000Z" }
  ];
  assert.deepEqual(dueSessions({ goldLastClose: close, events: ev, now: NOW }).map((s) => s.run_id), ["1h:2026-11-10T08:00:00.000Z", "event:2026-11-10T07:30:00.000Z"], "same-minute events share one session");
  assert.deepEqual(dueSessions({ goldLastClose: close, now: Date.parse("2026-11-10T08:10:00Z") }), [], "too soon after the close");
  assert.deepEqual(dueSessions({ goldLastClose: close, now: Date.parse("2026-11-10T08:55:00Z") }).map((s) => s.kind), ["1h"], "still due until the next 1-hour close");
  assert.deepEqual(dueSessions({ goldLastClose: close, now: Date.parse("2026-11-10T09:01:00Z") }), [], "the window has passed at the next close (a weekend close never runs again)");
  assert.deepEqual(dueSessions({ events: ev, now: Date.parse("2026-11-10T07:50:00Z") }), [], "too soon after the event");
  assert.deepEqual(dueSessions({ goldLastClose: close, events: ev, now: NOW, done: new Set(["1h:2026-11-10T08:00:00.000Z"]) }).map((s) => s.kind), ["event"]);
});

test("the Calendar Agent's bias follows the fixed rules before a release and is free after it", () => {
  assert.equal(calendarBiasRule({ events: [] }), "NEUTRAL");
  assert.equal(calendarBiasRule({ events: [{ status: "upcoming" }], consensus_lean: -1 }), "BEARISH");
  assert.equal(calendarBiasRule({ events: [{ status: "upcoming" }], consensus_lean: 0 }), "NEUTRAL");
  assert.equal(calendarBiasRule({ events: [{ status: "released" }, { status: "upcoming" }], consensus_lean: -1 }), null);
});

test("validators: the calendar direction is never reversed, a conclusion needs support, plain words only", () => {
  const op = (o) => ({ agent: "calendar", bias: "BEARISH", confidence: 0.6, claim: "A hotter inflation print is expected, which usually weighs on gold.", ...o });
  assert.equal(validateMacroOpening(op(), "calendar", { requiredBias: "BEARISH" }).valid, true);
  assert.deepEqual(validateMacroOpening(op({ bias: "BULLISH" }), "calendar", { requiredBias: "BEARISH" }).errors, ["calendar_projection_reversed:BEARISH"]);
  assert.ok(validateMacroOpening(op({ claim: "consensus_lean is -1" }), "calendar").errors.some((e) => e.startsWith("not_natural_language")));
  const o = op(); validateMacroOpening(o, "calendar"); assert.equal(o.stance, "BEARISH", "the stored stance is the bias");
  assert.deepEqual(validateMacroRebuttal({ agent: "dollar", bias: "BULLISH", confidence: 0.5, rebuts: ["dollar"], argument: "The dollar is soft." }, "dollar", ["dollar", "news"]).errors, ["rebuts_invalid"]);
  const c = { bias: "BULLISH", confidence: 0.6, summary: "Gold leans up.", reasons: ["A weaker dollar."], drivers: ["dollar"] };
  assert.deepEqual(validateMacroConclusion({ ...c }, { busAgents: ["dollar"], supportBiases: new Set(["BEARISH"]) }).errors, ["bias_without_support"]);
  assert.equal(validateMacroConclusion({ ...c, bias: "NEUTRAL" }, { busAgents: ["dollar"], supportBiases: new Set(["BEARISH"]) }).valid, true);
  assert.deepEqual(validateMacroConclusion({ ...c, drivers: ["nobody"] }, { busAgents: ["dollar"], supportBiases: new Set(["BULLISH"]) }).errors, ["drivers_invalid"]);
  assert.equal(macroMajorityBias([{ bias: "BULLISH", confidence: 0.8 }, { bias: "BEARISH", confidence: 0.3 }, { bias: "NEUTRAL", confidence: 0.5 }]), "BULLISH");
});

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
function series(first, last, count = 40, span = 4 * H) {
  const end = Date.parse("2026-11-10T08:00:00.000Z");
  return JSON.stringify({ candles: Array.from({ length: count }, (_, i) => {
    const open = end - (count - i) * span, c = first + ((last - first) * i) / (count - 1) + (i % 3) * 0.1;
    return { open_time: new Date(open).toISOString(), close_time: new Date(open + span).toISOString(), open: c, high: c + 1, low: c - 1, close: c };
  }) });
}
/** Agents answer from their id: the dollar and yields fall (gold up); the calendar holds its rule. */
function fakeAI() {
  const calls = [];
  const ai = {
    calls,
    run: async (model, request) => {
      const text = request.messages.map((m) => m.content).join("\n");
      calls.push(text);
      let content;
      if (/moderator of the XAUUSD Macro War Room/.test(text)) content = { bias: "BULLISH", confidence: 0.62, summary: "A softer dollar and lower yields support gold, while the coming inflation report is the main risk.", reasons: ["The dollar slipped over the day.", "Yields eased."], drivers: ["dollar", "rates"] };
      else {
        const agent = text.match(/"agent":"(\w+)"/)[1];
        const bias = agent === "calendar" ? (text.match(/Your bias (?:is|stays) (\w+)/)?.[1] ?? "NEUTRAL") : agent === "silver" ? "NEUTRAL" : "BULLISH";
        content = /Consensus Discussion/.test(text)
          ? { agent, bias, confidence: 0.5, rebuts: ["dollar"], argument: "The Dollar Analyst overstates a small move." }
          : { agent, bias, confidence: 0.6, claim: `The ${agent} view points this way for gold.` };
      }
      return { choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }], usage: { total_tokens: 20 } };
    }
  };
  return ai;
}
function makeEnv() {
  const m = new Map(Object.entries({
    "market-data:v2:series:OANDA:XAUUSD|4h": series(4000, 4080),
    // The hourly session starts from the gold 1-hour close (owner 2026-11-11), the last one at 08:00.
    "market-data:v2:series:OANDA:XAUUSD|1h": series(4060, 4080, 40, H),
    "market-data:v2:series:TVC:DXY|4h": series(101, 99),
    "market-data:v2:series:TVC:US10Y|4h": series(4.4, 4.2),
    "market-data:v2:series:OANDA:XAGUSD|4h": series(48, 49),
    [CALENDAR_KEY]: JSON.stringify({ fetched_at: new Date(NOW).toISOString(), events: [{ title: "CPI m/m", currency: "USD", impact: "High", time: "2026-11-10T13:30:00.000Z", forecast: "0.4%", previous: "0.2%" }] })
  }));
  return { DB: fakeD1(), AI: fakeAI(), MACRO_ROOM_ENABLED: "true", MACRO_ROOM_MAX_CALLS_PER_HOUR: "30", SIGNAL_CACHE: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } } };
}

test("a session: bus, Consensus Discussion, conclusion; read back, fed to the desks, shown unweighted in the Global decision", async () => {
  resetThreadSchemaCacheForTests();
  const env = makeEnv();
  const clock = () => NOW;
  const r = await runPendingMacroRooms(env, { now: NOW, clock });
  assert.equal(r.session, "1h:2026-11-10T08:00:00.000Z");
  assert.equal(r.status, "complete");
  assert.equal(r.openings, 5, "no News Daily yet: five agents");
  const calText = env.AI.calls.find((t) => /"agent":"calendar"/.test(t) && !/Consensus Discussion/.test(t));
  assert.match(calText, /Your bias is BEARISH/, "a hotter CPI is expected: the fixed rule says gold down");
  assert.doesNotMatch(calText, /4080|4000\.|"close"/, "no gold price level reaches the agents");
  const m = await readMacroRoom(env.DB, { now: NOW });
  assert.equal(m.conclusion.bias, "BULLISH");
  assert.deepEqual(m.conclusion.drivers, ["Dollar Analyst", "Rates Analyst"]);
  assert.ok(m.debate.some((d) => d.agent === "calendar"), "the dissenting Calendar Agent answers in the discussion");
  assert.equal(m.openings.find((o) => o.agent === "calendar").bias, "BEARISH");
  assert.deepEqual(await macroDeskEvidence(env.DB, { now: NOW }), { macro_bias: "BULLISH", confidence: 0.62, summary: m.conclusion.summary, horizon: "next 4 to 24 hours", session: "after a 1-hour close" });
  assert.equal(await macroDeskEvidence(env.DB, { now: NOW + 9 * H }), null, "stale after 8 hours");
  const before = env.AI.calls.length;
  assert.equal((await runMacroRoom(env, { run_id: r.session, kind: "1h", at: "2026-11-10T08:00:00.000Z" }, { clock, now: NOW })).status, "already_complete");
  assert.equal((await runPendingMacroRooms(env, { now: NOW, clock })).status, "idle");
  assert.equal(env.AI.calls.length, before, "a concluded session never spends again");
  const g = buildGlobalConclusion({ macro: m, now: NOW });
  const row = g.timeframes.find((t) => t.key === "MACRO");
  assert.deepEqual([row.action, row.lean, row.weighted], ["BULLISH", 0.62, false]);
  assert.equal(g.score, null, "the macro row never enters the weighted score");
  assert.equal((await runPendingMacroRooms({ ...env, MACRO_ROOM_ENABLED: "false" }, { now: NOW })).status, "disabled");
});

test("the Oil Analyst speaks from WTI and the geopolitical headlines (owner request 2026-11-08)", async () => {
  assert.equal(MACRO_AGENTS.oil.name, "Oil Analyst");
  assert.match(MACRO_AGENTS.correlation.role, /oil/);
  const daily = { items: [
    { title: "Oil jumps as Red Sea attacks disrupt tanker traffic", bias: "BULLISH" },
    { title: "Fed's Waller sees room for a December cut", bias: "BULLISH" },
    { title: "OPEC+ agrees to extend output cuts", bias: "BULLISH" },
    { title: "Iran sanctions tighten after talks stall", bias: "BULLISH" }
  ] };
  assert.deepEqual(geopoliticalHeadlines(daily).map((h) => h.title), [
    "Oil jumps as Red Sea attacks disrupt tanker traffic", "OPEC+ agrees to extend output cuts", "Iran sanctions tighten after talks stall"
  ], "only the oil and geopolitical headlines reach the Oil Analyst");
  assert.deepEqual(geopoliticalHeadlines(null), []);
  resetThreadSchemaCacheForTests();
  const env = makeEnv();
  // WTI 1h closes rising over the last days: the oil series is cached, so the Oil Analyst opens.
  const end = Date.parse("2026-11-10T08:00:00.000Z");
  const oil = { candles: Array.from({ length: 160 }, (_, i) => { const open = end - (160 - i) * H, c = 70 + i * 0.02; return { open_time: new Date(open).toISOString(), close_time: new Date(open + H).toISOString(), open: c, high: c + 0.1, low: c - 0.1, close: c }; }) };
  await env.SIGNAL_CACHE.put("market-data:v2:series:TVC:USOIL|1h", JSON.stringify(oil));
  const r = await runPendingMacroRooms(env, { now: NOW, clock: () => NOW });
  assert.equal(r.openings, 6, "the five agents with data and the Oil Analyst");
  const oilText = env.AI.calls.find((t) => /"agent":"oil"/.test(t) && !/Consensus Discussion/.test(t));
  assert.match(oilText, /Oil Analyst/);
  assert.match(oilText, /geopolitical and inflation channel/);
  assert.match(oilText, /WTI crude oil/);
});

test("a rebuttal may name an agent by any spelling of its name (production 2026-11-09: rebuts_invalid)", () => {
  const o = { agent: "dollar", bias: "BULLISH", confidence: 0.5, rebuts: ["The News Analyst", "calendar_agent"], argument: "The dollar is soft." };
  assert.deepEqual(validateMacroRebuttal(o, "dollar", ["dollar", "news", "calendar"]).errors, []);
  assert.deepEqual(o.rebuts, ["news", "calendar"]);
});


test("MR-SR1 a rebuttal that names its own agent drops it, the War Room's way: kept for a concession or a unanimous room, refused when nothing else remains", () => {
  const bus = ["silver", "dollar", "news"];
  const r = (rebuts, bias = "BULLISH") => ({ agent: "silver", bias, confidence: 0.5, rebuts, argument: "Silver followed the dollar lower." });
  // Self only: refused unless the answer concedes (its bias left its opening's) or the room is unanimous.
  let o = r(["silver"], "NEUTRAL");
  assert.deepEqual(validateMacroRebuttal(o, "silver", bus, { ownBias: "NEUTRAL" }).errors, ["rebuts_invalid"], "self only, no concession");
  o = r(["silver"]);
  assert.deepEqual(validateMacroRebuttal(o, "silver", bus, { ownBias: "NEUTRAL" }).errors, [], "self only, conceded NEUTRAL to BULLISH");
  assert.deepEqual([o.rebuts, o.conceded], [[], true]);
  o = r(["Metals Analyst"]);
  assert.deepEqual(validateMacroRebuttal(o, "silver", bus, { ownBias: "NEUTRAL" }).errors, [], "its own display name is its own id");
  assert.deepEqual([o.rebuts, o.conceded], [[], true]);
  o = r(["silver"], "NEUTRAL");
  assert.deepEqual(validateMacroRebuttal(o, "silver", bus, { ownBias: "NEUTRAL", unanimous: true }).errors, [], "self only in a unanimous room");
  assert.deepEqual([o.rebuts, o.conceded], [[], undefined]);
  // Self plus another: the other stays, with or without a concession.
  o = r(["silver", "dollar"], "NEUTRAL");
  assert.deepEqual(validateMacroRebuttal(o, "silver", bus, { ownBias: "NEUTRAL" }).errors, []);
  assert.deepEqual([o.rebuts, o.conceded], [["dollar"], undefined]);
  o = r(["Metals Analyst", "The News Analyst"]);
  assert.deepEqual(validateMacroRebuttal(o, "silver", bus, { ownBias: "NEUTRAL" }).errors, []);
  assert.deepEqual([o.rebuts, o.conceded], [["news"], true]);
  // Another only: unchanged.
  o = r(["dollar"], "NEUTRAL");
  assert.deepEqual(validateMacroRebuttal(o, "silver", bus, { ownBias: "NEUTRAL" }).errors, []);
  assert.deepEqual([o.rebuts, o.conceded], [["dollar"], undefined]);
  // Still refused: an agent outside the bus, a missing list, and an empty one outside a concession or a unanimous room.
  assert.deepEqual(validateMacroRebuttal(r(["silver", "oil"]), "silver", bus, { ownBias: "NEUTRAL" }).errors, ["rebuts_invalid"]);
  assert.deepEqual(validateMacroRebuttal(r(undefined), "silver", bus, { ownBias: "NEUTRAL" }).errors, ["rebuts_invalid"]);
  assert.deepEqual(validateMacroRebuttal(r([], "NEUTRAL"), "silver", bus, { ownBias: "NEUTRAL" }).errors, ["rebuts_invalid"]);
  assert.deepEqual(validateMacroRebuttal(r([], "NEUTRAL"), "silver", bus, { ownBias: "NEUTRAL", unanimous: true }).errors, []);
});

test("MR-SR2 the stored discussion: a conceding self-rebuttal is ok with conceded, self plus another keeps the other, self only without a concession is invalid_output (rebuts_invalid)", async () => {
  // The fake room: the dollar, rates, correlation and oil open BULLISH; the calendar holds BEARISH and silver NEUTRAL, so
  // those two dissent and answer in the Consensus Discussion. `answers` sets each dissenter's answer.
  const run = async (answers) => {
    resetThreadSchemaCacheForTests();
    const env = makeEnv();
    const base = env.AI.run;
    env.AI.run = async (model, request) => {
      const text = request.messages.map((m) => m.content).join("\n");
      const agent = text.match(/"agent":"(\w+)"/)?.[1];
      if (/Consensus Discussion/.test(text) && !/moderator of the XAUUSD/.test(text) && answers[agent]) {
        return { choices: [{ message: { content: JSON.stringify({ agent, confidence: 0.5, argument: "The dollar move was small and silver did not confirm it.", ...answers[agent] }) }, finish_reason: "stop" }], usage: { total_tokens: 20 } };
      }
      return base(model, request);
    };
    const r = await runPendingMacroRooms(env, { now: NOW, clock: () => NOW });
    const rows = env.DB.raw.prepare("SELECT agent, status, body_json FROM agent_thread_messages WHERE thread_id = ? AND step LIKE 'debate:%' ORDER BY agent").all(MACRO_THREAD);
    return { r, rows: Object.fromEntries(rows.map((x) => [x.agent, { status: x.status, body: JSON.parse(x.body_json) }])) };
  };
  // Silver concedes (NEUTRAL to BULLISH) naming only itself; the calendar names itself and the dollar.
  let { r, rows } = await run({ silver: { bias: "BULLISH", rebuts: ["silver"] }, calendar: { bias: "BEARISH", rebuts: ["calendar", "dollar"] } });
  assert.equal(r.status, "complete");
  assert.equal(rows.silver.status, "ok");
  assert.deepEqual([rows.silver.body.rebuts, rows.silver.body.conceded, rows.silver.body.bias], [[], true, "BULLISH"]);
  assert.equal(rows.calendar.status, "ok");
  assert.deepEqual([rows.calendar.body.rebuts, rows.calendar.body.conceded], [["dollar"], undefined]);
  // Silver holds NEUTRAL and names only itself: refused, as before; the calendar names another only: unchanged.
  ({ r, rows } = await run({ silver: { bias: "NEUTRAL", rebuts: ["Metals Analyst"] }, calendar: { bias: "BEARISH", rebuts: ["dollar"] } }));
  assert.equal(rows.silver.status, "invalid_output");
  assert.deepEqual(rows.silver.body.errors, ["rebuts_invalid"]);
  assert.equal(rows.calendar.status, "ok");
  assert.deepEqual([rows.calendar.body.rebuts, rows.calendar.body.conceded], [["dollar"], undefined]);
});

test("AU1C-1..4 macroCadenceHours gates off-cadence quiet 1h sessions while preserving reopen and event triggers", async () => {
  const { readFileSync } = await import("node:fs");
  const { macroCadenceHours } = await import("../src/macro-room.mjs");
  assert.equal(macroCadenceHours({}), 1);
  assert.equal(macroCadenceHours({ MACRO_CADENCE_HOURS: "3" }), 3);
  assert.equal(macroCadenceHours({ MACRO_CADENCE_HOURS: "9" }), 6, "clamped to max 6");
  assert.equal(macroCadenceHours({ MACRO_CADENCE_HOURS: "bad" }), 1);

  const c09 = "2026-11-10T09:00:00.000Z";
  const c10 = "2026-11-10T10:00:00.000Z";
  const n09 = Date.parse("2026-11-10T09:25:00.000Z");
  const n10 = Date.parse("2026-11-10T10:25:00.000Z");
  const ev = [{ title: "CPI m/m", currency: "USD", impact: "High", time: "2026-11-10T09:30:00.000Z" }];
  // Cadence hour (09Z % 3 === 0): runs even with recent conclusion.
  assert.deepEqual(dueSessions({ goldLastClose: c09, now: n09, cadenceHours: 3, lastConclusionMs: Date.parse("2026-11-10T08:20:00Z") }).map((s) => s.kind), ["1h"]);
  // Off-cadence hour (10Z % 3 !== 0) with fresh conclusion at 09:20Z: skipped.
  assert.deepEqual(dueSessions({ goldLastClose: c10, now: n10, cadenceHours: 3, lastConclusionMs: Date.parse("2026-11-10T09:20:00Z") }), []);
  // Off-cadence hour still triggers immediately if a High-impact USD event is due.
  assert.deepEqual(dueSessions({ goldLastClose: c10, events: ev, now: n10, cadenceHours: 3, lastConclusionMs: Date.parse("2026-11-10T09:20:00Z") }).map((s) => s.kind), ["event"]);
  // Off-cadence hour runs when no recent conclusion exists (null or >= 3h stale, e.g. Sunday reopen).
  assert.deepEqual(dueSessions({ goldLastClose: c10, now: n10, cadenceHours: 3, lastConclusionMs: null }).map((s) => s.kind), ["1h"]);
  assert.deepEqual(dueSessions({ goldLastClose: c10, now: n10, cadenceHours: 3, lastConclusionMs: Date.parse("2026-11-10T06:20:00Z") }).map((s) => s.kind), ["1h"]);

  // Integration with runPendingMacroRooms on fake D1: 09:00Z concludes, 10:00Z is idle under MACRO_CADENCE_HOURS="3".
  resetThreadSchemaCacheForTests();
  const baseEnv = makeEnv();
  const h9 = "2026-11-10T09:00:00.000Z";
  const h10 = "2026-11-10T10:00:00.000Z";
  const series2 = (endIso) => {
    const end = Date.parse(endIso);
    return JSON.stringify({ candles: Array.from({ length: 40 }, (_, i) => {
      const open = end - (40 - i) * H, c = 4060 + i * 0.5;
      return { open_time: new Date(open).toISOString(), close_time: new Date(open + H).toISOString(), open: c, high: c + 1, low: c - 1, close: c };
    }) });
  };
  await baseEnv.SIGNAL_CACHE.put("market-data:v2:series:OANDA:XAUUSD|1h", series2(h9));
  const env3 = { ...baseEnv, MACRO_CADENCE_HOURS: "3" };
  const r9 = await runPendingMacroRooms(env3, { now: Date.parse("2026-11-10T09:25:00Z"), clock: () => Date.parse("2026-11-10T09:25:00Z") });
  assert.equal(r9.status, "complete");
  await env3.SIGNAL_CACHE.put("market-data:v2:series:OANDA:XAUUSD|1h", series2(h10));
  const r10 = await runPendingMacroRooms(env3, { now: Date.parse("2026-11-10T10:25:00Z"), clock: () => Date.parse("2026-11-10T10:25:00Z") });
  assert.equal(r10.status, "idle", "off-cadence 10Z skipped after fresh 09Z conclusion");

  const cfg = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(cfg, /"MACRO_CADENCE_HOURS": "4"/);
});

// Anthropic removed (owner 2026-12-13, "anthropic akan dicancel"): the macro room has no Claude shadow. A leftover
// CLAUDE_SHADOW value changes nothing: no job, no extra call, the same result and messages as without it.
test("CL3-MR1 no Claude shadow: CLAUDE_SHADOW set or not, the same room, no shadow job, no other model call", async () => {
  const fresh = () => { resetThreadSchemaCacheForTests(); resetAiUsageSchemaCacheForTests(); };
  fresh();
  const off = makeEnv();
  const rOff = await runPendingMacroRooms(off, { now: NOW, clock: () => NOW });
  fresh();
  const on = { ...makeEnv(), CLAUDE_SHADOW: "shadow", ANTHROPIC_API_KEY: "sk-ant-test" };
  const rOn = await runPendingMacroRooms(on, { now: NOW, clock: () => NOW });
  assert.equal(rOn.status, "complete");
  assert.equal("claude_shadow" in rOn, false);
  assert.deepEqual(rOn, rOff);
  assert.equal(on.AI.calls.length, off.AI.calls.length, "no extra model call");
  const msgs = (e) => e.DB.raw.prepare("SELECT step, status, confidence FROM agent_thread_messages ORDER BY step").all();
  assert.deepEqual(msgs(on), msgs(off));
});
