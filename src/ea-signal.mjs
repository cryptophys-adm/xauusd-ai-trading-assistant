// The signal for the owner's MetaTrader 5 Expert Advisor (owner decisions 2026-11-09: "Langsung siap
// live"; execution by an EA on the owner's own terminal, ea/mt5/CryptophysXAUUSD.mq5).
//
// GET /api/ea/signal returns ONE flat JSON object the EA can read without a JSON library:
//   kill            true when EA_SIGNALS_ENABLED is "false" or Omega set the EA to "killed": the EA
//                   closes its positions and stops (kill_source: "env" or "omega")
//   paused          true when Omega paused the EA: no new entry and no pending order (the EA deletes
//                   its pending orders); open positions keep their stop and target
//   blackout        true from 2 hours before to 30 minutes after a High-impact USD event (the event gate)
//   signal_id       the decision key of the latest BUY or SELL ("" without one): since 2026-11-09 the
//                   Decision Engine's 15m key (src/decision-engine.mjs, the single SSOT); with
//                   DECISION_ENGINE = "off" the H1 candle key of the latest H1 decision
//   side            BUY, SELL or NONE (the latest decision is WAIT, or no priced decision)
//   action          ENTER_MARKET or ENTER_LIMIT (the decision's trade plan)
//   entry, stop, tp1  the decision's prices (the Key Level Agent's zones, src/strategy-engine.mjs);
//                   tp1 is the target the decision chose (its TP1 or TP2)
//   issued_ms       the close of the decided bar; expires_ms the next close of that timeframe (a new decision)
//   market_price    the last closed 5-minute close of the feed (OANDA), market_ms its close time:
//                   the EA turns the levels into distances from its broker's price with it
//   server_ms       the server time
// The server never sizes a position and never holds a broker credential: the EA sizes each trade
// from the owner's risk input, on the owner's terminal. POST /api/ea/heartbeat keeps the EA's last
// state (mode, positions with their levels and floating P&L, last signal, daily loss) for monitoring;
// it carries no account number. The control (active, paused, killed) is set by Omega
// (omega.cryptophys.work, src/ea-execution.mjs) and kept in KV under EA_CONTROL_KEY.

import { tcPmSignal } from "./tc-pm.mjs";
import { applyCellGate, applyRangeMode, htfAt, loadHtfBars, structureAt, probationFrom, PROBATION_KEY, cellGateOf, regateCells } from "./htf-cells.mjs";
import { readPlanLearning, gateCellsOf } from "./plan-learning.mjs";
import { gridAdaptMode, applyGridChoice, readGridChoices } from "./grid-adapt.mjs";
import { readArmState, strategyArmMode } from "./strategy-arm.mjs";
import { readBrokerTrigger, brokerTriggerFields } from "./broker-trigger.mjs";
import { readCorpusBars } from "./corpus-oracle.mjs";
// B8: feedBasis lives in src/feed-basis.mjs (pure, for the read views); re-exported here for its callers.
import { feedBasis } from "./feed-basis.mjs";
export { feedBasis };
import { gatedEvents } from "./econ-calendar.mjs";
import { decisionEngineEnabled, readLatestDecision, keyCloseMs } from "./decision-engine.mjs";
import { liveM5Inputs } from "./strategy-engine.mjs";
import { flatConfidences } from "./agent-confidence.mjs";
import { decisionHistory } from "./change-thresholds.mjs";
import { liquidityFields, readLiquidityState } from "./liquidity-lens.mjs";
import { lensKnobs, readLensState } from "./lens-policy.mjs";
import { limitFirstSignalFields } from "./limit-first.mjs";
import { smcConfirm5m, smcConfirmMode, SMC_CONFIRM_RULE } from "./smc-confirm.mjs";
import { limitSignalOn, entryDecisionOf, withLimitLife, smcGates } from "./limit-signal.mjs";
import { trendContinuationOn, continuationOf, withContinuation } from "./trend-continuation.mjs";

export const EA_SIGNAL_VERSION = "cryptophys.ea-signal.v1";
const H1_MS = 3_600_000;
const M15_MS = 900_000;
const SYMBOL = "OANDA:XAUUSD";
const isPrice = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Pure: the EA's signal from the latest H1 synthesis (ai_analysis JSON) and the context. */
export function eaSignalFrom({ candleKey = null, analysis = null, kill = false, killSource = "", paused = false, blackout = false, blackoutReason = null, marketPrice = null, marketMs = null, now = Date.now() } = {}) {
  const base = {
    version: EA_SIGNAL_VERSION, kill: Boolean(kill), kill_source: kill ? String(killSource || "env") : "", paused: Boolean(paused) && !kill,
    blackout: Boolean(blackout), blackout_reason: blackoutReason ?? "",
    signal_id: "", side: "NONE", action: "", entry: 0, stop: 0, tp1: 0, risk_reward: 0, confidence: 0,
    issued_ms: 0, expires_ms: 0, market_price: isPrice(marketPrice) ? marketPrice : 0, market_ms: Number.isFinite(marketMs) ? marketMs : 0, server_ms: now
  };
  const d = analysis?.decision || null;
  const side = String(d?.decision || "").toUpperCase();
  const open = Number(String(candleKey ?? "").split(":").pop());
  if (!(side === "BUY" || side === "SELL") || !Number.isFinite(open)) return base;
  const entry = d.entry_price, stop = d.stop_loss, tp1 = d.take_profit;
  if (![entry, stop, tp1].every(isPrice)) return base;
  // A plan whose stop or target sits on the wrong side is never sent.
  if (side === "BUY" ? !(stop < entry && entry < tp1) : !(tp1 < entry && entry < stop)) return base;
  const action = String(d.trade_plan?.action || "ENTER_MARKET").toUpperCase() === "ENTER_LIMIT" ? "ENTER_LIMIT" : "ENTER_MARKET";
  return {
    ...base, signal_id: candleKey, side, action, entry, stop, tp1,
    risk_reward: Number.isFinite(d.risk_reward) ? d.risk_reward : 0, confidence: Number.isFinite(d.confidence) ? d.confidence : 0,
    issued_ms: open + H1_MS, expires_ms: open + 2 * H1_MS
  };
}

