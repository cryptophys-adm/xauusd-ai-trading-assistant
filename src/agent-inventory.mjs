// The agent inventory and the AI logic matrix (owner 2026-11-15: "setuju semuanya", items a/P4). Both are generated
// from the code, so they stay current: the room rosters (DESK_AGENTS, TF_DESKS, MACRO_AGENTS, the HUD manifests'
// rooms, the news thread's agents), the role models (roleModels), the kernel ids (HUD_PLATFORM_IDS) and the AI
// tasks of organism.json. test/agent-inventory.test.mjs keeps them equal to the rosters and to the DNA.
//   GET /api/agents/inventory  xauusd-agents-inventory.v1: every agent that speaks in a room, with its rooms,
//                              models, trigger, tables, kernel id and its last message (D1, 7 days).
//   GET /api/ai/logic          xauusd-ai-logic.v1: every AI task (engine) of the DNA, with its source, trigger, model,
//                              inputs, output, validation, consumers, meter labels and use (ai_usage_daily).
// The DNA links the inventory with one top-level field (agents_inventory), never inside an organ: the platform's
// census reads agents[] as registerable genes, and these room seats are not kernel agents.
import ORGANISM from "../organism.json" with { type: "json" };
import { DESK_AGENTS } from "./war-room.mjs";
import { TF_DESKS } from "./timeframe-threads.mjs";
import { MACRO_AGENTS } from "./macro-room.mjs";
import { roleModels } from "./model-call.mjs";
import { HUD_NAMES, hudAgentsIn } from "./hud-reading.mjs";
import { HUD_PLATFORM_IDS } from "./platform-reports.mjs";
import { MANIFESTS } from "./indicator-manifests.mjs";
import { STRATEGY_AGENTS, AGENT_BREAKER, DEFAULT_AGENT, agentStatuses, agentPolicyMode, configuredLiveAgents, strategyAgentsMode, suspendedAgents } from "./strategy-agents.mjs";
import { readAgentPolicy, policyView } from "./agent-policy.mjs";
import { readPlanLearning } from "./plan-learning.mjs";

export const INVENTORY_SCHEMA = "xauusd-agents-inventory.v1";
export const AI_LOGIC_SCHEMA = "xauusd-ai-logic.v1";
export const INVENTORY_HREF = "/api/agents/inventory";
const WORKER = "xauusd-ai-trading-assistant";
const DAY_MS = 86_400_000;
/** An agent with no message in this many days reads as dormant (a weekend is two days). */
export const DORMANT_AFTER_DAYS = 7;
const KERNEL_CAPABILITIES = Object.freeze(["signals.observe", "reports.publish", "memory.recall", "memory.remember"]);

/** The rooms: who sits where, what wakes the room, what it reads and writes, and its switch. */
export const ROOMS = Object.freeze({
  warroom: {
    name: "15m War Room", flag: "WAR_ROOM_ENABLED", thread: "warroom:<day>",
    trigger: "each 15m bar close (queue task live_room; the 15-minute sweep runs a missed room)",
    reads: ["KV hud:15:<candle> (HUD snapshot)", "KV context:m5:latest", "D1 ai_syntheses", "D1 agent_threads (News Daily, macro)", "D1 outcome_scores (reputation)"],
    writes: ["D1 agent_threads", "D1 agent_thread_messages", "D1 ai_usage_daily"],
    seats: () => [...Object.keys(DESK_AGENTS), ...hudAgentsIn("M15")]
  },
  tf: {
    name: "1H / 4H / D1 rooms", flag: "TF_THREADS_ENABLED", thread: "tf:H1, tf:H4, tf:D1",
    trigger: "the sweep after each 1H / 4H / D1 bar close (at most 20 min wait for the HUD snapshot)",
    reads: ["KV hud:<tf>:<candle>", "KV market-data series", "D1 agent_threads (News Daily)", "D1 economic calendar"],
    writes: ["D1 agent_threads", "D1 agent_thread_messages", "D1 ai_usage_daily"],
    seats: () => [...Object.keys(TF_DESKS), ...new Set(["H1", "H4", "D1"].flatMap((r) => hudAgentsIn(r)))]
  },
  macro: {
    name: "Macro room", flag: "MACRO_ROOM_ENABLED", thread: "macro:XAUUSD",
    trigger: "20 min after each 1H close, and after high-impact USD events",
    reads: ["KV market-data series (DXY, US10Y, silver, oil)", "D1 economic calendar", "D1 agent_threads (News Daily)"],
    writes: ["D1 agent_threads", "D1 agent_thread_messages", "D1 ai_usage_daily"],
    seats: () => Object.keys(MACRO_AGENTS)
  },
  newsdaily: {
    name: "News Daily", flag: "NEWS_DAILY_ENABLED", thread: "newsdaily:<day>",
    trigger: "after the hourly news batch (cron 6 * * * *), one digest per day",
    reads: ["D1 news_analyses"],
    writes: ["D1 agent_threads", "D1 agent_thread_messages", "D1 ai_usage_daily"],
    seats: () => ["news"]
  }
});
/** Every room's moderator concludes it; "system" writes the briefs and status rows (no model). */
const MODERATOR_ROOMS = Object.freeze(["warroom", "tf", "macro", "newsdaily"]);
const SYSTEM_ROOMS = Object.freeze(["warroom", "tf", "macro", "newsdaily"]);

