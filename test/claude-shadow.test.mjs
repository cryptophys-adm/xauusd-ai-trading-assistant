// CL1 PR1 (2026-11-28): the Claude Haiku 5.5 shadow (src/claude-shadow.mjs). No network: an in-memory SQLite D1, a KV stub,
// and the real Anthropic SDK client with an injected fetch (the request it would send is checked, the answer is canned).
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import Anthropic from "@anthropic-ai/sdk";
import {
  CLAUDE_MODEL, CLAUDE_METER_MODEL, CLAUDE_DAILY_CAP_USD, CLAUDE_BREAKER_KEY, CLAUDE_ROLES, claudeShadowMode, claudeDailyCap, claudeUsdMicros,
  toClaudeRequest, claudeSchema, claudeGate, classifyClaudeError, runClaudeShadow, readClaudeShadow, resetClaudeShadowSchemaForTests
} from "../src/claude-shadow.mjs";
import { resetAiUsageSchemaCacheForTests, readAiUsage, recordAiUsage } from "../src/ai-usage.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { chatMessages } from "../src/model-text.mjs";
import { CLAUDE_TIMEOUT_MS } from "../src/claude-shadow.mjs";

function d1() {
  const db = new DatabaseSync(":memory:");
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...a) { params = a.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
function kv() {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); } };
}
// A fake key built at runtime (never a realistic key format).
const FAKE_KEY = ["test", "only", "not", "a", "key"].join("-");
function env(over = {}) {
  resetClaudeShadowSchemaForTests(); resetAiUsageSchemaCacheForTests();
  return { DB: d1(), SIGNAL_CACHE: kv(), CLAUDE_SHADOW: "shadow", ANTHROPIC_API_KEY: FAKE_KEY, ...over };
}
const NOW = Date.parse("2026-11-30T10:15:00Z");
const MESSAGES = [{ role: "system", content: "You are the council. Answer in JSON." }, { role: "user", content: "Evidence: the bar." }];
const SCHEMA = { type: "object", additionalProperties: false, properties: { stance: { type: "string", enum: ["BUY", "SELL", "WAIT"] }, confidence: { type: "number", minimum: 0, maximum: 1 }, summary: { type: "string", maxLength: 400 }, reasons: { type: "array", items: { type: "string" }, maxItems: 5 } }, required: ["stance", "confidence", "summary", "reasons"] };
const validate = (o) => (o && ["BUY", "SELL", "WAIT"].includes(o.stance) ? { valid: true } : { valid: false, errors: ["bad_stance"] });

/** A real SDK client whose fetch records the request and answers `reply` (status, body). */
function sdkClient(reply, seen = []) {
  const fetch = async (url, init) => {
    seen.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    const r = typeof reply === "function" ? reply(seen.length) : reply;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json", ...(r.headers || {}) } });
  };
  return new Anthropic({ apiKey: FAKE_KEY, fetch, maxRetries: 0 });
}
const okMessage = (text, usage = {}) => ({
  status: 200,
  body: { id: "msg_test", type: "message", role: "assistant", model: CLAUDE_MODEL, stop_reason: "end_turn", stop_sequence: null,
    content: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text }],
    usage: { input_tokens: 9000, output_tokens: 700, cache_read_input_tokens: 1500, cache_creation_input_tokens: 0, ...usage } }
});