/**
 * Pure: the entry trigger of a decision's trade (owner 2026-11-11: the confirmation candle is the entry
 * trigger, not a gate of the decision). A market entry needs a Prophet confirmation on its side: the
 * one the decision recorded (a verified 5m or a 15m one at the close), or a verified 5m one printed since
 * (`live`, from liveM5Inputs, read when the EA or Omega asks). A limit at the key level needs none.
 */
export function entryTriggerFor(decision, { live = null, broker = null } = {}) {
  const t = decision?.trade;
  const side = String(decision?.stance || "").toUpperCase();
  const required = t?.action === "ENTER_MARKET";
  const recorded = decision?.guardrails?.[side === "BUY" ? "long" : "short"]?.entry_trigger ?? null;
  const key = side === "BUY" ? "buy_confirmed" : "sell_confirmed";
  const liveFired = live?.verified === true && live?.[key] === true;
  if (recorded?.fired === true) return { required, fired: true, source: recorded.source ?? "decision", note: recorded.note ?? null };
  // A record written before 2026-11-11 has no entry_trigger: its BUY or SELL already passed the confirmation gate.
  if (!recorded) return { required, fired: true, source: "decision", note: "the decision passed the confirmation gate of its time" };
  // 5m execution (docs/RFC_OMEGA_5M_EXECUTION.md, owner 2026-11-12): once the broker's 5m lane is ready, its
  // confirmation on one of the 3 broker 5m bars after the decision's close is the trigger; TradingView's 5m
  // stands in only while the broker lane is not ready or not fresh.
  const close = keyCloseMs(decision?.decision_key);
  if (broker?.latest?.ready === true && Number.isFinite(close)) {
    const hit = (broker.recent || []).filter((b) => b?.ready === true && b[key] === true && b.close_ms > close && b.close_ms <= close + 3 * 5 * 60_000).sort((a, b) => a.close_ms - b.close_ms)[0];
    if (hit) return { required, fired: true, source: "broker_5m", at_ms: hit.close_ms, note: `a broker 5m Prophet ${side === "BUY" ? "buy" : "sell"} confirmation on the 5m bar closing ${new Date(hit.close_ms).toISOString().slice(11, 16)} UTC` };
    return { required, fired: false, source: null, note: `waiting for a broker 5m Prophet ${side === "BUY" ? "buy" : "sell"} confirmation (3 bars after the decision)` };
  }
  if (liveFired) return { required, fired: true, source: "5m", at_ms: Date.parse(String(live.candle_time ?? "")) || null, note: `a verified 5m Prophet ${side === "BUY" ? "buy" : "sell"} confirmation${typeof live.candle_time === "string" ? ` on the 5m bar closing ${live.candle_time.slice(11, 16)} UTC` : ""}` };
  return { required, fired: false, source: null, note: `waiting for a verified 5m (or 15m) Prophet ${side === "BUY" ? "buy" : "sell"} confirmation` };
}

/**
 * Pure: the EA's signal from the latest Decision Engine record (src/decision-engine.mjs). A BUY or
 * SELL with a valid trade; issued at its 15m close, expiring at the next 15m close (the next decision).
 * A market entry is sent only once its entry trigger fired; until then the signal says what it awaits.
 */
/**
 * Pure: the strategy arm at signal time (owner 2026-11-17). Adds `arm_mode` ("armed" or "auto") and `armed` (ids joined
 * by ","); with 1 to 3 armed, an entry whose strategy is not armed has no side (awaiting_reason "strategy_disarmed");
 * an unreadable arm state has none either ("strategy_arm_unknown"), never AUTO by accident.
 */
export function applyArmGate(sig, arms) {
  const ids = Array.isArray(arms?.ids) ? arms.ids : [];
  const out = { ...sig, arm_mode: ids.length ? "armed" : "auto", armed: ids.join(",") };
  if (out.side !== "BUY" && out.side !== "SELL") return out;
  const reason = arms?.known === false ? "strategy_arm_unknown" : ids.length && !ids.includes(out.trade_agent) ? "strategy_disarmed" : null;
  if (!reason) return out;
  return { ...out, awaiting_signal_id: out.signal_id, awaiting_side: out.side, awaiting_reason: reason, signal_id: "", side: "NONE", action: "", entry: 0, stop: 0, tp1: 0 };
}

/**
 * Pure: SMC_CONFIRM_MODE "on" (owner 2026-12-02, src/smc-confirm.mjs): an entry trades only once its 5m structure
 * confirmed it. Adds `smc_confirm` (the status); waiting, missing or unread (a confirmation of the other side counts as
 * unread) has no side, awaiting_reason "smc_confirm_5m_<status>": fail closed.
 */
export function applySmcConfirmGate(sig, confirm) {
  if (sig?.side !== "BUY" && sig?.side !== "SELL") return sig;
  const status = confirm?.side === sig.side && ["confirmed", "waiting", "missing"].includes(confirm.status) ? confirm.status : "unread";
  const out = { ...sig, smc_confirm: status };
  if (status === "confirmed") return out;
  return { ...out, awaiting_signal_id: out.signal_id, awaiting_side: out.side, awaiting_reason: `smc_confirm_5m_${status}`, signal_id: "", side: "NONE", action: "", entry: 0, stop: 0, tp1: 0 };
}

/** The 5m series kept per isolate for SMC_CONFIRM_TTL_MS: the bridge syncs every few seconds, a 5m bar closes every 5 minutes. */
export const SMC_CONFIRM_TTL_MS = 60_000;
let smcSeriesMemo = { kv: null, at: 0, bars: null };
async function smcSeries(env, now) {
  const kv = env?.SIGNAL_CACHE;
  if (smcSeriesMemo.kv === kv && smcSeriesMemo.bars && now >= smcSeriesMemo.at && now - smcSeriesMemo.at < SMC_CONFIRM_TTL_MS) return smcSeriesMemo.bars;
  const bars = feedCandlesOf(parseRecord(await kv?.get?.(EA_SERIES_KEY)));
  smcSeriesMemo = { kv, at: now, bars };
  return bars;
}