const nameOf = (id) => DESK_AGENTS[id]?.name ?? TF_DESKS[id]?.name ?? MACRO_AGENTS[id]?.name ?? HUD_NAMES[id]
  ?? ({ moderator: "Moderator", system: "System", news: "News Analyst", technical: "Technical Analyst" })[id] ?? id;
const roleOf = (id) => DESK_AGENTS[id]?.role ?? TF_DESKS[id]?.role ?? MACRO_AGENTS[id]?.role
  ?? (HUD_NAMES[id] ? `the ${HUD_NAMES[id]} HUD reading of the room's chart` : null)
  ?? ({ moderator: "concludes the room (stance, bias, reasons, dissent)", system: "writes the room's brief and status rows (no model)", news: "the fundamental news", technical: "price action" })[id] ?? null;

/** Pure: the roster, from the code (no D1). Each agent once, with every room it sits in. */
export function agentRoster(env = {}) {
  const byId = new Map();
  const seat = (id, room) => { const a = byId.get(id) ?? { id, rooms: [] }; if (!a.rooms.includes(room)) a.rooms.push(room); byId.set(id, a); };
  for (const [room, spec] of Object.entries(ROOMS)) for (const id of spec.seats()) seat(id, room);
  for (const room of MODERATOR_ROOMS) seat("moderator", room);
  for (const room of SYSTEM_ROOMS) seat("system", room);
  const agent = roleModels(env, "agent"), moderator = roleModels(env, "moderator");
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)).map((a) => {
    const kernel = HUD_PLATFORM_IDS[a.id] ?? (a.id === "moderator" ? "xauusd-moderator" : null);
    return {
      id: a.id, name: nameOf(a.id), role: roleOf(a.id), rooms: a.rooms,
      model: a.id === "system" ? null : a.id === "moderator" ? moderator : agent,
      triggers: a.rooms.map((r) => `${ROOMS[r].name}: ${ROOMS[r].trigger}`),
      flags: [...new Set(a.rooms.map((r) => ROOMS[r].flag))],
      worker: WORKER,
      reads: [...new Set(a.rooms.flatMap((r) => ROOMS[r].reads))],
      writes: [...new Set(a.rooms.flatMap((r) => ROOMS[r].writes))],
      kernel_id: kernel, capabilities: kernel ? [...KERNEL_CAPABILITIES, ...(kernel === "xauusd-moderator" ? ["council.decisions.read"] : [])] : []
    };
  });
}

/**
 * Pure: non-additive summary of the three distinct agent layers (room seats, indicator manifests, strategy agents).
 * `records` are the plan learner's agent records (readPlanLearning(env).agents), as the decision path passes them: with
 * them a strategy agent's status is its runtime one, so a live-by-config agent the breaker holds (at least
 * AGENT_BREAKER.min_setups resolved setups, negative mean R) reads "suspended" with `suspended` saying why (#718 review).
 * Without them (null: the KV unreadable or never written) the status is the switches' and `breaker.read` says so.
 */
