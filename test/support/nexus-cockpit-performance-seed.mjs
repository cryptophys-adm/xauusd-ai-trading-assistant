// Nexus › Performance (workers/xauusd-nexus-dashboard/ui/src/pages/Performance.tsx): the page's fixtures
// (test/fixtures/nexus-cockpit/performance/ledger-{30,7}.json) are the bodies of GET /api/ledger?days=30 and ?days=7 as
// src/index.ts composes them ({ status, ledger: readLedger(env, { days }), omega }), produced by the REAL reader over a
// seeded, in-memory D1 (node:sqlite with the repository's schema and migrations) and a KV stub, on a fixed clock.
// Upstream of the reader the REAL writers ran too, in the order the ledger cron runs them:
//   - the market: 1m gold bars from Sunday 2026-11-08 23:00 UTC to the clock (a persistent hidden drift, session
//     volatility, the daily break and the weekend, four news spikes), the only invented input besides the decisions;
//   - the Decision Engine's decisions (engine_decisions, one per 15m close: WAIT, BUY or SELL, with the quorum, key
//     levels, agent confidences, the trading mode and the trade plan sized on the real ATR(14) of the 15m bars);
//   - every 15 minutes of the 33 days: ingestDecision (the no-stacking hold-back writes signal_ledger_held) and
//     evaluateOpenSignals (simulateSignal for the TP1/TP2 outcomes, evaluateOmega for the Omega v3 policy with its
//     account gates, on the 1m bars);
//   - every 12 hours: runOmega4 (the v4 replay through the live engine, planIntents and the Position Manager) and
//     runOmegaLimit (the maker side), from a checkpoint at the window's start;
//   - the live account's trades since the parity window (ea_deals and omega_intents, HAND-BUILT from v4's own trades
//     with live-like differences: fills a few seconds earlier, R a few hundredths off, about one in fourteen closed
//     another way, one trade only v4 took, one only live took), then runOmegaParity, so the parity block is the real
//     check's answer over them;
//   - `omega` is the owner's view (the Nexus proxy passes the Access identity for /api/ledger, N1b): brokerOverview
//     over a HAND-BUILT bridge sync (omega_bridge.state: the terminal connected, the quote at the clock, the one open
//     position) and the stored connection, with the intents above for its TCA and recent intents.
// Hand-built besides the market and the decisions: the Omega settings row (risk 1.5 %, daily loss 5 %), the two replay
// checkpoints at V4_FROM, the live trades and the bridge state. Everything else in the bodies is the code's own output.
// Deterministic: a fixed clock (NOW, 2026-12-11T14:00Z), one seeded generator (SEED), no Math.random, no Date.now in any
// writer or reader call (each takes `now`), so running it twice gives identical bytes. Regenerate the files with
//   node test/support/nexus-cockpit-performance-seed.mjs --write
// (about 40 s: the 15-minute replay of 33 days on 1m bars). Prices are the synthetic feed's (gold from about 4,170 to
// 4,360): entries, stops and targets are shown on the page already. No broker name (the bridge reports no company; the
// server is the label "Live-Server"), no login, no account reference, no address.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { DECISION_SCHEMA_SQL } from "../../src/decision-engine.mjs";
import { atrAt, ensureLedgerSchema, resetLedgerSchemaCacheForTests, ingestDecision, evaluateOpenSignals, readLedger, OMEGA_LIMIT_VERSION } from "../../src/signal-ledger.mjs";
import { OMEGA_SCHEMA_SQL, resetOmegaBrokerSchemaForTests, brokerOverview } from "../../src/omega-broker.mjs";
import { OMEGA_DEFAULTS } from "../../src/omega-engine.mjs";
import { runOmega4, runOmegaParity, OMEGA4_CHECKPOINT_KEY, OMEGA4_VERSION, PARITY_SINCE_MS } from "../../src/ledger-omega4.mjs";
import { ensureSchema as ensureEaSchema, resetEaExecutionSchemaForTests } from "../../src/ea-execution.mjs";
import { runOmegaLimit, OMEGA_LIMIT_CHECKPOINT_KEY } from "../../src/ledger-omega-limit.mjs";

/** The page's clock: the 14:00 UTC 15m bar has just closed. */
export const NOW = Date.parse("2026-12-11T14:00:00.000Z");
export const FILES = Object.freeze({ "ledger-30.json": 30, "ledger-7.json": 7 });