/** The 5m confirmation of the signal's decision at `now` from the feed's 5m bars (the series when the tail is short); unread on any error. */
async function smcConfirmFor(env, sig, feedCandles, now) {
  try {
    const bars = feedCandles.length >= SMC_CONFIRM_RULE.maxBars ? feedCandles : await smcSeries(env, now);
    return smcConfirm5m(bars, { closeMs: keyCloseMs(sig.signal_id), side: sig.side, now });
  } catch { return null; }
}

export function eaSignalFromDecision({ decision = null, kill = false, killSource = "", paused = false, blackout = false, blackoutReason = null, marketPrice = null, marketMs = null, now = Date.now(), liveM5 = null, broker = null } = {}) {
  const base = eaSignalFrom({ kill, killSource, paused, blackout, blackoutReason, marketPrice, marketMs, now });
  const t = decision?.trade;
  const side = String(decision?.stance || "").toUpperCase();
  const close = keyCloseMs(decision?.decision_key);
  if (!t || !(side === "BUY" || side === "SELL") || t.side !== side || !Number.isFinite(close)) return base;
  const entry = t.entry, stop = t.stop, tp1 = t.tp;
  if (![entry, stop, tp1].every(isPrice)) return base;
  if (side === "BUY" ? !(stop < entry && entry < tp1) : !(tp1 < entry && entry < stop)) return base;
  const decidedMs = Date.parse(String(decision?.decided_at ?? "")) || close;
  const trigger = entryTriggerFor(decision, { live: liveM5, broker });
  if (trigger.required && !trigger.fired) {
    // Nothing to execute yet: the EA and Omega see no side; the signal says what the setup waits for.
    // Flat fields only: the EA parses a flat JSON object.
    return { ...base, awaiting_signal_id: decision.decision_key, awaiting_side: side, awaiting_reason: String(trigger.note ?? ""), awaiting_expires_ms: close + M15_MS };
  }
  return {
    ...base, trigger_required: trigger.required, trigger_source: String(trigger.source ?? ""),
    signal_id: decision.decision_key, side, action: t.action === "ENTER_LIMIT" ? "ENTER_LIMIT" : "ENTER_MARKET", entry, stop, tp1,
    // EZ1 (src/strategy-engine.mjs ENTRY_ZONE): the plan's entry zone on the feed's scale, flat, only when it holds the
    // entry and stays on the entry's side of the stop. The EA never reads these keys (its needle is `"<key>":`).
    ...entryZoneFields(t, side),
    // EZ1b: the decision's zone switch ("edge"), flat, only beside a zone. The EA never reads it.
    ...(decision?.entry_zone_mode === "edge" && Object.keys(entryZoneFields(t, side)).length ? { entry_zone_edge: true } : {}),
    // E1 limit-first (src/limit-first.mjs): a pullback strategy's 1H ATR, the type of the zone at its entry, the record-only
    // own-type gate and its own-type zone, flat, feed scale; only on zone_pullback and breakout_retest trades. The EA never
    // reads these keys; Omega reads them only while its setting limit_first is on.
    ...limitFirstSignalFields(decision, t, side),
    risk_reward: Number.isFinite(t.rrr) ? t.rrr : 0, confidence: Number.isFinite(decision.confidence) ? decision.confidence : 0,
    // A market entry triggered live by a later 5m candle is as fresh as that candle (Omega's signal-age gate).
    issued_ms: close, expires_ms: close + M15_MS, decided_ms: Number.isFinite(trigger.at_ms) && trigger.at_ms > decidedMs ? trigger.at_ms : decidedMs
  };
}

/** Pure: { entry_zone_low, entry_zone_high } of a trade whose zone holds its entry, short of its stop; else {}. */
export function entryZoneFields(t, side) {
  const low = t?.entry_low, high = t?.entry_high, buy = side === "BUY";
  if (![low, high, t?.entry, t?.stop].every(isPrice) || !(low < high) || !(low <= t.entry && t.entry <= high)) return {};
  if (buy ? !(t.stop < low) : !(high < t.stop)) return {};
  return { entry_zone_low: low, entry_zone_high: high };
}

/**
 * Pure: the flat fields Omega's position management reads from the latest decision, whatever its stance
 * (owner 2026-11-12: "atur SL+ dan Trailing TP juga harus berdasarkan keylevel menyesuaikan Bull/Bear
 * Power"; "Bull/Bear power dihasilkan decision engine hasil quorum"). `power` is the quorum's score
 * (-1 bearish to +1 bullish) at `power_ms`, the decision's close; `key_levels` the Key Level Agent's
 * candidate zones on the feed's scale ("low:high" joined by ","); `feed_basis` the broker minus the feed.
 * Z3a (docs/RFC_DEMAND_SUPPLY_ZONES.md §8): `key_level_types`, only when every kept level carries its zone words
 * (Z0's zone_type, KEY_LEVEL_ZONE_TYPES on): "type/strength/freshness" per level ("-" for none), joined by ",", aligned
 * 1:1 with key_levels; Omega reads it only while its setting zone_mgmt is not "off". An untyped decision's signal is
 * byte for byte as before. Not named tp2 or extended_tp.
 * Z6 (owner 2026-11-26: "Langsung signal + zone_sd"): with the decision's sd_levels_mode "signal" (SD_LEVELS) and every
 * kept level typed, its decisive (medium or stronger) supply and demand box levels (decision.sd_levels) follow the kept
 * levels in key_levels, each with a fourth token part "/sd" in key_level_types; no new key. Omega drops a "/sd" level
 * unless its setting zone_sd is on (src/omega-engine.mjs brokerKeyLevels). Without them the fields are as before.
 * Flat values only: the EA parses a flat JSON object and ignores these.
 */