export function inventoryLayers(env = {}, { roomSeatCount = null, records = null, policy = null, now = Date.now() } = {}) {
  // AG1 (src/agent-policy.mjs): the same vocabulary as the strategy-agents API: live, suspended or off with the reason; in
  // AGENT_POLICY_MODE "on" the policy's statuses (its stored state, `policy`), as the decision run reads them.
  const policyOn = agentPolicyMode(env) === "on" && policy;
  const statuses = agentStatuses(policyOn ? { ...env, AGENT_POLICY_STATE: policy } : env, { records, now });
  const view = policyView(policy);
  const pins = new Set(configuredLiveAgents(env));
  const configured = agentStatuses(env);
  const held = new Map(suspendedAgents(records).map((x) => [x.id, x]));
  const manifests = MANIFESTS.map((x) => ({
    id: x.id,
    name: x.name,
    kind: x.kind,
    rooms: x.rooms,
    status: x.dismantled ? "dismantled" : x.computed ? "active" : "not_computed",
    ...(x.dismantled ? { dismantled_on: x.dismantled.on } : {})
  }));
  const dismantled = manifests.filter((x) => x.status === "dismantled").length;
  const strategyAgents = STRATEGY_AGENTS.map((a) => ({
    id: a.id,
    label: a.label,
    version: a.version,
    status: statuses[a.id] ?? "suspended",
    reason: statusReason(a.id, statuses[a.id] ?? "suspended", { pinned: pins.has(a.id), held: held.get(a.id), view: view?.[a.id] ?? null, policyOn: Boolean(policyOn), mode: agentPolicyMode(env) }),
    ...(view?.[a.id] ? { policy: { status: view[a.id].status, label: view[a.id].label, reason: view[a.id].reason, last_move: view[a.id].last_move } } : {}),
    ...(configured[a.id] === "live" && held.has(a.id)
      ? { suspended: { by: "breaker", configured: "live", setups: held.get(a.id).setups, mean_r: held.get(a.id).mean_r } }
      : {})
  }));
  const suspended = strategyAgents.filter((a) => a.suspended).length;
  return {
    note: "These layers are distinct and non-additive (room seats, indicator/desk manifests, and deterministic strategy agents).",
    room_seats: { count: roomSeatCount ?? agentRoster(env).length },
    manifests: { count: manifests.length, active: manifests.length - dismantled, dismantled, items: manifests },
    strategy_agents: {
      count: strategyAgents.length, mode: strategyAgentsMode(env),
      breaker: { min_setups: AGENT_BREAKER.min_setups, read: Array.isArray(records), suspended },
      agent_policy: { mode: agentPolicyMode(env), read: Boolean(policy), computed_at: policy?.computed_at ?? null },
      items: strategyAgents
    }
  };
}

/** Pure: why an agent has its status, in the AG1 words (never "shadow"). */
export function statusReason(id, status, { pinned = false, held = null, view = null, policyOn = false, mode = "record" } = {}) {
  if (id === DEFAULT_AGENT) return "the default agent: always live";
  if (status === "off") return "off by the owner's switches (STRATEGY_AGENTS_OFF or STRATEGY_AGENTS_MODE)";
  if (pinned) return status === "live" ? "the owner's pin (STRATEGY_AGENTS_LIVE)" : held ? `breaker: ${held.mean_r}R per setup over ${held.setups} setups (the owner's pin)` : "the owner's pin, held by the breaker";
  if (policyOn && view?.reason) return view.reason;
  return mode === "on" ? "not pinned: suspended (no fresh agent policy state)" : "not pinned: suspended until the agent policy returns it (AGENT_POLICY_MODE " + mode + ": the policy records only)";
}

