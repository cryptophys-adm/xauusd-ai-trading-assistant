// The shadow council on Claude Sonnet 5.5 and Claude Opus 5.5 (src/council-shadow.mjs). No network: an in-memory SQLite D1,
// a KV stub, and the real Anthropic SDK client with an injected fetch (the request it would send is checked; answers canned).
import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import Anthropic from "@anthropic-ai/sdk";
import {
  COUNCIL_SHADOW_MODELS, COUNCIL_SHADOW_METER_PREFIX, councilShadowMode, councilShadowModels, councilShadowCap, councilShadowUsdMicros,
  councilShadowGate, runCouncilShadow, runCouncilShadowModel, readCouncilShadow, resetCouncilShadowSchemaForTests,
  stashCouncilShadow, runPendingCouncilShadow, councilShadowBudgetNow, COUNCIL_SHADOW_PENDING_PREFIX, COUNCIL_SHADOW_BACKOFF_PREFIX
} from "../src/council-shadow.mjs";
import { CLAUDE_BREAKER_KEY } from "../src/claude-shadow.mjs";
import { resetAiUsageSchemaCacheForTests, recordAiUsage } from "../src/ai-usage.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { priceKeysIn } from "../scripts/quant-replay-cli.mjs";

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
  return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); },
    async list({ prefix = "" } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })) }; } };
}
const FAKE_KEY = ["test", "only", "not", "a", "key"].join("-");
function env(over = {}) {
  resetCouncilShadowSchemaForTests(); resetAiUsageSchemaCacheForTests();
  return { DB: d1(), SIGNAL_CACHE: kv(), COUNCIL_SHADOW_MODELS: "both", ANTHROPIC_API_KEY: FAKE_KEY, ...over };
}
const NOW = Date.parse("2026-12-02T10:15:00Z");
const KEY = "OANDA:XAUUSD:15:1764670500000";
const MESSAGES = [{ role: "system", content: "You are the council. Answer in JSON." }, { role: "user", content: "Evidence: the bar." }];
const SCHEMA = { type: "object", additionalProperties: false, properties: { stance: { type: "string", enum: ["BUY", "SELL", "WAIT"] }, bias: { type: "string" }, confidence: { type: "number", minimum: 0, maximum: 1 }, strategy: { type: "string" }, target: { type: "string", enum: ["tp1", "tp2"] }, entry_type: { type: "string" } }, required: ["stance", "bias", "confidence"] };
const validate = (o) => (o && ["BUY", "SELL", "WAIT"].includes(o.stance) ? { valid: true } : { valid: false, errors: ["bad_stance"] });
// decide(): the guardrails turn the answer into the decided stance and trade (here a fixed plan).
const decideFor = (o) => ({ stance: o.stance, trade: o.stance === "WAIT" ? null : { side: o.stance, action: "ENTER_LIMIT", entry: 4100.5, stop: 4090.25, tp: 4121, agent: o.strategy ?? "default" }, overruled: null });
const ANSWER = { stance: "BUY", bias: "BULLISH", confidence: 0.66, strategy: "breakout_retest", target: "tp1", entry_type: "limit", summary: "s", reasons: ["r"], risks: ["k"], weighed: ["H1"] };

function sdkClient(reply, seen = []) {
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ url: String(url), headers: init.headers, body });
    const r = typeof reply === "function" ? reply(body) : reply;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return new Anthropic({ apiKey: FAKE_KEY, fetch, maxRetries: 0 });
}
const okMessage = (model, text, usage = {}) => ({
  status: 200,
  body: { id: "msg_test", type: "message", role: "assistant", model, stop_reason: "end_turn", stop_sequence: null,
    content: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text }],
    usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 800, ...usage } }
});
const billingError = { status: 402, body: { type: "error", error: { type: "billing_error", message: "credit" } } };
const run = (e, client, over = {}) => runCouncilShadow(e, { candleKey: KEY, statementClose: "2026-12-02T10:15:00Z", messages: MESSAGES, schema: SCHEMA, validate, decideFor, live: { model: "gpt-oss-120b", stance: "SELL" }, clock: () => NOW, client, log: () => {}, ...over });