export function managementFields(decision, { basis = null } = {}) {
  const close = keyCloseMs(decision?.decision_key);
  const score = decision?.quorum?.score;
  const kept = (Array.isArray(decision?.key_levels) ? decision.key_levels : []).filter((z) => isPrice(z?.low) && isPrice(z?.high) && z.low <= z.high);
  const word = (w) => (typeof w === "string" && /^[a-z_]+$/.test(w) ? w : "-");
  const typed = (z) => typeof z.zone_type === "string";
  const sd = decision?.sd_levels_mode === "signal" && kept.every(typed) && Array.isArray(decision?.sd_levels)
    ? decision.sd_levels.filter((z) => isPrice(z?.low) && isPrice(z?.high) && z.low <= z.high && (z.zone_type === "demand" || z.zone_type === "supply") && (z.zone_strength === "medium" || z.zone_strength === "strong"))
    : [];
  const levels = sd.length ? [...kept, ...sd] : kept;
  const token = (z) => `${word(z.zone_type)}/${word(z.zone_strength)}/${word(z.zone_freshness)}`;
  const types = levels.length && levels.every(typed) ? [...kept.map(token), ...sd.map((z) => `${token(z)}/sd`)].join(",") : null;
  // B18: lens B's management candidates (the decision's management_levels, the feed's scale), its own flat field, read
  // only by Omega's management mode (src/omega-engine.mjs brokerKeyLevels with `spread`); absent without one.
  const mgmt = (Array.isArray(decision?.management_levels) ? decision.management_levels : []).filter((z) => isPrice(z?.low) && isPrice(z?.high) && z.low <= z.high);
  return {
    trading_mode: typeof decision?.trading_mode === "string" ? decision.trading_mode : "",
    power: Number.isFinite(score) ? Math.max(-1, Math.min(1, score)) : 0,
    power_ms: Number.isFinite(close) && Number.isFinite(score) ? close : 0,
    key_levels: levels.map((z) => `${z.low}:${z.high}`).join(","),
    ...(types ? { key_level_types: types } : {}),
    ...(mgmt.length ? { management_levels: mgmt.map((z) => `${z.low}:${z.high}`).join(",") } : {}),
    feed_basis: Number.isFinite(basis) ? basis : 0,
    feed_basis_known: Number.isFinite(basis),
    // Execution per the strategy agents (owner 2026-11-16, docs/RFC_STRATEGY_EXECUTION.md): whether the rules run,
    // the trade's agent, and every live agent's confidence on both sides at this close and at the close before
    // ("id:long:short" joined by ","). Omega closes a winner on a drop and extends only on a stable or rising one.
    strategy_execution: decision?.strategy_execution === true,
    trade_agent: typeof decision?.trade?.agent === "string" ? decision.trade.agent : "",
    // Track A PR 5 (recorded only): a pattern trade's pattern, its chart and the plan's TP2 on the feed scale, for
    // Omega to stamp on its entry intents. Only when the trade has a pattern: every other signal is byte for byte as
    // before. No key named tp2 (manageIntents reads that name).
    ...(typeof decision?.trade?.pattern === "string" && decision.trade.pattern ? {
      trade_pattern: decision.trade.pattern,
      ...(typeof decision.trade.chart === "string" && decision.trade.chart ? { trade_chart: decision.trade.chart } : {}),
      ...(isPrice(decision.trade.tp2) ? { trade_tp2_plan: decision.trade.tp2 } : {})
    } : {}),
    agent_conf: flatConfidences(decision?.agent_confidence),
    agent_conf_prev: flatConfidences(decision?.agent_confidence_prev),
    // SW3 3b-0 (src/tc-conf-drop.mjs): the confidence drop's confluence stamp for Omega's strategy exit, price-free, only
    // while TC_CONF_DROP_MODE is record or on (the decision carries it); the EA never reads these keys.
    ...(decision?.tc_conf_drop && (decision.tc_conf_drop.mode === "record" || decision.tc_conf_drop.mode === "on") ? { tc_conf_drop: decision.tc_conf_drop.mode, tc_dir: decision.tc_conf_drop.dir, tc_k: decision.tc_conf_drop.k } : {}),
    // SW3 3b-3 (TC_PM_MODE, src/tc-pm.mjs): the Position Manager's confluence levels ("low:high:dir:n", the feed's scale);
    // the EA ignores both keys.
    ...(() => { try { return tcPmSignal(decision); } catch { return {}; } })(),
    // Limit entries (docs/RFC_OMEGA_LIMIT_ENTRY.md §4, ADR-0020 Amendment 7): the quorum's share on each side and the
    // Decision Engine's vetoes per side at this close, for the deterministic cancels of a resting Omega limit
    // (quorum_share_drop, de_veto). -1 when the decision has no quorum.
    quorum_long_share: Number.isFinite(decision?.quorum?.long_share) ? decision.quorum.long_share : -1,
    quorum_short_share: Number.isFinite(decision?.quorum?.short_share) ? decision.quorum.short_share : -1,
    veto_long: Array.isArray(decision?.vetoes?.long) && decision.vetoes.long.length > 0,
    veto_short: Array.isArray(decision?.vetoes?.short) && decision.vetoes.short.length > 0,
    // CH1 (owner 2026-11-23, src/change-thresholds.mjs): with the decision's history (decisionHistory, the decision row
    // before it), the quorum's shares of the decision 15 minutes before and its close (0 when that decision is not
    // there), for a resting limit's cancel confirmed on 2 decisions; and the decision before's own agent confidences and
    // the ones before them (the last known trend, Omega's extend gate). Only with a history: otherwise none of them.
    ...historyFields(decision?.decision_history)
  };
}
/** Pure (CH1): the signal's flat fields of a decision's history, {} without one. */
export function historyFields(h) {
  if (!h || typeof h !== "object") return {};
  const share = (v) => (Number.isFinite(v) ? v : -1);
  return {
    quorum_long_share_prev: share(h.prev?.long_share), quorum_short_share_prev: share(h.prev?.short_share), decision_prev_ms: Number.isFinite(h.prev?.close_ms) ? h.prev.close_ms : 0,
    agent_conf_last: flatConfidences(h.last?.agent_confidence), agent_conf_last_prev: flatConfidences(h.last?.agent_confidence_prev)
  };
}