/** The generator's seed: picked among a few for a month that reads well (a rally with pullbacks, a positive ledger). */
const SEED = 23;
const M1 = 60_000, M15 = 15 * M1, HOUR = 3_600_000;
const BARS_FROM = Date.parse("2026-11-08T23:00:00Z");     // the week's open (winter: Sunday 23:00 UTC)
const DECISIONS_FROM = Date.parse("2026-11-09T06:00:00Z"); // after the ATR's warm-up
const LAST_SIGNAL_CLOSE = Date.parse("2026-12-11T13:15:00Z"); // a BUY still open at the clock
const V4_FROM = Date.parse("2026-11-11T00:00:00Z");       // the v4 and limit replays' first checkpoint
const iso = (ms) => new Date(ms).toISOString();
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const key = (openMs) => `OANDA:XAUUSD:15:${openMs}`;

/** mulberry32: a small seeded generator (no Math.random anywhere). */
function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  next.normal = () => { const u = Math.max(1e-12, next()), v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  next.pick = (xs) => xs[Math.floor(next() * xs.length)];
  next.range = (lo, hi) => lo + (hi - lo) * next();
  return next;
}

// ---------------------------------------------------------------- the bindings: an in-memory D1 and a KV stub

function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../../schema.sql", import.meta.url), "utf8"));
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync(new URL("../../migrations/" + name, import.meta.url), "utf8"));
  for (const sql of DECISION_SCHEMA_SQL) db.exec(sql);
  const wrap = (sql) => {
    let params = [];
    const stmt = {
      bind(...a) { params = a.map((v) => (v === undefined ? null : v)); return stmt; },
      async run() { const r = db.prepare(sql).run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
      async first() { return db.prepare(sql).get(...params) ?? null; },
      async all() { return { results: db.prepare(sql).all(...params) }; }
    };
    return stmt;
  };
  return { raw: db, prepare: wrap, async batch(list) { const out = []; for (const s of list) out.push(await s.run()); return out; } };
}
function kv() {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, String(v)); }, async delete(k) { m.delete(k); },
    async list({ prefix = "" } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })) }; } };
}

// ---------------------------------------------------------------- the market: seeded 1m gold bars

/** Gold's winter week: Sunday 23:00 to Friday 22:00 UTC, with the daily break from 22:00 to 23:00. */
const tradable = (ms) => { const d = new Date(ms), wd = d.getUTCDay(), h = d.getUTCHours(); return wd === 6 ? false : wd === 0 ? h >= 23 : wd === 5 ? h < 22 : h !== 22; };
const sessionSigma = (ms) => { const h = new Date(ms).getUTCHours(); return h < 7 ? 0.58 : h < 12 ? 0.86 : h < 17 ? 1.08 : h < 21 ? 0.8 : 0.5; };
/** The week's releases: a jump at the minute and a busy half hour after it. */
const SPIKES = [
  { at: Date.parse("2026-11-20T13:30:00Z"), jump: -16, label: "jobs report" },
  { at: Date.parse("2026-11-25T15:00:00Z"), jump: 11, label: "consumer confidence" },
  { at: Date.parse("2026-12-04T13:30:00Z"), jump: 24, label: "jobs report" },
  { at: Date.parse("2026-12-10T13:30:00Z"), jump: -19, label: "consumer prices" }
];

/** 1m bars (the ledger's shape) and the hidden drift state at each minute. */
function marketSeries(r) {
  const bars = [], drift = new Map();
  let price = 4172.4, s = 0.4;
  const phi = Math.pow(0.5, 1 / 300); // the drift's half-life: five hours
  for (let t = BARS_FROM; t + M1 <= NOW; t += M1) {
    if (!tradable(t)) continue;
    s = phi * s + Math.sqrt(1 - phi * phi) * r.normal();
    let sig = sessionSigma(t), jump = 0;
    for (const sp of SPIKES) {
      if (t === sp.at) jump = sp.jump;
      if (t >= sp.at && t < sp.at + 30 * M1) sig *= 2.2;
    }
    const o = price;
    const c = o + 0.004 + 0.022 * s * (sig / 0.81) + sig * r.normal() + jump;
    const hi = Math.max(o, c) + Math.abs(r.normal()) * 0.3 * sig, lo = Math.min(o, c) - Math.abs(r.normal()) * 0.3 * sig;
    price = c;
    drift.set(t + M1, s);
    bars.push({ open_time: iso(t), close_time: iso(t + M1), open: r2(o), high: r2(hi), low: r2(lo), close: r2(c) });
  }
  return { bars, drift };
}