test("CL1-1 the request: claude-haiku-5-5, adaptive thinking at low effort, the live schema as structured output (closed, constraints removed), the system part cached", async () => {
  const e = env(), seen = [];
  const r = await runClaudeShadow(e, { role: "decision_council", candleKey: "OANDA:XAUUSD:15:1", statementClose: "2026-11-30T10:15:00Z", messages: MESSAGES, schema: SCHEMA, validate, live: { model: "@cf/openai/gpt-oss-120b", status: "ok", stance: "WAIT", latency_ms: 4200 }, clock: () => NOW, client: sdkClient(okMessage(JSON.stringify({ stance: "WAIT", confidence: 0.6, summary: "s", reasons: ["r"] })), seen) });
  assert.equal(r.status, "ok");
  assert.equal(seen.length, 1);
  assert.match(seen[0].url, /\/v1\/messages$/);
  const b = seen[0].body;
  assert.equal(b.model, "claude-haiku-5-5");
  assert.deepEqual(b.thinking, { type: "adaptive" });
  assert.equal(b.output_config.effort, "low");
  assert.equal(b.output_config.format.type, "json_schema");
  assert.equal(b.output_config.format.schema.additionalProperties, false);
  assert.equal(b.output_config.format.schema.properties.confidence.minimum, undefined, "numeric constraints are removed (the live validator still checks)");
  assert.equal(b.output_config.format.schema.properties.summary.maxLength, undefined);
  assert.equal(b.output_config.format.schema.properties.reasons.maxItems, undefined);
  assert.deepEqual(b.system, [{ type: "text", text: "You are the council. Answer in JSON.", cache_control: { type: "ephemeral" } }]);
  assert.deepEqual(b.messages, [{ role: "user", content: "Evidence: the bar." }]);
  assert.equal(b.temperature, undefined, "no sampling parameters");
  assert.ok(!("h1_reasoner" in CLAUDE_ROLES) && !("reasoner" in CLAUDE_ROLES), "the H1 Reasoner is not a shadow role (RM1 removes it); CL3-1 lists the roles");
});

test("CL1-2 the answer is read by block type (thinking first), checked by the live validator, and recorded with tokens, USD and agreement", async () => {
  const e = env();
  const reply = okMessage(JSON.stringify({ stance: "BUY", confidence: 0.7, summary: "s", reasons: ["r"] }));
  const r = await runClaudeShadow(e, { role: "war_room_conclusion", candleKey: "k1", messages: MESSAGES, schema: SCHEMA, validate, live: { stance: "WAIT", status: "ok", latency_ms: 3000 }, clock: () => NOW, client: sdkClient(reply) });
  assert.deepEqual([r.status, r.stance, r.live_stance, r.agree], ["ok", "BUY", "WAIT", 0]);
  const row = e.DB.raw.prepare("SELECT * FROM claude_shadow_outputs WHERE role = 'war_room_conclusion'").get();
  assert.deepEqual([row.model, row.thinking, row.effort, row.status, row.input_tokens, row.output_tokens, row.cache_read_tokens, row.confidence], [CLAUDE_MODEL, "adaptive", "low", "ok", 9000, 700, 1500, 0.7]);
  // 9000 x 0.10 + 700 x 0.50 + 1500 x 0.01 micro-dollars = 900 + 350 + 15.
  assert.equal(row.usd_micros, 1265);
  const meter = e.DB.raw.prepare("SELECT * FROM ai_usage_daily").get();
  assert.deepEqual([meter.source, meter.model, meter.calls, meter.prompt_tokens, meter.completion_tokens, meter.cached_tokens, meter.usd_micros], ["claude:war_room_conclusion", CLAUDE_METER_MODEL, 1, 10500, 700, 1500, 1265]);
  // Once per role and bar.
  assert.equal((await runClaudeShadow(e, { role: "war_room_conclusion", candleKey: "k1", messages: MESSAGES, schema: SCHEMA, validate, clock: () => NOW, client: sdkClient(reply) })).status, "already_done");
  const read = await readClaudeShadow(e, { now: NOW });
  assert.equal(read.key_configured, true);
  assert.ok(!JSON.stringify(read).includes(FAKE_KEY), "the key's value is never returned");
  assert.deepEqual([read.today.usd, read.today.calls, read.by_role[0].calls, read.by_role[0].validity_rate, read.by_role[0].agreement_rate], [0.001265, 1, 1, 1, 0]);
  const usage = await readAiUsage(e.DB, { days: 1, now: NOW });
  assert.deepEqual([usage.totals[0].api_usd, usage.totals[0].unpriced_tokens], [0.001265, 0], "a paid API row is never an unpriced Workers AI row");
});