test("CS-1 the switch: off by default; sonnet, opus or both; an FS1 row, emergency stop, default off, no wrangler value", () => {
  assert.equal(councilShadowMode({}), "off");
  assert.equal(councilShadowMode({ COUNCIL_SHADOW_MODELS: " Both " }), "both");
  assert.equal(councilShadowMode({ COUNCIL_SHADOW_MODELS: "haiku" }), "off");
  assert.deepEqual(councilShadowModels({ COUNCIL_SHADOW_MODELS: "both" }).map((m) => m.id), ["claude-sonnet-5-5", "claude-opus-5-5"]);
  assert.deepEqual(councilShadowModels({ COUNCIL_SHADOW_MODELS: "opus" }).map((m) => m.id), ["claude-opus-5-5"]);
  const row = FEATURE_SWITCHES.find((e) => e.key === "COUNCIL_SHADOW_MODELS");
  assert.deepEqual([row.default_value, row.config_value, row.emergency_stop, row.values], ["off", null, true, ["off", "sonnet", "opus", "both"]]);
  assert.equal(councilShadowCap({}, COUNCIL_SHADOW_MODELS.opus), 10);
  assert.equal(councilShadowCap({}, COUNCIL_SHADOW_MODELS.sonnet), 5);
  assert.equal(councilShadowCap({ COUNCIL_SHADOW_USD_OPUS: "50" }, COUNCIL_SHADOW_MODELS.opus), 10, "never raised");
  assert.equal(councilShadowCap({ COUNCIL_SHADOW_USD_OPUS: "2" }, COUNCIL_SHADOW_MODELS.opus), 2);
  assert.equal(councilShadowUsdMicros(COUNCIL_SHADOW_MODELS.opus, { input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6 }), (4 + 20 + 0.2 + 5) * 1e6);
});

test("CS-2 off is no call and no write; the decision hook only runs after the decision is stored and only while on", async () => {
  const seen = [];
  const e = env({ COUNCIL_SHADOW_MODELS: "off" });
  assert.deepEqual(await run(e, sdkClient(okMessage("x", "{}"), seen)), { status: "off" });
  assert.equal(seen.length, 0);
  assert.equal(e.DB.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'council_shadow%'").get().n, 0, "no table created");
  const src = readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8");
  const insert = src.indexOf("INSERT OR IGNORE INTO engine_decisions"), hook = src.indexOf("stashCouncilShadow(env");
  assert.ok(insert > 0 && hook > insert, "the shadow job is built after the decision is stored");
  assert.match(src, /if \(!council\?\.skipped && councilShadowEnabled\(env\)\) \{\s*jobs\.push\(\["council_shadow", \(\) => stashCouncilShadow\(/);
  assert.doesNotMatch(src, /runCouncilShadow\(/, "the engine (queue path) never runs the shadow call itself");
});

test("CS-3 both models: the identical messages, adaptive thinking at the default effort, the schema, the cached system prompt; records price-free", async () => {
  const seen = [];
  const e = env();
  const res = await run(e, sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER)), seen));
  assert.deepEqual([res.sonnet.status, res.opus.status], ["ok", "ok"]);
  assert.deepEqual(seen.map((s) => s.body.model).sort(), ["claude-opus-5-5", "claude-sonnet-5-5"]);
  for (const s of seen) {
    assert.deepEqual(s.body.thinking, { type: "adaptive" });
    assert.equal(s.body.output_config.effort, undefined, "the model's default effort");
    assert.equal(s.body.thinking.budget_tokens, undefined);
    assert.equal(s.body.output_config.format.type, "json_schema");
    assert.deepEqual(s.body.messages, [{ role: "user", content: "Evidence: the bar." }]);
    assert.equal(s.body.system[0].text, "You are the council. Answer in JSON.");
    assert.deepEqual(s.body.system[0].cache_control, { type: "ephemeral" });
    assert.equal(s.body.fallbacks, undefined, "a refusal is recorded, never answered by another model");
  }
  const rows = e.DB.raw.prepare("SELECT * FROM council_shadow_outputs ORDER BY model").all();
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.deepEqual([r.status, r.answer_stance, r.stance, r.bias, r.strategy, r.target, r.entry_type, r.live_stance, r.agree], ["ok", "BUY", "BUY", "BULLISH", "breakout_retest", "tp1", "limit", "SELL", 0]);
    assert.ok(r.usd_micros > 0 && r.input_tokens === 1200 && r.cache_write_tokens === 800);
  }
  assert.deepEqual(priceKeysIn(rows), [], "the answer record is price-free");
  const trades = e.DB.raw.prepare("SELECT * FROM council_shadow_trades").all();
  assert.equal(trades.length, 2, "the would-be trade for the evaluation, in its own table");
  const view = await readCouncilShadow(e, { now: NOW });
  assert.deepEqual(priceKeysIn(view), [], "the API view never reads the trades");
  assert.equal(view.models.find((m) => m.name === "opus").answers, 1);
  assert.equal(view.models.find((m) => m.name === "opus").today.cap_usd, 10);
  assert.equal((await run(e, sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER)), seen))).opus.status, "already_done");
});