/** The complete 15m buckets of the 1m bars (the ATR's bars, as the ledger's m15 series). */
function m15Of(bars) {
  const out = [], by = new Map();
  for (const b of bars) {
    const t = Math.floor(Date.parse(b.open_time) / M15) * M15;
    const g = by.get(t);
    if (!g) { const n = { t, open: b.open, high: b.high, low: b.low, close: b.close, n: 1 }; by.set(t, n); out.push(n); }
    else { g.high = Math.max(g.high, b.high); g.low = Math.min(g.low, b.low); g.close = b.close; g.n += 1; }
  }
  return out.filter((g) => g.n >= 10).map((g) => ({ open_time: iso(g.t), close_time: iso(g.t + M15), open: g.open, high: r2(g.high), low: r2(g.low), close: g.close }));
}

// ---------------------------------------------------------------- the Decision Engine's decisions

/** The strategy agents a plan can come from, their trading modes and entry types (zone_pullback the default agent). */
const AGENTS = [
  { id: "zone_pullback", w: 0.38, modes: ["intraday", "scalp", "swing"], action: "ENTER_LIMIT" },
  { id: "breakout_retest", w: 0.14, modes: ["intraday", "swing"], action: "ENTER_LIMIT" },
  { id: "sweep_reversal", w: 0.14, modes: ["scalp", "intraday"], action: "ENTER_MARKET" },
  { id: "ict_sweep_mss", w: 0.1, modes: ["scalp", "intraday"], action: "ENTER_MARKET" },
  { id: "range_fade", w: 0.1, modes: ["range"], action: "ENTER_LIMIT" },
  { id: "pattern_peaks", w: 0.08, modes: ["intraday", "swing"], action: "ENTER_MARKET", patterns: ["double_top", "double_bottom", "head_and_shoulders"] },
  { id: "orb_breakout", w: 0.06, modes: ["scalp", "intraday"], action: "ENTER_MARKET" }
];
/** Per mode: the stop in ATR(15m), TP1 and TP2 in R, and whether the plan carries a progressive stop (SL+). */
const MODE_PLAN = {
  scalp: { stop: [0.9, 1.4], tp1: [1.0, 1.6], tp2: [1.9, 2.6], plus: 0.55 },
  intraday: { stop: [1.4, 2.1], tp1: [1.3, 2.2], tp2: [2.4, 3.4], plus: 0.6 },
  swing: { stop: [2.4, 3.4], tp1: [1.8, 2.8], tp2: [3.2, 4.6], plus: 0.7 },
  range: { stop: [1.0, 1.5], tp1: [1.0, 1.4], tp2: null, plus: 0.35 }
};
const conf = (r, side, strong) => { const hi = clamp(strong + r.normal() * 0.05, 0.4, 0.95), lo = clamp(1 - hi - 0.1 + r.normal() * 0.04, 0.05, 0.5); return side === "BUY" ? { long: r2(hi), short: r2(lo) } : { long: r2(lo), short: r2(hi) }; };

/**
 * The entry trigger the decision recorded per side: a market plan needs a 5m Prophet confirmation on its side (most
 * plans recorded one at the close; the rest still waited, which v4 cannot replay); a limit plan needs none.
 */
function guardrailsOf(r, trade, close) {
  const waiting = (side) => ({ entry_trigger: { required: trade?.action === "ENTER_MARKET", fired: false, source: null, note: `waiting for a verified 5m (or 15m) Prophet ${side} confirmation` } });
  const g = { long: waiting("buy"), short: waiting("sell") };
  if (trade && (trade.action !== "ENTER_MARKET" || r() < 0.78)) {
    const side = trade.side === "BUY" ? "long" : "short", at = close - 5 * M1 * Math.floor(r() * 3);
    g[side] = { entry_trigger: { required: trade.action === "ENTER_MARKET", fired: true, source: "5m", note: `a verified 5m Prophet ${trade.side === "BUY" ? "buy" : "sell"} confirmation on the 5m bar closing ${iso(at).slice(11, 16)} UTC` } };
  }
  return g;
}