test("CL1-3 refusal, a cut-off answer and an invalid one are recorded as such; nothing is retried", async () => {
  const e = env(), seen = [];
  const refusal = { status: 200, body: { ...okMessage("").body, stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "x" }, content: [] } };
  assert.equal((await runClaudeShadow(e, { role: "decision_council", candleKey: "a", messages: MESSAGES, schema: SCHEMA, validate, clock: () => NOW, client: sdkClient(refusal, seen) })).status, "refusal");
  const cut = { status: 200, body: { ...okMessage("{\"stance\":").body, stop_reason: "max_tokens" } };
  assert.equal((await runClaudeShadow(e, { role: "decision_council", candleKey: "b", messages: MESSAGES, schema: SCHEMA, validate, clock: () => NOW, client: sdkClient(cut, seen) })).status, "invalid_output");
  const bad = okMessage(JSON.stringify({ stance: "MAYBE", confidence: 0.5, summary: "s", reasons: [] }));
  assert.equal((await runClaudeShadow(e, { role: "decision_council", candleKey: "c", messages: MESSAGES, schema: SCHEMA, validate, clock: () => NOW, client: sdkClient(bad, seen) })).status, "invalid_output");
  assert.equal(seen.length, 3, "one request per call, no retry");
  const rows = e.DB.raw.prepare("SELECT candle_key, status, errors, agree FROM claude_shadow_outputs ORDER BY candle_key").all();
  assert.deepEqual(rows.map((r) => [r.candle_key, r.status, r.agree]), [["a", "refusal", null], ["b", "invalid_output", null], ["c", "invalid_output", null]]);
  assert.equal(rows[1].errors, "answer_cut_off");
});

test("CL1-4 the gates: off by default, the shadow kill switch, no key, the breaker, the hard daily cap (never raised above USD 0.55)", async () => {
  assert.equal(claudeShadowMode({}), "off");
  assert.equal(claudeShadowMode({ CLAUDE_SHADOW: "shadow" }), "shadow");
  assert.equal(claudeDailyCap({}), CLAUDE_DAILY_CAP_USD);
  assert.equal(claudeDailyCap({ CLAUDE_SHADOW_USD_PER_DAY: "5" }), 0.55, "an env value never raises the cap");
  assert.equal(claudeDailyCap({ CLAUDE_SHADOW_USD_PER_DAY: "0.2" }), 0.2);
  const base = { enabled: true, allowed: true, hasKey: true, breaker: null, spentUsd: 0, cap: 0.55, now: NOW };
  assert.equal(claudeGate(base), null);
  assert.equal(claudeGate({ ...base, enabled: false }), "claude_shadow_off");
  assert.equal(claudeGate({ ...base, allowed: false }), "shadow_off");
  assert.equal(claudeGate({ ...base, hasKey: false }), "no_key");
  assert.equal(claudeGate({ ...base, breaker: { reason: "billing", until_ms: NOW + 1 } }), "breaker_billing");
  assert.equal(claudeGate({ ...base, breaker: { reason: "billing", until_ms: NOW - 1 } }), null, "an expired breaker lets calls through");
  assert.equal(claudeGate({ ...base, spentUsd: 0.55 }), "cap_reached");
  assert.equal(claudeGate({ ...base, spentUsd: Infinity }), "cap_reached", "an unreadable meter counts as the cap reached");
  // End to end: no fetch is made behind any closed gate.
  const seen = [];
  const off = env({ CLAUDE_SHADOW: undefined });
  assert.equal((await runClaudeShadow(off, { role: "decision_council", candleKey: "x", messages: MESSAGES, clock: () => NOW, client: sdkClient(okMessage("{}"), seen) })).status, "claude_shadow_off");
  const nokey = env({ ANTHROPIC_API_KEY: "" });
  assert.equal((await runClaudeShadow(nokey, { role: "decision_council", candleKey: "x", messages: MESSAGES, clock: () => NOW })).status, "no_key");
  const capped = env();
  await recordAiUsage(capped.DB, { source: "claude:decision_council", model: CLAUDE_METER_MODEL, prompt: 1, completion: 1, usdMicros: 550_000, now: NOW });
  const c = await runClaudeShadow(capped, { role: "decision_council", candleKey: "x", messages: MESSAGES, clock: () => NOW, client: sdkClient(okMessage("{}"), seen) });
  assert.deepEqual([c.status, c.spent_usd, c.cap_usd], ["cap_reached", 0.55, 0.55]);
  const killed = env({ SHADOW_MODE: "off" });
  assert.equal((await runClaudeShadow(killed, { role: "decision_council", candleKey: "x", messages: MESSAGES, clock: () => NOW, client: sdkClient(okMessage("{}"), seen) })).status, "shadow_off");
  assert.equal(seen.length, 0);
});

