// The shadow council on Claude Sonnet 5.5 and Claude Opus 5.5 (owner 2026-12-02, "Opus & sonnet", relayed by the
// orchestrator after RFC1: the council on Claude Haiku since 11-30 traded at 19% while gpt-oss-120b's 500 trades won 60%).
// At every 15m decision, after the live council answered and the decision is stored, the identical evidence and prompt
// (the live council's own messages) go to each model the owner's FS1 switch COUNCIL_SHADOW_MODELS names (off | sonnet |
// opus | both; default off), with adaptive thinking at the model's default effort and the council's output schema. Each
// answer goes through the same guardrails and plan selection as the live one (`decideFor`, the Decision Engine's
// decide()), and is recorded beside the decision. Never executed: nothing reads these rows but the comparison
// (GET /api/council-shadow, scripts/council-shadow-eval.mjs); the live decision, the EA signal, Omega and the era never
// change.
//   council_shadow_outputs  price-free: model, status, the answer's stance, bias, confidence, strategy, target and entry
//                           type, the stance after the guardrails, the live stance and agreement, tokens and USD.
//   council_shadow_trades   the would-be trade the guardrails built (entry, stop, targets): the evaluation's input only,
//                           like engine_decisions' own trade; no route, page or room reads it.
// Guards before each model's call: the switch names it, the shadow kill switch (src/shadow-switch.mjs), the Worker secret
// ANTHROPIC_API_KEY, the shared Claude breaker (a billing or auth error stops every Claude caller until the next UTC day:
// src/claude-shadow.mjs), and the model's hard daily cap in USD (UTC; Opus 10, Sonnet 5; logged `shadow_cap`). The two
// models run independently: one's failure or bad answer never touches the other's.
import Anthropic from "@anthropic-ai/sdk";
import { recordAiUsage, ensureAiUsageSchema } from "./ai-usage.mjs";
import { shadowAllowed } from "./shadow-switch.mjs";
import { toClaudeRequest, claudeSchema, classifyClaudeError, readClaudeBreaker, tripClaudeBreaker } from "./claude-shadow.mjs";

export const COUNCIL_SHADOW_VERSION = "council-shadow-v1";
export const COUNCIL_SHADOW_MODES = Object.freeze(["off", "sonnet", "opus", "both"]);
/** The meter's source prefix (ai_usage_daily.source): its own, so neither the CL1 cap nor the shadow neuron budget counts it. */
export const COUNCIL_SHADOW_METER_PREFIX = "council-shadow:";
export const COUNCIL_SHADOW_TIMEOUT_MS = 120_000;
export const COUNCIL_SHADOW_MAX_TOKENS = 16_000;
/**
 * The models: the API id, the meter's model name, the hard daily cap (USD, UTC day; COUNCIL_SHADOW_USD_<NAME> may lower
 * it, never raise it) and the first-party rates per million tokens (cache reads as listed: Sonnet 5.5 0.10, Opus 5.5
 * 0.20; 5-minute cache writes 1.25x the input rate). No `fallbacks` on a refusal: a shadow measures this model, so its
 * refusal is recorded as a refusal, never answered by another model.
 */
export const COUNCIL_SHADOW_MODELS = Object.freeze({
  sonnet: Object.freeze({ name: "sonnet", id: "claude-sonnet-5-5", meter: "anthropic:claude-sonnet-5-5", cap_usd: 5, usd_per_m: Object.freeze({ input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 }) }),
  opus: Object.freeze({ name: "opus", id: "claude-opus-5-5", meter: "anthropic:claude-opus-5-5", cap_usd: 10, usd_per_m: Object.freeze({ input: 4, output: 20, cache_read: 0.2, cache_write: 5 }) })
});