/** The key levels around a price: the nearest round numbers and swing zones at ATR multiples (lowest first). */
function keyLevels(r, price, atr) {
  const z = [];
  const round = Math.round(price / 25) * 25;
  for (const lv of [round - 25, round, round + 25]) if (Math.abs(lv - price) > 0.6 * atr) z.push([lv - 0.8, lv + 0.8]);
  for (const k of [-4.5, -2.6, 2.4, 4.2]) { const c = price + k * atr * (0.85 + 0.3 * r()); z.push([c - 0.6 - 0.4 * r(), c + 0.6 + 0.4 * r()]); }
  return z.map(([low, high]) => ({ low: r2(low), high: r2(high) })).sort((a, b) => a.low - b.low);
}

/** One decision per tradable 15m close: WAIT most of the time, a BUY or SELL with a plan when the engine leans hard. */
function decisionsOf(r, m1, m15, drift) {
  const out = [];
  const closeIdx = new Map(m15.map((b, i) => [Date.parse(b.close_time), i]));
  const lastClose = new Map(m1.map((b) => [Date.parse(b.close_time), b.close]));
  let lastAt = 0, prevConf = null;
  for (let close = DECISIONS_FROM; close <= NOW; close += M15) {
    const k = closeIdx.get(close);
    if (k == null || k < 20) continue;
    const price = lastClose.get(close) ?? m15[k].close;
    const atr = atrAt(m15, k);
    const s = drift.get(close) ?? 0;
    // The engine's reading of the drift; the forced last signal reads as a firm BUY.
    const obs = close === LAST_SIGNAL_CLOSE ? Math.abs(s + 0.85 * r.normal()) + 1.3 : s + 0.85 * r.normal();
    const power = r3(clamp(obs / 2.4, -0.95, 0.95));
    const longShare = r3(clamp(0.5 + power * 0.45 + r.normal() * 0.04, 0.04, 0.96));
    const decidedAt = close + Math.round(r.range(35, 160)) * 1000;
    const levels = keyLevels(r, price, atr);
    let agent = (() => { let x = r(), acc = 0; for (const a of AGENTS) { acc += a.w; if (x < acc) return a; } return AGENTS[0]; })();
    const h = new Date(close).getUTCHours();
    // The engine leans: a strong reading, never right after its own last signal, thinner in the late session.
    // The last signal before the clock is forced (a position still open on the page).
    const want = (Math.abs(obs) > 1.22 && close - lastAt > 50 * M1 && r() < (h >= 21 || h < 1 ? 0.12 : 0.34)) || close === LAST_SIGNAL_CLOSE;
    const side = obs > 0 ? "BUY" : "SELL", dir = obs > 0 ? 1 : -1;
    let trade = null, mode = r() < 0.5 ? "intraday" : r() < 0.5 ? "scalp" : "swing";
    if (want) {
      mode = r.pick(agent.modes);
      if (close === LAST_SIGNAL_CLOSE) { agent = AGENTS.find((a) => a.id === "pattern_peaks"); mode = "swing"; }
      const p = MODE_PLAN[mode];
      const risk = r2(atr * r.range(...p.stop));
      const entry = agent.action === "ENTER_LIMIT" ? r2(price - dir * atr * r.range(0.15, 0.45)) : r2(price);
      const rr1 = r.range(...p.tp1), rr2 = p.tp2 ? r.range(...p.tp2) : null;
      const stop = r2(entry - dir * risk), tp = r2(entry + dir * risk * rr1), tp2 = rr2 ? r2(entry + dir * risk * rr2) : null;
      const plus = r() < p.plus ? r2(entry + dir * risk * (r() < 0.5 ? 0 : 0.15)) : null;
      const pattern = agent.patterns ? r.pick(agent.patterns) : null;
      trade = {
        side, action: agent.action, agent: agent.id, entry, stop, tp, tp1: tp, ...(tp2 != null ? { tp2 } : {}), target: "tp1", rrr: r3(rr1),
        ...(plus != null ? { progressive_stop: plus } : {}), ...(pattern ? { pattern, chart: r.pick(["15", "60"]) } : {})
      };
      lastAt = close;
    }
    const agentConf = { zone_pullback: conf(r, power >= 0 ? "BUY" : "SELL", 0.5 + Math.abs(power) * 0.4), ...(trade && agent.id !== "zone_pullback" ? { [agent.id]: conf(r, side, 0.62 + Math.abs(power) * 0.3) } : {}) };
    out.push({
      decision_key: key(close - M15), bar_close: iso(close), decided_at: iso(decidedAt), stance: trade ? side : "WAIT", confidence: r3(clamp(0.45 + Math.abs(power) * 0.5 + r.normal() * 0.05, 0.3, 0.92)),
      trade, guardrails: guardrailsOf(r, trade, close),
      quorum: { score: power, long_share: longShare, short_share: r3(1 - longShare) }, key_levels: levels,
      agent_confidence: agentConf, agent_confidence_prev: prevConf ?? agentConf,
      trading_mode: mode, strategy_execution: false, context: { regime_1h: Math.abs(s) > 0.9 ? (s > 0 ? "trending_up" : "trending_down") : "ranging" },
      strategy: { atr_h1: r2(atr * 2.1) }, summary: trade ? `${side} ${mode}: ${agent.id} plan at the 15m close` : "no edge: wait"
    });
    prevConf = agentConf;
  }
  return out;
}