test("CL1-5 the breaker: 402 / billing and 401 / 403 until the next UTC day, 429 for an hour, three timeouts in a row for an hour", async () => {
  const err = (status, type) => ({ status, body: { type: "error", error: { type, message: "m" } } });
  for (const [status, type, reason, until] of [[402, "billing_error", "billing", Date.parse("2026-12-01T00:00:00Z")], [401, "authentication_error", "auth", Date.parse("2026-12-01T00:00:00Z")], [403, "permission_error", "auth", Date.parse("2026-12-01T00:00:00Z")], [429, "rate_limit_error", "rate_limited", NOW + 3_600_000]]) {
    const e = env(), seen = [];
    const r = await runClaudeShadow(e, { role: "decision_council", candleKey: "k", messages: MESSAGES, schema: SCHEMA, validate, clock: () => NOW, client: sdkClient(err(status, type), seen) });
    assert.equal(r.status, "agent_failed", `${status}`);
    const b = JSON.parse(e.SIGNAL_CACHE.m.get(CLAUDE_BREAKER_KEY));
    assert.deepEqual([b.reason, b.until_ms], [reason, until], `${status}`);
    assert.equal((await runClaudeShadow(e, { role: "decision_council", candleKey: "k2", messages: MESSAGES, schema: SCHEMA, validate, clock: () => NOW + 60_000, client: sdkClient(okMessage("{}"), seen) })).status, `breaker_${reason}`);
    assert.equal(seen.length, 1, "the breaker stops the next call before any request");
    assert.equal(e.DB.raw.prepare("SELECT failed FROM ai_usage_daily").get().failed, 1);
  }
  assert.deepEqual(classifyClaudeError(new Anthropic.APIConnectionTimeoutError({ message: "t" })), { outcome: "timeout", trip: null });
  const e = env();
  const timeoutClient = { messages: { create: async () => { throw new Anthropic.APIConnectionTimeoutError({ message: "timed out" }); } } };
  for (let i = 0; i < 3; i++) assert.equal((await runClaudeShadow(e, { role: "decision_council", candleKey: `t${i}`, messages: MESSAGES, clock: () => NOW + i, client: timeoutClient })).status, "timeout");
  assert.equal(JSON.parse(e.SIGNAL_CACHE.m.get(CLAUDE_BREAKER_KEY)).reason, "timeouts");
  assert.equal((await runClaudeShadow(e, { role: "decision_council", candleKey: "t4", messages: MESSAGES, clock: () => NOW + 10, client: timeoutClient })).status, "breaker_timeouts");
  assert.equal(e.DB.raw.prepare("SELECT timeouts FROM ai_usage_daily").get().timeouts, 3);
});

