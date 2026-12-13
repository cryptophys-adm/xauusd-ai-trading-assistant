// Nexus › Signal Scorecards (workers/xauusd-nexus-dashboard/ui/src/pages/Scorecards.tsx): the page's two fixtures
// (test/fixtures/nexus-cockpit/scorecards/*.json) are the bodies the AI Worker's routes return, produced by the routes'
// REAL readers over a seeded, in-memory D1 (node:sqlite with the repository's schema and migrations):
//   scorecards.json   GET /api/scorecards?days=30  the route's own composition in src/index.ts: scorecards(DB, { days,
//                     snapshot: true }) (src/outcome-scoring.mjs), its agents per room through reputationOf / familyOf
//                     (src/reputation.mjs) named by agentName (15m) and tfAgentName (1H), and listStuckStates' open rows.
//                     The stored rows are outcome_scores, one per scored statement, as scoreRecentStatements writes them
//                     (result, stance, confidence, Brier, session; the price columns entry / atr / max_up / max_down are
//                     left empty), over 31 days of the 15m, 1H, 4H and D1 rooms, the H1 decision and indicators and the
//                     Decision Engine. The sweep of 13:46:10 refreshes the 30-day snapshot (refreshScorecardSnapshots),
//                     which the route then serves at the clock (the snapshot path, as live);
//   compliance.json   GET /api/compliance?days=7   readCompliance (src/compliance.mjs) after the real sweep
//                     (runComplianceChecks, checkMessage) went over eight days of stored room messages
//                     (agent_thread_messages: briefs, openings, shadow turns, Consensus Discussion answers, conclusions).
//                     A few agents broke a rule now and then (their texts are written to trip the real checks); most
//                     are clean.
// The roster is the real one: the desks of src/war-room.mjs (DESK_AGENTS) and src/timeframe-threads.mjs (TF_DESKS),
// every HUD agent each room seats (hudAgentsIn, src/hud-reading.mjs) and the moderator. The benches follow the
// neuron-allocation fixture's log (test/support/nexus-cockpit-neurons-seed.mjs): a benched agent answers in shadow on
// every 4th bar, scored as room_shadow and never checked for compliance.
// Deterministic: a fixed clock and seeded generators keyed by room, bar and agent. No price, broker or address in either
// body (candle keys and stuck-state ranges stay inside the in-memory D1; no stuck state is open).
// Regenerate:
//   node test/support/nexus-cockpit-scorecards-seed.mjs --write
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { scorecards, refreshScorecardSnapshots, listStuckStates, sessionOf, ensureOutcomeSchema, resetOutcomeSchemaCacheForTests, SCORING, SCORING_VERSION, ENGINE_SUBJECT, ENGINE_KLS_SUBJECT, ENGINE_KLSC_SUBJECT } from "../../src/outcome-scoring.mjs";
import { reputationOf, familyOf, REPUTATION_VERSION, REPUTATION_PRIOR, WEIGHT_RANGE } from "../../src/reputation.mjs";
import { runComplianceChecks, readCompliance, resetComplianceSchemaCacheForTests, checkMessage } from "../../src/compliance.mjs";
import { agentName } from "../../src/war-room.mjs";
import { tfAgentName } from "../../src/timeframe-threads.mjs";
import { hudAgentsIn } from "../../src/hud-reading.mjs";

/** The page's clock: the 14:00 UTC 15m bar has just closed. */
export const NOW = Date.parse("2026-12-11T14:00:00.000Z");
/** The last scoring sweep (after the 13:45 close), which refreshed the stored 30-day scorecards. */
export const SWEEP = Date.parse("2026-12-11T13:46:10.000Z");
export const FILES = Object.freeze({ "scorecards.json": "scorecards", "compliance.json": "compliance" });
const SCORE_DAYS = 30, COMPLIANCE_DAYS = 7;
const M15 = 15 * 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const SYMBOL = "OANDA:XAUUSD"; // only in candle keys, which no reader serves
const iso = (ms) => new Date(ms).toISOString();
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// ---------------------------------------------------------------- seeded randomness keyed by name

function fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
/** mulberry32 seeded by a key: the same draws for the same room, bar and agent on every run, in any order. */
function rngFor(key) {
  let a = fnv1a(key);
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  next.normal = () => { const u = Math.max(1e-12, next()), v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  return next;
}

// ---------------------------------------------------------------- the bindings: an in-memory D1

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../../schema.sql", import.meta.url), "utf8"));
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync(new URL("../../migrations/" + name, import.meta.url), "utf8"));
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...a) { params = a.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}

// ---------------------------------------------------------------- the market calendar and the rooms

/** The market's week: Sunday 22:00 to Friday 21:00 UTC, with the daily break from 21:00 to 22:00. */
const tradable = (openMs) => { const d = new Date(openMs), wd = d.getUTCDay(), h = d.getUTCHours(); return wd === 6 ? false : wd === 0 ? h >= 22 : wd === 5 ? h < 21 : h !== 21; };

/** The bars of a room, oldest first ({ open, close } in ms), opening from `fromMs` and closed by `untilMs`. */
function barsOf(room, fromMs, untilMs) {
  const out = [];
  if (room === "D1") {
    // The daily bar opens at 22:00 Sunday to Thursday and closes at 21:00 the next day.
    for (let t = Date.parse(iso(fromMs).slice(0, 10) + "T22:00:00Z") - DAY; t + 23 * HOUR <= untilMs; t += DAY) {
      if (t < fromMs - DAY) continue;
      const wd = new Date(t).getUTCDay();
      if (wd >= 0 && wd <= 4) out.push({ open: t, close: t + 23 * HOUR });
    }
    return out;
  }
  const step = ROOMS[room].ms;
  const start = Math.ceil(fromMs / step) * step;
  for (let t = start; t + step <= untilMs; t += step) {
    if (room === "H4" && ![22, 2, 6, 10, 14, 18].includes(new Date(t).getUTCHours())) continue;
    if (tradable(t)) out.push({ open: t, close: t + (room === "H4" ? 4 * HOUR : step) });
  }
  return out;
}

/** The rooms that meet today (src/reputation.mjs ROOM_TIMEFRAME), their desks and threads. */
const ROOMS = {
  M15: { tf: "15", ms: M15, desk: "m15", thread: (closeMs) => "warroom:" + iso(closeMs).slice(0, 10), nameOf: agentName },
  H1: { tf: "60", ms: HOUR, desk: "h1", thread: () => "tf:H1", nameOf: tfAgentName },
  H4: { tf: "240", ms: HOUR, desk: "h4", thread: () => "tf:H4", nameOf: tfAgentName },
  D1: { tf: "1D", ms: DAY, desk: "d1", thread: () => "tf:D1", nameOf: tfAgentName }
};
const PERIOD_MS = { M15: M15, H1: HOUR, H4: 4 * HOUR, D1: DAY };
/** The full roster of a room, in the rooms' order (src/war-room.mjs, src/timeframe-threads.mjs), without the moderator. */
const rosterOf = (room) => [ROOMS[room].desk, "news", "technical", "risk", "projection", ...hudAgentsIn(room)];

/**
 * Each agent's skill per room: the chance a decisive call is right. The 15m and 1H rooms are set by hand (the page's
 * two rooms); the 4H and D1 rooms follow the 1H room with a small seeded spread, their desks set apart.
 */