/**
 * The decision rows before the latest one (CH1): read once per decision per isolate (the bridge syncs about twice a
 * second; the decision moves every 15 minutes), as the stored rows newest first. Never throws; [] when unreadable.
 */
let historyMemo = { key: null, db: null, rows: [] };
export function resetDecisionHistoryMemoForTests() { historyMemo = { key: null, db: null, rows: [] }; }
export async function decisionRowsBefore(env, decision) {
  const key = decision?.decision_key ?? null, close = decision?.bar_close ?? null;
  if (!key || !close || !env?.DB) return [];
  if (historyMemo.key === key && historyMemo.db === env.DB) return historyMemo.rows;
  let rows = [];
  try {
    rows = ((await env.DB.prepare("SELECT decision_json FROM engine_decisions WHERE bar_close < ? ORDER BY bar_close DESC LIMIT 2").bind(close).all()).results ?? [])
      .map((r) => { try { return JSON.parse(r.decision_json); } catch { return null; } }).filter(Boolean);
  } catch { rows = []; }
  historyMemo = { key, db: env.DB, rows };
  return rows;
}
/** The decision with its history (CH1 decisionHistory over the rows before it). */
export async function withHistory(env, decision) {
  if (!decision?.decision_key) return decision;
  const [r1 = null, r2 = null] = await decisionRowsBefore(env, decision);
  return { ...decision, decision_history: decisionHistory(decision, r1, r2) };
}

const BASIS_TTL_MS = 5 * 60_000;
// The H4/D1 trend and the cells' records, kept 5 minutes per isolate (the trend moves per 4h bar, the cells per hour).
let cellMemo = { at: 0, inputs: null };
export function resetCellGateMemoForTests() { cellMemo = { at: 0, inputs: null }; }
async function cellGateInputs(env, { now }) {
  // The owner's probation switch is read at every signal (an "off" holds the next sync); the rest is kept 5 minutes.
  let probation = null;
  try { probation = probationFrom((await env?.SIGNAL_CACHE?.get?.(PROBATION_KEY)) ?? null); } catch { probation = probationFrom(null); }
  // PR-G2.4: each cell's status under the owner's bar (the code's: the stored cells as they are).
  const { cells_all: cellsAll, ...base } = await cellGateBase(env, { now });
  // CGE1: CELL_GATE_EVIDENCE_MODE "on" reads the cells with every decision's range plans (src/plan-learning.mjs gateCellsOf).
  // CGE2: "trend" drops only the evidence count (src/htf-cells.mjs applyCellGate); "on" passes no mode (as before).
  const mode = rangeCellGateMode(env);
  return { ...base, cells: regateCells(gateCellsOf({ cells: base.cells, cells_all: cellsAll }, env), cellGateOf(env)), probation, ...(mode === "trend" ? { mode } : {}) };
}
async function cellGateBase(env, { now }) {
  if (cellMemo.inputs && now - cellMemo.at < BASIS_TTL_MS) return cellMemo.inputs;
  let inputs = { htf: null, cells: [] };
  try {
    const [bars, state] = await Promise.all([loadHtfBars(env), readPlanLearning(env)]);
    inputs = { htf: htfAt(bars, now), cells: Array.isArray(state?.cells) ? state.cells : [], structure: structureAt(bars, now), ...(Array.isArray(state?.cells_all) ? { cells_all: state.cells_all } : {}) };
  } catch { inputs = { htf: null, cells: [] }; }
  cellMemo = { at: now, inputs };
  return inputs;
}
let basisMemo = { at: 0, basis: null };
export function resetFeedBasisMemoForTests() { basisMemo = { at: 0, basis: null }; liquidityMemo = { at: 0, kv: null, state: null }; }
// The liquidity lens's state (docs/RFC_POSITIONING_LIQUIDITY.md §4.4, §5): written by the 5-minute ledger step, kept 30 s
// per isolate (the bridge syncs about twice a second); the switch, the policy and the floor are kept 30 s too.
let liquidityMemo = { at: 0, kv: null, state: null };
async function liquiditySignalFields(env, { now, mode }) {
  try {
    if (!(liquidityMemo.at && now - liquidityMemo.at < 30_000 && liquidityMemo.kv === env?.SIGNAL_CACHE)) liquidityMemo = { at: now, kv: env?.SIGNAL_CACHE, state: await readLiquidityState(env) };
    const lens = await readLensState(env, { now });
    const knobs = lensKnobs("liquidity", mode, { policy: lens.policy, floor: lens.floor, enabled: lens.switches.liquidity, baseline: liquidityMemo.state?.baseline ?? null });
    return liquidityFields(liquidityMemo.state, { now, knobs });
  } catch { return liquidityFields(null, { now }); }
}

/** Loads the latest decision, the event gate and the feed price, and builds the signal. Never throws. */
/** The blackout's defaults, in minutes before and after an event (FS1's rows, PR-G2.1, keep them as the code default). */
export const BLACKOUT_DEFAULTS = Object.freeze({ before: 120, after: 30 });
/** Pure: minutes from a raw value: a set, non-empty, finite number (at least 0), else `fallback`. */
export const blackoutMinutesOf = (raw, fallback) => {
  const s = raw == null ? "" : String(raw).trim();
  const n = s === "" ? NaN : Number(s);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
};
/** The minutes before an event (BLACKOUT_BEFORE_MINUTES, the key's one reader; FS1 row "Blackout before an event"). */
export const blackoutBeforeMinutes = (env) => blackoutMinutesOf(env?.BLACKOUT_BEFORE_MINUTES, BLACKOUT_DEFAULTS.before);
/** The minutes after an event (BLACKOUT_AFTER_MINUTES, the key's one reader; FS1 row "Blackout after an event"). 0 is 0. */
export const blackoutAfterMinutes = (env) => blackoutMinutesOf(env?.BLACKOUT_AFTER_MINUTES, BLACKOUT_DEFAULTS.after);
/**
 * The EA's event blackout in force: BLACKOUT_MINUTES on both sides, else BLACKOUT_BEFORE_MINUTES (120) and
 * BLACKOUT_AFTER_MINUTES (30). PR-G2.1: an explicit 0 is now 0 (before, `Number(x) || default` read "0" as the default);
 * neither key is set in wrangler.jsonc, so the window in force is unchanged.
 */