test("CL1-6 pure helpers: the request conversion, the schema subset, USD by card", () => {
  const req = toClaudeRequest([{ role: "system", content: "A" }, { role: "system", content: [{ type: "text", text: "B" }] }, { role: "assistant", content: "dropped: before the first user turn" }, { role: "user", content: "Q" }, { role: "assistant", content: "R" }]);
  assert.deepEqual(req.system, [{ type: "text", text: "A\n\nB", cache_control: { type: "ephemeral" } }]);
  assert.deepEqual(req.messages, [{ role: "user", content: "Q" }, { role: "assistant", content: "R" }]);
  assert.equal(toClaudeRequest([{ role: "user", content: "only" }]).system, undefined);
  const sch = claudeSchema({ type: "object", properties: { a: { type: "object", properties: { n: { type: "integer", minimum: 1 } } }, l: { type: "array", minItems: 1, items: { type: "string", minLength: 2 } } } });
  assert.deepEqual(sch, { type: "object", properties: { a: { type: "object", properties: { n: { type: "integer" } }, additionalProperties: false }, l: { type: "array", items: { type: "string" } } }, additionalProperties: false });
  assert.equal(claudeUsdMicros({ input: 50_000 }), 5_000, "USD 0.10 per million input tokens");
  assert.equal(claudeUsdMicros({ output: 1_000_000 }), 500_000, "USD 0.50 per million output tokens");
  assert.equal(claudeUsdMicros({ cacheWrite: 80_000 }), 10_000, "5-minute cache writes at 1.25x");
  assert.equal(claudeUsdMicros({ cacheRead: 80_000 }), 800, "cache reads at 0.1x");
  assert.equal(claudeUsdMicros({ input: 120_000 }), 60_000, "a prompt over 100K tokens is priced on the long card (USD 0.50 / M)");
});

test("CL1-7 the FS1 switch: CLAUDE_SHADOW, off by default, shadow or off", () => {
  const sw = FEATURE_SWITCHES.find((x) => x.key === "CLAUDE_SHADOW");
  assert.ok(sw);
  assert.deepEqual([sw.values, sw.default_value, sw.read(undefined), sw.read("shadow"), sw.read("on"), sw.read("yes")], [["shadow", "off"], "off", "off", "shadow", "shadow", "off"]);
  assert.match(sw.description, /0\.55/);
});

test("CL1-8 the live system prompt byte for byte, cached; a repeat reads the cache; a 20 s timeout and no retry; valid-vs-invalid counts", async () => {
  const e = env(), seen = [];
  const live = chatMessages(["You are the moderator of the room.", "STATEMENTS:", "#1 BUY 0.6"]);
  const reply = (n) => okMessage(JSON.stringify({ stance: "WAIT", confidence: 0.5, summary: "s", reasons: ["r"] }), n === 1 ? { cache_read_input_tokens: 0, cache_creation_input_tokens: 1200 } : { cache_read_input_tokens: 1200, cache_creation_input_tokens: 0 });
  const client = sdkClient(reply, seen);
  await runClaudeShadow(e, { role: "war_room_conclusion", candleKey: "c1", messages: live, schema: SCHEMA, validate, live: { stance: "WAIT", status: "ok" }, clock: () => NOW, client });
  await runClaudeShadow(e, { role: "war_room_conclusion", candleKey: "c2", messages: live, schema: SCHEMA, validate, live: { stance: "WAIT", status: "failed" }, clock: () => NOW, client });
  assert.equal(seen[0].body.system[0].text, live[0].content, "the system text is the live call's, byte for byte");
  assert.deepEqual(seen[0].body.system, seen[1].body.system, "the cached prefix is identical on the repeat");
  assert.deepEqual(seen[0].body.system[0].cache_control, { type: "ephemeral" });
  assert.equal(seen[0].body.messages[0].content, live[1].content);
  const rows = e.DB.raw.prepare("SELECT candle_key, cache_read_tokens, cache_write_tokens FROM claude_shadow_outputs ORDER BY candle_key").all();
  assert.deepEqual(rows.map((r) => [r.candle_key, r.cache_read_tokens, r.cache_write_tokens]), [["c1", 0, 1200], ["c2", 1200, 0]], "the repeat reads the cache");
  const read = await readClaudeShadow(e, { now: NOW });
  assert.deepEqual([read.by_role[0].claude_valid_live_invalid, read.by_role[0].claude_invalid_live_valid], [1, 0]);
  // The timeout: 20 s on every request, no retry.
  assert.equal(CLAUDE_TIMEOUT_MS, 20_000);
  let opts = null;
  const spy = { messages: { create: async (_p, o) => { opts = o; return reply(1).body; } } };
  await runClaudeShadow(env(), { role: "decision_council", candleKey: "t", messages: live, schema: SCHEMA, validate, clock: () => NOW, client: spy });
  assert.deepEqual(opts, { timeout: 20_000 });
  assert.match(readFileSync(new URL("../src/claude-shadow.mjs", import.meta.url), "utf8"), /new Anthropic\(\{ apiKey: [^}]*maxRetries: 0, timeout: timeoutMs \}\)/, "the real client: no retry, the same timeout");
});

