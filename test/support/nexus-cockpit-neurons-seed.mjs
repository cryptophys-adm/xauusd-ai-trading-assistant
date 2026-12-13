// Nexus cockpit › Neuron Budget: the fixture of GET /api/neuron-allocation?days=7
// (test/fixtures/nexus-cockpit/neurons/neuron-allocation.json) is this seed's answer from the AI Worker's real reader
// (src/neuron-allocation.mjs readNeuronAllocation, wrapped as src/index.ts sends it) over a synthetic D1 and KV, in
// the way test/neuron-allocation.test.mjs fakes them. A busy, healthy week for a UI mockup, not production data:
//   - room messages (agent_thread_messages, grouped) for nine agents in the M15, H1, H4 and D1 rooms, each day of the
//     window (the weekend quiet, the last day cut at the 14:00 UTC clock); an agent benched in a room answers every
//     4th bar there, so its calls drop to a quarter from its demotion on;
//   - the meter (ai_usage_daily, 30 days) built from those messages, plus the council, the room memo counters, the
//     metric shadow and the model arena's challenger, so neurons, the memo and the prompt cache are priced by the
//     real code;
//   - the 30-day scorecards snapshot, the allocation state (KV) and its logged changes, consistent with the rules
//     (demote below 45% of at least 60 decided calls, back at 50%);
//   - the metric shadow's 15m rows (the rebuttal arm retired 2026-11-19: METRIC_REBUTTAL off, no rebuttal rows) and the
//     model arena's rows since it started.
// Deterministic: a fixed clock and a seeded generator. No price, no broker, no address anywhere.
// Regenerate:
//   node test/support/nexus-cockpit-neurons-seed.mjs --write
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readNeuronAllocation } from "../../src/neuron-allocation.mjs";
import { ALLOCATION_STATE_KEY } from "../../src/agent-allocation.mjs";

/** The reader's clock. */
export const NOW = Date.parse("2026-12-11T14:00:00.000Z");
export const DAYS = 7;
const DAY_MS = 86_400_000;
const GEMMA = "@cf/google/gemma-4-26b-a4b-it";
const OSS120 = "@cf/openai/gpt-oss-120b";
const OSS20 = "@cf/openai/gpt-oss-20b";
const GLM = "@cf/zai-org/glm-4.7-flash";
const ARENA = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
const iso = (ms) => new Date(ms).toISOString();
const dayOf = (ms) => iso(ms).slice(0, 10);
const r3 = (x) => Math.round(x * 1000) / 1000;

/** mulberry32: the same sequence on every run. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bars per day of each room. */
const BARS = { M15: 96, H1: 24, H4: 6, D1: 1 };
const TF = { M15: "15", H1: "60", H4: "240", D1: "1D" };
/**
 * The roster: model, calls per bar in each room it sits in, tokens per call (input and output), the 30-day record per
 * room as [hit, miss]. The moderator's turns are the rooms' conclusions.
 */
const AGENTS = [
  { agent: "moderator", model: OSS120, tpc: 4200, perBar: { M15: 1.2, H1: 1.4, H4: 1.5, D1: 2 }, record: { M15: [112, 88], H1: [40, 34], H4: [38, 32], D1: [11, 9] } },
  { agent: "technical", model: GEMMA, tpc: 2600, perBar: { M15: 2, H1: 2, H4: 2.5, D1: 3 }, record: { M15: [121, 79], H1: [46, 30], H4: [40, 28], D1: [13, 8] } },
  { agent: "risk", model: GEMMA, tpc: 2400, perBar: { M15: 2, H1: 2, H4: 2.5, D1: 3 }, record: { M15: [98, 92], H1: [37, 35], H4: [33, 33], D1: [10, 10] } },
  { agent: "projection", model: GEMMA, tpc: 3100, perBar: { M15: 2, H1: 2, H4: 2.5, D1: 3 }, record: { M15: [90, 92], H1: [34, 31], H4: [29, 39], D1: [9, 10] } },
  { agent: "news", model: GLM, tpc: 2200, perBar: { M15: 1.5, H1: 2, H4: 2.5 }, record: { M15: [72, 108], H1: [29, 40], H4: [27, 38] } },
  { agent: "m15", model: OSS20, tpc: 3400, perBar: { M15: 1 }, record: { M15: [124, 76] } },
  { agent: "h1", model: OSS20, tpc: 3600, perBar: { H1: 1.5 }, record: { H1: [50, 28] } },
  { agent: "h4", model: OSS20, tpc: 3800, perBar: { H4: 2 }, record: { H4: [27, 43] } },
  { agent: "d1", model: OSS20, tpc: 4200, perBar: { D1: 3 }, record: { D1: [34, 16] } }
];
/** Grounding of the 15m agents in the metric shadow (share of cited metrics on their data's menu). */
const GROUNDING = { technical: 0.87, risk: 0.81, projection: 0.74, news: 0.68, m15: 0.91 };