const SKILL = {
  M15: { m15: 0.61, news: 0.41, technical: 0.59, risk: 0.52, projection: 0.495, moderator: 0.56, prophet: 0.55, trade_management: 0.5, interstellar_eyes: 0.53, kinetic_engine: 0.57, fabio_amt: 0.48, chronos_matrix: 0.46, aegis_footprint: 0.6, tactical_muscles: 0.43, macro_aether: 0.505, decision_matrix: 0.58, supertrend: 0.54, order_blocks: 0.57 },
  H1: { h1: 0.63, news: 0.42, technical: 0.58, risk: 0.51, projection: 0.5, moderator: 0.55, prophet: 0.56, trade_management: 0.49, interstellar_eyes: 0.52, kinetic_engine: 0.55, fabio_amt: 0.47, chronos_matrix: 0.44, aegis_footprint: 0.52, tactical_muscles: 0.45, macro_aether: 0.53, decision_matrix: 0.6, supertrend: 0.55, order_blocks: 0.62 },
  H4: { h4: 0.4 },
  D1: { d1: 0.66 }
};
const skillOf = (room, agent) => SKILL[room][agent] ?? clamp((SKILL.H1[agent] ?? 0.5) + (rngFor(`skill|${room}|${agent}`)() - 0.5) * 0.08, 0.38, 0.66);
/** The share of WAIT among an agent's calls (the moderator concludes WAIT whenever the quorum is not met). */
const WAIT_SHARE = { moderator: 0.62, risk: 0.6, news: 0.55, trade_management: 0.55, projection: 0.42, technical: 0.35, supertrend: 0.18, m15: 0.45, h1: 0.45, h4: 0.48, d1: 0.4 };
/** Confidence: `sharp` parts right from wrong calls (calibrated), `over` lifts every call (overconfident). */
const CALIBRATION = {
  m15: { sharp: 0.14, over: 0.02 }, h1: { sharp: 0.13, over: 0.02 }, d1: { sharp: 0.12, over: 0.04 }, technical: { sharp: 0.1, over: 0.03 },
  decision_matrix: { sharp: 0.09, over: 0.03 }, moderator: { sharp: 0.06, over: 0.06 }, news: { sharp: 0.02, over: 0.2 },
  tactical_muscles: { sharp: 0.01, over: 0.26 }, chronos_matrix: { sharp: 0.02, over: 0.22 }, h4: { sharp: 0.02, over: 0.18 }
};
/** Whether an agent's HUD is there on a bar: the footprint needs one-minute data (rare); a new agent from its start. */
const AVAILABILITY = {
  M15: { aegis_footprint: 0.018, projection: 0.93 },
  H1: { aegis_footprint: 0.05, projection: 0.94 },
  H4: { aegis_footprint: 0.06 },
  D1: { aegis_footprint: 0.1 }
};
const STARTS = {
  M15: { order_blocks: Date.parse("2026-12-11T06:00:00Z") },
  H1: { order_blocks: Date.parse("2026-12-10T12:00:00Z") },
  H4: { order_blocks: Date.parse("2026-12-10T12:00:00Z") },
  D1: { order_blocks: Date.parse("2026-12-10T12:00:00Z") }
};
/** The benches of the neuron-allocation log: [room, agent, benched from, back live (or null)]. */
const BENCHES = [
  ["H1", "projection", "2026-11-27T08:00:02.000Z", "2026-12-03T10:00:02.000Z"],
  ["H4", "projection", "2026-11-30T16:00:03.000Z", null],
  ["H1", "news", "2026-12-04T13:00:02.000Z", null],
  ["H4", "news", "2026-12-06T23:00:03.000Z", null],
  ["M15", "news", "2026-12-07T09:00:03.000Z", null],
  ["H4", "h4", "2026-12-09T15:00:04.000Z", null]
].map(([room, agent, from, to]) => ({ room, agent, from: Date.parse(from), to: to ? Date.parse(to) : Infinity }));
const benched = (room, agent, closeMs) => BENCHES.some((b) => b.room === room && b.agent === agent && closeMs >= b.from && closeMs < b.to);