/** The inventory: the roster plus each agent's last message and 7-day count (one indexed read). */
export async function agentInventory(env, { now = Date.now() } = {}) {
  const roster = agentRoster(env);
  let records = null;
  try { records = (await readPlanLearning(env))?.agents ?? null; } catch { records = null; }
  const policy = await readAgentPolicy(env);
  const layers = inventoryLayers(env, { roomSeatCount: roster.length, records, policy, now });
  const since = new Date(now - DORMANT_AFTER_DAYS * DAY_MS).toISOString();
  let seen = new Map(), lastAny = new Map(), error = null;
  try {
    const recent = (await env.DB.prepare("SELECT agent, COUNT(*) AS n, MAX(ts) AS last FROM agent_thread_messages WHERE ts >= ? GROUP BY agent").bind(since).all()).results || [];
    seen = new Map(recent.map((r) => [r.agent, r]));
    const ids = roster.map((a) => a.id).filter((id) => !seen.has(id));
    if (ids.length) {
      const older = (await env.DB.prepare(`SELECT agent, MAX(ts) AS last FROM agent_thread_messages WHERE agent IN (${ids.map(() => "?").join(", ")}) GROUP BY agent`).bind(...ids).all()).results || [];
      lastAny = new Map(older.map((r) => [r.agent, r.last]));
    }
  } catch (e) { error = e instanceof Error ? e.message : String(e); }
  const agents = roster.map((a) => {
    const r = seen.get(a.id);
    const enabled = a.flags.some((f) => String(env?.[f] ?? "").toLowerCase() === "true");
    const last = r?.last ?? lastAny.get(a.id) ?? null;
    return { ...a, messages_7d: Number(r?.n ?? 0), last_message_at: last, state: !enabled ? "flag_off" : r ? "active" : "dormant" };
  });
  return { schema: INVENTORY_SCHEMA, generated_at: new Date(now).toISOString(), count: agents.length, dormant_after_days: DORMANT_AFTER_DAYS, ...(error ? { error } : {}), layers, agents };
}