const demoteReason = (rate, n) => `30-day record ${Math.round(rate * 100)}% of ${n} decided calls, below 45%`;
const promoteReason = (rate, n) => `30-day record back to ${Math.round(rate * 100)}% of ${n} (line 50%)`;
/** The allocation log, oldest first (the reader gets it newest first). */
const EVENTS = [
  { at: "2026-11-27T08:00:02.000Z", room: "H1", agent: "projection", from: "live", to: "shadow", hit: 27, miss: 34 },
  { at: "2026-11-30T16:00:03.000Z", room: "H4", agent: "projection", from: "live", to: "shadow", hit: 29, miss: 39 },
  { at: "2026-12-03T10:00:02.000Z", room: "H1", agent: "projection", from: "shadow", to: "live", hit: 34, miss: 31 },
  { at: "2026-12-04T13:00:02.000Z", room: "H1", agent: "news", from: "live", to: "shadow", hit: 29, miss: 40 },
  { at: "2026-12-06T23:00:03.000Z", room: "H4", agent: "news", from: "live", to: "shadow", hit: 27, miss: 38 },
  { at: "2026-12-07T09:00:03.000Z", room: "M15", agent: "news", from: "live", to: "shadow", hit: 72, miss: 108 },
  { at: "2026-12-09T15:00:04.000Z", room: "H4", agent: "h4", from: "live", to: "shadow", hit: 27, miss: 43 }
].map((e, i) => {
  const n = e.hit + e.miss, rate = e.hit / n;
  return { id: i + 1, at: e.at, room: e.room, agent: e.agent, from_status: e.from, to_status: e.to, hit_rate: r3(rate), scored: n, reason: e.to === "shadow" ? demoteReason(rate, n) : promoteReason(rate, n) };
});

/** The state the log leaves: the last change per room and agent. */
function stateOf(events) {
  const rooms = {};
  for (const e of events) (rooms[e.room] ||= {})[e.agent] = { status: e.to_status, since: e.at, hit_rate: e.hit_rate, scored: e.scored, reason: e.reason };
  return { rooms, updated_at: events.at(-1).at };
}
/** Whether an agent was benched in a room on a day (the last change on or before it). */
function benchedOn(agent, room, day) {
  const last = EVENTS.filter((e) => e.agent === agent && e.room === room && e.at.slice(0, 10) <= day).at(-1);
  return last?.to_status === "shadow";
}

/** The 30 days of the meter, oldest first, with their activity: weekdays full, the weekend quiet, today to 14:00. */
function calendar(next) {
  const out = [];
  for (let i = 29; i >= 0; i -= 1) {
    const ms = NOW - i * DAY_MS, day = dayOf(ms), wd = new Date(ms).getUTCDay();
    const factor = i === 0 ? 0.58 : wd === 6 ? 0.18 : wd === 0 ? 0.24 : 0.92 + 0.16 * next();
    out.push({ day, factor });
  }
  return out;
}

function zeroUsage(day, source, model) {
  return { day, source, model, calls: 0, failed: 0, timeouts: 0, prompt_tokens: 0, completion_tokens: 0, memo_hits: 0, memo_same: 0, reused: 0, cached_tokens: 0, usd_micros: 0, cache_write_tokens: 0 };
}