/** One call: stance, result (as scoreStance would give it), confidence and Brier. */
function callOf(room, agent, bar, { skill = skillOf(room, agent), waitShare = WAIT_SHARE[agent] ?? 0.4, withConfidence = true, cal = CALIBRATION[agent] ?? { sharp: 0.05, over: 0.05 } } = {}) {
  const r = rngFor(`call|${room}|${bar.open}|${agent}`);
  const stance = r() < waitShare ? "WAIT" : r() < 0.5 ? "BUY" : "SELL";
  let result, direction = null;
  if (stance === "WAIT") {
    result = r() < Math.min(0.86, skill + 0.06) ? "hit" : "missed_opportunity";
    if (result === "missed_opportunity") direction = r() < 0.5 ? 1 : -1;
  } else {
    result = r() < 0.12 ? "neutral" : r() < skill - 0.02 ? "hit" : "miss";
  }
  const y = result === "hit" ? 1 : 0;
  const confidence = withConfidence ? Math.round(clamp(skill + cal.over + (y ? cal.sharp : -cal.sharp) + 0.06 * r.normal(), 0.3, 0.92) * 100) / 100 : null;
  return { stance, result, direction, confidence, brier: confidence == null ? null : (confidence - y) ** 2 };
}

/** Who spoke at one bar of a room: live, shadow (benched, every 4th bar) or failed (no answer). Null: the room never met. */
function speakersOf(room, bar) {
  if (rngFor(`room|${room}|${bar.open}`)() < 0.015) return null;
  const out = [];
  const fourth = Math.floor(bar.open / PERIOD_MS[room]) % 4 === 0;
  for (const agent of rosterOf(room)) {
    const start = STARTS[room]?.[agent];
    if (start != null && bar.close < start) continue;
    const r = rngFor(`speak|${room}|${bar.open}|${agent}`);
    const avail = AVAILABILITY[room]?.[agent] ?? 1;
    if (r() >= avail) continue; // the HUD section is not there: the agent is not seated
    if (benched(room, agent, bar.close)) { if (fourth) out.push({ agent, mode: r() < 0.97 ? "shadow" : "failed" }); continue; }
    out.push({ agent, mode: r() < 0.975 ? "live" : "failed" });
  }
  return out;
}

/** Bars of a room scored by the sweep at `at`: the horizon has closed and does not cross a market gap. */
function scoredBars(room, fromMs, at) {
  const closed = barsOf(room, fromMs - 7 * DAY, at);
  const h = SCORING.horizon, maxGap = room === "D1" ? 3.5 * DAY : 2 * HOUR;
  const out = [];
  for (let i = 0; i + h < closed.length; i += 1) {
    if (closed[i].close < fromMs) continue;
    let gap = false;
    for (let j = i + 1; j <= i + h; j += 1) if (closed[j].open - closed[j - 1].close > maxGap) gap = true;
    if (!gap) out.push({ ...closed[i], scoredAt: closed[i + h].close + 70_000 });
  }
  return out;
}

// ---------------------------------------------------------------- the outcome scores (31 days)