export function blackoutWindow(env) {
  const both = Number(env?.BLACKOUT_MINUTES);
  const beforeMs = Math.max(0, (Number.isFinite(both) ? both : blackoutBeforeMinutes(env))) * 60_000;
  const afterMs = Math.max(0, (Number.isFinite(both) ? both : blackoutAfterMinutes(env))) * 60_000;
  return { beforeMs, afterMs };
}

/**
 * Range mode's cell gate: "on" unless RANGE_CELL_GATE is "off" (FS1 emergency stop, PR-G2.1) or "trend" (CGE2: the HTF
 * trend filter and the probation without the evidence count); the Gating view, the panel, the pre-council gates and
 * cellGateInputs read it here. eaSignal keeps its own inline read of "off": eaSignal is hashed (ENGINE_CODE), and a refactor
 * of its text would move ENGINE_CODE_HASH for nothing. test/gating-phase2.test.mjs G21-6 pins the two rules equal on "off".
 */
export function rangeCellGateMode(env) {
  const v = String(env?.RANGE_CELL_GATE ?? "on").trim().toLowerCase();
  return v === "off" ? "off" : v === "trend" ? "trend" : "on";
}

// K1 (cost brief 2026-11-27, orchestrator OK): the signal needs only the last closed 5m bars of the feed (the market price
// and the 2-hour basis, 24 bars). The pull adapter writes a tail of the series' last 48 bars in the same write
// (market-data-ingestion/src/tradingview-source.mjs `writeSeries`, `tailOf`), so a sync no longer parses the ~880 KB
// series. EA_SIGNAL_TAIL: "on" (default) reads the tail, and the full series when the tail is missing, empty or older
// than EA_TAIL_MAX_AGE_MS (7 minutes: one 5m bar plus margin; a closed market, a failed or late write); "shadow" reads
// both, uses the series and logs a mismatch; "off" reads the series as before.
export const EA_TAIL_KEY = `market-data:v2:tail:${SYMBOL}|5m`;
export const EA_SERIES_KEY = `market-data:v2:series:${SYMBOL}|5m`;
export const EA_TAIL_MAX_AGE_MS = 7 * 60_000;
export const EA_TAIL_COMPARE_BARS = 24;
export function eaSignalTailMode(env) {
  const v = String(env?.EA_SIGNAL_TAIL ?? "on").trim().toLowerCase();
  return v === "off" || v === "shadow" ? v : "on";
}
const feedCandlesOf = (rec) => (Array.isArray(rec?.candles) ? rec.candles : []).filter((c) => isPrice(c?.close) && c.close_time).sort((a, b) => Date.parse(a.close_time) - Date.parse(b.close_time));
const parseRecord = (raw) => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };
export const tailShadowStats = { compared: 0, mismatched: 0 };
export async function readFeedCandles(env, { now = Date.now() } = {}) {
  const kv = env?.SIGNAL_CACHE;
  const mode = eaSignalTailMode(env);
  if (mode === "off") return feedCandlesOf(parseRecord(await kv?.get?.(EA_SERIES_KEY)));
  const tail = parseRecord(await kv?.get?.(EA_TAIL_KEY));
  const at = Date.parse(tail?.fetched_at ?? "");
  const fresh = Array.isArray(tail?.candles) && tail.candles.length > 0 && Number.isFinite(at) && now - at <= EA_TAIL_MAX_AGE_MS;
  if (mode === "on" && fresh) return feedCandlesOf(tail);
  const full = feedCandlesOf(parseRecord(await kv?.get?.(EA_SERIES_KEY)));
  if (mode === "shadow" && fresh) {
    tailShadowStats.compared += 1;
    const a = JSON.stringify(feedCandlesOf(tail).slice(-EA_TAIL_COMPARE_BARS)), b = JSON.stringify(full.slice(-EA_TAIL_COMPARE_BARS));
    if (a !== b) { tailShadowStats.mismatched += 1; console.log("ea_signal_tail_mismatch", JSON.stringify(tailShadowStats)); }
  }
  return full;
}

/** TC1: the continuation of a left-behind limit on the feed's 5m bars (the series when the tail is short); as it is on any error. */
export async function continuationSignal(env, sig, entry, tcs, feedCandles, now) {
  try {
    const bars = feedCandles.length >= SMC_CONFIRM_RULE.maxBars ? feedCandles : await smcSeries(env, now);
    return withContinuation(sig, continuationOf(entry.trade, tcs, bars, { now, atrH1: entry?.strategy?.atr_h1 ?? null }), tcs);
  } catch { return sig; }
}

/** LS1: a reader of the carried limit's own decision (by its key, one D1 read per key per isolate); never throws. */
let carriedMemo = { key: null, db: null, d: null };
export function resetCarriedDecisionMemoForTests() { carriedMemo = { key: null, db: null, d: null }; }
export async function carriedDecisionReader(env, key) {
  if (!(carriedMemo.key === key && carriedMemo.db === env?.DB)) {
    let d = null;
    try { const row = await env.DB.prepare("SELECT decision_json FROM engine_decisions WHERE decision_key = ?").bind(String(key)).first(); d = row?.decision_json ? JSON.parse(row.decision_json) : null; } catch { d = null; }
    carriedMemo = { key, db: env?.DB, d };
  }
  const d = carriedMemo.d;
  return (k) => (d?.decision_key === k ? d : null);
}

/** Pure: Omega's kill switch and pause from the env switch and the EA control. */
export function killPauseOf(env, control) {
  const envKill = String(env?.EA_SIGNALS_ENABLED ?? "true").trim().toLowerCase() === "false";
  const mode = control?.mode;
  const kill = envKill || mode === "killed";
  return { kill, kill_source: envKill ? "env" : mode === "killed" ? "omega" : "", paused: mode === "paused" };
}