/** The synthetic tables. */
export function buildTables() {
  const next = rng(20261211);
  const cal = calendar(next);
  // Room messages, grouped per (day, room, agent, model).
  const messages = [];
  for (const { day, factor } of cal) {
    for (const a of AGENTS) {
      for (const [room, perBar] of Object.entries(a.perBar)) {
        const bench = benchedOn(a.agent, room, day) ? 0.25 : 1;
        const calls = Math.max(1, Math.round(BARS[room] * perBar * factor * bench * (0.9 + 0.2 * next())));
        const tokens = Math.round(calls * a.tpc * (0.93 + 0.14 * next()));
        messages.push({ day, room, agent: a.agent, model: a.model, calls, tokens });
      }
    }
  }
  // The meter: the rooms' messages by schema, then the council, the memo counters and the shadow arms.
  const usage = new Map();
  const add = (day, source, model, delta) => {
    const k = `${day}|${source}|${model}`;
    const u = usage.get(k) || zeroUsage(day, source, model);
    for (const [key, v] of Object.entries(delta)) u[key] += v;
    usage.set(k, u);
  };
  for (const m of messages) {
    const conclusion = m.agent === "moderator";
    const source = (m.room === "M15" ? "war_room_" : "tf_room_") + (conclusion ? "conclusion" : "opening");
    const share = conclusion ? 0.8 : 0.86;
    const prompt = Math.round(m.tokens * share);
    add(m.day, source, m.model, {
      calls: m.calls, prompt_tokens: prompt, completion_tokens: m.tokens - prompt,
      cached_tokens: Math.round(prompt * (0.36 + 0.12 * next())),
      failed: next() < 0.3 ? 1 : 0, timeouts: next() < 0.12 ? 1 : 0,
      reused: conclusion ? 0 : Math.round(m.calls * (0.06 + 0.05 * next()))
    });
  }
  for (const { day, factor } of cal) {
    const calls = Math.max(1, Math.round(48 * factor * (0.9 + 0.2 * next())));
    const tokens = Math.round(calls * 6200 * (0.94 + 0.12 * next()));
    const prompt = Math.round(tokens * 0.82);
    add(day, "decision_council", OSS120, { calls, prompt_tokens: prompt, completion_tokens: tokens - prompt, cached_tokens: Math.round(prompt * 0.44) });
    for (const schema of ["war_room_opening", "tf_room_opening"]) {
      const live = [...usage.values()].filter((u) => u.day === day && u.source === schema).reduce((n, u) => n + u.calls, 0);
      const hits = Math.round(live * (schema === "war_room_opening" ? 0.27 : 0.19) * (0.9 + 0.2 * next()));
      add(day, `evidence_memo:${schema}`, GEMMA, { memo_hits: hits, memo_same: Math.round(hits * (0.72 + 0.1 * next())) });
    }
  }
  // Metric shadow (15m room, the window since NOW - 7 days): one call every other bar per agent, on weekday activity.
  const metric = [];
  const stances = ["BUY", "SELL", "WAIT"];
  const since = NOW - DAYS * DAY_MS;
  for (const { day, factor } of cal) {
    const start = Math.max(Date.parse(`${day}T00:00:00.000Z`), since);
    const end = Math.min(Date.parse(`${day}T00:00:00.000Z`) + DAY_MS, NOW);
    if (end <= start) continue;
    const part = (end - start) / DAY_MS;
    for (const agent of Object.keys(GROUNDING)) {
      const n = Math.max(1, Math.round(48 * factor * part * (0.88 + 0.24 * next())));
      let calls = 0, prompt = 0, completion = 0;
      for (let i = 0; i < n; i += 1) {
        const ok = next() > 0.035;
        const cited = 4 + Math.floor(next() * 4);
        let grounded = 0;
        for (let c = 0; c < cited; c += 1) if (next() < GROUNDING[agent]) grounded += 1;
        const stance = stances[Math.floor(next() * 3)];
        const control = next() < 0.71 ? stance : stances[Math.floor(next() * 3)];
        const decide = (p) => { const x = next(); return x < 0.18 ? null : x < 0.18 + 0.82 * p ? "hit" : "miss"; };
        const usageTokens = Math.round(2900 + next() * 900);
        metric.push({
          agent, stance: ok ? stance : null, control_stance: control, cited: ok ? cited : 0, grounded: ok ? grounded : 0,
          status: ok ? "ok" : "invalid", usage_tokens: usageTokens, latency_ms: Math.round(3800 + next() * 4200),
          result: ok ? decide(0.58) : null, control_result: decide(0.53)
        });
        calls += 1; prompt += Math.round(usageTokens * 0.84); completion += usageTokens - Math.round(usageTokens * 0.84);
      }
      add(day, "shadow:metric_opening", GEMMA, { calls, prompt_tokens: prompt, completion_tokens: completion, cached_tokens: Math.round(prompt * 0.4) });
    }
  }
  // Model arena: the council since 2026-11-14, the War Room conclusion since 2026-11-26, about every 8th 15m bar.
  const arena = [];
  const startOf = { decision_council: "2026-11-14", war_room_conclusion: "2026-11-26" };
  for (const { day, factor } of cal) {
    for (const role of ["decision_council", "war_room_conclusion"]) {
      if (day < startOf[role]) continue;
      const n = Math.max(1, Math.round(6 * factor * (0.9 + 0.2 * next())));
      let calls = 0, prompt = 0, completion = 0, cached = 0;
      for (let i = 0; i < n; i += 1) {
        const offset = role === "decision_council" ? 2 : 6;
        const bar = Date.parse(`${day}T00:00:00.000Z`) + ((offset + 8 * i) % 96) * 900_000;
        if (bar > NOW - 900_000) continue;
        const x = next();
        const status = x < 0.93 ? "ok" : x < 0.97 ? "invalid_json" : "timeout";
        const liveX = next();
        const liveStatus = liveX < 0.9 ? "ok" : liveX < 0.97 ? "ok_retry" : "failed";
        const liveStance = liveStatus === "failed" ? null : stances[Math.floor(next() * 3)];
        const stance = status === "ok" ? (liveStance && next() < 0.74 ? liveStance : stances[Math.floor(next() * 3)]) : null;
        const scored = status === "ok" && liveStance && NOW - bar > 4 * 3_600_000 && next() < 0.82;
        const out = (s, p) => (s === "WAIT" ? (next() < p ? "hit" : "missed_opportunity") : next() < 0.1 ? "neutral" : next() < p ? "hit" : "miss");
        const p = status === "ok" ? Math.round(4800 + next() * 900) : 0;
        const c = status === "ok" ? Math.round(780 + next() * 260) : 0;
        const k = Math.round(p * (0.46 + 0.1 * next()));
        arena.push({
          role, candle_key: `XAUUSD:15:${iso(bar)}`, statement_close: iso(bar + 900_000), model: ARENA, status, stance,
          confidence: stance ? r3(0.48 + next() * 0.3) : null, latency_ms: status === "timeout" ? 90_000 : Math.round(8200 + next() * 7600),
          prompt_tokens: p, completion_tokens: c, cached_tokens: k,
          live_model: OSS120, live_status: liveStatus, live_stance: liveStance, live_latency_ms: liveStance ? Math.round(5600 + next() * 5200) : null,
          result: scored ? out(stance, 0.57) : null, live_result: scored ? out(liveStance, 0.52) : null
        });
        if (p) { calls += 1; prompt += p; completion += c; cached += k; }
      }
      if (calls) add(day, `shadow:arena:${role}`, ARENA, { calls, prompt_tokens: prompt, completion_tokens: completion, cached_tokens: cached });
    }
  }
  // The 30-day scorecards snapshot: one card per agent and room timeframe.
  const cards = [];
  for (const a of AGENTS) {
    for (const [room, [hit, miss]] of Object.entries(a.record)) {
      const neutral = Math.round((hit + miss) * 0.12), wait = Math.round((hit + miss) * 0.3);
      cards.push({
        subject: `agent:${a.agent}`, source: "room", timeframe: TF[room], n: hit + miss + neutral + wait,
        directional: { n: hit + miss + neutral, hit, miss, neutral, hit_rate: r3(hit / (hit + miss)) },
        wait: { n: wait, hit: Math.round(wait * 0.6), missed_opportunity: wait - Math.round(wait * 0.6), accuracy: r3(Math.round(wait * 0.6) / wait) },
        by_session: {}, brier: r3(0.21 + 0.04 * next())
      });
    }
  }
  cards.sort((x, y) => x.subject.localeCompare(y.subject) || x.timeframe.localeCompare(y.timeframe));
  return { messages, usage: [...usage.values()], metric, arena, cards, events: EVENTS, state: stateOf(EVENTS) };
}

