import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  listThreads, readThread, readLive, buildMessageTree, validateRoomModerator,
  buildLiveRoomTask, liveRoomEnabled, resetThreadSchemaCacheForTests, ROOM_STANCES,
  isFifteenMinuteClose, buildFifteenMinuteCandles
  , hudEvidenceLines,
  threadInternals, liveEvidence, ensureThreadSchema
} from "../src/agent-threads.mjs";
import { BUS_DEFAULT_MODEL, BUS_DEFAULT_FALLBACK_MODEL, MODERATOR_DEFAULT_MODEL, MODERATOR_DEFAULT_FALLBACK_MODEL } from "../src/model-call.mjs";
// Per-role models (owner decision 2026-11-07): agents on the room agent model, the moderator on its own.
const modelsOf = (calls) => calls.map(c => c.model).sort();

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE ai_syntheses (id INTEGER PRIMARY KEY AUTOINCREMENT, candle_key TEXT NOT NULL, ticker TEXT, timeframe TEXT, timestamp TEXT, prophet_metrics TEXT, gmi_metrics TEXT, ai_analysis TEXT, ai_model TEXT)`);
  db.exec(`CREATE TABLE news_analyses (id INTEGER PRIMARY KEY AUTOINCREMENT, analysis_key TEXT NOT NULL UNIQUE, fetched_at TEXT NOT NULL, analyzed_at TEXT NOT NULL, article_count INTEGER NOT NULL, evidence_json TEXT NOT NULL, analyst_output TEXT NOT NULL, counselor_output TEXT NOT NULL, reasoner_output TEXT NOT NULL, recommendation_json TEXT NOT NULL)`);
  const wrap = (sql, params = []) => ({
    bind: (...args) => wrap(sql, args),
    run: async () => { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) })
  });
  return { prepare: (sql) => wrap(sql), raw: db };
}
function fakeKV(init = {}) {
  const m = new Map(Object.entries(init));
  return { map: m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, String(v)); } };
}

const NEWS_KEY = "news-abc";
const BAR = "2026-11-04T15:15:00.000Z"; // a 15m candle close

function seed(d1, decision = "WAIT") {
  d1.raw.prepare("INSERT INTO ai_syntheses (candle_key, ai_analysis, prophet_metrics, gmi_metrics) VALUES (?, ?, ?, ?)").run(
    "OANDA:XAUUSD:60:1793800800000",
    JSON.stringify({ decision: { decision, confidence: null }, evidence_fusion: { complete: false, missing_evidence: ["local_calculation:gmi"], validation_errors: [], local_calculations: {} } }),
    JSON.stringify({ prophet_r38: { direction: 1 }, prophet_r37_ssot: { direction: 1 } }),
    JSON.stringify({ verdict: 0, gate: 1 })
  );
  d1.raw.prepare("INSERT INTO news_analyses (analysis_key, fetched_at, analyzed_at, article_count, evidence_json, analyst_output, counselor_output, reasoner_output, recommendation_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    NEWS_KEY, "2026-11-04T15:00:00Z", "2026-11-04T15:02:00Z", 2,
    JSON.stringify({ articles: [{ title: "Fed holds rates" }, { title: "Dollar slips" }] }), "a", "c", "reasoner says wait",
    JSON.stringify({ stance: "WAIT_FOR_TECHNICAL_CONFIRMATION", confidence: 0.3 })
  );
}

function m5(extra = {}) {
  return JSON.stringify({ schema_version: "cryptophys.local-context.v1", trust_status: "informational_unverified", symbol: "OANDA:XAUUSD", timeframe: "5", candle_time: BAR, bias: "BULLISH", buy_confirmed: true, sell_confirmed: false, d_enc: 1, recent_bars: Array.from({ length: 12 }, (_, i) => ({ t: new Date(Date.parse(extra.candle_time || BAR) - (11 - i) * 300_000).toISOString(), o: 4000 + i, h: 4002 + i, l: 3999 + i, c: 4001 + i, v: 10 })), ...extra });
}

/** Chat Completions-shaped fake that answers each prompt from its "Required JSON" line. */
function fakeAI(override) {
  const calls = [];
  return {
    calls,
    run: async (model, request) => {
      calls.push({ model, request });
      const user = request.messages[1].content;
      const sys = request.messages[0].content;
      let content;
      if (override) {
        const o = await override({ model, request, n: calls.length, user, sys });
        if (o instanceof Error) throw o;
        if (o !== undefined) content = o;
      }
      if (content === undefined) {
        if (/moderator of a live/i.test(sys)) content = { stance: "HOLD", confidence: 0.5, summary: "Hold for now; H1 decision: WAIT." };
        else if (/moderator of an XAUUSD forum/i.test(sys)) content = { stance: "WAIT", confidence: 0.5, agreed: true, summary: "Both wait.", dissent: [] };
        else {
          const agent = (user.match(/Required JSON: \{"agent":"(\w+)"/) || [])[1];
          const round = /Round 2 of 2/.test(user) ? 2 : 1;
          const isRoom = /live XAUUSD trading room/.test(sys);
          content = isRoom
            ? { agent, stance: agent === "technical" ? "BUY" : "HOLD", confidence: 0.6, insight: `${agent} 5m read`, refs: ["m5.bias"], responds_to: agent === "risk" ? "technical" : null }
            : { agent, round, stance: "WAIT", confidence: 0.4, insight: `${agent} r${round}`, refs: ["post.headlines"], responds_to: round === 1 ? null : (agent === "news" ? "technical" : "news") };
        }
      }
      return { choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) }, finish_reason: "stop" }], usage: { total_tokens: 100 } };
    }
  };
}

function env(overrides = {}) {
  const d1 = fakeD1();
  seed(d1);
  return { DB: d1, AI: fakeAI(), SIGNAL_CACHE: fakeKV({ "context:m5:latest": m5() }), NEWS_THREADS_ENABLED: "true", LIVE_ROOM_ENABLED: "true", MULTI_AGENT_MAX_CALLS_PER_HOUR: "20", LIVE_ROOM_MAX_CALLS_PER_HOUR: "36", ...overrides };
}

test.beforeEach(() => resetThreadSchemaCacheForTests());

test("task builders are deterministic", () => {
  assert.equal(buildLiveRoomTask({ barTime: BAR }).event_id, `live_room:${BAR}`);
  assert.throws(() => buildLiveRoomTask({ barTime: "nope" }));
  assert.equal(liveRoomEnabled({}), false);
});

test("AU1 item 8 (owner 2026-11-28): the news thread is removed; no builder, runner or flag is left", async () => {
  const mod = await import("../src/agent-threads.mjs");
  for (const name of ["runNewsThread", "buildNewsThreadTask", "newsThreadsEnabled"]) assert.equal(mod[name], undefined, name);
});

// The legacy live room is retired (owner 2026-11-15): the shared step machinery (runStep: corrections, the
// moderator's fallback, budgets, retries) and the War Room's evidence (liveEvidence) are tested directly.
const STEP_SCHEMA = Object.freeze({ type: "object", additionalProperties: false, properties: { stance: { type: "string", enum: [...ROOM_STANCES] }, confidence: { type: "number" }, summary: { type: "string" } }, required: ["stance", "confidence", "summary"] });
async function moderatorStep(e, { thread = "live15m:2026-11-04", step = "moderator", budget = true } = {}) {
  await ensureThreadSchema(e.DB);
  return threadInternals.runStep(e, e.DB, { thread_id: thread, run_id: BAR, step, agent: "moderator", parent_id: null, bar_time: BAR }, {
    messages: [{ role: "system", content: "You are the moderator of a live XAUUSD trading room." }, { role: "user", content: "Give one consensus line." }],
    schemaName: "test_moderator", schema: STEP_SCHEMA, maxTokens: 100, effort: "low", deadline: Date.now() + 120_000, clock: () => Date.now(), runState: {},
    validate: (o) => validateRoomModerator(o, "WAIT"), toBody: (o) => ({ body: { summary: o.summary }, refs: [] }), budgetOk: async () => budget
  });
}

test("liveEvidence: the closed 15m candles, the 5m read and the H1 decision of the bar (the War Room's evidence)", async () => {
  const e = env();
  await ensureThreadSchema(e.DB);
  const { evidence, confirmations } = await liveEvidence(e, { bar_time: BAR }, BAR);
  assert.equal(evidence.m5.label, "UNVERIFIED 5m");
  assert.equal(evidence.m5.recent_bars.length, 12);
  assert.equal(evidence.h1.decision, "WAIT");
  assert.equal(evidence.m15.close_time, BAR);
  assert.equal(evidence.m15.candles.length, 4, "12 closed 5m bars make 4 closed 15m candles");
  assert.deepEqual(evidence.m15.candles.at(-1), { close_time: BAR, o: 4009, h: 4013, l: 4008, c: 4012, v: 30 });
  assert.equal(evidence.m5.role, "execution timing from the local lane");
  assert.match(evidence.h1.tradingview, /TradingView indicators/);
  assert.equal(confirmations.m5_prophet_r38.verified, false);
});

test("15m close detection and 15m candles from 5m bars", () => {
  assert.equal(isFifteenMinuteClose("2026-11-04T15:15:00.000Z"), true);
  assert.equal(isFifteenMinuteClose("2026-11-04T16:00:00.000Z"), true);
  assert.equal(isFifteenMinuteClose("2026-11-04T15:20:00.000Z"), false);
  assert.equal(isFifteenMinuteClose("not a time"), false);
  const bar = (t, o, h, l, c, v) => ({ t, o, h, l, c, v });
  const candles = buildFifteenMinuteCandles([
    bar("2026-11-04T15:05:00.000Z", 1, 5, 0, 2, 1), // incomplete 15:15 candle (only two bars)
    bar("2026-11-04T15:10:00.000Z", 2, 3, 1, 2, 1),
    bar("2026-11-04T15:20:00.000Z", 10, 12, 9, 11, 2),
    bar("2026-11-04T15:25:00.000Z", 11, 15, 10, 14, 3),
    bar("2026-11-04T15:30:00.000Z", 14, 14, 8, 9, null)
  ]);
  assert.deepEqual(candles, [{ close_time: "2026-11-04T15:30:00.000Z", o: 10, h: 15, l: 8, c: 9, v: null }]);
});

test("liveEvidence uses the context carried by the task (no KV dependency)", async () => {
  const e = env({ SIGNAL_CACHE: fakeKV({}) });
  const task = buildLiveRoomTask({ barTime: BAR, context: JSON.parse(m5()) });
  await ensureThreadSchema(e.DB);
  const live = await liveEvidence(e, task, BAR);
  assert.equal(live.evidence.m5.bar_time, BAR);
  assert.equal(e.AI.calls.length, 0);
});

test("liveEvidence retries while the 5m context is not visible yet", async () => {
  const e = env({ SIGNAL_CACHE: fakeKV({}) });
  await assert.rejects(() => liveEvidence(e, { bar_time: BAR }, BAR), /not visible yet/);
  const e2 = env({ SIGNAL_CACHE: fakeKV({ "context:m5:latest": m5({ candle_time: "2026-11-04T15:00:00.000Z" }) }) });
  await assert.rejects(() => liveEvidence(e2, { bar_time: BAR }, BAR), /not visible yet/);
});

test("liveEvidence ignores a stale bar; a step without budget is stored as budget_exhausted and makes no call (fail closed)", async () => {
  const e = env();
  assert.equal((await liveEvidence(e, { bar_time: "2026-11-04T14:00:00.000Z" }, "2026-11-04T14:00:00.000Z")).status, "stale_bar");
  const msg = await moderatorStep(e, { budget: false });
  assert.equal(msg.status, "budget_exhausted");
  assert.equal(e.AI.calls.length, 0);
});

test("room moderator must name the H1 decision when it disagrees", () => {
  assert.equal(validateRoomModerator({ stance: "BUY", confidence: 0.6, summary: "Momentum is up." }, "WAIT").valid, false);
  assert.equal(validateRoomModerator({ stance: "BUY", confidence: 0.6, summary: "5m leans long but H1 decision: WAIT." }, "WAIT").valid, true);
  assert.equal(validateRoomModerator({ stance: "WAIT", confidence: 0.6, summary: "Stay flat." }, "WAIT").valid, true);
  assert.ok(validateRoomModerator({ stance: "LONG", confidence: 2, summary: "x" }, "WAIT").errors.includes("stance_invalid"));
});

test("an invalid moderator answer is stored as invalid_output", async () => {
  const e = env({ AI: fakeAI(() => ({ stance: "BUY", confidence: 0.7, summary: "Go long." })) });
  const msg = await moderatorStep(e);
  assert.equal(msg.status, "invalid_output");
  assert.ok(msg.errors.includes("h1_reference_missing"));
});

test("readLive pages forward with since", async () => {
  const e = env();
  await moderatorStep(e, { step: "technical" });
  await moderatorStep(e, { step: "moderator" });
  const all = await readLive(e.DB, {});
  assert.equal(all.length, 2);
  const newer = await readLive(e.DB, { since: all[0].id });
  assert.deepEqual(newer.map((m) => m.id), [all[1].id]);
});
test("buildMessageTree nests replies under their parent", () => {
  const tree = buildMessageTree([{ id: 1, parent_id: null }, { id: 2, parent_id: 1 }, { id: 3, parent_id: 2 }, { id: 4, parent_id: 99 }]);
  assert.deepEqual(tree.map(m => m.id), [1, 4]);
  assert.equal(tree[0].replies[0].replies[0].id, 3);
});

import { listH1Threads, readH1Thread } from "../src/agent-threads.mjs";

test("H1 threads (Threads 1H) show the decision and the HUD agents; the retired bus's rows are not read (owner 2026-11-15)", async () => {
  const d1 = fakeD1();
  seed(d1);
  const { ensureThreadSchema } = await import("../src/agent-threads.mjs");
  await ensureThreadSchema(d1);
  const key = "OANDA:XAUUSD:60:1793800800000";
  // A stored bus row (a database that still holds the table, before migration 0023): never read.
  d1.raw.exec("CREATE TABLE bus_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, candle_key TEXT, round INTEGER, agent TEXT, ts TEXT, insight TEXT, confidence REAL, model TEXT, status TEXT)");
  d1.raw.prepare("INSERT INTO bus_messages (run_id, candle_key, round, agent, ts, insight, confidence, model, status) VALUES ('run1', ?, 3, 'moderator', '2026-11-04T15:00:30Z', '{\"stance\":\"BUY\"}', 0.5, 'm', 'ok')").run("OANDA:XAUUSD:60:1");
  d1.raw.prepare("INSERT INTO agent_threads (id, kind, ref_key, title, post_json, created_at, updated_at) VALUES (?, 'hud1h', ?, 'HUD agents', '{}', '2026-11-04T15:00:10Z', '2026-11-04T15:00:10Z')").run("hud1h:" + key, key);
  const msg = d1.raw.prepare("INSERT INTO agent_thread_messages (thread_id, run_id, step, agent, ts, stance, confidence, body_json, status) VALUES (?, ?, ?, ?, '2026-11-04T15:00:20Z', ?, 0.5, ?, 'ok')");
  msg.run("hud1h:" + key, key, "hud:prophet", "prophet", "WAIT", JSON.stringify({ insight: "No confirmed setup." }));
  msg.run("hud1h:" + key, key, "moderator", "moderator", "WAIT", JSON.stringify({ summary: "Stand aside." }));
  const list = await listH1Threads(d1, {});
  assert.equal(list.length, 1);
  assert.equal(list[0].id, `h1:${key}`);
  assert.equal(list[0].consensus, "WAIT");
  assert.equal(list[0].reply_count, 2);
  assert.match(list[0].title, /^H1 candle 2026-11-04 14:00 UTC · decision WAIT$/);
  assert.match(list[0].post.tradingview.summary, /TradingView indicators/);
  const t = await readH1Thread(d1, key);
  assert.deepEqual(t.messages, [], "no bus replies");
  assert.deepEqual(t.hud_agents.map((m) => m.step), ["hud:prophet", "moderator"]);
  assert.match(t.post.reasoning, /^No trade for this candle/);
  assert.deepEqual(t.post.tradingview.lines.map(l => l.source), ["Prophet", "GMI v12.70"]);
  assert.equal(await readH1Thread(d1, "OANDA:XAUUSD:60:1"), null, "a candle with only a bus row has no thread");
});

test("an answer that only fails the natural-language rule gets one correction, counted in the budget", async () => {
  const codeLike = { stance: "WAIT", confidence: 0.6, summary: "H1 decision: WAIT because h1.decision says so." };
  const fixed = { stance: "WAIT", confidence: 0.6, summary: "H1 decision: WAIT. The hourly picture says stand aside." };
  const e = env({ AI: fakeAI(({ request }) => (request.messages.length > 2 ? fixed : codeLike)) });
  const mod = await moderatorStep(e);
  assert.equal(e.AI.calls.length, 2, "the answer and one correction");
  const correction = e.AI.calls[1].request.messages;
  assert.equal(correction.at(-2).role, "assistant");
  assert.match(correction.at(-1).content, /reads like code/);
  assert.equal(mod.status, "ok");
  assert.equal(mod.summary, fixed.summary);
  assert.equal(mod.corrections, 1);
  const n = e.DB.raw.prepare("SELECT SUM(1 + COALESCE(fallback_used, 0) + COALESCE(json_extract(body_json, '$.corrections'), 0)) AS n FROM agent_thread_messages").get().n;
  assert.equal(n, 2, "the hourly budget counts the correction call");
});

test("a correction that still reads like code stays invalid_output; schema errors get no correction", async () => {
  const codeLike = { stance: "WAIT", confidence: 0.6, summary: "H1 decision: WAIT per h1.decision." };
  const e = env({ AI: fakeAI(() => codeLike) });
  const mod = await moderatorStep(e);
  assert.equal(mod.status, "invalid_output");
  assert.equal(mod.corrections, 2, "one correction, then one answer from the moderator's fallback model");
  assert.deepEqual(e.AI.calls.map(c => c.model), [MODERATOR_DEFAULT_MODEL, MODERATOR_DEFAULT_MODEL, MODERATOR_DEFAULT_FALLBACK_MODEL]);

  resetThreadSchemaCacheForTests();
  const e2 = env({ AI: fakeAI(() => ({ stance: "LONG", confidence: 0.6, summary: "Plain words." })) });
  await moderatorStep(e2);
  assert.deepEqual(e2.AI.calls.map(c => c.model), [MODERATOR_DEFAULT_MODEL, MODERATOR_DEFAULT_FALLBACK_MODEL], "a schema error gets no correction, only the moderator's fallback model once");
});

// C0 step 4: the 5m read is VERIFIED only while prophet_m5 and gmi_m5 are trusted. Since parity removal S1
// (owner 2026-11-26) trust is the frozen table (src/trusted-identities.mjs): a record carrying a frozen
// 5m identity is trusted, one with any other hashes is not, whatever the registry holds.
async function seedVerifiedM5(e, { approve = true, prophet = approve, gmi = approve, registry = null } = {}) {
  const { ensureSchema, registerIdentity, identityOf, resetSchemaCacheForTests } = await import("../src/parity-registry.mjs");
  const { TRUSTED_IDENTITIES } = await import("../src/trusted-identities.mjs");
  resetSchemaCacheForTests();
  const H = (c) => c.repeat(64);
  const frozen = (engine) => TRUSTED_IDENTITIES.find((t) => t.engine === engine);
  const hashes = (engine, trusted, fallback) => (trusted ? { source_hash: frozen(engine).source_hash, implementation_hash: frozen(engine).implementation_hash } : fallback);
  const key = `OANDA:XAUUSD:5:${Date.parse(BAR) - 300_000}`;
  const base = { schema_version: "cryptophys.local-calculation.v1", symbol: "OANDA:XAUUSD", timeframe: "5", candle_key: key };
  const records = {
    prophet: { ...base, engine: "prophet", provenance: hashes("prophet_m5", prophet, { source_hash: H("a"), implementation_hash: H("5") }), values: { comparable: {
      prophet_r38: { direction: -1, buy_confirmed: false, sell_confirmed: true, buy_high_quality: false, sell_high_quality: false, t_enc: 0, d_enc: -1, structure_subtype: 1 },
      prophet_r37_ssot: { direction: -1, d_enc: -1, b_enc: 0, structure_subtype: 1, bull_event: false, bear_event: true } } } },
    gmi: { ...base, engine: "gmi", provenance: hashes("gmi_m5", gmi, { source_hash: H("b"), implementation_hash: H("6") }), values: { comparable: {
      gmi_v12_70: { verdict: -3, gate: 2, gmi_dir: -1, prophet_dir: -1, conflict: false } } } }
  };
  e.WEBHOOK_BUFFER = fakeKV(Object.fromEntries(Object.entries(records).map(([engine, r]) => [`localcalc-observed:${key}:${engine}`, JSON.stringify(r)])));
  await ensureSchema(e.DB);
  for (const r of Object.values(records)) await registerIdentity(e.DB, identityOf(r));
  if (registry) e.DB.raw.prepare(`UPDATE engine_parity_registry SET status = '${registry}' WHERE engine IN ('prophet_m5', 'gmi_m5')`).run();
  return key;
}

test("liveEvidence labels the 5m read VERIFIED 5m only while the 5m implementations are trusted (the frozen table)", async () => {
  const e = env();
  await seedVerifiedM5(e);
  await ensureThreadSchema(e.DB);
  const { evidence } = await liveEvidence(e, { bar_time: BAR }, BAR);
  assert.equal(evidence.m5.label, "VERIFIED 5m");
  assert.equal(evidence.m5.trust_status, "approved_by_parity");
  assert.equal(evidence.m5.bias, "bearish", "the verified read replaces the unverified BULLISH context");
  assert.match(evidence.m5.reading.summary, /verified 5m indicators/);
  assert.equal(evidence.m5.reading.lines.length, 2, "Prophet (R38 and R37 as one) and GMI");
  assert.equal(evidence.m5.recent_bars.length, 12);
});

test("liveEvidence keeps UNVERIFIED 5m for identities outside the frozen table, even when the registry approves them", async () => {
  const e = env();
  await seedVerifiedM5(e, { approve: false, registry: "approved" });
  await ensureThreadSchema(e.DB);
  const { evidence } = await liveEvidence(e, { bar_time: BAR }, BAR);
  assert.equal(evidence.m5.label, "UNVERIFIED 5m");
  assert.equal(evidence.m5.bias, "BULLISH");
});

test("a frozen 5m identity stays trusted whatever the registry says; an H1 identity never verifies a 5m record", async () => {
  const { verifiedM5Reading, m5ParityApproved } = await import("../src/m5-verification.mjs");
  const { TRUSTED_IDENTITIES } = await import("../src/trusted-identities.mjs");
  const e = env();
  await seedVerifiedM5(e, { registry: "revoked" });
  assert.equal((await verifiedM5Reading(e, BAR)).verified, true, "the registry's revocation no longer reads as trust");
  assert.equal(await m5ParityApproved(e.DB), true);
  assert.equal(await m5ParityApproved(e.DB, TRUSTED_IDENTITIES.filter((t) => !t.engine.endsWith("_m5"))), false, "only H1 and other charts in the table: not approved on 5m");
  const h1 = env();
  await seedVerifiedM5(h1, { approve: false });
  // The H1 identities' hashes on a 5m record are not the 5m identities.
  const key = `OANDA:XAUUSD:5:${Date.parse(BAR) - 300_000}`;
  for (const engine of ["prophet", "gmi"]) {
    const r = JSON.parse(await h1.WEBHOOK_BUFFER.get(`localcalc-observed:${key}:${engine}`));
    const t = TRUSTED_IDENTITIES.find((x) => x.engine === engine);
    r.provenance = { source_hash: t.source_hash, implementation_hash: t.implementation_hash };
    await h1.WEBHOOK_BUFFER.put(`localcalc-observed:${key}:${engine}`, JSON.stringify(r));
  }
  assert.equal((await verifiedM5Reading(h1, BAR)).reason, "m5_parity_not_approved");
  assert.equal((await verifiedM5Reading(e, "2026-11-04T15:10:00.000Z")).reason, "no_local_5m_record");
});

test("the 5m trigger needs the Prophet 5m trust only: an untrusted GMI 5m leaves the reading unverified, not the confirmation", async () => {
  const { verifiedM5Reading, verifiedM5Confirmation } = await import("../src/m5-verification.mjs");
  const none = env();
  await seedVerifiedM5(none, { approve: false });
  assert.equal((await verifiedM5Confirmation(none, BAR)).reason, "prophet_m5_parity_not_approved");
  const e = env();
  await seedVerifiedM5(e, { prophet: true, gmi: false });
  assert.equal((await verifiedM5Confirmation(e, BAR)).verified, true, "production 2026-11-09: gmi_m5 revoked, prophet_m5 approved");
  assert.equal((await verifiedM5Reading(e, BAR)).verified, false, "the combined reading still needs both");
  assert.equal((await verifiedM5Confirmation(e, "2026-11-04T15:10:00.000Z")).reason, "no_local_5m_record");
});

// ---------------------------------------------------------------- HUD agents (Phase C5)
test("schemas without refs never ask for refs", async () => {
  // preview-e2e (#95): told to back claims with refs but given no refs field, a moderator wrote the paths
  // into its summary and failed the natural-language check. The rooms' moderators use RULES_NO_REFS.
  assert.doesNotMatch(threadInternals.RULES_NO_REFS, /Back every claim with refs/);
  assert.match(threadInternals.RULES_NO_REFS, /no refs field: never write refs, evidence paths/);
});

test("a retried step replaces its stored failure, keeps its id, and never overwrites an ok message", async () => {
  // preview-e2e (#95): a moderator failed once; every later retry spent a call and the INSERT OR IGNORE
  // kept the old invalid_output row forever.
  let broken = true;
  const e = env({ AI: fakeAI(() => (broken ? { stance: "WAIT", confidence: 0.5, summary: "Refs: h1.decision and agents[0].stance." } : { stance: "WAIT", confidence: 0.5, summary: "Both agents support waiting." })) });
  const row = () => e.DB.raw.prepare("SELECT id, status, ts FROM agent_thread_messages WHERE step = 'moderator'").get();
  const ok = await moderatorStep(e, { step: "technical" });
  assert.equal(ok.status, "invalid_output", "the same broken answer for the first step");
  broken = false;
  const okNow = await moderatorStep(e, { step: "technical" });
  assert.equal(okNow.status, "ok");
  const technicalTs = okNow.ts;
  broken = true;
  await moderatorStep(e);
  const failed = row();
  assert.equal(failed.status, "invalid_output");
  broken = false;
  await moderatorStep(e);
  const fixed = row();
  assert.equal(fixed.status, "ok", "the retry's valid answer is stored");
  assert.equal(fixed.id, failed.id, "the row keeps its id");
  broken = true;
  const again = await moderatorStep(e, { step: "technical" });
  assert.deepEqual([again.status, again.ts], ["ok", technicalTs], "an ok message is never rewritten");
  assert.equal(e.DB.raw.prepare("SELECT COUNT(*) AS n FROM agent_thread_messages WHERE step = 'moderator'").get().n, 1);
});

test("HUD evidence lines carry each statement's calibration tier", () => {
  assert.deepEqual(hudEvidenceLines({ lines: [{ text: "A.", verified: true }, { text: "B.", verified: false }, { text: "C.", derived: true }] }), ["Verified by parity: A.", "Not yet calibrated: B.", "Computed from verified bars: C."]);
});

test("clip ends at the last full sentence that fits, else at a word with an ellipsis; short text is untouched", async () => {
  const { threadInternals } = await import("../src/agent-threads.mjs");
  const { clip } = threadInternals;
  const text = "H1 decision: WAIT, and the room agrees. No confirmed buy or sell signal exists. We stay flat until the hourly chain confirms a direction.";
  assert.equal(clip(text, 400), text);
  assert.equal(clip(text, 120), "H1 decision: WAIT, and the room agrees. No confirmed buy or sell signal exists.", "production cut this mid-word as 'confirms a d'");
  assert.equal(clip("one long sentence without any full stop inside the limit at all", 30), "one long sentence without…");
  assert.ok(clip("x".repeat(50), 20).length <= 20);
  assert.equal(clip(null, 10), "");
});

test("the strategy reads the latest closed 5m bar: its confirmation counts only while verified, and its close is the price", async () => {
  const { liveM5Inputs } = await import("../src/strategy-engine.mjs");
  const e = env();
  const now = Date.parse(BAR) + 60_000;
  const before = await liveM5Inputs(e, { now });
  // (G, 2026-12-16) the check's reason, the 5m record's key and the read time ride along (observability only).
  assert.deepEqual(before.confirmation, { buy_confirmed: true, sell_confirmed: false, verified: false, candle_time: BAR, reason: "unavailable", candle_key: `OANDA:XAUUSD:5:${Date.parse(BAR) - 300_000}`, read_ms_after_close: 60_000 }, "no approved 5m record: unverified");
  assert.equal(before.price, 4012, "the last 5m close");
  await seedVerifiedM5(e);
  assert.equal((await liveM5Inputs(e, { now })).confirmation.verified, true, "the 5m implementations approved: verified");
  assert.equal(await liveM5Inputs(e, { now: Date.parse(BAR) + 17 * 60_000 }), null, "older than 16 minutes: not live");
  const ctx = JSON.parse(m5({ sell_confirmed: true, buy_confirmed: false }));
  assert.equal((await liveM5Inputs({}, { now, context: ctx })).confirmation.sell_confirmed, true, "the context handed in by the 5m ingress wins over the cache");
});

test("G-1 (the orchestrator 2026-12-16, observability only) the 5m check says why: each reason, the 5m record's key and the read time after the close; `verified` means what it did", async () => {
  const { verifiedM5Confirmation } = await import("../src/m5-verification.mjs");
  const key = `OANDA:XAUUSD:5:${Date.parse(BAR) - 300_000}`;
  const now = () => Date.parse(BAR) + 42_000;
  const at = { candle_key: key, read_ms_after_close: 42_000 };
  assert.deepEqual(await verifiedM5Confirmation({}, BAR, { now }), { verified: false, reason: "unavailable", ...at }, "no bindings");
  const missing = env({ WEBHOOK_BUFFER: fakeKV({}) });
  assert.deepEqual(await verifiedM5Confirmation(missing, BAR, { now }), { verified: false, reason: "no_local_5m_record", ...at }, "no record yet (the suspected KV race)");
  const untrusted = env();
  await seedVerifiedM5(untrusted, { approve: false });
  assert.deepEqual(await verifiedM5Confirmation(untrusted, BAR, { now }), { verified: false, reason: "prophet_m5_parity_not_approved", ...at });
  const ok = env();
  await seedVerifiedM5(ok);
  assert.deepEqual(await verifiedM5Confirmation(ok, BAR, { now }), { verified: true, reason: null, ...at });
  // The 15m record under the 5m key is not a 5m identity.
  const rec = JSON.parse(await ok.WEBHOOK_BUFFER.get(`localcalc-observed:${key}:prophet`));
  const wrong = env({ WEBHOOK_BUFFER: fakeKV({ [`localcalc-observed:${key}:prophet`]: JSON.stringify({ ...rec, timeframe: "15" }) }) });
  assert.equal((await verifiedM5Confirmation(wrong, BAR, { now })).reason, "not_a_5m_identity");
  assert.deepEqual(await verifiedM5Confirmation({}, "not a time", { now }), { verified: false, reason: "unavailable", candle_key: null, read_ms_after_close: null });
  // liveM5Inputs carries them, with its own clock; a check that throws reads check_failed and stays unverified.
  const { liveM5Inputs } = await import("../src/strategy-engine.mjs");
  const live = (await liveM5Inputs(ok, { now: Date.parse(BAR) + 61_000 })).confirmation;
  assert.deepEqual([live.verified, live.reason, live.candle_key, live.read_ms_after_close], [true, null, key, 61_000]);
  const broken = env({ WEBHOOK_BUFFER: { async get() { throw new Error("kv down"); } } });
  const failed = (await liveM5Inputs(broken, { now: Date.parse(BAR) + 61_000 })).confirmation;
  assert.deepEqual([failed.verified, failed.reason, failed.candle_key, failed.read_ms_after_close], [false, "check_failed", null, null]);
});

test("G-2 the stored record's context.m5_trigger gains reason, candle_key and read_ms_after_close; the council's evidence keeps its four fields", async () => {
  const { councilContext, recordM5Trigger } = await import("../src/decision-engine.mjs");
  const m5 = { buy_confirmed: true, sell_confirmed: false, verified: false, candle_time: BAR, reason: "no_local_5m_record", candle_key: "OANDA:XAUUSD:5:1", read_ms_after_close: 41_000 };
  const c = councilContext({ inputs: { confirmations: { m5_prophet_r38: m5 } } });
  assert.deepEqual(Object.keys(c.m5_trigger), ["buy_confirmed", "sell_confirmed", "verified", "candle_time"], "the council reads what it read before");
  assert.deepEqual(recordM5Trigger(c.m5_trigger, m5), { ...c.m5_trigger, reason: "no_local_5m_record", candle_key: "OANDA:XAUUSD:5:1", read_ms_after_close: 41_000 });
  assert.equal(recordM5Trigger(null, m5), null, "no trigger, nothing stamped");
  assert.deepEqual(recordM5Trigger(c.m5_trigger, null), c.m5_trigger);
  assert.deepEqual(recordM5Trigger(c.m5_trigger, { reason: null }), { ...c.m5_trigger, reason: null, candle_key: null, read_ms_after_close: null }, "a confirmation from before the stamps");
});