/** The event blackout in force now (the EA's window around High-impact USD events). Never throws. */
export async function blackoutNow(env, { now = Date.now() } = {}) {
  try {
    const { beforeMs, afterMs } = blackoutWindow(env);
    const events = await gatedEvents(env, { now });
    const active = (Array.isArray(events) ? events : []).filter((e) => {
      const t = Date.parse(e?.time ?? e?.date ?? e?.datetime ?? e?.start ?? "");
      if (!Number.isFinite(t)) return false;
      return now >= t - beforeMs && now <= t + afterMs;
    });
    if (active.length) return { blackout: true, blackout_reason: active.map((e) => e.title ?? e.event ?? e.name ?? "high-impact USD event").join("; ").slice(0, 160) };
  } catch { /* no blackout */ }
  return { blackout: false, blackout_reason: null };
}

/**
 * Omega's entry gates as the EA signal applies them (kill, pause, event blackout), for readers outside the signal
 * (F7: Algo Labs paper opens nothing while one is on). The same reads and rules as eaSignal (which is left as is:
 * it is part of ENGINE_CODE_HASH). Never throws.
 */
export async function readOmegaGates(env, { now = Date.now(), control = null, blackout = true } = {}) {
  const c = control && CONTROL_MODES.includes(control.mode) ? control : await readControl(env);
  return { ...killPauseOf(env, c), ...(blackout ? await blackoutNow(env, { now }) : { blackout: false, blackout_reason: null }) };
}

export async function eaSignal(env, { now = Date.now(), control: controlIn = null } = {}) {
  const envKill = String(env?.EA_SIGNALS_ENABLED ?? "true").trim().toLowerCase() === "false";
  // The bridge sync passes the control it read in the same moment, so the kill switch is read once a sync.
  const control = controlIn && CONTROL_MODES.includes(controlIn.mode) ? controlIn : await readControl(env);
  const kill = envKill || control.mode === "killed";
  const killSource = envKill ? "env" : control.mode === "killed" ? "omega" : "";
  const paused = control.mode === "paused";
  const engine = decisionEngineEnabled(env);
  let candleKey = null, analysis = null, decision = null;
  if (engine) decision = await readLatestDecision(env);
  else try {
    const row = await env.DB.prepare("SELECT candle_key, ai_analysis FROM ai_syntheses WHERE candle_key LIKE ? ORDER BY id DESC LIMIT 1").bind(`${SYMBOL}:60:%`).first();
    candleKey = row?.candle_key ?? null;
    analysis = row?.ai_analysis ? JSON.parse(row.ai_analysis) : null;
  } catch { analysis = null; }
  let blackout = false, blackoutReason = null;
  try {
    const { beforeMs, afterMs } = blackoutWindow(env);
    const events = await gatedEvents(env, { now });
    const active = (Array.isArray(events) ? events : []).filter((e) => {
      const t = Date.parse(e?.time ?? e?.date ?? e?.datetime ?? e?.start ?? "");
      if (!Number.isFinite(t)) return false;
      return now >= t - beforeMs && now <= t + afterMs;
    });
    if (active.length) { blackout = true; blackoutReason = active.map((e) => e.title ?? e.event ?? e.name ?? "high-impact USD event").join("; ").slice(0, 160); }
  } catch { blackout = false; }
  // LS1 (src/limit-signal.mjs): under the decision's LIMIT_SIGNAL_MODE "on", a WAIT that carries an earlier limit trades
  // that limit's own decision (read once per carried key); every other decision is its own entry, as before.
  const entry = engine && limitSignalOn(decision)?.would_place === "carry" ? entryDecisionOf(decision, await carriedDecisionReader(env, decision.limit_signal.signal_id)) : decision;
  let marketPrice = null, marketMs = null, feedCandles = [];
  try {
    feedCandles = await readFeedCandles(env, { now });
    const last = feedCandles.at(-1);
    if (last) { marketPrice = last.close; marketMs = Date.parse(last.close_time); }
  } catch { marketPrice = null; }
  // The live 5m confirmation (verified while the 5m Prophet implementation is parity-approved) for a market entry.
  let liveM5 = null;
  if (engine && entry?.trade?.action === "ENTER_MARKET") { try { liveM5 = (await liveM5Inputs(env, { now }))?.confirmation ?? null; } catch { liveM5 = null; } }
  // The broker's 5m lane (docs/RFC_OMEGA_5M_EXECUTION.md): the trigger and, for Omega, the 5m stop and management fields.
  const broker = await readBrokerTrigger(env, { now });
  if (engine) {
    // The broker's basis against the feed over the last two hours of closed 5m bars (the key levels' scale).
    // Kept for 5 minutes per isolate: the bridge syncs every few seconds and the basis moves slowly.
    let basis = basisMemo.at && now - basisMemo.at < BASIS_TTL_MS ? basisMemo.basis : null;
    if (!(basisMemo.at && now - basisMemo.at < BASIS_TTL_MS)) {
      try {
        const recent = feedCandles.slice(-24);
        if (recent.length) basis = feedBasis((await readCorpusBars(env, { sinceMs: Date.parse(recent[0].close_time) - 120_000 })).bars, recent);
      } catch { basis = null; }
      basisMemo = { at: now, basis };
    }
    const out = { ...withLimitLife(eaSignalFromDecision({ decision: entry, kill, killSource, paused, blackout, blackoutReason, marketPrice, marketMs, now, liveM5, broker }), decision), ...brokerTriggerFields(broker), ...managementFields(await withHistory(env, decision), { basis }), ...(await liquiditySignalFields(env, { now, mode: typeof decision?.trading_mode === "string" ? decision.trading_mode : "intraday" })), source: "decision_engine" };
    // The grid's adapted entry and stop per strategy x regime (src/grid-adapt.mjs, owner 2026-11-17): plan by default.
    const adapted = gridAdaptMode(env) === "live" ? applyGridChoice(out, { decision: entry, choices: await readGridChoices(env) }) : out;
    // Range mode step 1 (owner 2026-11-18, src/htf-cells.mjs): a range strategy trades only with the H4/D1 trend and only in a
    // cell whose evidence passes. RANGE_CELL_GATE "off" stops the gate (emergency only); "trend" (CGE2) drops only the evidence.
    // Range mode (owner 2026-11-18): only the range strategies, and only while the decision's 1H regime ranges.
    const ranged = applyRangeMode(adapted, { regime: decision?.context?.regime_1h ?? null });
    const celled = String(env?.RANGE_CELL_GATE ?? "on").trim().toLowerCase() === "off" ? ranged : applyCellGate(ranged, await cellGateInputs(env, { now }));
    // TC1 (src/trend-continuation.mjs): under the limit's TREND_CONTINUATION_MODE "on", a limit a strong side left behind
    // turns into a market entry (same id) once the 5m structure confirms; its own confirmation stands for the gate below.
    const tcs = trendContinuationOn(entry);
    const conv = tcs && celled.action === "ENTER_LIMIT" && (celled.side === "BUY" || celled.side === "SELL") && celled.signal_id === entry?.decision_key
      ? await continuationSignal(env, celled, entry, tcs, feedCandles, now) : celled;
    // LS1: under the decision's LIMIT_SIGNAL_MODE "on" the 5m confirmation gates a market entry only (smcGates).
    const gated = smcConfirmMode(env) === "on" && (conv.side === "BUY" || conv.side === "SELL") && smcGates(conv, decision) && conv.trend_continuation !== true ? applySmcConfirmGate(conv, await smcConfirmFor(env, conv, feedCandles, now)) : conv;
    // The strategy arm (owner 2026-11-17): read again at signal time, so a disarm stops entries before the next decision.
    if (strategyArmMode(env) === "live") return applyArmGate(gated, await readArmState(env));
    return gated;
  }
  return { ...eaSignalFrom({ candleKey, analysis, kill, killSource, paused, blackout, blackoutReason, marketPrice, marketMs, now }), ...brokerTriggerFields(broker), source: "h1_decision" };
}