// ---------------------------------------------------------------- the AI logic matrix
const ROOM_VALIDATION = "strict JSON schema; the room's validator (stance, bias, confidence, metrics grounded in the room's data, natural language, no trade levels); one correction, then the role's fallback";
/** Per AI task of the DNA: where it lives, what wakes it, what it reads and writes, how it is checked, who reads it. */
export const ENGINE_LOGIC = Object.freeze({
  war_room_opening_metric: { source: "src/war-room.mjs runWarRoomBar (src/metric-shadow.mjs METRIC_LIVE_AGENTS)", room: "warroom", role: "agent", inputs: "the promoted seat's own evidence as a metric menu (Order Blocks since 2026-11-19)", output: "metric answer {stance, confidence, metrics[{id, reading, implication, weight}]} turned into an opening {agent, stance, bias, confidence, claim, metrics} by metricToOpening", validation: ROOM_VALIDATION, consumers: ["15m War Room conclusion", "outcome scoring (agent:<id>)", "reputation", "weighting replay", "compliance", "kernel reports"] },
  war_room_opening: { source: "src/war-room.mjs runWarRoomBar", room: "warroom", role: "agent", inputs: "the seat's own evidence (HUD reading, 15m candles, 5m read, news, projection)", output: "opening {agent, stance, bias, confidence, claim, metrics}", validation: ROOM_VALIDATION, consumers: ["15m War Room conclusion", "outcome scoring (agent:<id>)", "reputation", "weighting replay", "compliance", "kernel reports"] },
  war_room_rebuttal: { source: "src/war-room.mjs runWarRoomBar", room: "warroom", role: "agent", inputs: "the openings it disputes", output: "rebuttal {rebuts, argument, stance, bias, metrics}", validation: ROOM_VALIDATION, consumers: ["15m War Room conclusion", "outcome scoring (final stance)", "weighting replay"] },
  war_room_conclusion: { source: "src/war-room.mjs runWarRoomBar", room: "warroom", role: "moderator", inputs: "the openings, the debate, the crowd line, the quorum", output: "conclusion {stance, bias, confidence, summary, reasons, dissent, metrics}", validation: ROOM_VALIDATION + "; support and confirmation rules", consumers: ["Decision Engine (M15 witness)", "strategy engine", "decision cards", "push hub", "Telegram"] },
  tf_room_opening: { source: "src/timeframe-threads.mjs runTimeframeThread", room: "tf", role: "agent", inputs: "the seat's evidence on its own chart", output: "opening", validation: ROOM_VALIDATION, consumers: ["the room's conclusion", "outcome scoring", "weighting replay"] },
  tf_room_rebuttal: { source: "src/timeframe-threads.mjs runTimeframeThread", room: "tf", role: "agent", inputs: "the openings it disputes", output: "rebuttal", validation: ROOM_VALIDATION, consumers: ["the room's conclusion", "outcome scoring"] },
  tf_room_conclusion: { source: "src/timeframe-threads.mjs runTimeframeThread", room: "tf", role: "moderator", inputs: "the openings and the debate", output: "conclusion", validation: ROOM_VALIDATION, consumers: ["Decision Engine (H1, H4, D1 witnesses)", "H1 consensus and Reasoner", "strategy engine", "decision cards"] },
  macro_room_opening: { source: "src/macro-room.mjs", room: "macro", role: "agent", inputs: "calendar, DXY, US10Y, silver, oil, News Daily", output: "opening {agent, bias, confidence, claim}", validation: "strict JSON schema; the macro room's validator", consumers: ["macro room conclusion"] },
  macro_room_rebuttal: { source: "src/macro-room.mjs", room: "macro", role: "agent", inputs: "the openings", output: "rebuttal", validation: "strict JSON schema; the macro room's validator", consumers: ["macro room conclusion"] },
  macro_room_conclusion: { source: "src/macro-room.mjs", room: "macro", role: "moderator", inputs: "the session's openings and rebuttals", output: "conclusion {bias, confidence, summary}", validation: "strict JSON schema; the macro room's validator", consumers: ["Decision Engine (MACRO witness)", "global conclusion"] },
  decision_council: { source: "src/decision-engine.mjs decideBar", trigger: "every 15m bar, after its room (and the sweep's fallback)", role: "moderator", inputs: "the witnesses, the guardrails, the strategy engine", output: "{stance, bias, confidence, summary, reasons, risks}", validation: "strict JSON schema; validateCouncil; then the deterministic guardrails (a failed council falls back to them)", consumers: ["engine decision", "signal ledger", "EA signal / Omega", "Telegram", "kernel reports"] },
  news_daily_tags: { source: "src/news-daily.mjs runNewsDaily", room: "newsdaily", role: "agent", inputs: "the last 24 h of headlines", output: "per-headline bias tags", validation: "strict JSON schema", consumers: ["News Daily TLDR"] },
  news_daily_tldr: { source: "src/news-daily.mjs runNewsDaily", room: "newsdaily", role: "text", inputs: "the tagged headlines", output: "{stance, confidence, summary}", validation: "strict JSON schema", consumers: ["every room's News Analyst", "macro room", "strategy engine", "/api/news-daily"] },
  plain_decision: { source: "src/plain-decision.mjs", trigger: "after a decision, its plain-language rewrite", role: "text", inputs: "the decision's reasons", output: "plain text", validation: "strict JSON schema; natural language", consumers: ["Nexus decision card", "Telegram"] },
  cfc_seat: { source: "src/cfc-session.mjs runSessionStep", trigger: "a Call for Councils session the owner opened (queue task council_step): positions, rebuttals, answers to the owner", role: "agent", shadow: false, flag_off: "CFC_MODE (on) and the owner's switch on the Councils page", inputs: "the session's question (a topic or the owner's free text), the evidence pack (no price) and what the other seats said", output: "the seat's own opinion: stance (support, oppose, amend, abstain), 2-5 first-person sentences, what it would try, at most 3 refs of the pack", validation: "strict JSON schema; refs kept only when they are the pack's; at most 16 calls a session, CFC_NEURONS_PER_DAY_MAX a day", consumers: ["the Councils page (opinion cards)", "the moderator's synthesis"] },
  cfc_synthesis: { source: "src/cfc-session.mjs runSessionStep", trigger: "after a session's rebuttals (queue task council_step)", role: "moderator", shadow: false, flag_off: "CFC_MODE (on) and the owner's switch on the Councils page", inputs: "the seats' opinions and the owner's messages", output: "a summary and 2-5 ranked options, always including no_change", validation: "strict JSON schema; no_change added when missing; a failure aborts the session", consumers: ["the Councils page", "the platform inbox (council_options.v1, legacy_schema council_decision.v1; the pick in Cerebrum, or the council itself in CFC_MODE auto)"] },
  strategy_council: { source: "src/strategy-council.mjs runStrategyCouncil", trigger: "once a UTC day per strategy whose measured facts allow a change (the ledger cron)", role: "agent", shadow: false, flag_off: "STRATEGY_COUNCIL_ARM=off keeps it to proposals; the owner's toggle", inputs: "the strategy's walk-forward on its replayed setups, its recommendation card (record, Omega exits, real trades) and its last live Omega trades; never a price", output: "a proposal (arm, keep, disarm) with one reason, clamped to the options the facts allow", validation: "strict JSON schema; an answer outside the allowed options, a failure or the daily cap (STRATEGY_COUNCIL_DAILY_USD) means keep", consumers: ["recommendation cards (verdicts)", "strategy arm (only with the owner's Council auto-arm toggle under STRATEGY_COUNCIL_ARM=allowed)", "Telegram per council change", "strategy_arm.v1"] },
  profile_council: { source: "src/profile-council.mjs reviewProfileChange", trigger: "an autonomous profile upgrade that passed the measured gates (the 5-minute ledger cron), at most one review an account a UTC day; with OMEGA_PROFILE_COUNCIL_DOWNGRADE=on also a soft downgrade (drawdown, loss streak, extreme volatility)", role: "agent", shadow: false, flag_off: "the upgrade review always runs before an autonomous upgrade; the downgrade review is off unless OMEGA_PROFILE_COUNCIL_DOWNGRADE=on", inputs: "the evidence pack: equity, balance and its peak, the drawdown, the record since the last switch and per profile, the volatility regime, the recent position-management actions, the strategy council's verdicts; never a price", output: "per seat (risk, strategy, trade management) approve or reject with one reason; a fixed moderator rule decides", validation: "strict JSON schema; a seat that fails counts as reject for an upgrade; no pack, the daily cap (PROFILE_COUNCIL_DAILY_USD) or a failed council means no upgrade and an applied downgrade", consumers: ["the profile agent (upgrade, downgrade veto)", "omega_profile_changes evidence and risk_profile.v1", "Telegram per review", "Omega → Setup → Risk profile"] },
  mode_council: { source: "src/mode-selector.mjs reviewModeSwitch", trigger: "the trading-mode selector's daily run (the ledger cron) when a better mode passed the evidence gate two runs in a row, with the mode on Auto", role: "agent", shadow: false, flag_off: "the owner's pin (Setup or the Decision card) keeps the selector and the council out", inputs: "each mode's replayed record (walk-forward, mean R, holdout, median stop, feasibility) in the current 1H regime and the account's profile cap; never a price", output: "per seat (strategy, technical, risk, trade management) approve or reject with one reason; a fixed rule (risk and three of four) decides", validation: "strict JSON schema; a failure, an invalid verdict or the daily cap (MODE_COUNCIL_DAILY_USD) means no switch", consumers: ["the trading mode (KV trading:mode) for new orders", "omega_mode_changes and mode.v1", "Telegram per review"] },
  position_council: { source: "src/position-manager.mjs runPositionManager", trigger: "every 5 minutes per open Omega position (the ledger cron)", role: "agent", shadow: false, flag_off: "POSITION_MANAGER_MODE=off", inputs: "the position (side, open, price, pips, stop, target, TP1, TP2) and measured inputs only: the strategy agent's confidence on its side now and 15 minutes ago, the quorum's share, the decision's stance, the broker's 5m structure, the key levels", output: "momentum (strengthening, holding, weakening) and thesis (intact, weakening, broken); fixed rules turn it into close, a tighter stop, TP2, or hold", validation: "strict JSON schema; enum fields; a failure or the daily cap (POSITION_COUNCIL_DAILY_USD) means no action", consumers: ["Omega position management (risk-reducing intents)", "Telegram per action", "daily report (GET /api/omega/position-manager)"] },
  entry_council: { source: "src/limit-council.mjs runLimitCouncil", trigger: "the 5-minute ledger cron, after the Position Manager, while entry_order is limit or council: each signal whose gates passed once, and each resting Omega limit once per 15m close", role: "agent", shadow: false, flag_off: "entry_order=market (the owner's switch on the Omega page)", inputs: "the 15m decision with its reasons, the strategy agent's confidence on the side now and 15 minutes ago, the quorum's share, the 1H, 4H and 1D rooms' latest readings and biases, the limit's distance from price; for a resting limit its level, stop and target, the price, ATR(14) 15m and the broker key levels toward price", output: "entry: place or skip (limit), enter_market, place_limit or skip with measured reasons (council); pending: keep, move, cancel or convert; fixed rules keep only an answer with a measured reason that holds", validation: "strict JSON schema; enum fields; a failure or the shared daily cap (POSITION_COUNCIL_DAILY_USD) means no limit (limit), today's market entry (council) or the resting limit cancelled at that close", consumers: ["Omega's planner (place_limit, modify_order, delete_order intents)", "Telegram on the owner's private chat per placed, moved, cancelled and filled limit"] },
  news_reading: { source: "src/news-shadow-compare.mjs runNewsShadowCompare", trigger: "once a UTC day after 21:00 (hourly sweep)", role: "agent", shadow: true, flag_off: "NEWS_SHADOW_COMPARE=off", inputs: "the last 24 hours of headlines, TradingView's set and the free sources' set (titles and times only); with no TradingView set (news from the feeds, TV-exit #4) neither is read", output: "gold and dollar bias, impact, catalysts", validation: "strict JSON schema; enum fields", consumers: ["news shadow comparison (GET /api/news/shadow-compare)"] },
  metric_opening: { source: "src/metric-shadow.mjs runMetricShadow", room: "warroom", role: "agent", shadow: true, flag_off: "METRIC_SHADOW=off", inputs: "the seat's data as a metric menu", output: "metric readings + stance", validation: "strict JSON schema; grounding against the menu", consumers: ["metric shadow scoring", "Nexus metric chips"] },
  metric_rebuttal: { source: "src/metric-shadow.mjs runMetricRebuttals", room: "warroom", role: "agent", shadow: true, flag_off: "METRIC_SHADOW=off", inputs: "the metric openings", output: "metric rebuttal", validation: "strict JSON schema; grounding", consumers: ["metric shadow scoring"] }
});