// ---------------------------------------------------------------- the live account (for the parity check)

/** How the terminal reports each v4 exit: the deal's reason, and Omega's close intent's reason for an EA close. */
const LIVE_REASON = { target: ["tp", null], trailed_target: ["tp", null], stop: ["sl", null], sl_plus: ["sl", null] };
const OTHER_EXIT = { stop: "pm_cut_loss", sl_plus: "pm_take_profit_weakening", target: "pm_take_profit_weakening", pm_fast_cut: "stop", power_reversal: "opposite", opposite: "power_reversal" };

/**
 * ea_deals and omega_intents of Omega's live trades from v4's closed rows since PARITY_SINCE_MS: no account reference,
 * tickets from an arbitrary base. Each live trade is v4's with a fill 4 to 50 seconds earlier and R within a few
 * hundredths; about one in fourteen closed another way, one v4 trade was never taken live, and one live trade v4 skipped.
 * The last signal stays open on the terminal: returned as the bridge's open position.
 */
async function seedLiveTrades(env, r, decisions) {
  const db = env.DB;
  await ensureEaSchema(db);
  const plan = new Map(decisions.filter((d) => d.trade).map((d) => [d.decision_key, d.trade]));
  const rows = (await db.prepare("SELECT decision_key, side, trading_mode, omega4_status, omega4_gate, omega4_filled_at, omega4_closed_at, omega4_exit, r_omega4 FROM ledger_omega4 WHERE issued_ms >= ? ORDER BY issued_ms").bind(PARITY_SINCE_MS).all()).results;
  const insertIntent = db.raw.prepare("INSERT INTO omega_intents (id, kind, payload, status, result, created_ms, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const insertDeal = db.raw.prepare("INSERT INTO ea_deals (deal_ticket, position_ticket, mode, side, volume, entry_price, exit_price, stop_loss, take_profit, profit, commission, swap, reason, signal_id, opened_ms, closed_ms, currency, received_at, source) VALUES (?, ?, 'real', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'USD', ?, 'omega')");
  let ticket = 51_204_000, deal = 77_610_000, skippedLive = 0, missedLive = 0, openTrade = null;
  for (const v of rows) {
    const t = plan.get(v.decision_key);
    if (!t) continue;
    const closeMs = Number(String(v.decision_key).split(":").pop()) + M15;
    const traded = v.omega4_status === "closed" && v.r_omega4 != null;
    // One trade v4 skipped (max_positions) that the live account took, and one v4 trade the live account never took.
    const liveOnly = !traded && v.omega4_status === "skipped" && v.omega4_gate === "max_positions" && skippedLive === 0;
    // The last signal is still open on the terminal (v4 stopped out of it on its 5m stop; live kept the plan's stop).
    if (closeMs === LAST_SIGNAL_CLOSE) { openTrade = { v, t, closeMs }; continue; }
    if (!traded && !liveOnly) continue;
    if (traded && missedLive === 0 && closeMs > Date.parse("2026-12-01T00:00:00Z") && r() < 0.25) { missedLive = 1; continue; }
    if (liveOnly) skippedLive = 1;
    const dir = t.side === "BUY" ? 1 : -1, dist = Math.abs(t.entry - t.stop);
    // Live syncs every 5 seconds where v4 enters at the next minute's open: the live fill comes a little earlier.
    const fillMs = (traded ? Date.parse(v.omega4_filled_at) : Date.parse(decisions.find((d) => d.decision_key === v.decision_key).decided_at) + 40_000) - Math.round(r.range(4, 50)) * 1000;
    const closedMs = traded ? Date.parse(v.omega4_closed_at) + Math.round(r.range(2, 40)) * 1000 : fillMs + Math.round(r.range(40, 160)) * M1;
    const other = traded && r() < 0.07;
    const exit = !traded ? (r() < 0.5 ? "stop" : "target") : other ? (OTHER_EXIT[v.omega4_exit] ?? "pm_cut_loss") : v.omega4_exit;
    const rr = !traded ? (exit === "stop" ? -1 : r3(r.range(0.8, 1.4))) : other ? r3(v.r_omega4 + r.normal() * 0.35) : r3(v.r_omega4 + r.normal() * 0.035);
    const volume = r() < 0.6 ? 0.01 : 0.02;
    const fill = r2(t.entry + dir * r.normal() * 0.12), sl = r2(fill - dir * dist);
    const [reason, closeReason] = LIVE_REASON[exit] ?? ["expert", exit];
    const stopAtExit = exit === "sl_plus" ? r2(fill + dir * dist * r.range(0.02, 0.3)) : sl;
    const profit = r2(rr * (dist / 0.01) * volume);
    ticket += 1 + Math.floor(r() * 4);
    const id = `open:${closeMs}:${t.side === "BUY" ? "B" : "S"}`;
    const slip = Math.round(r.normal() * 4), lat = Math.round(r.range(180, 900));
    insertIntent.run(id, "open", JSON.stringify({ id, kind: "open", side: t.side, volume, entry: fill, sl, tp: r2(fill + dir * Math.abs(t.tp - t.entry)), signal_issued_ms: closeMs, reason: "signal", stop_source: "plan", trigger_source: t.action === "ENTER_MARKET" ? "5m" : null, strategy: t.agent, r_dist: r2(dist), mode: v.trading_mode }), "done",
      JSON.stringify({ ok: true, ticket, error: null, executed_ms: fillMs, fill_price: fill, slippage_pts: slip, latency_ms: lat }), fillMs - lat, fillMs);
    if (reason === "expert") { const cid = `close:${ticket}:${closedMs - 1500}`; insertIntent.run(cid, "close", JSON.stringify({ id: cid, kind: "close", ticket, reason: closeReason }), "done", JSON.stringify({ ok: true, ticket, error: null, executed_ms: closedMs, fill_price: null, slippage_pts: null, latency_ms: 1500 }), closedMs - 1500, closedMs); }
    const exitPrice = r2(fill + dir * rr * dist);
    insertDeal.run(deal++, ticket, t.side, volume, fill, exitPrice, stopAtExit, t.tp, profit, -r2(volume * 7), reason, id, fillMs, closedMs, iso(closedMs + 5000));
  }
  // The open position: its open intent done, no exit deal yet (parity leaves it out until it closes).
  if (!openTrade) return null;
  const { t, closeMs } = openTrade, dir = t.side === "BUY" ? 1 : -1, dist = Math.abs(t.entry - t.stop);
  const d = decisions.find((x) => Number(String(x.decision_key).split(":").pop()) + M15 === closeMs);
  const fillMs = Date.parse(d.decided_at) + 21_000, fill = r2(t.entry + dir * 0.06), lat = 412, id = `open:${closeMs}:${t.side === "BUY" ? "B" : "S"}`;
  ticket += 3;
  const pos = { ticket, side: t.side, volume: 0.01, open_price: fill, sl: r2(fill - dir * dist), tp: r2(fill + dir * Math.abs(t.tp - t.entry)), intent_id: id, opened_ms: fillMs };
  insertIntent.run(id, "open", JSON.stringify({ id, kind: "open", side: t.side, volume: pos.volume, entry: fill, sl: pos.sl, tp: pos.tp, signal_issued_ms: closeMs, reason: "signal", stop_source: "plan", trigger_source: "5m", strategy: t.agent, r_dist: r2(dist), mode: "swing" }), "done",
    JSON.stringify({ ok: true, ticket, error: null, executed_ms: fillMs, fill_price: fill, slippage_pts: -2, latency_ms: lat }), fillMs - lat, fillMs);
  return pos;
}

/**
 * The bridge's last sync (omega_bridge.state) and the owner's stored connection, for brokerOverview: the terminal
 * connected and trading, the quote at the clock, the open position. A generic server label; no company (the terminal's
 * broker name), no login, no account reference.
 */
async function seedBridge(env, { position, m1, m15 }) {
  const db = env.DB;
  const last = m1.at(-1), atr = r2(atrAt(m15, m15.length - 1));
  const bid = last.close, ask = r2(bid + 0.2);
  const dir = position?.side === "BUY" ? 1 : -1;
  const profit = position ? r2(((position.side === "BUY" ? bid : ask) - position.open_price) * dir * 100 * position.volume) : 0;
  const balance = 1184.37, equity = r2(balance + profit);
  const state = {
    connected: true, trade_allowed: true, server: "Live-Server", received_ms: NOW - 3_000, terminal_error: null,
    account: { trade_mode: "real", currency: "USD", balance, equity, margin_free: r2(equity - 16.6), leverage: 500, margin_mode: "hedging", day_start_balance: 1179.12, day_realized_pl: 5.25 },
    symbol: { name: "XAUUSD", bid, ask, spread_points: 20, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, contract_size: 100, currency_profit: "USD", volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, freeze_level_points: 0, trade_mode: "full", margin_per_lot: 830, atr_value: atr, atr_points: Math.round(atr / 0.01) },
    positions: position ? [{ ...position, symbol: "XAUUSD", current_price: position.side === "BUY" ? bid : ask, profit, swap: 0, source: "omega", magic: 990001 }] : [],
    orders: [], deals: [],
    executor: { version: "1.20", auto_break_even: false, trailing_stop: false, dynamic_atr_stop: false, local_management: false, up_to_date: true }
  };
  db.raw.prepare("UPDATE omega_connection SET version = 1, status = 'stored', server = 'Live-Server', updated_by = 'owner', updated_ms = ? WHERE id = 1").run(Date.parse("2026-11-19T08:40:00Z"));
  db.raw.prepare("UPDATE omega_bridge SET kid = ?, bridge_version = '2.4.0', state = ?, synced_ms = ? WHERE id = 1").run("5e1d0c3b9a7f2e64", JSON.stringify(state), NOW - 3_000);
}

// ---------------------------------------------------------------- the replay

export async function seedPerformance() {
  const r = rng(SEED);
  resetLedgerSchemaCacheForTests(); resetOmegaBrokerSchemaForTests(); resetEaExecutionSchemaForTests();
  const DB = d1(), SIGNAL_CACHE = kv();
  const env = { DB, SIGNAL_CACHE };
  for (const sql of OMEGA_SCHEMA_SQL) DB.raw.exec(sql);
  DB.raw.prepare("INSERT INTO omega_settings (id, settings, version, updated_by, updated_ms) VALUES (1, ?, 3, 'owner', ?)").run(JSON.stringify({ ...OMEGA_DEFAULTS, enabled: true, risk_pct: 1.5, max_daily_loss_pct: 5 }), Date.parse("2026-11-06T09:12:00Z"));
  await ensureLedgerSchema(DB);

  const { bars: m1, drift } = marketSeries(r);
  const m15 = m15Of(m1);
  const m1Ms = m1.map((b) => Date.parse(b.close_time)), m15Ms = m15.map((b) => Date.parse(b.close_time));
  /** The number of bars in `list` (their close times, ascending) closed by `t`. */
  const upTo = (list, t) => { let lo = 0, hi = list.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] <= t) lo = mid + 1; else hi = mid; } return lo; };
  const decisions = decisionsOf(r, m1, m15, drift);
  const insertDecision = DB.raw.prepare("INSERT INTO engine_decisions (decision_key, bar_close, decided_at, stance, confidence, source, decision_json) VALUES (?, ?, ?, ?, ?, 'engine', ?)");
  for (const d of decisions) insertDecision.run(d.decision_key, d.bar_close, d.decided_at, d.stance, d.confidence, JSON.stringify(d));

  // Every 15 minutes: follow the live rows on the bars closed by then, then ingest the decision of that close. The bars
  // passed start two hours before the oldest live row (what its simulation reads; the whole series would only be slower).
  const byClose = new Map(decisions.map((d) => [Date.parse(d.bar_close), d]));
  const follow = async (now) => {
    const live = DB.raw.prepare("SELECT MIN(opened_at) AS t FROM signal_ledger WHERE status IN ('pending', 'open') OR omega_status IN ('pending', 'open')").get()?.t;
    if (live) await evaluateOpenSignals(env, { now, bars: m1.slice(upTo(m1Ms, Date.parse(live) - 2 * HOUR), upTo(m1Ms, now)), m15: m15.slice(0, upTo(m15Ms, now)) });
  };
  for (let close = DECISIONS_FROM; close <= NOW; close += M15) {
    await follow(close);
    const d = byClose.get(close);
    if (d?.trade) await ingestDecision(env, d, { now: Date.parse(d.decided_at) });
  }
  await follow(NOW);

  // v4 and the limit replay, every 12 hours from their checkpoints at V4_FROM (as the cron's runOmega4Step, unbounded).
  await SIGNAL_CACHE.put(OMEGA4_CHECKPOINT_KEY, JSON.stringify({ version: OMEGA4_VERSION, at_ms: V4_FROM }));
  await SIGNAL_CACHE.put(OMEGA_LIMIT_CHECKPOINT_KEY, JSON.stringify({ version: OMEGA_LIMIT_VERSION, at_ms: V4_FROM }));
  for (let t = V4_FROM + 12 * HOUR; ; t = Math.min(NOW, t + 12 * HOUR)) {
    const shared = {}, bars = m1.slice(0, upTo(m1Ms, t));
    const v4 = await runOmega4(env, { now: t, bars, maxMinutes: 1e6, shared });
    const lim = await runOmegaLimit(env, { now: t, bars, maxMinutes: 1e6, shared });
    if (v4.status !== "ok" || !["ok", "caught_up"].includes(lim.status)) console.error(iso(t), JSON.stringify(v4).slice(0, 300), JSON.stringify(lim).slice(0, 300));
    if (t === NOW) break;
  }

  // The live account since the parity window: v4's own trades as the terminal filled them (a few seconds apart, R a few
  // hundredths off, now and then another exit or a trade only one side took), then the real parity check.
  const position = await seedLiveTrades(env, r, decisions);
  const parity = await runOmegaParity(env, { now: NOW, force: true });
  if (parity.status !== "checked") console.error("parity", JSON.stringify(parity));

  // The owner's view (the Nexus proxy passes the Access identity for /api/ledger): the broker overview beside the ledger.
  await brokerOverview(env, { now: NOW }); // the Omega schema (omega_connection, omega_bridge rows)
  await seedBridge(env, { position, m1, m15 });
  const body = (x) => JSON.parse(JSON.stringify(x));
  const out = {};
  for (const [name, days] of Object.entries(FILES)) out[name] = body({ status: "ok", ledger: await readLedger(env, { days, now: NOW }), omega: await brokerOverview(env, { now: NOW }) });
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const seed = await seedPerformance();
  if (process.argv.includes("--write")) {
    const dir = fileURLToPath(new URL("../fixtures/nexus-cockpit/performance/", import.meta.url));
    mkdirSync(dir, { recursive: true });
    for (const name of Object.keys(FILES)) writeFileSync(`${dir}${name}`, `${JSON.stringify(seed[name], null, 2)}\n`);
    console.log(`wrote ${Object.keys(FILES).length} files to ${dir}`);
  } else {
    const l = seed["ledger-30.json"].ledger, b = l.by_source.decision;
    console.log(JSON.stringify({ signals: b.signals, pending: b.pending, open: b.open, closed: b.closed, cancelled: b.cancelled, fill: b.fill_rate, held: l.held.count, tp1: { ...b.tp1, equity: b.tp1.equity.length }, tp2: { ...b.tp2, equity: undefined }, omega: { ...b.omega, equity: undefined }, omega4: { ...b.omega4, equity: undefined } }, null, 1));
  }
}
