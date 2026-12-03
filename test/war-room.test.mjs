import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { resetThreadSchemaCacheForTests, buildLiveRoomTask } from "../src/agent-threads.mjs";
import {
  runWarRoomBar, readWarRoom, readTldr, warRoomEnabled, majorityStance, selectRebutters,
  validateOpening, validateRebuttal, validateConclusion, WAR_ROOM_DEBATE_MS, WAR_ROOM_QUORUM_WAIT_MS, DESK_AGENTS, entryAllowed, ROOM_BIASES,
  majorityBias, biasSupported
} from "../src/war-room.mjs";
import { claudeOpeningSampled, CLAUDE_OPENINGS_PER_RUN, CLAUDE_METER_MODEL, resetClaudeShadowSchemaForTests } from "../src/claude-shadow.mjs";
import { outboundBlock } from "../src/provider-router.mjs";
import { recordAiUsage, resetAiUsageSchemaCacheForTests } from "../src/ai-usage.mjs";
import { stubClaudeFetch, requestText, FAKE_CLAUDE_KEY } from "./support/claude-fetch-stub.mjs";

const BAR = "2026-11-05T14:45:00.000Z";
const H1_KEY = "OANDA:XAUUSD:60:1793883600000";
const K15 = "OANDA:XAUUSD:15:" + (Date.parse(BAR) - 900_000);

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE ai_syntheses (id INTEGER PRIMARY KEY AUTOINCREMENT, candle_key TEXT NOT NULL, ticker TEXT, timeframe TEXT, timestamp TEXT, prophet_metrics TEXT, gmi_metrics TEXT, ai_analysis TEXT, ai_model TEXT)`);
  db.exec(`CREATE TABLE bus_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, candle_key TEXT NOT NULL, round INTEGER NOT NULL, agent TEXT NOT NULL, ts TEXT NOT NULL, insight TEXT NOT NULL, confidence REAL, refs_json TEXT, model TEXT, status TEXT, latency_ms INTEGER, fallback_used INTEGER DEFAULT 0, usage_tokens INTEGER)`);
  const wrap = (sql, params = []) => ({
    bind: (...args) => wrap(sql, args),
    run: async () => { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) })
  });
  return { prepare: (sql) => wrap(sql), raw: db };
}
const kv = (init = {}) => { const m = new Map(Object.entries(init)); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, String(v)); } }; };

function m5Context() {
  const bars = Array.from({ length: 12 }, (_, i) => ({ t: new Date(Date.parse(BAR) - (11 - i) * 300_000).toISOString(), o: 4100 + i, h: 4103 + i, l: 4098 + i, c: 4101 + i, v: 10 }));
  return { schema_version: "cryptophys.local-context.v1", trust_status: "informational_unverified", symbol: "OANDA:XAUUSD", timeframe: "5", candle_time: BAR, bias: "BEARISH", buy_confirmed: false, sell_confirmed: false, d_enc: -1, recent_bars: bars };
}
function hudSnapshot() {
  return {
    schema_version: "cryptophys.hud-snapshot.v1", symbol: "OANDA:XAUUSD", timeframe: "15", candle_key: K15, computed_at: BAR, not_computed: ["grid_bot_protocol"],
    huds: {
      kinetic_engine: { fields: { theta: 43, omega: -0.4, alpha: -0.1, entropy: 0.86, is_chaos: true }, parity: {} },
      fabio_amt: { fields: { vah: 4071, val: 3894, poc: 3948 }, parity: {} }
    }
  };
}

/** Each agent answers from its Required JSON line; `stances` overrides an agent's opening stance. */
function fakeAI({ stances = {}, biases = {}, conclusion = null, fail = new Set() } = {}) {
  const calls = [];
  return {
    calls,
    run: async (model, request) => {
      calls.push({ model, request });
      const sys = request.messages[0].content, user = request.messages[1].content;
      const agent = (user.match(/Required JSON: \{"agent":"(\w+)"/) || [])[1];
      let content;
      if (/moderator of the XAUUSD Live War Room/.test(sys)) content = conclusion || { stance: "WAIT", confidence: 0.6, summary: "Stay flat: the flush has no confirmation and the higher timeframe still says wait.", reasons: ["The 5m read gives no trigger.", "Volatility is high after the flush."], dissent: ["kinetic_engine"], metrics: ["the closed 15m candles"] };
      else if (fail.has(agent)) throw new Error("model down");
      else if (/Consensus Discussion/.test(sys)) content = { agent, stance: stances[agent] || "WAIT", ...(biases[agent] ? { bias: biases[agent] } : {}), confidence: 0.55, rebuts: [agent === "technical" ? "risk" : "technical"], argument: "The flush was on rising volume, which argues against reading it as a stop hunt.", metrics: ["the volume of the flush candle"] };
      else content = { agent, stance: stances[agent] || "WAIT", ...(biases[agent] ? { bias: biases[agent] } : {}), confidence: agent === "kinetic_engine" ? 0.7 : 0.5, claim: "My own data supports waiting for the next candle.", metrics: ["my own readings of this chart"] };
      return { choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }], usage: { total_tokens: 50 } };
    }
  };
}

function env(ai, overrides = {}) {
  const d1 = fakeD1();
  d1.raw.prepare("INSERT INTO ai_syntheses (candle_key, timeframe, ai_analysis, prophet_metrics, gmi_metrics) VALUES (?, '60', ?, ?, ?)").run(
    H1_KEY, JSON.stringify({ decision: { decision: "WAIT", confidence: 0, reasoning: "No trade for this candle: GMI blocks the setup." } }), JSON.stringify({ prophet_r38: { direction: 0 } }), JSON.stringify({ verdict: 0, gate: -1 })
  );
  return { DB: d1, AI: ai, SIGNAL_CACHE: kv({ ["hud:15:" + K15]: JSON.stringify(hudSnapshot()) }), WEBHOOK_BUFFER: kv(), WAR_ROOM_ENABLED: "true", WAR_ROOM_MAX_CALLS_PER_HOUR: "112", ...overrides };
}
const task = () => buildLiveRoomTask({ barTime: BAR, context: m5Context() });
/** The anonymous bus (owner decisions 2026-11-09): "#n" in roster order. */
const BUS_HEADER = "COMMUNICATION BUS (ref, stance, bias, confidence, evidence, metrics, claim):\n";
const busOf = (prompt) => JSON.parse(prompt.split(BUS_HEADER)[1]);
const refOf = (room, id) => "#" + (room.roster.map(r => r.id).indexOf(id) + 1);

test.beforeEach(() => resetThreadSchemaCacheForTests());

test("flag off means no calls; the debate window is three minutes", async () => {
  const ai = fakeAI();
  assert.equal((await runWarRoomBar(env(ai, { WAR_ROOM_ENABLED: "false" }), task())).status, "disabled");
  assert.equal(ai.calls.length, 0);
  assert.equal(warRoomEnabled({}), false);
  assert.equal(WAR_ROOM_DEBATE_MS, 180_000);
});

test("every agent opens on the bus, the minority and the Risk Manager rebut, the moderator concludes", async () => {
  const ai = fakeAI({ stances: { kinetic_engine: "SELL", technical: "SELL" } });
  const e = env(ai);
  const result = await runWarRoomBar(e, task());
  assert.equal(result.status, "complete");
  const room = await readWarRoom(e.DB);
  assert.equal(room.phase, "closed");
  assert.deepEqual(room.roster.map(r => r.id), ["news", "technical", "risk", "kinetic_engine", "fabio_amt"], "desks, then one agent per computed 15m HUD (no 15m records here, so no 15m Desk; no Higher-Timeframe Desk since 2026-11-09)");
  assert.equal(room.openings.length, 5);
  assert.ok(room.openings.every(o => o.status === "ok" && o.claim));
  assert.deepEqual(room.debate.map(d => d.id).sort(), ["kinetic_engine", "risk", "technical"], "the two SELL agents (minority) and the Risk Manager");
  assert.ok(room.debate.every(d => d.rebuts.length && d.rebuts_names.length));
  assert.equal(room.conclusion.stance, "WAIT");
  assert.deepEqual(room.conclusion.dissent, [{ id: "kinetic_engine", name: "Kinetic Engine (TVA)" }]);
  assert.equal(room.conclusion.majority, "WAIT");
  assert.equal(room.h1, null, "the 15m room reads no H1 decision (independent rooms, owner decision 2026-11-09)");
  assert.ok(room.openings.every(o => o.metrics.length), "every opening names its metrics");
  assert.equal(ai.calls.length, 5 + 3 + 1);
  // Per-role models (owner decision 2026-11-07): the agents on gemma-4, the moderator on gpt-oss-120b.
  assert.deepEqual(ai.calls.map(c => c.model).sort(), [...Array(8).fill("@cf/google/gemma-4-26b-a4b-it"), "@cf/openai/gpt-oss-120b"].sort(), "each role on its primary model");

  // Openings stay inside their own role: the HUD agent sees only its HUD reading.
  const kinetic = ai.calls.find(c => /"agent":"kinetic_engine"/.test(c.request.messages[1].content) && !/Consensus Discussion/.test(c.request.messages[0].content));
  const data = JSON.parse(kinetic.request.messages[1].content.split("YOUR DATA:\n")[1]);
  assert.deepEqual(Object.keys(data), ["hud", "timeframe", "reading"]);
  // The debate sees the whole bus, anonymously: references and metrics, never names.
  const rebuttal = ai.calls.find(c => /Consensus Discussion/.test(c.request.messages[0].content));
  const anon = busOf(rebuttal.request.messages[1].content);
  assert.equal(anon.length, 5);
  assert.deepEqual(anon.map(b => b.ref), ["#1", "#2", "#3", "#4", "#5"]);
  assert.ok(anon.every(b => !("name" in b) && !("id" in b)));
  assert.doesNotMatch(ai.calls.map(c => c.request.messages.map(m => m.content).join("\n")).join("\n"), /The H1 decision is|Higher-Timeframe Desk|execution_5m/, "no other timeframe anywhere");

  assert.equal((await runWarRoomBar(e, task())).status, "already_complete", "idempotent per bar");
});

test("a unanimous room: the Risk Manager stress-tests the consensus", async () => {
  const ai = fakeAI();
  const e = env(ai);
  await runWarRoomBar(e, task());
  const room = await readWarRoom(e.DB);
  assert.deepEqual(room.debate.map(d => [d.id, d.status]), [["risk", "ok"]]);
  const prompt = ai.calls.find(c => /Consensus Discussion/.test(c.request.messages[0].content)).request.messages.map(m => m.content).join("\n");
  assert.match(prompt, /The bus is unanimous\. Stress-test the consensus/);
});

test("openings read back in roster order, whatever order the parallel steps finished in", async () => {
  // The News Analyst answers last; the bus still lists news, technical, risk, then the HUDs.
  const slow = fakeAI();
  const run = slow.run;
  slow.run = async (model, request) => { if (/"agent":"news"/.test(request.messages[1].content) && !/Consensus Discussion/.test(request.messages[0].content)) await new Promise(r => setTimeout(r, 20)); return run(model, request); };
  const e = env(slow);
  await runWarRoomBar(e, task());
  assert.deepEqual((await readWarRoom(e.DB)).openings.map(o => o.id), ["news", "technical", "risk", "kinetic_engine", "fabio_amt"]);
});

test("the 15m room is judged by its own quorum (owner decisions 2026-11-09); the legacy confirmation rule stays for the old room", async () => {
  const none = { h1_prophet_r38: { buy_confirmed: false, sell_confirmed: false }, m5_prophet_r38: { buy_confirmed: true, sell_confirmed: false, verified: false } };
  assert.equal(entryAllowed("WAIT", none), true);
  assert.equal(entryAllowed("BUY", none), false, "legacy: an UNVERIFIED 5m confirmation does not count");

  const buy = { stance: "BUY", bias: "BULLISH", confidence: 0.6, summary: "Decision BUY, bias bullish: the closed candles push higher.", reasons: ["Momentum turned up."], dissent: [], metrics: ["the closed 15m candles"] };
  const ai = fakeAI({ conclusion: buy, stances: { technical: "BUY" }, biases: { technical: "BULLISH" } });
  const e = env(ai);
  await runWarRoomBar(e, task());
  const room = await readWarRoom(e.DB);
  assert.equal(room.conclusion.status, "invalid_output", "one bullish agent of five is no quorum: the BUY conclusion is rejected");
  assert.deepEqual(Object.keys(room.confirmations), ["chart_prophet_r38"], "only the 15m chart's own Prophet R38");
  const moderator = ai.calls.find(c => /moderator of the XAUUSD Live War Room/.test(c.request.messages[0].content)).request.messages.map(m => m.content).join("\n");
  assert.match(moderator, /QUORUM RULE/);
  assert.doesNotMatch(moderator, /H1 decision/);

  // With the room's weight on the bullish side, the same conclusion is accepted.
  resetThreadSchemaCacheForTests();
  const bullish = Object.fromEntries(["news", "technical", "risk", "kinetic_engine", "fabio_amt"].map(id => [id, "BULLISH"]));
  const e2 = env(fakeAI({ conclusion: buy, stances: { technical: "BUY" }, biases: bullish }));
  await runWarRoomBar(e2, task());
  assert.equal((await readWarRoom(e2.DB)).conclusion.status, "ok");
});

test("calibration status is shown once: no disclaimer asked, uncalibrated HUD confidence capped, evidence on the bus", async () => {
  const ai = fakeAI({ stances: { kinetic_engine: "SELL" } });
  const run = ai.run;
  // The model writes the agent id with a space, as production did for interstellar_eyes.
  ai.run = async (model, request) => {
    const r = await run(model, request);
    const body = JSON.parse(r.choices[0].message.content);
    if (body.agent === "fabio_amt") body.agent = "fabio amt";
    r.choices[0].message.content = JSON.stringify(body);
    return r;
  };
  const e = env(ai);
  await runWarRoomBar(e, task());
  const room = await readWarRoom(e.DB);
  const kinetic = room.openings.find(o => o.id === "kinetic_engine");
  assert.equal(kinetic.confidence, 0.4, "no verified statement: confidence capped at 0.4 (the model said 0.7)");
  assert.equal(room.openings.find(o => o.id === "fabio_amt").status, "ok", "an id written with a space still names the agent");
  assert.deepEqual(room.roster.find(r => r.id === "kinetic_engine").calibration, { verified_lines: 0, derived_lines: 0, total_lines: room.roster.find(r => r.id === "kinetic_engine").calibration.total_lines });
  const hudPrompt = ai.calls.find(c => /"agent":"kinetic_engine"/.test(c.request.messages[1].content) && !/Consensus Discussion/.test(c.request.messages[0].content)).request.messages.map(m => m.content).join("\n");
  assert.match(hudPrompt, /never mention calibration, verification or comparators/);
  const debate = ai.calls.find(c => /Consensus Discussion/.test(c.request.messages[0].content)).request.messages.map(m => m.content).join("\n");
  const bus = busOf(debate);
  assert.equal(bus.find(b => b.ref === refOf(room, "kinetic_engine")).evidence, "no statement calibrated yet");
  assert.match(debate, /never an agent or a role/);
});

test("computed from verified bars: Camarilla and session statements lift the 0.4 cap only when the candle's trusted copy was built on native bars (S2)", async () => {
  const snapshot = {
    ...hudSnapshot(),
    huds: {
      interstellar_eyes: { fields: { close: 4050, camarilla: { D: { h4: 4100, h3: 4070, l3: 4010, l4: 3990 } }, band: { D: "l3_h3" } }, parity: {} },
      kinetic_engine: { fields: { theta: 43, omega: -0.4, alpha: -0.1, entropy: 0.86, is_chaos: true }, parity: {} }
    }
  };
  const run = async ({ approved, feed }) => {
    resetThreadSchemaCacheForTests();
    const ai = fakeAI();
    const run0 = ai.run;
    ai.run = async (model, request) => {
      const r = await run0(model, request);
      const body = JSON.parse(r.choices[0].message.content);
      if (body.agent === "interstellar_eyes" && body.claim) { body.confidence = 0.7; r.choices[0].message.content = JSON.stringify(body); }
      return r;
    };
    const e = env(ai, { SIGNAL_CACHE: kv({ ["hud:15:" + K15]: JSON.stringify(snapshot) }) });
    if (approved) await e.WEBHOOK_BUFFER.put("localcalc:" + K15 + ":prophet", JSON.stringify({ trust_status: "approved_by_parity", ...(feed ? { feed } : {}), values: { comparable: { prophet_r38: { direction: 0 } } } }));
    await runWarRoomBar(e, task());
    return { room: await readWarRoom(e.DB), ai };
  };

  const ok = await run({ approved: true });
  assert.deepEqual(ok.room.roster.find(r => r.id === "interstellar_eyes").calibration, { verified_lines: 0, derived_lines: 1, total_lines: 1 });
  assert.equal(ok.room.openings.find(o => o.id === "interstellar_eyes").confidence, 0.7, "a statement computed from verified bars lifts the cap");
  assert.equal(ok.room.openings.find(o => o.id === "kinetic_engine").confidence, 0.4, "engine internals stay capped");
  const prompt = ok.ai.calls.find(c => /"agent":"interstellar_eyes"/.test(c.request.messages[1].content) && !/Consensus Discussion/.test(c.request.messages[0].content)).request.messages[1].content;
  assert.match(prompt, /Computed from verified bars: On the daily Camarilla levels/);
  const debate = ok.ai.calls.find(c => /Consensus Discussion/.test(c.request.messages[0].content)).request.messages.map(m => m.content).join("\n");
  const bus = busOf(debate);
  assert.equal(bus.find(b => b.ref === refOf(ok.room, "interstellar_eyes")).evidence, "1 computed from verified bars (of 1 statement)");

  for (const [label, args] of [["built on the broker's bars (MT5 fallback)", { approved: true, feed: "mt5_fallback" }], ["no trusted record", { approved: false }]]) {
    const r = await run(args);
    assert.deepEqual(r.room.roster.find(x => x.id === "interstellar_eyes").calibration, { verified_lines: 0, derived_lines: 0, total_lines: 1 }, label);
    assert.equal(r.room.openings.find(o => o.id === "interstellar_eyes").confidence, 0.4, label);
  }
});

test("a persuaded dissenter concedes in the debate and stays on the record", async () => {
  // Production 2026-11-06: the News Analyst dropped SELL for WAIT and wrote rebuts ["news"]; the
  // concession was rejected as rebuts_invalid every half hour.
  const ai = fakeAI({ stances: { kinetic_engine: "SELL" } });
  const run = ai.run;
  ai.run = async (model, request) => {
    const r = await run(model, request);
    const body = JSON.parse(r.choices[0].message.content);
    if (/Consensus Discussion/.test(request.messages[0].content) && body.agent === "kinetic_engine") {
      Object.assign(body, { stance: "WAIT", rebuts: ["kinetic_engine"], argument: "My channel read is not calibrated, so I drop my SELL and stay flat." });
      r.choices[0].message.content = JSON.stringify(body);
    }
    return r;
  };
  const e = env(ai);
  await runWarRoomBar(e, task());
  const room = await readWarRoom(e.DB);
  const k = room.debate.find(d => d.id === "kinetic_engine");
  assert.equal(k.status, "ok");
  assert.equal(k.conceded, true);
  assert.equal(k.stance, "WAIT");
  assert.deepEqual(k.rebuts, []);
  assert.equal(room.debate.find(d => d.id === "risk").conceded, false);
  const prompt = ai.calls.find(c => /Consensus Discussion/.test(c.request.messages[0].content)).request.messages.map(m => m.content).join("\n");
  assert.match(prompt, /or leave it empty/);
});

test("the 15m Desk reads only the 15m chart; no desk reads the H1 chain (owner decisions 2026-11-06 and 2026-11-09)", async () => {
  const p = { values: { comparable: { prophet_r38: { direction: -1, buy_confirmed: false, sell_confirmed: true, t_enc: 0, d_enc: -1 }, prophet_r37_ssot: { d_enc: -1, b_enc: -1 } } } };
  const g = { values: { comparable: { gmi_v12_70: { verdict: -2, gate: 1, gmi_dir: -1, prophet_dir: -1, conflict: false } } } };
  const run = async (prefix) => {
    resetThreadSchemaCacheForTests();
    const ai = fakeAI();
    const run0 = ai.run;
    ai.run = async (model, request) => {
      const r = await run0(model, request);
      const body = JSON.parse(r.choices[0].message.content);
      if (body.agent === "m15" && body.claim) { body.stance = "SELL"; body.confidence = 0.8; r.choices[0].message.content = JSON.stringify(body); }
      return r;
    };
    const e = env(ai);
    await e.WEBHOOK_BUFFER.put(`${prefix}${K15}:prophet`, JSON.stringify(p));
    await e.WEBHOOK_BUFFER.put(`${prefix}${K15}:gmi`, JSON.stringify(g));
    await runWarRoomBar(e, task());
    return { room: await readWarRoom(e.DB), ai };
  };

  const approved = await run("localcalc:");
  assert.deepEqual(approved.room.roster.slice(0, 2).map(r => [r.id, r.name]), [["m15", "15m Desk"], ["news", "News Analyst"]]);
  assert.ok(!approved.room.roster.some(r => r.id === "htf"), "no Higher-Timeframe Desk");
  assert.ok(!approved.room.roster.some(r => r.id === "h1"), "no H1 Desk in the 15m room");
  assert.equal(approved.room.roster.find(r => r.id === "m15").calibration.label, "parity-approved 15m chain");
  assert.equal(approved.room.openings.find(o => o.id === "m15").confidence, 0.8);
  const m15Prompt = approved.ai.calls.find(c => /"agent":"m15"/.test(c.request.messages[1].content) && !/Consensus Discussion/.test(c.request.messages[0].content)).request.messages[1].content;
  const data = JSON.parse(m15Prompt.split("YOUR DATA:\n")[1]);
  assert.equal(data.timeframe, "15 minutes");
  assert.ok(data.reading.some(s => /confirmed SELL/.test(s)), "the 15m Prophet R38 confirmation, in words");
  assert.ok(!("h1_decision" in data), "the 15m Desk does not read the H1 chain");
  assert.equal(approved.room.confirmations.chart_prophet_r38.sell_confirmed, true, "the room's own 15m Prophet R38 confirmation");

  const observed = await run("localcalc-observed:");
  assert.equal(observed.room.roster.find(r => r.id === "m15").calibration.label, "15m local records, not parity approved");
  assert.equal(observed.room.openings.find(o => o.id === "m15").confidence, 0.4, "an unapproved chain speaks at 0.4 or lower");
});

test("every opening carries a bias besides its action (owner decision 2026-11-06, Prophet audit)", async () => {
  assert.deepEqual(ROOM_BIASES, ["BULLISH", "BEARISH", "NEUTRAL"]);
  const ai = fakeAI();
  const run0 = ai.run;
  ai.run = async (model, request) => {
    const r = await run0(model, request);
    const body = JSON.parse(r.choices[0].message.content);
    if (body.claim) { body.bias = body.agent === "kinetic_engine" ? "BULLISH" : body.agent === "technical" ? "bearish" : undefined; r.choices[0].message.content = JSON.stringify(body); }
    return r;
  };
  const e = env(ai);
  await runWarRoomBar(e, task());
  const room = await readWarRoom(e.DB);
  const by = Object.fromEntries(room.openings.map(o => [o.id, o]));
  assert.equal(by.kinetic_engine.stance, "WAIT");
  assert.equal(by.kinetic_engine.bias, "BULLISH", "WAIT for the action, but the data leans bullish");
  assert.equal(by.technical.bias, "BEARISH", "case is normalised");
  assert.equal(by.risk.bias, "NEUTRAL", "a missing bias falls back to the stance's direction");
  const prompt = ai.calls.find(c => /"agent":"kinetic_engine"/.test(c.request.messages[1].content) && !/Consensus Discussion/.test(c.request.messages[0].content)).request;
  assert.match(prompt.messages[1].content, /"bias":"BULLISH\|BEARISH\|NEUTRAL"/);
  assert.ok(prompt.response_format.json_schema.schema.properties.bias, "the strict schema asks for it");
  assert.equal(validateOpening({ agent: "risk", stance: "WAIT", bias: "UP", confidence: 0.5, claim: "Flat." }, "risk").errors.includes("bias_invalid"), true);
  const debate = ai.calls.find(c => /Consensus Discussion/.test(c.request.messages[0].content)).request.messages.map(m => m.content).join("\n");
  assert.match(busOf(debate).find(b => b.ref === refOf(room, "kinetic_engine")).bias, /BULLISH/);
});

test("a BUY or SELL conclusion needs an agent on the bus or in the debate holding it (owner decision 2026-11-06)", () => {
  const c = { stance: "BUY", confidence: 0.6, summary: "H1 decision: WAIT, but the room buys the confirmed signal.", reasons: ["The H1 Prophet confirmed a buy."], dissent: [] };
  const confirmations = { h1_prophet_r38: { buy_confirmed: true, sell_confirmed: false } };
  const unanimous = validateConclusion({ ...c }, "WAIT", ["htf", "risk"], confirmations, { supportStances: new Set(["WAIT"]) });
  assert.ok(unanimous.errors.includes("stance_without_support"), "preview-e2e: BUY while every agent said WAIT");
  assert.equal(validateConclusion({ ...c }, "WAIT", ["htf", "risk"], confirmations, { supportStances: new Set(["WAIT", "BUY"]) }).valid, true);
  assert.equal(validateConclusion({ ...c, stance: "WAIT", summary: "The room waits." }, "WAIT", ["htf"], confirmations, { supportStances: new Set(["SELL"]) }).valid, true, "WAIT needs no support");
});

test("a moderator that overrules the whole room is asked once to correct its stance", async () => {
  const buy = { stance: "BUY", confidence: 0.6, summary: "H1 decision: WAIT, but the room buys the confirmed signal.", reasons: ["The H1 Prophet confirmed a buy."], dissent: [], metrics: ["the Prophet buy confirmation"] };
  let moderatorCalls = 0;
  const ai = fakeAI();
  const run0 = ai.run;
  ai.run = async (model, request) => {
    if (/moderator of the XAUUSD Live War Room/.test(request.messages[0].content)) {
      moderatorCalls += 1;
      const content = moderatorCalls === 1 ? buy : { stance: "WAIT", confidence: 0.6, summary: "The room waits: the confirmation alone does not carry it.", reasons: ["Every agent holds WAIT."], dissent: [], metrics: ["the stances on the bus"] };
      if (moderatorCalls === 2) assert.match(request.messages.at(-1).content, /at least one agent on the bus or in the Consensus Discussion holding that stance/);
      return { choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }], usage: { total_tokens: 50 } };
    }
    return run0(model, request);
  };
  const e = env(ai);
  e.DB.raw.prepare("UPDATE ai_syntheses SET prophet_metrics = ?").run(JSON.stringify({ prophet_r38: { direction: 1, buy_confirmed: true } }));
  await runWarRoomBar(e, task());
  const c = (await readWarRoom(e.DB)).conclusion;
  assert.equal(moderatorCalls, 2);
  assert.equal(c.status, "ok");
  assert.equal(c.stance, "WAIT");
});

test("a failed opening stays out of the bus; the room still concludes", async () => {
  const e = env(fakeAI({ fail: new Set(["news"]) }));
  await runWarRoomBar(e, task());
  const room = await readWarRoom(e.DB);
  assert.equal(room.openings.find(o => o.id === "news").status, "agent_failed");
  assert.equal(room.conclusion.status, "ok");
});

test("a young room with fewer than half of its agents heard waits for quorum; the retry asks only the failed openings", async () => {
  // Production 13:15 (2026-11-06): Workers AI 3021 and 3040 failed 14 of 18 openings and the room
  // concluded on four agents. Within the quorum wait the queue redelivers the task instead.
  const young = () => Date.parse(BAR) + 90_000;
  const e = env(fakeAI({ fail: new Set(["news", "technical", "risk"]) }));
  const first = await runWarRoomBar(e, task(), { clock: young });
  assert.equal(first.status, "waiting_for_quorum");
  assert.equal(first.openings, 2);
  assert.equal(first.roster, 5);
  assert.equal((await readWarRoom(e.DB)).conclusion, null, "no conclusion from two agents out of five");
  const ai = fakeAI();
  e.AI = ai;
  const second = await runWarRoomBar(e, task(), { clock: young });
  assert.equal(second.status, "complete");
  const openingCalls = ai.calls.filter((c) => !/Consensus Discussion|moderator/.test(c.request.messages[0].content));
  assert.equal(openingCalls.length, 3, "only the three failed openings are asked again");
  assert.equal(WAR_ROOM_QUORUM_WAIT_MS, 5 * 60_000);
});

test("past the quorum wait the room concludes with whoever spoke", async () => {
  const e = env(fakeAI({ fail: new Set(["news", "technical", "risk"]) }));
  const r = await runWarRoomBar(e, task(), { clock: () => Date.parse(BAR) + WAR_ROOM_QUORUM_WAIT_MS + 1 });
  assert.equal(r.status, "complete");
  assert.equal(r.openings, 2);
});

test("decision and bias: a room that agrees on WAIT but splits on the bias debates the bias", async () => {
  // Production 13:30 (2026-11-06): all 18 agents said WAIT, 11 leaned bearish and 3 bullish, and
  // only the Risk Manager debated. Owner: distinguish the decision from the bias.
  const biases = { news: "BEARISH", technical: "BEARISH", risk: "BEARISH", kinetic_engine: "BULLISH", fabio_amt: "BEARISH" };
  const conclusion = { stance: "WAIT", bias: "BEARISH", confidence: 0.6, summary: "Decision WAIT, bias bearish: most readings lean down but nothing is confirmed.", reasons: ["No confirmed sell candle yet."], dissent: ["kinetic_engine"], metrics: ["the biases on the bus"] };
  const ai = fakeAI({ biases, conclusion });
  const e = env(ai);
  const r = await runWarRoomBar(e, task());
  assert.equal(r.status, "complete");
  const room = await readWarRoom(e.DB);
  assert.deepEqual(room.debate.map((d) => d.id).sort(), ["kinetic_engine", "news", "risk"].sort(), "the bullish dissenter, the strongest bearish defender and the Risk Manager");
  const debatePrompt = ai.calls.find((c) => /Consensus Discussion/.test(c.request.messages[0].content) && /"agent":"kinetic_engine"/.test(c.request.messages[1].content)).request.messages.map((m) => m.content).join("\n");
  assert.match(debatePrompt, /agrees on the action but not on the bias: the room leans bearish/);
  assert.match(debatePrompt, /"bias":"BULLISH\|BEARISH\|NEUTRAL"/);
  assert.equal(room.conclusion.stance, "WAIT");
  assert.equal(room.conclusion.bias, "BEARISH");
  assert.equal(room.conclusion.majority_bias, "BEARISH");
  const moderatorPrompt = ai.calls.find((c) => /moderator of the XAUUSD Live War Room/.test(c.request.messages[0].content)).request.messages.map((m) => m.content).join("\n");
  assert.match(moderatorPrompt, /"stance" is the DECISION/);
});

test("a conclusion bias needs an agent holding it; a missing bias is the room's own", () => {
  const c = { stance: "WAIT", confidence: 0.6, summary: "Decision WAIT, bias bullish: nothing is confirmed.", reasons: ["Nothing is confirmed."], dissent: [] };
  const bad = validateConclusion({ ...c, bias: "BULLISH" }, "WAIT", ["risk"], null, { supportBiases: new Set(["BEARISH", "NEUTRAL"]) });
  assert.ok(bad.errors.includes("bias_without_support"));
  const filled = { ...c };
  assert.equal(validateConclusion(filled, "WAIT", ["risk"], null, { supportBiases: new Set(["BEARISH"]), roomBias: "BEARISH" }).valid, true);
  assert.equal(filled.bias, "BEARISH");
  assert.equal(biasSupported("NEUTRAL", new Set(["BEARISH"])), true);
  const o = (agent, bias, confidence) => ({ agent, stance: "WAIT", bias, confidence });
  assert.equal(majorityBias([o("a", "BEARISH", 0.8), o("b", "BULLISH", 0.3), o("c", "NEUTRAL", 0.5)]), "BEARISH");
  assert.equal(majorityBias([o("a", "BEARISH", 0.5), o("b", "BULLISH", 0.5)]), "NEUTRAL");
  assert.equal(majorityBias([{ agent: "x", stance: "BUY", confidence: 0.5 }]), "BULLISH", "openings before the bias read their action");
});

test("selection by bias: dissenters against the room's bias, its strongest holder defends it, then the Risk Manager", () => {
  const o = (agent, stance, bias, confidence) => ({ agent, stance, bias, confidence });
  const openings = [o("a", "WAIT", "BEARISH", 0.9), o("b", "WAIT", "BEARISH", 0.5), o("c", "WAIT", "BULLISH", 0.4), o("d", "WAIT", "BULLISH", 0.6), o("n", "WAIT", "NEUTRAL", 0.9), o("risk", "WAIT", "BEARISH", 0.5)];
  assert.deepEqual(selectRebutters(openings, "WAIT", 8, { bias: "BEARISH" }), ["d", "c", "a", "risk"]);
  assert.deepEqual(selectRebutters(openings, "WAIT", 8, { bias: "NEUTRAL" }), ["a", "d", "b", "c", "risk"], "against a neutral room every leaning agent dissents; no defender");
  assert.deepEqual(selectRebutters(openings.map((x) => ({ ...x, bias: "BEARISH" })), "WAIT", 8, { bias: "BEARISH" }), ["risk"], "one bias, one action: the Risk Manager stress-tests");
  assert.equal(selectRebutters(Array.from({ length: 12 }, (_, i) => o("x" + i, "WAIT", "BULLISH", i / 12)).concat(o("y", "WAIT", "BEARISH", 1), o("risk", "WAIT", "BEARISH", 1)), "WAIT", 8, { bias: "BEARISH" }).length, 8, "at most eight speakers");
  const r = { agent: "c", stance: "WAIT", bias: "BEARISH", confidence: 0.5, rebuts: [], argument: "The bearish readings convinced me.", metrics: ["the bearish readings"] };
  assert.equal(validateRebuttal(r, "c", ["a", "c"], { ownStance: "WAIT", ownBias: "BULLISH" }).valid, true);
  assert.equal(r.conceded, true, "a changed bias is a concession");
});

test("a conclusion that differs from the H1 decision must name it", async () => {
  const bad = { stance: "SELL", confidence: 0.6, summary: "Sell the flush.", reasons: ["Momentum is down."], dissent: [] };
  const e = env(fakeAI({ conclusion: bad }));
  await runWarRoomBar(e, task());
  const room = await readWarRoom(e.DB);
  assert.equal(room.conclusion.status, "invalid_output");
  assert.equal(validateConclusion({ ...bad, summary: "H1 decision: WAIT, but the room sells the flush." }, "WAIT", ["h1"]).valid, true);
});

test("blank reasons are dropped before the conclusion is judged; an all-blank list still fails", () => {
  const c = { stance: "WAIT", confidence: 0.75, summary: "H1 decision: WAIT. The room agrees.", reasons: ["The H1 decision is WAIT.", "News is mixed.", "The 5m flag is unverified.", ""], dissent: [] };
  const r = validateConclusion(c, "WAIT", ["h1"]);
  assert.equal(r.valid, true, JSON.stringify(r.errors));
  assert.deepEqual(c.reasons, ["The H1 decision is WAIT.", "News is mixed.", "The 5m flag is unverified."]);
  assert.deepEqual(validateConclusion({ ...c, reasons: ["", "  "] }, "WAIT", ["h1"]).errors.includes("reasons_invalid"), true);
});

test("the hourly budget caps the whole room", async () => {
  const e = env(fakeAI(), { WAR_ROOM_MAX_CALLS_PER_HOUR: "3" });
  await runWarRoomBar(e, task());
  const statuses = e.DB.raw.prepare("SELECT status FROM agent_thread_messages WHERE step <> 'brief'").all().map(r => r.status);
  assert.equal(statuses.filter(s => s !== "budget_exhausted").length, 3);
});

test("selection and validators", () => {
  const o = (agent, stance, confidence) => ({ agent, stance, confidence });
  const openings = [o("h1", "WAIT", 0.5), o("risk", "WAIT", 0.5), o("a", "SELL", 0.9), o("b", "SELL", 0.4), o("c", "WAIT", 0.5)];
  assert.equal(majorityStance(openings), "WAIT");
  assert.equal(majorityStance([o("a", "BUY", 1), o("b", "WAIT", 1)], "WAIT"), "WAIT", "ties prefer WAIT");
  assert.deepEqual(selectRebutters(openings, "WAIT"), ["a", "b", "risk"]);
  assert.equal(selectRebutters(Array.from({ length: 12 }, (_, i) => o("x" + i, "BUY", i / 12)), "WAIT").length, 7, "at most 7 minority agents (plus risk when present)");
  assert.equal(validateOpening({ agent: "h1", stance: "WAIT", confidence: 0.5, claim: "refs: h1.decision" }, "h1").valid, false, "natural language only");
  assert.equal(validateRebuttal({ agent: "risk", stance: "WAIT", confidence: 0.5, rebuts: ["risk"], argument: "No." }, "risk", ["risk", "h1"]).valid, false, "an agent that keeps its stance never rebuts only itself");
  assert.equal(validateRebuttal({ agent: "risk", stance: "WAIT", confidence: 0.5, rebuts: ["ghost"], argument: "No." }, "risk", ["risk", "h1"]).valid, false, "rebuts must name a bus agent");
  assert.ok(Object.keys(DESK_AGENTS).every(k => DESK_AGENTS[k].role));
  const named = { agent: "risk", stance: "WAIT", confidence: 0.5, rebuts: ["H1 Desk"], argument: "The higher timeframe could flip.", metrics: ["the volatility of the chart"] };
  assert.equal(validateRebuttal(named, "risk", ["risk", "h1"]).valid, true, "a display name maps to its id");
  assert.deepEqual(named.rebuts, ["h1"]);
  const empty = { agent: "risk", stance: "WAIT", confidence: 0.5, rebuts: [], argument: "Nothing to rebut, but a volatility spike would invalidate waiting.", metrics: ["the volatility of the chart"] };
  assert.equal(validateRebuttal(empty, "risk", ["risk", "h1"]).valid, false, "a split room needs named targets");
  assert.equal(validateRebuttal(empty, "risk", ["risk", "h1"], { unanimous: true }).valid, true, "a unanimous room lets the Risk Manager stress-test without a target");

  // A dissenter persuaded by the bus concedes: production wrote rebuts ["news"] (itself) or [] when
  // the News Analyst dropped SELL for WAIT, and the concession was lost as rebuts_invalid.
  const bus = ["h1", "news", "risk"];
  const selfRebut = { agent: "news", stance: "WAIT", confidence: 0.55, rebuts: ["news"], argument: "My bearish read stands, but the H1 decision is WAIT, so I drop my SELL and stay flat.", metrics: ["the volatility of the chart"] };
  assert.equal(validateRebuttal(selfRebut, "news", bus, { ownStance: "SELL" }).valid, true, "changing stance is a concession");
  assert.deepEqual(selfRebut.rebuts, []);
  assert.equal(selfRebut.conceded, true);
  const noTarget = { agent: "news", stance: "WAIT", confidence: 0.55, rebuts: [], argument: "I drop my SELL and stay flat until the H1 chain confirms.", metrics: ["the volatility of the chart"] };
  assert.equal(validateRebuttal(noTarget, "news", bus, { ownStance: "SELL" }).valid, true);
  const kept = { agent: "news", stance: "SELL", confidence: 0.6, rebuts: ["news"], argument: "I keep my SELL: the dollar bid is real.", metrics: ["the volatility of the chart"] };
  assert.equal(validateRebuttal(kept, "news", bus, { ownStance: "SELL" }).valid, false, "keeping the stance still needs a named target");
  const mixed = { agent: "news", stance: "WAIT", confidence: 0.55, rebuts: ["news", "Risk Manager"], argument: "The Risk Manager is right about volatility, so I move to WAIT.", metrics: ["the volatility of the chart"] };
  assert.equal(validateRebuttal(mixed, "news", bus, { ownStance: "SELL" }).valid, true, "its own id beside real targets is dropped");
  assert.deepEqual(mixed.rebuts, ["risk"]);
  assert.equal(mixed.conceded, true);
  assert.equal(validateRebuttal({ ...noTarget, rebuts: ["ghost"] }, "news", bus, { ownStance: "SELL" }).valid, false, "an unknown agent is still invalid");
});

test("TLDR for the right panel: the H1 decision (no bus consensus since its retirement) and the latest news thread", async () => {
  const e = env(fakeAI());
  e.DB.raw.prepare("INSERT INTO bus_messages (run_id, candle_key, round, agent, ts, insight, confidence, status) VALUES ('r', ?, 3, 'moderator', '1', ?, 0.5, 'ok')").run(H1_KEY, JSON.stringify({ stance: "WAIT", summary: "Both agents wait." }));
  const t = await readTldr(e.DB);
  assert.deepEqual([t.h1.decision, t.h1.consensus], ["WAIT", null], "a stored bus row is no longer read");
  assert.match(t.h1.tldr, /GMI blocks/);
  assert.equal(t.news, null);
});

test("a moderator that names agents by their ids is read with their names; a fourth reason is dropped (preview-e2e 2026-11-07, gpt-oss-120b)", async () => {
  const { validateConclusion, agentIdsToNames } = await import("../src/war-room.mjs");
  const o = { stance: "WAIT", bias: "NEUTRAL", confidence: 0.6, summary: "The room waits: trade_management sees no ready setup.", reasons: ["kinetic_engine reads an orderly regime.", "No entry is confirmed.", "Volatility is normal.", "A fourth reason."], dissent: [] };
  const r = validateConclusion(o, "WAIT", ["trade_management", "kinetic_engine", "risk"]);
  assert.equal(r.valid, true, JSON.stringify(r.errors));
  assert.match(o.summary, /Trade Management sees no ready setup/);
  assert.equal(o.reasons.length, 3);
  assert.match(o.reasons[0], /^Kinetic Engine/);
  assert.equal(agentIdsToNames({ summary: "per h1.decision_field" }, ["risk"]).summary, "per h1.decision_field", "other code-like text is untouched (and still rejected)");
});

test("P7: the Live War Room moderator gets the crowd line; the room carries it and the agents' records", async () => {
  const ai = fakeAI({ stances: { kinetic_engine: "SELL" } });
  const e = env(ai);
  await runWarRoomBar(e, task());
  const moderator = ai.calls.find(c => /moderator of the XAUUSD Live War Room/.test(c.request.messages[0].content));
  assert.match(moderator.request.messages.map(m => m.content).join("\n"), /CROWD LINE \(deterministic:/);
  const room = await readWarRoom(e.DB);
  assert.equal(room.crowd.agents, 5);
  assert.equal(room.crowd.stances.SELL, 1);
  assert.ok(room.reputation.moderator && room.reputation.risk);
});

test("an opening that talks about calibration gets one soft correction; it is never rejected for it", async () => {
  const ai = fakeAI();
  const run0 = ai.run;
  const asked = new Map();
  ai.run = async (model, request) => {
    const user = request.messages[1].content;
    const agent = (user.match(/Required JSON: \{"agent":"(\w+)"/) || [])[1];
    const isOpening = !/moderator of the XAUUSD Live War Room|Consensus Discussion/.test(request.messages[0].content);
    if (isOpening && (agent === "technical" || agent === "risk")) {
      const n = (asked.get(agent) || 0) + 1;
      asked.set(agent, n);
      if (n === 2) assert.match(request.messages.at(-1).content, /never mention it/);
      // technical fixes its wording on the correction; risk keeps talking about parity.
      const claim = n === 1 || agent === "risk" ? "My data is parity-verified and shows no trigger." : "My data shows no trigger on this candle.";
      return { choices: [{ message: { content: JSON.stringify({ agent, stance: "WAIT", confidence: 0.5, claim, metrics: ["the closed 15m candles"] }) }, finish_reason: "stop" }], usage: { total_tokens: 50 } };
    }
    return run0(model, request);
  };
  const e = env(ai);
  await runWarRoomBar(e, task());
  const room = await readWarRoom(e.DB);
  assert.equal(asked.get("technical"), 2);
  assert.equal(asked.get("risk"), 2, "one correction only");
  const technical = room.openings.find((o) => o.id === "technical"), risk = room.openings.find((o) => o.id === "risk");
  assert.equal(technical.status, "ok");
  assert.equal(technical.claim, "My data shows no trigger on this candle.", "the corrected wording is kept");
  assert.equal(risk.status, "ok", "never rejected for calibration talk");
  assert.match(risk.claim, /parity-verified/, "the first valid answer is kept when the correction fails");
});

test("rebuttal targets match an agent's id or display name in any spelling (production 2026-11-09: rebuts_invalid)", async () => {
  const { normalizeRebuts } = await import("../src/war-room.mjs");
  const bus = ["aegis_footprint", "macro_aether", "kinetic_engine", "risk"];
  assert.deepEqual(normalizeRebuts(["aegis_footprint_matrix", "macro_aether_sensors", "the kinetic_engine", "Kinetic Engine (TVA)", "unknown"], bus), ["aegis_footprint", "macro_aether", "kinetic_engine", "kinetic_engine", "unknown"]);
});

test("the sweep's missed room: meets from the cached 5m series when the 5m context never came; once; never too early or on the weekend", async () => {
  const { runMissedWarRoom, MISSED_ROOM_AFTER_MS } = await import("../src/war-room.mjs");
  const { m5ContextFromSeries } = await import("../src/agent-threads.mjs");
  resetThreadSchemaCacheForTests();
  // BAR is Thursday 2026-11-05 14:45; the cached 5m series holds the closed bars up to it, no context.
  const candles = Array.from({ length: 12 }, (_, i) => { const close = Date.parse(BAR) - (11 - i) * 300_000; return { open_time: new Date(close - 300_000).toISOString(), close_time: new Date(close).toISOString(), open: 4100 + i, high: 4103 + i, low: 4098 + i, close: 4101 + i, volume: 10 }; });
  const e = env(fakeAI());
  await e.SIGNAL_CACHE.put("market-data:v2:series:OANDA:XAUUSD|5m", JSON.stringify({ candles }));
  const ctx = await m5ContextFromSeries(e.SIGNAL_CACHE, BAR);
  assert.equal(ctx.recent_bars.length, 12);
  assert.deepEqual([ctx.buy_confirmed, ctx.sell_confirmed, ctx.bias], [false, false, null], "no confirmation is claimed from bare bars");
  assert.equal(await m5ContextFromSeries(e.SIGNAL_CACHE, "2026-11-05T15:00:00.000Z"), null, "the bar is not cached yet");
  const now = Date.parse(BAR) + MISSED_ROOM_AFTER_MS + 60_000;
  assert.deepEqual(await runMissedWarRoom(e, { now: Date.parse(BAR) + 60_000 }), { status: "too_soon" });
  const r = await runMissedWarRoom(e, { now, clock: () => now });
  assert.equal(r.status, "ran", JSON.stringify(r));
  assert.equal(r.result.status, "complete", JSON.stringify(r.result));
  assert.equal((await readWarRoom(e.DB, { barTime: BAR })).conclusion.status, "ok", "the room concluded");
  assert.equal((await runMissedWarRoom(e, { now, clock: () => now })).status, "already_started", "never twice");
  assert.deepEqual(await runMissedWarRoom(e, { now: Date.parse("2026-11-07T12:10:00Z") }), { status: "market_closed" });
  // Without cached bars for the bar either, nothing meets.
  resetThreadSchemaCacheForTests();
  const empty = env(fakeAI());
  assert.equal((await runMissedWarRoom(empty, { now, clock: () => now })).result.status, "no_m5_bars");
});

test("an agent promoted to the metric opening (owner 2026-11-19, Order Blocks) opens live from the metric prompt; its readings are the claim", async () => {
  const base = fakeAI({ stances: { technical: "SELL" } });
  const ai = {
    calls: base.calls,
    run: async (model, request) => {
      if (/Answer with metric readings only/.test(request.messages[0].content)) {
        base.calls.push({ model, request });
        const content = { stance: "SELL", confidence: 0.62, metrics: [{ id: "hud.theta", value: 43, reading: "theta_high", implication: "bearish", weight: 0.6 }, { id: "hud.entropy", value: 0.86, reading: "entropy>0.8", implication: "neutral", weight: 0.4 }], invalidation: null };
        return { choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }], usage: { total_tokens: 60 } };
      }
      return base.run(model, request);
    }
  };
  const e = env(ai, { METRIC_LIVE: "kinetic_engine" });
  assert.equal((await runWarRoomBar(e, task())).status, "complete");
  const room = await readWarRoom(e.DB);
  const k = room.openings.find((o) => o.id === "kinetic_engine");
  assert.equal(k.status, "ok");
  assert.equal(k.stance, "SELL");
  assert.equal(k.bias, "BEARISH", "the weighted implications lean bearish");
  assert.equal(k.claim, "My readings: theta high, bearish; entropy above 0.8, neutral.");
  assert.deepEqual(k.metrics, ["theta high, bearish", "entropy above 0.8, neutral"]);
  assert.ok(ai.calls.some((c) => /Answer with metric readings only/.test(c.request.messages[0].content) && /Kinetic/.test(c.request.messages[0].content)), "the tested prompt, with the agent's role line");
  // The other agents keep the prose opening.
  assert.ok(room.openings.filter((o) => o.id !== "kinetic_engine").every((o) => o.claim === "My own data supports waiting for the next candle."));
  // METRIC_LIVE off: everyone on prose.
  resetThreadSchemaCacheForTests();
  const ai2 = fakeAI();
  const e2 = env(ai2, { METRIC_LIVE: "off" });
  await runWarRoomBar(e2, task());
  assert.ok(!ai2.calls.some((c) => /Answer with metric readings only/.test(c.request.messages[0].content)));
});


test("AU1B-1..4 warRoomMaxRebuttals bounds [0..8] and caps 15m rebuttals cleanly", async () => {
  const { readFileSync } = await import("node:fs");
  const { warRoomMaxRebuttals } = await import("../src/war-room.mjs");
  assert.equal(warRoomMaxRebuttals({}), 8);
  assert.equal(warRoomMaxRebuttals({ WAR_ROOM_MAX_REBUTTALS: "4" }), 4);
  assert.equal(warRoomMaxRebuttals({ WAR_ROOM_MAX_REBUTTALS: "0" }), 0);
  assert.equal(warRoomMaxRebuttals({ WAR_ROOM_MAX_REBUTTALS: "12" }), 8, "clamped to max 8");
  assert.equal(warRoomMaxRebuttals({ WAR_ROOM_MAX_REBUTTALS: "-2" }), 0, "clamped to min 0");
  assert.equal(warRoomMaxRebuttals({ WAR_ROOM_MAX_REBUTTALS: "bad" }), 8);

  const openings = [
    { agent: "a", stance: "BUY", bias: "BULLISH", confidence: 0.9 },
    { agent: "b", stance: "BUY", bias: "BULLISH", confidence: 0.7 },
    { agent: "c", stance: "BUY", bias: "BULLISH", confidence: 0.5 },
    { agent: "d", stance: "WAIT", bias: "BEARISH", confidence: 0.85 },
    { agent: "e", stance: "WAIT", bias: "BEARISH", confidence: 0.6 },
    { agent: "risk", stance: "WAIT", bias: "BEARISH", confidence: 0.8 }
  ];
  assert.deepEqual(selectRebutters(openings, "WAIT", 4, { bias: "BEARISH" }), ["a", "b", "d", "risk"], "top 2 dissenters + strongest defender + risk");

  resetThreadSchemaCacheForTests();
  const twoDissents = { stances: { kinetic_engine: "SELL", technical: "SELL" } };
  const r8 = await runWarRoomBar(env(fakeAI(twoDissents)), task());
  assert.equal(r8.rebuttals, 3, "default uncapped runs both dissenters + risk (3)");
  resetThreadSchemaCacheForTests();
  const r2 = await runWarRoomBar(env(fakeAI(twoDissents), { WAR_ROOM_MAX_REBUTTALS: "2" }), task());
  assert.equal(r2.rebuttals, 2, "WAR_ROOM_MAX_REBUTTALS=2 caps runWarRoomBar rebuttals to 2");

  resetThreadSchemaCacheForTests();
  const e0 = env(fakeAI(twoDissents), { WAR_ROOM_MAX_REBUTTALS: "0" });
  const r0 = await runWarRoomBar(e0, task());
  assert.equal(r0.rebuttals, 0);

  const cfg = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(cfg, /"WAR_ROOM_MAX_REBUTTALS": "3"/);
});

// CL1 PR3 (owner 2026-12-03): the war room's openings in the Claude Haiku shadow, beside the CL1 conclusion. The Messages
// API is stubbed behind globalThis.fetch (test/support/claude-fetch-stub.mjs).
const CLAUDE_WR_CONCLUSION = { stance: "WAIT", confidence: 0.6, summary: "Stay flat: the flush has no confirmation and the higher timeframe still says wait.", reasons: ["The 5m read gives no trigger."], dissent: [], metrics: ["the closed 15m candles"] };
const claudeWrAnswer = (body) => {
  const text = requestText(body);
  if (/moderator of the XAUUSD Live War Room/.test(text)) return CLAUDE_WR_CONCLUSION;
  const agent = (text.match(/Required JSON: \{"agent":"(\w+)"/) || [])[1];
  return { agent, stance: "WAIT", confidence: 0.3, claim: "My own data supports waiting for the next candle.", metrics: ["my own readings of this chart"] };
};
const freshSchemas = () => { resetThreadSchemaCacheForTests(); resetAiUsageSchemaCacheForTests(); resetClaudeShadowSchemaForTests(); };
const runJob = async (r) => (typeof r?.shadow_job === "function" ? r.shadow_job() : null);

test("CL3-WR1 the sampled openings are asked once each after the room, with their live prompts, thinking off; the room's result is untouched", async () => {
  freshSchemas();
  const ai = fakeAI();
  const e = env(ai, { CLAUDE_SHADOW: "shadow", ANTHROPIC_API_KEY: FAKE_CLAUDE_KEY });
  const stub = stubClaudeFetch(async (body) => {
    const row = await e.DB.prepare("SELECT status FROM agent_thread_messages WHERE step = 'conclusion'").first();
    assert.equal(row?.status, "ok", "the shadow runs only after the live conclusion is stored");
    return claudeWrAnswer(body);
  });
  try {
    const r = await runWarRoomBar(e, task());
    assert.equal(r.status, "complete");
    assert.equal(stub.seen.length, 0, "nothing is asked while the room runs");
    const shadow = await runJob(r);
    assert.equal(shadow.claude.status, "ok", "the CL1 conclusion shadow is unchanged");
    const roster = ["news", "technical", "risk", "kinetic_engine", "fabio_amt"];
    const sampled = roster.filter((a) => claudeOpeningSampled(a, Date.parse(BAR), 900_000));
    assert.ok(sampled.length > 0, "this bar samples some seats");
    assert.equal(shadow.claude_openings.sampled, sampled.length);
    const asked = Math.min(sampled.length, CLAUDE_OPENINGS_PER_RUN);
    const seatReqs = stub.seen.filter((s) => !/moderator of the XAUUSD Live War Room/.test(requestText(s.body)));
    assert.equal(seatReqs.length, asked);
    for (const s of seatReqs) {
      const agent = (requestText(s.body).match(/Required JSON: \{"agent":"(\w+)"/) || [])[1];
      const live = ai.calls.find((c) => !/Consensus Discussion|moderator/.test(c.request.messages[0].content) && c.request.messages[1].content.includes(`"agent":"${agent}"`));
      assert.equal(s.body.system[0].text, live.request.messages[0].content, `${agent}: the live opening's own prompt`);
      assert.deepEqual([s.body.thinking, s.body.output_config.effort], [{ type: "disabled" }, "low"]);
      assert.equal(outboundBlock(e, [{ role: "system", content: requestText(s.body) }]), null, "no account key or secret leaves");
    }
    const rows = e.DB.raw.prepare("SELECT candle_key, status, stance, live_stance, agree FROM claude_shadow_outputs WHERE role = 'war_room_opening'").all();
    assert.equal(rows.length, sampled.length);
    assert.ok(rows.filter((x) => x.status === "ok").every((x) => x.stance === "WAIT" && x.live_stance === "WAIT" && x.agree === 1));
    const before = stub.seen.length;
    await runJob(r);
    assert.equal(stub.seen.length, before, "nothing is asked twice");
  } finally { stub.restore(); }
});