// CL1 PR3 (owner 2026-12-03): the remaining roles in shadow, the openings sampled and capped, the outbound rule.
import { CLAUDE_OPENING_EVERY, CLAUDE_OPENINGS_PER_RUN, claudeOpeningSampled, runClaudeOpeningShadows, claudeLiveOf } from "../src/claude-shadow.mjs";

test("CL3-1 the roles: the 120b conclusions think adaptively at low effort, the seats with thinking off at low effort; the cap stays USD 0.55", async () => {
  assert.deepEqual(Object.keys(CLAUDE_ROLES), ["decision_council", "war_room_conclusion", "tf_room_conclusion", "macro_room_conclusion", "tf_room_opening", "war_room_opening"]);
  for (const r of ["tf_room_conclusion", "macro_room_conclusion"]) assert.deepEqual([CLAUDE_ROLES[r].thinking, CLAUDE_ROLES[r].effort], ["adaptive", "low"], r);
  for (const r of ["tf_room_opening", "war_room_opening"]) assert.deepEqual([CLAUDE_ROLES[r].thinking, CLAUDE_ROLES[r].effort, CLAUDE_ROLES[r].seat], ["disabled", "low", true], r);
  assert.equal(CLAUDE_DAILY_CAP_USD, 0.55, "the owner's budget is not raised");
  assert.deepEqual([CLAUDE_OPENING_EVERY, CLAUDE_OPENINGS_PER_RUN], [3, 4]);
  const e = env(), seen = [];
  const r = await runClaudeShadow(e, { role: "war_room_opening", candleKey: "k#technical", messages: MESSAGES, schema: SCHEMA, validate, live: { stance: "WAIT", status: "ok" }, clock: () => NOW, client: sdkClient(okMessage(JSON.stringify({ stance: "WAIT", confidence: 0.4, summary: "s", reasons: ["r"] })), seen) });
  assert.equal(r.status, "ok");
  assert.deepEqual(seen[0].body.thinking, { type: "disabled" });
  assert.equal(seen[0].body.output_config.effort, "low");
  assert.equal(seen[0].body.max_tokens, 1000);
  const read = await readClaudeShadow(e, { now: NOW });
  assert.ok(read.roles.includes("tf_room_opening") && read.roles.includes("macro_room_conclusion"), "the view lists the new roles");
  assert.deepEqual(read.by_role.map((x) => [x.role, x.calls, x.agreement_rate]), [["war_room_opening", 1, 1]]);
});