test("CS-4 shadow never alters the live decision: inputs are untouched and the live record is the same object, byte for byte", async () => {
  const live = { model: "gpt-oss-120b", stance: "SELL" };
  const record = { decision_key: KEY, stance: "SELL", trade: { side: "SELL", entry: 1, stop: 2, tp: 0.5 } };
  const before = JSON.stringify({ live, record, MESSAGES, SCHEMA });
  const guards = { long: { allowed: true }, short: { allowed: true } };
  const g0 = JSON.stringify(guards);
  await run(env(), sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER))), { live, decideFor: (o) => ({ ...decideFor(o), guards_seen: guards.long.allowed }) });
  assert.equal(JSON.stringify({ live, record, MESSAGES, SCHEMA }), before);
  assert.equal(JSON.stringify(guards), g0);
  // The EA signal and Omega read engine_decisions / the cached latest decision only; the module never writes either.
  const src = readFileSync(new URL("../src/council-shadow.mjs", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(src, /engine_decisions|decision-engine:latest|DECISION_LATEST_KEY|omega/i);
  // Its only KV writes are its own keys: the stash and the per-model backoff.
  const puts = [...src.matchAll(/SIGNAL_CACHE\??\.put\??\.?\(([A-Z_]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(puts)].sort(), ["COUNCIL_SHADOW_BACKOFF_PREFIX", "COUNCIL_SHADOW_PENDING_PREFIX"]);
  assert.equal((src.match(/SIGNAL_CACHE\??\.put\??\.?\(/g) ?? []).length, puts.length, "no other put call");
});

test("CS-5 a model's cap stops its calls (shadow_cap logged); the other model still runs", async () => {
  const seen = [], logs = [];
  const e = env();
  await recordAiUsage(e.DB, { source: `${COUNCIL_SHADOW_METER_PREFIX}decision_council`, model: COUNCIL_SHADOW_MODELS.opus.meter, outcome: "ok", usdMicros: 10_000_000, now: NOW });
  const res = await run(e, sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER)), seen), { log: (x) => logs.push(x) });
  assert.equal(res.opus.status, "shadow_cap");
  assert.equal(res.sonnet.status, "ok");
  assert.deepEqual(seen.map((s) => s.body.model), ["claude-sonnet-5-5"], "no Opus call");
  assert.equal(JSON.parse(logs[0]).event, "shadow_cap");
  const LATE = Date.parse("2026-12-02T23:30:00Z");
  assert.equal(councilShadowGate({ named: true, allowed: true, hasKey: true, breaker: null, spentUsd: 4.99, cap: 5, now: LATE }), null);
  assert.equal(councilShadowGate({ named: true, allowed: true, hasKey: true, breaker: null, spentUsd: 5, cap: 5, now: LATE }), "shadow_cap");
  // Tomorrow (UTC) the cap is clear again.
  const next = await runCouncilShadowModel(e, COUNCIL_SHADOW_MODELS.opus, { candleKey: "k2", messages: MESSAGES, schema: SCHEMA, validate, decideFor, clock: () => NOW + 86_400_000, client: sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER))), log: () => {} });
  assert.equal(next.status, "ok");
});