test("CL3-WR2 switch off or the cap reached: no call; a Claude failure never reaches the room", async () => {
  const stub = stubClaudeFetch(() => ({ __error: true, status: 500 }));
  try {
    freshSchemas();
    const off = env(fakeAI(), { ANTHROPIC_API_KEY: FAKE_CLAUDE_KEY });
    const rOff = await runWarRoomBar(off, task());
    const sOff = await runJob(rOff);
    assert.ok(!sOff || (!("claude" in sOff) && !("claude_openings" in sOff)), "no Claude job when CLAUDE_SHADOW is off");
    freshSchemas();
    const capped = env(fakeAI(), { CLAUDE_SHADOW: "shadow", ANTHROPIC_API_KEY: FAKE_CLAUDE_KEY });
    await recordAiUsage(capped.DB, { source: "claude:war_room_conclusion", model: CLAUDE_METER_MODEL, prompt: 1, completion: 1, usdMicros: 550_000, now: Date.now() });
    const sCap = await runJob(await runWarRoomBar(capped, task()));
    assert.equal(sCap.claude.status, "cap_reached");
    assert.ok(Object.values(sCap.claude_openings.results).every((x) => x.status === "cap_reached"));
    assert.equal(stub.seen.length, 0, "no call behind the switch or the cap");
    freshSchemas();
    const failing = env(fakeAI(), { CLAUDE_SHADOW: "shadow", ANTHROPIC_API_KEY: FAKE_CLAUDE_KEY });
    const rFail = await runWarRoomBar(failing, task());
    assert.deepEqual(rFail, rOff, "the room's result does not depend on the shadow");
    const sFail = await runJob(rFail);
    assert.equal(sFail.claude.status, "agent_failed");
    assert.ok(Object.values(sFail.claude_openings.results).every((x) => x.status === "agent_failed"));
    const msgs = (db) => db.raw.prepare("SELECT step, status, stance FROM agent_thread_messages ORDER BY step").all();
    assert.deepEqual(msgs(failing.DB), msgs(off.DB), "the room's messages are untouched");
  } finally { stub.restore(); }
});