test("CL3-2 the sample: each seat on every third bar of its room, deterministic, a third of the openings", () => {
  const P = 900_000, seats = ["news", "technical", "risk", "kinetic_engine", "fabio_amt", "m15"];
  for (const a of seats) {
    const hits = Array.from({ length: 30 }, (_, i) => claudeOpeningSampled(a, (1000 + i) * P, P));
    assert.equal(hits.filter(Boolean).length, 10, `${a}: every third bar`);
    const first = hits.indexOf(true);
    assert.ok(hits.every((h, i) => h === ((i - first) % 3 === 0)), `${a}: evenly spaced`);
    assert.equal(claudeOpeningSampled(a, 1000 * P, P), claudeOpeningSampled(a, 1000 * P, P), "the same answer every time");
  }
  assert.equal(claudeOpeningSampled("news", NaN, P), false);
  assert.equal(claudeOpeningSampled("news", 5 * P, P, 1), true, "N = 1 asks every bar");
});

test("CL3-3 a burst is capped per run: the rest of the sample is recorded as skipped, never as a failure; the order turns with the bar", async () => {
  const e = env(), seen = [];
  const client = sdkClient(okMessage(JSON.stringify({ stance: "WAIT", confidence: 0.4, summary: "s", reasons: ["r"] })), seen);
  const P = 900_000, closeMs = 2000 * P;
  const seats = ["a1", "a2", "a3", "a4", "a5"].map((agent) => ({ agent, live: claudeLiveOf({ status: "ok", stance: "WAIT", model: "@cf/google/gemma-4-26b-a4b-it", latency_ms: 900 }), prepare: () => ({ messages: MESSAGES, schema: SCHEMA, validate }) }));
  const r = await runClaudeOpeningShadows(e, { role: "tf_room_opening", candleKey: "K", closeMs, periodMs: P, seats, clock: () => NOW, client, every: 1, perRun: 2 });
  assert.deepEqual([r.status, r.sampled, r.asked, r.skipped], ["ok", 5, 2, 3]);
  assert.equal(seen.length, 2);
  const rows = e.DB.raw.prepare("SELECT candle_key, status, errors, live_stance FROM claude_shadow_outputs ORDER BY candle_key").all();
  assert.equal(rows.filter((x) => x.status === "skipped").length, 3);
  assert.ok(rows.filter((x) => x.status === "skipped").every((x) => x.errors === "per_run_cap" && x.live_stance === "WAIT"));
  const read = await readClaudeShadow(e, { now: NOW });
  assert.deepEqual(read.by_role.map((x) => [x.role, x.calls, x.skipped, x.failed, x.validity_rate]), [["tf_room_opening", 2, 3, 0, 1]], "skipped is not a call and not a failure");
  // The next bar starts from another seat.
  const e2 = env(), seen2 = [];
  const r2 = await runClaudeOpeningShadows(e2, { role: "tf_room_opening", candleKey: "K2", closeMs: closeMs + P, periodMs: P, seats, clock: () => NOW, client: sdkClient(okMessage(JSON.stringify({ stance: "WAIT", confidence: 0.4, summary: "s", reasons: ["r"] })), seen2), every: 1, perRun: 2 });
  assert.notDeepEqual(Object.keys(r2.results).slice(0, 2), Object.keys(r.results).slice(0, 2));
  // The deadline: once it has passed, the rest are skipped.
  let t = NOW;
  const e3 = env();
  const slow = { messages: { create: async () => { t += 70_000; return okMessage(JSON.stringify({ stance: "WAIT", confidence: 0.4, summary: "s", reasons: ["r"] })).body; } } };
  const r3 = await runClaudeOpeningShadows(e3, { role: "tf_room_opening", candleKey: "K3", closeMs, periodMs: P, seats, clock: () => t, client: slow, every: 1, perRun: 4 });
  assert.deepEqual([r3.asked, r3.skipped], [1, 4]);
  // Not a seat role, or the switch off: nothing.
  assert.equal((await runClaudeOpeningShadows(env(), { role: "war_room_conclusion", seats })).status, "unknown_role");
  assert.equal((await runClaudeOpeningShadows(env({ CLAUDE_SHADOW: undefined }), { role: "tf_room_opening", seats, closeMs, periodMs: P })).status, "claude_shadow_off");
});