test("CS-6 a billing error stops every model (the shared Claude breaker) until the next UTC day", async () => {
  const seen = [];
  const e = env({ COUNCIL_SHADOW_MODELS: "opus" });
  const first = await run(e, sdkClient(billingError, seen));
  assert.equal(first.opus.status, "agent_failed");
  assert.equal(JSON.parse(e.SIGNAL_CACHE.m.get(CLAUDE_BREAKER_KEY)).reason, "billing");
  e.COUNCIL_SHADOW_MODELS = "both";
  const after = await run(e, sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER)), seen), { candleKey: "k3" });
  assert.deepEqual([after.sonnet.status, after.opus.status], ["breaker_billing", "breaker_billing"]);
  assert.equal(seen.length, 1, "no call after the billing error");
  // The kill switch stops it too.
  assert.equal((await run(env({ SHADOW_MODE: "off" }), sdkClient(okMessage("x", "{}"), seen))).opus.status, "shadow_off");
});

test("CS-7 one model's unparseable answer touches neither the other model nor the live path", async () => {
  const e = env();
  const res = await run(e, sdkClient((b) => (b.model === "claude-sonnet-5-5" ? okMessage(b.model, "not json {") : okMessage(b.model, JSON.stringify(ANSWER)))));
  assert.equal(res.sonnet.status, "invalid_output");
  assert.equal(res.opus.status, "ok");
  const rows = Object.fromEntries(e.DB.raw.prepare("SELECT model, status, stance FROM council_shadow_outputs").all().map((r) => [r.model, r]));
  assert.deepEqual([rows["claude-sonnet-5-5"].status, rows["claude-sonnet-5-5"].stance], ["invalid_output", null]);
  assert.deepEqual([rows["claude-opus-5-5"].status, rows["claude-opus-5-5"].stance], ["ok", "BUY"]);
  assert.equal(e.DB.raw.prepare("SELECT COUNT(*) AS n FROM council_shadow_trades").get().n, 1, "a trade for the valid model only");
  // A throwing decide (a guard bug) is recorded for that model, never thrown.
  const e2 = env({ COUNCIL_SHADOW_MODELS: "opus" });
  const r2 = await run(e2, sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER))), { decideFor: () => { throw new Error("guard bug"); } });
  assert.equal(r2.opus.status, "decide_failed");
});