/** A D1 stand-in answering the reader's queries from the tables (statements as in test/neuron-allocation.test.mjs). */
export function fakeEnv(t) {
  const sum = (rows, k) => rows.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  const groupBy = (rows, keys) => {
    const m = new Map();
    for (const r of rows) { const k = keys.map((x) => r[x]).join("|"); (m.get(k) || m.set(k, []).get(k)).push(r); }
    return [...m.values()];
  };
  const all = (sql, args) => {
    if (sql.includes("FROM agent_thread_messages WHERE ts >= ?")) return t.messages.filter((m) => m.day >= args[0]);
    if (sql.startsWith("SELECT * FROM ai_usage_daily WHERE day >= ?")) {
      return t.usage.filter((u) => u.day >= args[0]).sort((a, b) => b.day.localeCompare(a.day) || a.source.localeCompare(b.source) || a.model.localeCompare(b.model)).map((u) => ({ ...u }));
    }
    if (sql.includes("FROM ai_usage_daily WHERE day >= ? AND source IN ('decision_council', 'war_room_conclusion')")) {
      const rows = t.usage.filter((u) => u.day >= args[0] && (u.source === "decision_council" || u.source === "war_room_conclusion"));
      return groupBy(rows, ["source", "model"]).map((g) => ({ source: g[0].source, model: g[0].model, calls: sum(g, "calls"), prompt_tokens: sum(g, "prompt_tokens"), completion_tokens: sum(g, "completion_tokens") }));
    }
    if (sql.includes("FROM ai_usage_daily WHERE day = ? AND source >= 'shadow:'")) {
      const rows = t.usage.filter((u) => u.day === args[0] && u.source.startsWith("shadow:"));
      return groupBy(rows, ["source", "model"]).map((g) => ({ source: g[0].source, model: g[0].model, calls: sum(g, "calls"), p: sum(g, "prompt_tokens"), c: sum(g, "completion_tokens"), k: sum(g, "cached_tokens") }));
    }
    if (sql.includes("FROM agent_allocation_events ORDER BY id DESC LIMIT ?")) return [...t.events].reverse().slice(0, args[0]);
    if (sql.includes("FROM metric_shadow_outputs WHERE room = ? AND bar_time >= ?")) return t.metric;
    if (sql.includes("FROM metric_shadow_rebuttals WHERE room = ? AND bar_time >= ?")) return [];
    if (sql.includes("FROM model_arena_outputs WHERE statement_close >= ?")) return t.arena.filter((r) => r.statement_close >= args[0]);
    return [];
  };
  const first = (sql) => {
    if (sql.includes("FROM scorecard_snapshots WHERE days = ?")) return { computed_at: iso(NOW - 6 * 60_000), body: JSON.stringify(t.cards) };
    return null;
  };
  const DB = {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async run() { return { success: true, meta: { changes: 0 } }; },
        async all() { return { results: all(sql, args) }; },
        async first() { return first(sql, args); }
      };
      return stmt;
    }
  };
  const kv = new Map([[ALLOCATION_STATE_KEY, JSON.stringify(t.state)]]);
  const SIGNAL_CACHE = { async get(key) { return kv.get(key) ?? null; }, async put(key, value) { kv.set(key, value); } };
  // The metric rebuttal arm was retired on 2026-11-19 (src/metric-shadow.mjs); everything else on its defaults.
  return { DB, SIGNAL_CACHE, METRIC_REBUTTAL: "off" };
}

/** The response body of GET /api/neuron-allocation?days=7 at NOW. */
export async function seedNeurons() {
  return readNeuronAllocation(fakeEnv(buildTables()), { days: DAYS, now: NOW });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const dir = fileURLToPath(new URL("../fixtures/nexus-cockpit/neurons/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}neuron-allocation.json`, `${JSON.stringify(await seedNeurons(), null, 2)}\n`);
  console.log(`wrote ${dir}neuron-allocation.json`);
}