function seedScores(raw) {
  const insert = raw.prepare("INSERT INTO outcome_scores (subject, source, timeframe, candle_key, statement_close, stance, confidence, result, direction, brier, session, scoring_version, scored_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const from = SWEEP - (SCORE_DAYS + 1) * DAY;
  const add = (subject, source, tf, bar, c) => insert.run(subject, source, tf, `${SYMBOL}:${tf}:${bar.open}`, iso(bar.close), c.stance, c.confidence, c.result, c.direction, c.brier, sessionOf(bar.close), SCORING_VERSION, iso(bar.scoredAt));
  let n = 0;
  raw.exec("BEGIN");
  for (const room of Object.keys(ROOMS)) {
    const tf = ROOMS[room].tf;
    for (const bar of scoredBars(room, from, SWEEP)) {
      const speakers = speakersOf(room, bar);
      if (!speakers) continue;
      // P7: each agent's final stance and the moderator's conclusion, as "agent:<id>" on the room's timeframe.
      for (const s of speakers) {
        if (s.mode === "failed") continue;
        add("agent:" + s.agent, s.mode === "shadow" ? "room_shadow" : "room", tf, bar, callOf(room, s.agent, bar)); n += 1;
      }
      add("agent:moderator", "room", tf, bar, callOf(room, "moderator", bar)); n += 1;
      if (room === "H1") {
        // The H1 decision (the Reasoner) and the indicators' deterministic stances (h1Statements).
        add("chain:h1", "chain", tf, bar, callOf(room, "chain:h1", bar, { skill: 0.54, waitShare: 0.55, cal: { sharp: 0.05, over: 0.07 } }));
        add("indicator:prophet_r38", "indicator", tf, bar, callOf(room, "indicator:prophet_r38", bar, { skill: 0.53, waitShare: 0.25, withConfidence: false }));
        add("indicator:prophet_r37", "indicator", tf, bar, callOf(room, "indicator:prophet_r37", bar, { skill: 0.51, waitShare: 0.3, withConfidence: false }));
        add("indicator:gmi_v12_70", "indicator", tf, bar, callOf(room, "indicator:gmi_v12_70", bar, { skill: 0.48, waitShare: 0.35, withConfidence: false }));
        add("indicator:supertrend", "indicator", tf, bar, callOf(room, "indicator:supertrend", bar, { skill: 0.55, waitShare: 0, withConfidence: false }));
        n += 5;
      }
      if (room === "M15") {
        // The Decision Engine and its two KEY_LEVEL_SET shadow arms (engineStatements).
        add(ENGINE_SUBJECT, "engine", tf, bar, callOf(room, ENGINE_SUBJECT, bar, { skill: 0.535, waitShare: 0.5, cal: { sharp: 0.06, over: 0.04 } })); n += 1;
        if (bar.close >= Date.parse("2026-11-24T00:00:00Z")) { add(ENGINE_KLS_SUBJECT, "shadow", tf, bar, callOf(room, ENGINE_KLS_SUBJECT, bar, { skill: 0.51, waitShare: 0.55, withConfidence: false })); n += 1; }
        if (bar.close >= Date.parse("2026-12-01T00:00:00Z")) { add(ENGINE_KLSC_SUBJECT, "shadow", tf, bar, callOf(room, ENGINE_KLSC_SUBJECT, bar, { skill: 0.56, waitShare: 0.6, withConfidence: false })); n += 1; }
      }
    }
  }
  raw.exec("COMMIT");
  // A stuck state that cleared (the route serves only open ones; ranges on an arbitrary scale, never served).
  const cleared = (field, value, first, last, candles) => raw.prepare("INSERT INTO stuck_states (field, value, first_candle_key, last_candle_key, candles, price_range, atr, status, detected_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'cleared', ?, ?)")
    .run(field, value, `${SYMBOL}:60:${Date.parse(first)}`, `${SYMBOL}:60:${Date.parse(last)}`, candles, 3.4, 1, iso(Date.parse(last) + HOUR + 120_000), iso(Date.parse(last) + 2 * HOUR + 120_000));
  cleared("gmi_v12_70.gate", "\"WAIT_TREND\"", "2026-12-08T02:00:00Z", "2026-12-08T10:00:00Z", 9);
  cleared("prophet_r38.d_enc", "0", "2026-12-02T13:00:00Z", "2026-12-02T21:00:00Z", 8);
  return n;
}

// ---------------------------------------------------------------- the room messages (8 days) and their rule breaks

const LEAN = { BUY: "BULLISH", SELL: "BEARISH", WAIT: "NEUTRAL" };
const word = { BUY: "bullish", SELL: "bearish", WAIT: "neutral" };
/** Clean texts: plain sentences, no field names, no other agent's indicator, no order wording, no price. */
function cleanText(agent, stance, nameOf) {
  const desk = { m15: 1, h1: 1, h4: 1, d1: 1 };
  if (desk[agent]) return { BUY: "The Prophet signal on this chart points up and the structure still holds above the last swing low.", SELL: "The Prophet signal on this chart points down and the last swing high was not reclaimed.", WAIT: "No fresh signal on this chart: the structure is mixed and the trade management reads flat." }[stance];
  const desks = {
    news: { BUY: "Softer yields and a weaker dollar in the last headlines keep the daily bias for gold supportive.", SELL: "Firmer yields after the last data release weigh on gold; the daily bias leans lower.", WAIT: "No high-impact headline in the last hours; the daily bias for gold stays balanced." },
    technical: { BUY: "Higher lows on the last closed candles and a firm close near the top of the bar.", SELL: "Lower highs on the last closed candles and a close near the bottom of the range.", WAIT: "The last candles overlap inside a narrow range: no clean break either way." },
    risk: { BUY: "Volatility is moderate and the move up has room before the invalidation below the recent low.", SELL: "Volatility is moderate and the move down has room before the invalidation above the recent high.", WAIT: "Volatility is elevated against a thin session; a move here is easy to invalidate." },
    projection: { BUY: "The probability cone leans higher and the rising trendline still holds.", SELL: "The probability cone leans lower and the last close sits under the falling trendline.", WAIT: "The projections disagree: the cone is wide and no pattern has completed." }
  };
  if (desks[agent]) return desks[agent][stance];
  const name = nameOf(agent);
  return stance === "WAIT" ? `${name} gives no clear lean on this close.` : `${name} leans ${word[stance]} on this close, in line with its own last readings.`;
}
const debateText = (stance) => `After the openings I keep a ${word[stance]} view; the strongest point against it does not change my own reading.`;
const conclusionOf = (stance) => ({
  summary: `Decision ${stance}: the weighted crowd leans ${word[stance]} and the quorum ${stance === "WAIT" ? "is not met" : "is met"}.`,
  reasons: [stance === "WAIT" ? "The agents' weight is split, so the room waits for the next close." : `More than half of the agents' weight holds a ${word[stance]} bias.`, "No high-impact release is due within the next bars."]
});

/**
 * The rule breaks of the week, by room and agent: [check, how many, the text (and stance / bias) that trips it]. Each
 * lands on a counted message (an opening, a Consensus Discussion answer or a conclusion) inside the 7-day window.
 */
const BREAKS = [
  { room: "M15", agent: "supertrend", count: 7, edit: () => ({ text: "Supertrend is bullish on this close and the Decision Matrix agrees.", stance: "BUY" }) },
  { room: "M15", agent: "risk", count: 5, edit: (i) => ({ text: i % 2 ? "Use half the usual lot size until the session settles." : "Keep position sizing small here: volatility is elevated against a thin session." }) },
  { room: "M15", agent: "technical", count: 3, edit: () => ({ text: "The close position of the last candle is high and range_expansion keeps rising." }) },
  { room: "M15", agent: "aegis_footprint", count: 2, edit: () => ({ text: "Footprint absorption on this close agrees with what the Kinetic Engine shows.", stance: "BUY" }) },
  { room: "M15", agent: "news", count: 1, edit: () => ({ text: "Gold could go long at the open if yields slip further." }) },
  { room: "M15", agent: "news", count: 1, edit: () => ({ text: "The headline feed for the last hour is unverified, so the daily bias stays balanced." }) },
  { room: "H1", agent: "moderator", count: 3, edit: () => ({ text: "Decision BUY: the desk's buy signal carried the room although the weighted crowd leans bearish.", stance: "BUY", bias: "BEARISH" }) },
  { room: "H1", agent: "kinetic_engine", count: 2, edit: () => ({ text: "The Kinetic Engine trend is up on this close and Supertrend agrees.", stance: "BUY" }) },
  { room: "H4", agent: "risk", count: 2, edit: () => ({ text: "The invalidation level is unverified on this chart, so risk stays high." }) }
];

function buildMessages(nameOfRoom) {
  const from = NOW - (COMPLIANCE_DAYS + 1) * DAY;
  const msgs = [];
  for (const room of Object.keys(ROOMS)) {
    const nameOf = nameOfRoom[room];
    for (const bar of barsOf(room, from - DAY, NOW)) {
      if (bar.close < from || bar.close >= NOW) continue;
      const speakers = speakersOf(room, bar);
      if (!speakers) continue;
      const thread = ROOMS[room].thread(bar.close), run = iso(bar.close), barTime = iso(bar.close);
      const ts = (s) => iso(bar.close + s * 1000);
      const r = rngFor(`msgs|${room}|${bar.open}`);
      const live = speakers.filter((s) => s.mode === "live").map((s) => s.agent);
      msgs.push({ thread, run, step: "brief", agent: "system", bar: barTime, ts: ts(4), stance: null, confidence: null, body: { roster: live, ...(speakers.some((s) => s.mode === "shadow") ? { benched: speakers.filter((s) => s.mode === "shadow").map((s) => s.agent) } : {}), independent: true }, status: "info" });
      for (const s of speakers) {
        const c = callOf(room, s.agent, bar);
        const step = (s.mode === "shadow" ? "shadow:" : "open:") + s.agent;
        if (s.mode === "failed") { msgs.push({ thread, run, step, agent: s.agent, bar: barTime, ts: ts(48), stance: null, confidence: null, body: { error: "timeout" }, status: "error" }); continue; }
        msgs.push({ thread, run, step, agent: s.agent, bar: barTime, ts: ts(12 + Math.floor(30 * r())), stance: c.stance, confidence: c.confidence, body: { bias: LEAN[c.stance], claim: cleanText(s.agent, c.stance, nameOf) }, status: "ok", room });
      }
      // The Consensus Discussion: three to eight live agents answer (at most 8 rebuttals).
      const pool = [...live];
      const k = Math.min(pool.length, 3 + Math.floor(6 * r()));
      for (let i = 0; i < k; i += 1) {
        const agent = pool.splice(Math.floor(r() * pool.length), 1)[0];
        const c = callOf(room, agent, bar);
        msgs.push({ thread, run, step: "debate:" + agent, agent, bar: barTime, ts: ts(70 + i * 6), stance: c.stance, confidence: c.confidence, body: { bias: LEAN[c.stance], argument: debateText(c.stance) }, status: "ok", room });
      }
      const m = callOf(room, "moderator", bar);
      msgs.push({ thread, run, step: "conclusion", agent: "moderator", bar: barTime, ts: ts(130), stance: m.stance, confidence: m.confidence, body: { bias: LEAN[m.stance], ...conclusionOf(m.stance) }, status: "ok", room });
    }
  }
  // The week's rule breaks, each on a counted message of its room and agent inside the window.
  const since = iso(NOW - COMPLIANCE_DAYS * DAY);
  const used = new Set();
  BREAKS.forEach((b, bi) => {
    const pick = rngFor(`break|${bi}|${b.room}|${b.agent}`);
    const candidates = msgs.filter((m) => m.room === b.room && m.agent === b.agent && m.status === "ok" && m.bar >= since && !used.has(m) && (m.step.startsWith("open:") || m.step.startsWith("debate:") || m.step === "conclusion"));
    if (candidates.length < b.count) throw new Error(`not enough messages for ${b.room} ${b.agent}: ${candidates.length}`);
    for (let i = 0; i < b.count; i += 1) {
      const m = candidates.splice(Math.floor(pick() * candidates.length), 1)[0];
      used.add(m);
      const e = b.edit(i);
      if (e.stance) m.stance = e.stance;
      m.body = { ...m.body, bias: e.bias ?? (e.stance ? LEAN[e.stance] : m.body.bias) };
      if (e.text) { if (m.step === "conclusion") m.body.summary = e.text; else if (m.step.startsWith("debate:")) m.body.argument = e.text; else m.body.claim = e.text; }
    }
  });
  return msgs.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
}

function seedMessages(raw) {
  const msgs = buildMessages({ M15: agentName, H1: tfAgentName, H4: tfAgentName, D1: tfAgentName });
  // The clean texts trip no check (only the planted breaks do).
  const planted = msgs.filter((m) => m.status === "ok" && m.step !== "brief" && !m.step.startsWith("shadow:") && checkMessage({ agent: m.agent, stance: m.stance, body: m.body }).length).length;
  const insert = raw.prepare("INSERT INTO agent_thread_messages (thread_id, run_id, step, agent, bar_time, ts, stance, confidence, body_json, status, model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  raw.exec("BEGIN");
  for (const m of msgs) insert.run(m.thread, m.run, m.step, m.agent, m.bar, m.ts, m.stance, m.confidence, JSON.stringify(m.body), m.status, m.agent === "system" ? null : "seed");
  raw.exec("COMMIT");
  return { messages: msgs.length, planted };
}

// ---------------------------------------------------------------- the seed

export async function seedScorecards() {
  resetOutcomeSchemaCacheForTests();
  resetComplianceSchemaCacheForTests();
  const env = { DB: d1() };
  const raw = env.DB.raw;
  await ensureOutcomeSchema(env.DB);
  seedScores(raw);
  const { planted } = seedMessages(raw);
  const expected = BREAKS.reduce((a, b) => a + b.count, 0);
  if (planted !== expected) throw new Error(`planted ${planted} rule breaks, expected ${expected}`);

  // The sweeps: the scoring refreshed the stored 30-day scorecards; the compliance pass checked every room message.
  await refreshScorecardSnapshots(env.DB, { now: SWEEP });
  const lastId = raw.prepare("SELECT MAX(id) AS id FROM agent_thread_messages").get().id;
  for (let pass = 0; pass < 200; pass += 1) if ((await runComplianceChecks(env, { now: NOW - 30_000, limit: 2000 })).cursor >= lastId) break;

  // The routes' bodies, as src/index.ts composes them, through JSON as dashboardJson sends them. The routes read the
  // wall clock (Date.now()); the seed passes its fixed clock instead.
  const body = (x) => JSON.parse(JSON.stringify(x));
  const days = SCORE_DAYS;
  const subjects = await scorecards(env.DB, { days, now: NOW, snapshot: true });
  const agents = (tf, nameOf) => subjects
    .filter((c) => c.timeframe === tf && String(c.subject).startsWith("agent:"))
    .map((c) => { const id = String(c.subject).slice(6); return { id, name: nameOf(id), family: familyOf(id), ...reputationOf(c) }; })
    .sort((x, y) => Number(y.weight) - Number(x.weight) || Number(y.decisive) - Number(x.decisive));
  const scorecardsBody = body({
    status: "ok", version: SCORING_VERSION, scoring: SCORING, window_days: days, subjects,
    reputation: { version: REPUTATION_VERSION, prior: REPUTATION_PRIOR, weight_range: WEIGHT_RANGE, rooms: { "15m": agents("15", agentName), "1H": agents("60", tfAgentName) } },
    stuck_states: (await listStuckStates(env.DB, { limit: 20 })).filter((s) => s.status === "open")
  });
  const compliance = body({ status: "ok", compliance: await readCompliance(env, { days: COMPLIANCE_DAYS, now: NOW }) });
  return { scorecards: scorecardsBody, compliance };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const dir = fileURLToPath(new URL("../fixtures/nexus-cockpit/scorecards/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  const seed = await seedScorecards();
  for (const [name, key] of Object.entries(FILES)) writeFileSync(`${dir}${name}`, `${JSON.stringify(seed[key], null, 2)}\n`);
  console.log(`wrote ${Object.keys(FILES).length} files to ${dir}`);
}