test("CS-8 the evaluation: the pre-registered bar, same bars only (live fallback and invalid shadow answers dropped), price-free", async () => {
  const { evaluateCouncilShadow, COUNCIL_SHADOW_BAR } = await import("../scripts/council-shadow-eval.mjs");
  const prereg = readFileSync(new URL("../scripts/studies/council-shadow/prereg.md", import.meta.url), "utf8");
  assert.match(prereg, /at least 50 non-WAIT/);
  assert.deepEqual([COUNCIL_SHADOW_BAR.min_non_wait, COUNCIL_SHADOW_BAR.stress, COUNCIL_SHADOW_BAR.folds, COUNCIL_SHADOW_BAR.folds_positive, COUNCIL_SHADOW_BAR.oos_share], [50, 1.5, 5, 3, 0.4]);
  // 3 days of 15m bars, a slow zigzag; a decision every 2 hours.
  const T0 = Date.parse("2026-12-01T00:00:00Z"), M15 = 900_000;
  const bars = Array.from({ length: 288 }, (_, i) => {
    const c = 4100 + 15 * Math.sin(i / 12), o = 4100 + 15 * Math.sin((i - 1) / 12);
    return { open_time: new Date(T0 + i * M15).toISOString(), close_time: new Date(T0 + (i + 1) * M15).toISOString(), open: o, high: Math.max(o, c) + 1, low: Math.min(o, c) - 1, close: c };
  });
  const decisions = [], shadow = [], trades = [];
  for (let k = 0; k < 30; k++) {
    const ms = T0 + (k * 8 + 4) * M15, key = `OANDA:XAUUSD:15:${ms - M15}`, px = 4100 + 15 * Math.sin((k * 8 + 3) / 12);
    const t = (side) => ({ side, action: "ENTER_MARKET", entry: px, stop: side === "BUY" ? px - 6 : px + 6, tp: side === "BUY" ? px + 9 : px - 9 });
    decisions.push({ decision_key: key, bar_close: new Date(ms).toISOString(), decided_at: new Date(ms + 60_000).toISOString(), decision_json: JSON.stringify({ source: k === 0 ? "fallback" : "council", stance: "SELL", trade: t("SELL") }) });
    const side = k % 2 ? "BUY" : "SELL";
    shadow.push({ candle_key: key, model: "claude-opus-5-5", status: k === 1 ? "invalid_output" : "ok", stance: side });
    trades.push({ candle_key: key, model: "claude-opus-5-5", trade_json: JSON.stringify(t(side)) });
  }
  const rep = evaluateCouncilShadow({ decisions, shadow, trades, bars, synthetic: true });
  const m = rep.models[0];
  assert.equal(m.model, "claude-opus-5-5");
  assert.equal(m.compared_bars, 28, "the live fallback bar and the invalid shadow answer are not compared");
  assert.equal(m.verdict, "insufficient_n", "28 non-WAIT < 50");
  assert.deepEqual(m.bar.conditions.map((c) => c.id), [1, 2, 3, 4, 5, 6]);
  assert.equal(m.bar.conditions[0].pass, false);
  assert.ok(m.shadow.all.trades > 0 && m.live.all.trades > 0, "both sides simulated on the same bars");
  assert.equal(m.sessions.asia + m.sessions.london + m.sessions.new_york, 28, "amendment 1: the session spread");
  assert.equal(m.median_shadow_lag_s, null, "no lag in this dump");
  assert.match(prereg, /Amendment 1/);
  assert.deepEqual(priceKeysIn(rep), [], "the report is price-free");
});

test("CS-9 Nexus Model page: the Shadow council panel shows today's spend against each cap; null-safe, no price", async () => {
  const { existsSync } = await import("node:fs");
  const { createRequire } = await import("node:module");
  const { fileURLToPath } = await import("node:url");
  const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
  if (["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))) return;
  const req = createRequire(`${UI}package.json`);
  const out = await req("esbuild").build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export { ShadowCouncil } from "./src/pages/Model"; export { render } from "./scripts/render-entry";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  const u = m.exports;
  const e = env();
  await run(e, sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER))));
  const view = await readCouncilShadow(e, { now: NOW });
  const html = u.render(u.ShadowCouncil.length ? ({ d }) => u.ShadowCouncil({ c: d }) : u.ShadowCouncil, view);
  assert.match(html, /claude-opus-5-5/);
  assert.match(html, /\/ \$10\.00/);
  assert.match(html, /\/ \$5\.00/);
  assert.match(html, /Never executed/);
  assert.doesNotMatch(html, /\bNaN\b|\bundefined\b|\[object Object\]/);
  const empty = u.render(({ d }) => u.ShadowCouncil({ c: d }), {});
  assert.match(empty, /COUNCIL_SHADOW_MODELS · off/);
});