/** The meter labels an engine's calls land under (src/ai-usage.mjs): its name, in shadow, and in the model arena. */
export const meterLabels = (engine) => [engine, `shadow:${engine}`, `shadow:arena:${engine}`];
const DNA_ENGINES = () => (ORGANISM.organs.find((o) => o.service === WORKER)?.engines ?? []).map((e) => e.task);

/** The matrix: every DNA engine with its logic and its use in ai_usage_daily over `days` (default 14). */
export async function aiLogic(env, { now = Date.now(), days = 14 } = {}) {
  const since = new Date(now - days * DAY_MS).toISOString().slice(0, 10);
  let usage = [], error = null;
  try { usage = (await env.DB.prepare("SELECT source, SUM(calls) AS calls, SUM(timeouts) AS timeouts, SUM(failed) AS failed, MAX(day) AS last_day FROM ai_usage_daily WHERE day >= ? GROUP BY source").bind(since).all()).results || []; }
  catch (e) { error = e instanceof Error ? e.message : String(e); }
  const bySource = new Map(usage.map((u) => [u.source, u]));
  const agent = roleModels(env, "agent"), moderator = roleModels(env, "moderator");
  const engines = DNA_ENGINES().map((task) => {
    const l = ENGINE_LOGIC[task] ?? {};
    const labels = meterLabels(task);
    const split = { live: 0, shadow: 0 }, totals = { calls: 0, timeouts: 0, failed: 0 };
    let last = null;
    for (const label of labels) {
      const u = bySource.get(label);
      if (!u) continue;
      const calls = Number(u.calls) || 0;
      totals.calls += calls; totals.timeouts += Number(u.timeouts) || 0; totals.failed += Number(u.failed) || 0;
      split[label === task ? "live" : "shadow"] += calls;
      if (!last || u.last_day > last) last = u.last_day;
    }
    const room = l.room ? ROOMS[l.room] : null;
    const model = l.model_var ? { primary: env?.[l.model_var] ?? null, fallback: null } : l.role === "moderator" ? moderator : l.role === "text" ? roleModels(env, "text") : agent;
    const flagOff = room && String(env?.[room.flag] ?? "").toLowerCase() !== "true";
    const verdict = !ENGINE_LOGIC[task] ? "undocumented" : totals.calls > 0 ? "active" : flagOff ? "dormant_flagged" : "declared_only";
    return {
      engine: task, source: l.source ?? null, trigger: l.trigger ?? room?.trigger ?? null, room: l.room ?? null, flag: room?.flag ?? null,
      model, inputs: l.inputs ?? null, output: l.output ?? null, validation: l.validation ?? null, consumers: l.consumers ?? [],
      shadow: l.shadow === true, meter_labels: labels, usage: { days, ...totals, ...split, last_day: last }, verdict
    };
  });
  return { schema: AI_LOGIC_SCHEMA, generated_at: new Date(now).toISOString(), count: engines.length, usage_since: since, ...(error ? { error } : {}), engines };
}