test("CL3-4 the outbound rule holds for every role: an account key or a secret's value in the prompt, no call", async () => {
  const seen = [];
  for (const role of Object.keys(CLAUDE_ROLES)) {
    const leaky = [MESSAGES[0], { role: "user", content: 'Evidence: {"balance": 1000}' }];
    const r = await runClaudeShadow(env(), { role, candleKey: "x", messages: leaky, clock: () => NOW, client: sdkClient(okMessage("{}"), seen) });
    assert.deepEqual([r.status, r.reason], ["outbound_blocked", "forbidden_key:balance"], role);
    const secret = env({ SOME_TOKEN: "abcdefgh12345678" });
    const r2 = await runClaudeShadow(secret, { role, candleKey: "y", messages: [MESSAGES[0], { role: "user", content: "the bar abcdefgh12345678" }], clock: () => NOW, client: sdkClient(okMessage("{}"), seen) });
    assert.equal(r2.status, "outbound_blocked", role);
  }
  assert.equal(seen.length, 0);
});

test("CL3-5 the live side of a room message: ok, ok after a retry, failed", () => {
  assert.deepEqual(claudeLiveOf({ status: "ok", stance: "BUY", model: "m", latency_ms: 5 }), { model: "m", status: "ok", stance: "BUY", latency_ms: 5 });
  assert.equal(claudeLiveOf({ status: "ok", stance: "BUY", corrections: 1 }).status, "ok_after_retry");
  assert.deepEqual(claudeLiveOf({ status: "invalid_output", stance: "BUY" }), { model: null, status: "invalid_output", stance: null, latency_ms: null });
  assert.equal(claudeLiveOf(null).status, "missing");
  assert.equal(claudeLiveOf({ status: "ok", bias: "BULLISH" }, (m) => m.bias).stance, "BULLISH");
});

test("CL4-1 the seat roles send the system block without the cache marker (never read at 1-in-3 sampling); the conclusions keep it; the shared request helper is unchanged", async () => {
  const answer = okMessage(JSON.stringify({ stance: "WAIT", confidence: 0.4, summary: "s", reasons: ["r"] }), { cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  for (const role of ["tf_room_opening", "war_room_opening"]) {
    const seen = [];
    assert.equal(CLAUDE_ROLES[role].cache, false, role);
    const r = await runClaudeShadow(env(), { role, candleKey: "k#a", messages: MESSAGES, schema: SCHEMA, validate, clock: () => NOW, client: sdkClient(answer, seen) });
    assert.equal(r.status, "ok", role);
    assert.deepEqual(seen[0].body.system, [{ type: "text", text: MESSAGES[0].content }], `${role}: the same text, no cache_control`);
  }
  for (const role of ["decision_council", "war_room_conclusion", "tf_room_conclusion", "macro_room_conclusion"]) {
    const seen = [];
    assert.notEqual(CLAUDE_ROLES[role].cache, false, role);
    await runClaudeShadow(env(), { role, candleKey: "k", messages: MESSAGES, schema: SCHEMA, validate, clock: () => NOW, client: sdkClient(answer, seen) });
    assert.deepEqual(seen[0].body.system, [{ type: "text", text: MESSAGES[0].content, cache_control: { type: "ephemeral" } }], `${role}: the cached prefix is kept`);
  }
  // toClaudeRequest is shared with the live router and the council shadow: it still marks the system block.
  assert.deepEqual(toClaudeRequest(MESSAGES).system[0].cache_control, { type: "ephemeral" });
  // The card: a production-like opening (1,015 in, 595 written to the cache, 186 out) before, and the same tokens as input after.
  assert.equal(claudeUsdMicros({ input: 1015, cacheWrite: 595, output: 186 }), 269);
  assert.equal(claudeUsdMicros({ input: 1015 + 595, output: 186 }), 254);
});