test("CS-10 the would-be trades are read by nothing served: only the writer names the table in src/ and workers/; both tables pruned at 180 days", async () => {
  const { readdirSync, statSync } = await import("node:fs");
  const { join, relative } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const ROOT = fileURLToPath(new URL("../", import.meta.url));
  const SKIP = new Set(["node_modules", "dist", ".wrangler", ".git"]);
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(m?[jt]sx?|mts|sql|json|html)$/.test(name) && readFileSync(p, "utf8").includes("council_shadow_trades")) hits.push(relative(ROOT, p));
    }
  };
  walk(join(ROOT, "src"));
  walk(join(ROOT, "workers"));
  assert.deepEqual(hits, ["src/council-shadow.mjs"]);
  // In the writer's module, the served reader never touches it (comments stripped).
  const src = readFileSync(new URL("../src/council-shadow.mjs", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
  const reader = src.slice(src.indexOf("export async function readCouncilShadow"));
  assert.ok(reader.length > 100);
  assert.doesNotMatch(reader, /council_shadow_trades/);

  const { pruneCouncilShadow, COUNCIL_SHADOW_KEEP_DAYS } = await import("../src/council-shadow.mjs");
  assert.equal(COUNCIL_SHADOW_KEEP_DAYS, 180);
  const e = env();
  await run(e, sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER))));
  const count = (t) => e.DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.ok(count("council_shadow_outputs") > 0 && count("council_shadow_trades") > 0);
  await pruneCouncilShadow(e, { now: NOW + 179 * 86_400_000 });
  assert.ok(count("council_shadow_outputs") > 0 && count("council_shadow_trades") > 0);
  await pruneCouncilShadow(e, { now: NOW + 181 * 86_400_000 });
  assert.equal(count("council_shadow_outputs"), 0);
  assert.equal(count("council_shadow_trades"), 0);
});

test("CS-11 the cron sweep: at most two stashed bars, oldest first; each slot claimed before the call, so overlap never pays twice", async () => {
  const seen = [];
  const e = env();
  assert.deepEqual(await stashCouncilShadow(env({ COUNCIL_SHADOW_MODELS: "off" }), { candleKey: KEY, messages: MESSAGES }), { status: "off" });
  for (const [k, close] of [["c3", "2026-12-02T10:15:00Z"], ["c1", "2026-12-02T09:45:00Z"], ["c2", "2026-12-02T10:00:00Z"]]) {
    assert.deepEqual(await stashCouncilShadow(e, { candleKey: k, statementClose: close, decidedAt: close, messages: MESSAGES, decide: { tag: k }, live: { stance: "SELL" } }), { status: "stashed" });
  }
  const pend = () => [...e.SIGNAL_CACHE.m.keys()].filter((k) => k.startsWith(COUNCIL_SHADOW_PENDING_PREFIX)).sort();
  const client = sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER)), seen);
  const decideWith = ({ answer, tag }) => ({ ...decideFor(answer), tag });
  // Two sweeps at once (overlapping crons): each slot is called once.
  const [a, b] = await Promise.all([1, 2].map(() => runPendingCouncilShadow(e, { decideWith, validate, schema: SCHEMA, clock: () => NOW + 120_000, client, log: () => {} })));
  assert.deepEqual(Object.keys(a.ran), ["c1", "c2"], "oldest first, two per sweep");
  assert.equal(seen.length, 4, "two bars x two models, never twice");
  const statuses = [...Object.values(a.ran), ...Object.values(b.ran)].flatMap((r) => [r.sonnet.status, r.opus.status]).sort();
  assert.deepEqual(statuses, ["already_done", "already_done", "already_done", "already_done", "ok", "ok", "ok", "ok"]);
  assert.deepEqual(pend(), [COUNCIL_SHADOW_PENDING_PREFIX + "c3"], "run keys deleted (the lost claims too)");
  const lag = e.DB.raw.prepare("SELECT shadow_lag_s FROM council_shadow_outputs WHERE candle_key = 'c1'").all().map((r) => r.shadow_lag_s);
  assert.deepEqual(lag, [Math.round((NOW + 120_000 - Date.parse("2026-12-02T09:45:00Z")) / 1000), Math.round((NOW + 120_000 - Date.parse("2026-12-02T09:45:00Z")) / 1000)]);
  await runPendingCouncilShadow(e, { decideWith, validate, schema: SCHEMA, clock: () => NOW + 300_000, client, log: () => {} });
  assert.deepEqual(pend(), []);
  assert.equal(seen.length, 6);
  // Off: the sweep reads nothing.
  const off = env({ COUNCIL_SHADOW_MODELS: "off" });
  off.SIGNAL_CACHE.list = () => { throw new Error("read while off"); };
  assert.deepEqual(await runPendingCouncilShadow(off, { decideWith, validate }), { status: "off" });
});