export const COUNCIL_SHADOW_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS council_shadow_outputs (
  candle_key TEXT NOT NULL, model TEXT NOT NULL, statement_close TEXT, status TEXT NOT NULL, errors TEXT, stop_reason TEXT,
  answer_stance TEXT, bias TEXT, confidence REAL, strategy TEXT, target TEXT, entry_type TEXT,
  stance TEXT, overruled_by TEXT, live_stance TEXT, agree INTEGER, live_model TEXT,
  latency_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, usd_micros INTEGER,
  version TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (candle_key, model))`,
  `CREATE TABLE IF NOT EXISTS council_shadow_trades (
  candle_key TEXT NOT NULL, model TEXT NOT NULL, trade_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (candle_key, model))`
];

const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const int = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Math.round(Number(x)) : 0);
const word = (x, n = 24) => (typeof x === "string" && x.trim() ? clip(x, n) : null);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

let ready = false;
export function resetCouncilShadowSchemaForTests() { ready = false; }
async function ensureSchema(db) {
  if (ready) return;
  for (const sql of COUNCIL_SHADOW_SCHEMA_SQL) await db.prepare(sql).run();
  ready = true;
}

/** Pure: the owner's FS1 switch COUNCIL_SHADOW_MODELS: off (default) | sonnet | opus | both. */
export function councilShadowMode(env) {
  const v = String(env?.COUNCIL_SHADOW_MODELS ?? "").trim().toLowerCase();
  return COUNCIL_SHADOW_MODES.includes(v) ? v : "off";
}
/** Pure: the models the switch names, in a fixed order (sonnet, opus). */
export function councilShadowModels(env) {
  const m = councilShadowMode(env);
  return m === "both" ? [COUNCIL_SHADOW_MODELS.sonnet, COUNCIL_SHADOW_MODELS.opus] : m === "off" ? [] : [COUNCIL_SHADOW_MODELS[m]];
}
export const councilShadowEnabled = (env) => councilShadowMode(env) !== "off";

/** Pure: a model's cap today in USD: COUNCIL_SHADOW_USD_SONNET / _OPUS may lower it, never raise it. */
export function councilShadowCap(env, model) {
  const v = Number(env?.[`COUNCIL_SHADOW_USD_${model.name.toUpperCase()}`]);
  return Number.isFinite(v) && v >= 0 ? Math.min(v, model.cap_usd) : model.cap_usd;
}

/** Pure: one response's cost in micro-dollars at the model's rates. */
export function councilShadowUsdMicros(model, { input = 0, output = 0, cacheRead = 0, cacheWrite = 0 } = {}) {
  const r = model.usd_per_m;
  return Math.round(int(input) * r.input + int(output) * r.output + int(cacheRead) * r.cache_read + int(cacheWrite) * r.cache_write);
}

/** Today's (UTC) spend of one model in USD from the meter. Never throws: an unreadable meter counts as the cap reached. */
export async function councilShadowSpendToday(db, model, { now = Date.now() } = {}) {
  try {
    await ensureAiUsageSchema(db);
    const r = await db.prepare("SELECT COALESCE(SUM(usd_micros), 0) AS u, COALESCE(SUM(calls), 0) AS calls FROM ai_usage_daily WHERE day = ? AND model = ? AND source LIKE ?")
      .bind(dayOf(now), model.meter, `${COUNCIL_SHADOW_METER_PREFIX}%`).first();
    return { usd: (Number(r?.u) || 0) / 1e6, calls: Number(r?.calls) || 0, error: null };
  } catch (e) {
    return { usd: Infinity, calls: 0, error: clip(e?.message ?? e, 120) };
  }
}

/** Pure: why a model's call must not run, or null. Order: switch, kill switch, key, breaker, cap. */
export function councilShadowGate({ named, allowed, hasKey, breaker, spentUsd, cap, now }) {
  if (!named) return "council_shadow_off";
  if (!allowed) return "shadow_off";
  if (!hasKey) return "no_key";
  if (breaker && Number(breaker.until_ms) > now) return `breaker_${breaker.reason || "open"}`;
  if (!(spentUsd < cap)) return "shadow_cap";
  return null;
}

/**
 * One model's shadow answer for a decision. Never throws; never touches the live decision. `decideFor(answer)` is the
 * Decision Engine's decide() on this answer with the live guards ({ stance, trade, overruled }); `validate` its council
 * check. `client` is injectable (tests).
 */
export async function runCouncilShadowModel(env, model, { candleKey, statementClose = null, messages, schema = null, validate = () => ({ valid: true }), decideFor = () => null, live = {}, clock = () => Date.now(), client = null, timeoutMs = COUNCIL_SHADOW_TIMEOUT_MS, log = console.log } = {}) {
  try {
    if (!env?.DB) return { status: "unavailable", model: model.name };
    const now = clock();
    const named = councilShadowModels(env).some((m) => m.name === model.name);
    const allowed = named ? await shadowAllowed(env) : false;
    const hasKey = Boolean(String(env?.ANTHROPIC_API_KEY ?? "").trim()) || Boolean(client);
    const breaker = named && allowed && hasKey ? await readClaudeBreaker(env) : null;
    const spend = named && allowed && hasKey ? await councilShadowSpendToday(env.DB, model, { now }) : { usd: 0 };
    const cap = councilShadowCap(env, model);
    const gate = councilShadowGate({ named, allowed, hasKey, breaker, spentUsd: spend.usd, cap, now });
    if (gate === "shadow_cap") log(JSON.stringify({ event: "shadow_cap", model: model.id, spent_usd: Number.isFinite(spend.usd) ? Math.round(spend.usd * 100) / 100 : null, cap_usd: cap }));
    if (gate) return { status: gate, model: model.name, ...(gate === "shadow_cap" ? { spent_usd: spend.usd, cap_usd: cap } : {}) };
    await ensureSchema(env.DB);
    if (await env.DB.prepare("SELECT 1 AS x FROM council_shadow_outputs WHERE candle_key = ? AND model = ?").bind(candleKey, model.id).first()) return { status: "already_done", model: model.name };

    const req = toClaudeRequest(messages);
    if (!req.messages.length) return { status: "no_input", model: model.name };
    const api = client ?? new Anthropic({ apiKey: String(env.ANTHROPIC_API_KEY).trim(), maxRetries: 0, timeout: timeoutMs });
    // Adaptive thinking at the model's default effort (no effort sent); the council's schema; the system prompt (the
    // stable part) marked for the prompt cache by toClaudeRequest.
    const params = {
      model: model.id, max_tokens: COUNCIL_SHADOW_MAX_TOKENS, messages: req.messages, ...(req.system ? { system: req.system } : {}),
      thinking: { type: "adaptive" },
      ...(schema ? { output_config: { format: { type: "json_schema", schema: claudeSchema(schema) } } } : {})
    };
    const row = { status: "agent_failed", errors: null, stop_reason: null, answer: null, decided: null, latency_ms: null, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 };
    const t0 = clock();
    let outcome = "ok";
    try {
      const res = await api.messages.create(params, { timeout: timeoutMs });
      row.latency_ms = clock() - t0;
      const u = res?.usage ?? {};
      Object.assign(row, { input: int(u.input_tokens), output: int(u.output_tokens), cacheRead: int(u.cache_read_input_tokens), cacheWrite: int(u.cache_creation_input_tokens), stop_reason: res?.stop_reason ?? null });
      row.usd = councilShadowUsdMicros(model, { input: row.input, output: row.output, cacheRead: row.cacheRead, cacheWrite: row.cacheWrite });
      const text = (res?.content ?? []).filter((b) => b?.type === "text").map((b) => b.text).join("");
      if (res?.stop_reason === "refusal") Object.assign(row, { status: "refusal", errors: clip(res?.stop_details?.category ?? "refusal", 120) });
      else if (res?.stop_reason === "max_tokens") Object.assign(row, { status: "invalid_output", errors: "answer_cut_off" });
      else {
        let answer = null;
        try { answer = JSON.parse(text); } catch { answer = null; }
        const v = answer == null ? { valid: false, errors: ["unparseable"] } : validate(answer);
        if (v?.valid) {
          row.answer = answer;
          try { row.decided = decideFor(answer) ?? null; } catch (e) { row.decided = null; row.errors = clip(`decide: ${e?.message ?? e}`, 200); }
          row.status = row.decided ? "ok" : "decide_failed";
        } else Object.assign(row, { status: "invalid_output", errors: clip((v?.errors || []).slice(0, 6).join(", "), 300) });
      }
    } catch (error) {
      row.latency_ms = clock() - t0;
      const c = classifyClaudeError(error);
      outcome = c.outcome;
      // A billing or auth error stops every Claude caller until the next UTC day; a rate limit for an hour (shared breaker).
      if (c.trip) await tripClaudeBreaker(env, c.trip, now);
      Object.assign(row, { status: c.outcome === "timeout" ? "timeout" : "agent_failed", errors: clip(`${error?.status ?? ""} ${error?.message ?? error}`, 300) });
    }

    await recordAiUsage(env.DB, { source: `${COUNCIL_SHADOW_METER_PREFIX}decision_council`, model: model.meter, outcome: outcome === "ok" ? "ok" : outcome, prompt: row.input + row.cacheRead + row.cacheWrite, completion: row.output, cached: row.cacheRead, cacheWrite: row.cacheWrite, usdMicros: row.usd, now });
    const a = row.answer && typeof row.answer === "object" ? row.answer : {};
    const stance = row.decided ? word(row.decided.stance) : null;
    const liveStance = word(live.stance);
    const agree = stance && liveStance ? (stance === liveStance ? 1 : 0) : null;
    const createdAt = new Date(now).toISOString();
    await env.DB.prepare(
      "INSERT INTO council_shadow_outputs (candle_key, model, statement_close, status, errors, stop_reason, answer_stance, bias, confidence, strategy, target, entry_type, stance, overruled_by, live_stance, agree, live_model, " +
      "latency_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, usd_micros, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(candle_key, model) DO NOTHING"
    ).bind(candleKey, model.id, statementClose, row.status, row.errors, row.stop_reason, word(a.stance), word(a.bias), Number.isFinite(Number(a.confidence)) ? Number(a.confidence) : null,
      word(a.strategy, 40), word(a.target), word(a.entry_type), stance, word(row.decided?.overruled?.by), liveStance, agree, word(live.model, 80),
      row.latency_ms, row.input, row.output, row.cacheRead, row.cacheWrite, row.usd, COUNCIL_SHADOW_VERSION, createdAt).run();
    if (row.decided?.trade) {
      await env.DB.prepare("INSERT INTO council_shadow_trades (candle_key, model, trade_json, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(candle_key, model) DO NOTHING")
        .bind(candleKey, model.id, JSON.stringify(row.decided.trade), createdAt).run();
    }
    return { status: row.status, model: model.name, stance, live_stance: liveStance, agree, usd: row.usd / 1e6, latency_ms: row.latency_ms };
  } catch (error) {
    return { status: "error", model: model.name, message: clip(error?.message ?? error, 200) };
  }
}

/** Every named model at once, each on its own: one model's failure never touches another's. Never throws. */
export async function runCouncilShadow(env, opts = {}) {
  const models = councilShadowModels(env);
  if (!models.length) return { status: "off" };
  const settled = await Promise.allSettled(models.map((m) => runCouncilShadowModel(env, m, opts)));
  return Object.fromEntries(models.map((m, i) => [m.name, settled[i].status === "fulfilled" ? settled[i].value : { status: "error", model: m.name, message: clip(settled[i].reason?.message ?? settled[i].reason, 200) }]));
}

/** The retention of both tables (the answers and the would-be trades alike). */
export const COUNCIL_SHADOW_KEEP_DAYS = 180;

/** Sweep step: drops shadow answers and would-be trades older than COUNCIL_SHADOW_KEEP_DAYS, the same cut for both. */
export async function pruneCouncilShadow(env, { now = Date.now(), days = COUNCIL_SHADOW_KEEP_DAYS } = {}) {
  if (!env?.DB) return { status: "unavailable" };
  await ensureSchema(env.DB);
  const cut = new Date(now - days * 86_400_000).toISOString();
  await env.DB.prepare("DELETE FROM council_shadow_outputs WHERE created_at < ?").bind(cut).run();
  await env.DB.prepare("DELETE FROM council_shadow_trades WHERE created_at < ?").bind(cut).run();
  return { status: "ok" };
}

/**
 * GET /api/council-shadow: the switch, the key's presence (never its value), the breaker, and per model today's spend
 * against its cap, and over `days`: answers, validity, the stance mix after the guardrails, agreement with the live
 * stance, tokens and USD. Price-free: it never reads council_shadow_trades.
 */
export async function readCouncilShadow(env, { days = 14, now = Date.now() } = {}) {
  const n = Math.min(Math.max(Math.round(Number(days) || 14), 1), 90);
  const out = {
    version: COUNCIL_SHADOW_VERSION, mode: councilShadowMode(env), key_configured: Boolean(String(env?.ANTHROPIC_API_KEY ?? "").trim()), days: n,
    note: "Shadow only, never executed: the live council's evidence and prompt, after it; nothing reads these answers but this comparison and the pre-registered evaluation."
  };
  const models = Object.values(COUNCIL_SHADOW_MODELS);
  if (!env?.DB) return { ...out, error: "unavailable", models: models.map((m) => ({ name: m.name, id: m.id, cap_usd: councilShadowCap(env, m) })) };
  try {
    await ensureSchema(env.DB);
    const breaker = await readClaudeBreaker(env);
    const since = new Date(now - (n - 1) * 86_400_000).toISOString().slice(0, 10);
    const per = [];
    for (const m of models) {
      const spend = await councilShadowSpendToday(env.DB, m, { now });
      const r = await env.DB.prepare(
        "SELECT COUNT(*) AS answers, SUM(status = 'ok') AS ok, SUM(status = 'invalid_output') AS invalid, SUM(status = 'refusal') AS refusals, SUM(status = 'timeout') AS timeouts, SUM(status IN ('agent_failed', 'decide_failed')) AS failed, " +
        "SUM(stance = 'BUY') AS buy, SUM(stance = 'SELL') AS sell, SUM(stance = 'WAIT') AS wait, SUM(agree IS NOT NULL) AS compared, SUM(agree = 1) AS agreed, " +
        "SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(cache_read_tokens) AS cache_read_tokens, SUM(usd_micros) AS usd_micros, AVG(latency_ms) AS avg_latency_ms " +
        "FROM council_shadow_outputs WHERE model = ? AND substr(created_at, 1, 10) >= ?"
      ).bind(m.id, since).first();
      const answers = Number(r?.answers) || 0, ok = Number(r?.ok) || 0, compared = Number(r?.compared) || 0;
      per.push({
        name: m.name, id: m.id, named: councilShadowModels(env).some((x) => x.name === m.name),
        today: { day: dayOf(now), usd: Number.isFinite(spend.usd) ? Math.round(spend.usd * 1e4) / 1e4 : null, cap_usd: councilShadowCap(env, m), calls: spend.calls, capped: !(spend.usd < councilShadowCap(env, m)), meter_error: spend.error },
        answers, ok, invalid: Number(r?.invalid) || 0, refusals: Number(r?.refusals) || 0, timeouts: Number(r?.timeouts) || 0, failed: Number(r?.failed) || 0,
        validity_rate: answers ? Math.round((ok / answers) * 1000) / 1000 : null,
        stances: { buy: Number(r?.buy) || 0, sell: Number(r?.sell) || 0, wait: Number(r?.wait) || 0 },
        compared, agreement_rate: compared ? Math.round(((Number(r?.agreed) || 0) / compared) * 1000) / 1000 : null,
        input_tokens: Number(r?.input_tokens) || 0, output_tokens: Number(r?.output_tokens) || 0, cache_read_tokens: Number(r?.cache_read_tokens) || 0,
        usd: Math.round(Number(r?.usd_micros) || 0) / 1e6, usd_per_answer: answers ? Math.round((Number(r?.usd_micros) || 0) / answers) / 1e6 : null,
        avg_latency_ms: r?.avg_latency_ms == null ? null : Math.round(Number(r.avg_latency_ms))
      });
    }
    return { ...out, breaker: breaker && Number(breaker.until_ms) > now ? { reason: breaker.reason, until: new Date(Number(breaker.until_ms)).toISOString() } : null, models: per };
  } catch (error) {
    return { ...out, error: clip(error?.message ?? error, 200) };
  }
}