export const EA_HEARTBEAT_KEY = "ea:heartbeat:last";
const HEARTBEAT_FIELDS = Object.freeze({
  ea: "string", version: "string", mode: "string", trading_allowed: "boolean", positions: "number",
  last_signal_id: "string", daily_loss_pct: "number", spread_points: "number", note: "string",
  control: "string", floating_pnl: "number", today_pnl: "number", currency: "string", terminal_ms: "number"
});
const POSITION_FIELDS = Object.freeze({
  ticket: "number", side: "string", volume: "number", entry: "number", sl: "number", tp: "number",
  profit: "number", swap: "number", opened_ms: "number", signal_id: "string"
});
export const HEARTBEAT_MAX_POSITIONS = 20;
/** The heartbeat fields the server keeps (positions_detail holds the open positions). */
export const HEARTBEAT_FIELD_NAMES = Object.freeze([...Object.keys(HEARTBEAT_FIELDS), "positions_detail"]);

/** Pure: one open position of a heartbeat (known fields only), or null. */
export function positionFrom(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const out = {};
  for (const [k, type] of Object.entries(POSITION_FIELDS)) {
    const v = p[k];
    if (typeof v === type && (type !== "number" || Number.isFinite(v))) out[k] = type === "string" ? String(v).slice(0, 80) : v;
  }
  out.side = String(out.side || "").toUpperCase();
  if (!(out.side === "BUY" || out.side === "SELL") || !Number.isFinite(out.ticket)) return null;
  return out;
}

/** Pure: the heartbeat kept from an EA's POST body: only the known fields, no account number. */
export function heartbeatFrom(body, { now = Date.now() } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const out = { received_at: new Date(now).toISOString() };
  for (const [k, type] of Object.entries(HEARTBEAT_FIELDS)) {
    const v = body[k];
    if (typeof v === type && (type !== "number" || Number.isFinite(v))) out[k] = type === "string" ? String(v).slice(0, 120) : v;
  }
  if (!["demo", "live", "contest"].includes(out.mode)) out.mode = "unknown";
  if (Array.isArray(body.positions_detail)) out.positions_detail = body.positions_detail.slice(0, HEARTBEAT_MAX_POSITIONS).map(positionFrom).filter(Boolean);
  return out;
}

// ---------------------------------------------------------------- control (Omega)

export const EA_CONTROL_KEY = "ea:control";
export const CONTROL_MODES = Object.freeze(["active", "paused", "killed"]);
const DEFAULT_CONTROL = Object.freeze({ mode: "active", reason: "", actor: "", at: null });

/** The EA control set by Omega (KV), or "active". Never throws. */
export async function readControl(env) {
  try {
    const c = JSON.parse((await env?.SIGNAL_CACHE?.get?.(EA_CONTROL_KEY)) || "null");
    if (c && CONTROL_MODES.includes(c.mode)) return { ...DEFAULT_CONTROL, ...c };
  } catch { /* the default */ }
  return { ...DEFAULT_CONTROL };
}

/** Stores an EA heartbeat (KV, 2 days). */
export async function storeHeartbeat(env, body, { now = Date.now() } = {}) {
  const hb = heartbeatFrom(body, { now });
  if (!hb) return { ok: false, error: "body must be a JSON object" };
  await env.SIGNAL_CACHE.put(EA_HEARTBEAT_KEY, JSON.stringify(hb), { expirationTtl: 2 * 86_400 });
  return { ok: true };
}

/** GET /api/ea/status: the current signal and the EA's last heartbeat. */
export async function eaStatus(env, { now = Date.now() } = {}) {
  let heartbeat = null;
  try { heartbeat = JSON.parse((await env.SIGNAL_CACHE?.get?.(EA_HEARTBEAT_KEY)) || "null"); } catch { heartbeat = null; }
  return { signal: await eaSignal(env, { now }), heartbeat, control: await readControl(env) };
}