test("CS-12 a 429 backs off that model only, for 15 minutes; the shared Claude breaker is never tripped by the shadow on a rate limit", async () => {
  const seen = [];
  const e = env();
  const rate = { status: 429, body: { type: "error", error: { type: "rate_limit_error", message: "slow down" } } };
  const first = await run(e, sdkClient((b) => (b.model === "claude-opus-5-5" ? rate : okMessage(b.model, JSON.stringify(ANSWER))), seen));
  assert.deepEqual([first.sonnet.status, first.opus.status], ["ok", "agent_failed"]);
  assert.equal(e.SIGNAL_CACHE.m.get(CLAUDE_BREAKER_KEY), undefined, "the shared breaker untouched");
  assert.equal(JSON.parse(e.SIGNAL_CACHE.m.get(COUNCIL_SHADOW_BACKOFF_PREFIX + "opus")).reason, "rate_limited");
  const ok = sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER)), seen);
  const soon = await run(e, ok, { candleKey: "k-soon", clock: () => NOW + 10 * 60_000 });
  assert.deepEqual([soon.sonnet.status, soon.opus.status], ["ok", "backoff_rate_limited"]);
  const later = await run(e, ok, { candleKey: "k-later", clock: () => NOW + 16 * 60_000 });
  assert.equal(later.opus.status, "ok");
  // Billing and auth still trip the shared breaker (CS-6).
});

test("CS-13 the hourly budget: cap/24 per UTC hour begun, unused budget carried within the day (shadow_budget logged)", async () => {
  assert.equal(councilShadowBudgetNow(24, Date.parse("2026-12-02T00:30:00Z")), 1);
  assert.equal(councilShadowBudgetNow(24, Date.parse("2026-12-02T11:59:00Z")), 12);
  assert.equal(councilShadowBudgetNow(24, Date.parse("2026-12-02T23:00:00Z")), 24);
  const at = (h) => Date.parse(`2026-12-02T${h}:30:00Z`);
  const g = (spentUsd, now) => councilShadowGate({ named: true, allowed: true, hasKey: true, breaker: null, spentUsd, cap: 10, now });
  assert.equal(g(0.42, at("00")), "shadow_budget");
  assert.equal(g(0.42, at("01")), null, "the next hour's share");
  assert.equal(g(0, at("00")), null);
  assert.equal(g(4, at("12")), null, "budget not used in the morning is carried");
  const seen = [], logs = [];
  const e = env({ COUNCIL_SHADOW_MODELS: "opus" });
  await recordAiUsage(e.DB, { source: `${COUNCIL_SHADOW_METER_PREFIX}decision_council`, model: COUNCIL_SHADOW_MODELS.opus.meter, outcome: "ok", usdMicros: 500_000, now: at("00") });
  const r = await run(e, sdkClient((b) => okMessage(b.model, JSON.stringify(ANSWER)), seen), { clock: () => at("00"), log: (x) => logs.push(x) });
  assert.equal(r.opus.status, "shadow_budget");
  assert.equal(seen.length, 0);
  assert.equal(JSON.parse(logs[0]).event, "shadow_budget");
});
