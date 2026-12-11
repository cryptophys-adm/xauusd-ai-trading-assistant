// RFC #943 stage E "AL-ENTRY" (owner 2026-12-11, via the orchestrator: "Algo Labs sudah terbukti dan akan menjadi core
// decision secara technical"; "Build and go live directly"; "Algo Labs decides entries"). Algo Labs' own plan (side,
// entry, stop, TP) is the entry Omega executes; the council is a filter only. Switch: AL_INTEGRATION surface `entry`
// (off | record | on, code default off; only the owner flips it, from the Algo Labs cockpit or the Master Switch).
//
// The flow, one plan per closed 5m bar:
//   1. Algo Labs' bar-close run (src/algo-labs-view.mjs runAlgoLabsPaperCron) stores its plan in KV AL_ENTRY_PLAN_KEY
//      (writeAlEntryPlan), feed scale, only while `entry` is not off and the plan is a BUY or SELL.
//   2. Omega's bridge sync (src/omega-broker.mjs bridgeSync) reads it (alEntryStep) beside the council's signal:
//        off     nothing is read; the sync is today's.
//        record  the council's signal is unchanged; once per plan the sync stores what Omega would have done
//                (al_entry_record: the plan in R and ATR, the filter's verdict, would_enter from a dry planIntents run).
//        on      the council's own entry is suppressed (Algo Labs is the only entry source: no double position from the
//                two); a plan the filter passes becomes the signal's trade (algoEntrySignal), so it goes through
//                planIntents and every guard there unchanged (kill, the engine switch, the profile's sizing, the daily
//                loss, blackout, pause, max positions, stops level, spread, plan-boundary guard); its intents carry
//                entry_source "algo_labs" and strategy "algo_labs". Omega's PM manages the positions as any other.
//   3. The filter (councilFilter): hold when Omega's kill, pause or event blackout is set, when the plan has expired, or
//      when the council's latest decision (its 15m bar no older than the plan's bar minus 30 minutes) wants the opposite
//      side at or above the council's confidence floor (minConfidenceOf). Without a fresh decision the plan stands.
// Flipping back to off stops new Algo Labs entries; open positions stay under Omega's PM.

import { alIntegrationMode } from "./al-integration.mjs";

export const AL_ENTRY_VERSION = "cryptophys.al-entry.v1";
export const AL_ENTRY_PLAN_KEY = "al:entry:plan:v1";
export const AL_ENTRY_SOURCE = "algo_labs";
export const AL_ENTRY_RETENTION_DAYS = 90;
/** A plan is read for at most this long after its bar closed (a stale KV value never trades). */
export const AL_ENTRY_PLAN_MAX_AGE_MS = 15 * 60_000;
/** The council decision counts against a plan when its 15m bar closed no earlier than the plan's bar minus this. */
export const AL_ENTRY_COUNCIL_WINDOW_MS = 30 * 60_000;
const M5 = 300_000;
const M15 = 900_000;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const iso = (ms) => new Date(ms).toISOString();

/** The `entry` surface's mode ("off" | "record" | "on"). */
export const alEntryMode = (env) => alIntegrationMode(env, "entry");

/**
 * Pure: the plan Omega reads from an Algo Labs evaluation of the bar closing at `barCloseMs`, or null (no BUY/SELL, no
 * plan, or levels not ordered for the side). Feed scale, as the council's signal (Omega adds the feed basis itself).
 * A market plan stays valid for the next 5m bar; a limit plan for two (Omega's own signal-age gate still applies).
 */
export function alEntryPlanFrom(evalRes, { barCloseMs, decidedMs = barCloseMs, atr5m = null } = {}) {
  const side = evalRes?.action;
  const p = evalRes?.plan;
  if ((side !== "BUY" && side !== "SELL") || !p || !finite(barCloseMs)) return null;
  const entry = Number(p.entry), stop = Number(p.stop), tp1 = Number(p.tp1), tp2 = Number(p.tp2);
  if (![entry, stop, tp1].every((x) => finite(x) && x > 0)) return null;
  if (side === "BUY" ? !(stop < entry && entry < tp1) : !(tp1 < entry && entry < stop)) return null;
  const limit = p.order_type === "LIMIT";
  return {
    schema: AL_ENTRY_VERSION,
    bar_close_ms: barCloseMs,
    decided_ms: finite(decidedMs) ? decidedMs : barCloseMs,
    expires_ms: barCloseMs + (limit ? 2 : 1) * M5,
    side,
    order_type: limit ? "LIMIT" : "MARKET",
    entry, stop, tp1,
    tp2: finite(tp2) && tp2 > 0 ? tp2 : null,
    atr_5m: finite(atr5m) && atr5m > 0 ? atr5m : null,
    net_rrr: finite(Number(p.net_rrr)) ? Number(p.net_rrr) : null,
    pattern: typeof evalRes.candidate_pattern === "string" ? evalRes.candidate_pattern : null,
    session: typeof p.session === "string" ? p.session : null,
    reason: typeof evalRes.reason === "string" ? evalRes.reason.slice(0, 80) : null,
  };
}

/** Pure: a stored plan read back, or null when malformed, of another schema, or older than AL_ENTRY_PLAN_MAX_AGE_MS. */
export function alEntryPlanOf(raw, { now = Date.now() } = {}) {
  let p = raw;
  if (typeof raw === "string") { try { p = JSON.parse(raw); } catch { return null; } }
  if (!p || p.schema !== AL_ENTRY_VERSION || (p.side !== "BUY" && p.side !== "SELL")) return null;
  if (![p.bar_close_ms, p.expires_ms, p.entry, p.stop, p.tp1].every(finite)) return null;
  if (now - p.bar_close_ms > AL_ENTRY_PLAN_MAX_AGE_MS || p.bar_close_ms > now + M5) return null;
  return p;
}

/** Stores the bar's plan for Omega's next syncs (only while `entry` is not off; a WAIT bar stores nothing). Never throws. */
export async function writeAlEntryPlan(env, evalRes, { barCloseMs, decidedMs = Date.now(), atr5m = null } = {}) {
  if (alEntryMode(env) === "off" || !env?.SIGNAL_CACHE?.put) return { status: "off" };
  const plan = alEntryPlanFrom(evalRes, { barCloseMs, decidedMs, atr5m });
  if (!plan) return { status: "no_plan" };
  try {
    await env.SIGNAL_CACHE.put(AL_ENTRY_PLAN_KEY, JSON.stringify(plan), { expirationTtl: 1800 });
    return { status: "written", bar_close_ms: plan.bar_close_ms, side: plan.side };
  } catch {
    return { status: "failed" };
  }
}

/** The stored plan, or null. Never throws. */
export async function readAlEntryPlan(env, { now = Date.now() } = {}) {
  try { return alEntryPlanOf(await env?.SIGNAL_CACHE?.get?.(AL_ENTRY_PLAN_KEY), { now }); } catch { return null; }
}

/**
 * Pure: the council's filter on an Algo Labs plan. `signal` is the council's EA signal of this sync (its kill, pause and
 * blackout flags), `decision` the council's latest decision record, `minConfidence` its floor. Returns { hold, reasons:
 * [{ gate, detail }], council: { stance, wanted, confidence } | null }.
 */
export function councilFilter(plan, { signal = null, decision = null, minConfidence = 0.6, now = Date.now() } = {}) {
  const reasons = [];
  if (signal?.kill === true) reasons.push({ gate: "kill", detail: signal.kill_source === "env" ? "EA_SIGNALS_ENABLED is false" : "Omega's kill switch is on" });
  if (signal?.paused === true) reasons.push({ gate: "paused", detail: "Omega is paused" });
  if (signal?.blackout === true) reasons.push({ gate: "blackout", detail: `event blackout${signal.blackout_reason ? `: ${String(signal.blackout_reason).slice(0, 120)}` : ""}` });
  if (!(now < plan?.expires_ms)) reasons.push({ gate: "plan_expired", detail: "the plan's bar is past its validity" });
  let council = null;
  const key = String(decision?.decision_key ?? "");
  const close = Number(key.split(":").pop()) + M15;
  if (finite(close) && finite(plan?.bar_close_ms) && close >= plan.bar_close_ms - AL_ENTRY_COUNCIL_WINDOW_MS) {
    const stance = String(decision.stance ?? "").toUpperCase();
    const wanted = String(decision.overruled?.wanted ?? stance).toUpperCase();
    const confidence = finite(decision.confidence) ? decision.confidence : null;
    council = { stance, wanted, confidence, decision_close: iso(close) };
    if ((wanted === "BUY" || wanted === "SELL") && wanted !== plan.side && confidence != null && confidence >= minConfidence) {
      reasons.push({ gate: "council_opposite", detail: `the council wants ${wanted} at ${Math.round(confidence * 100)}% (floor ${Math.round(minConfidence * 100)}%)` });
    }
  }
  return { hold: reasons.length > 0, reasons, council };
}

/** The council-signal keys that describe the council's own trade: dropped before an Algo Labs plan takes their place. */
export const COUNCIL_TRADE_KEYS = Object.freeze([
  "signal_id", "side", "action", "entry", "stop", "tp1", "risk_reward", "confidence", "issued_ms", "expires_ms", "decided_ms",
  "trigger_required", "trigger_source", "entry_zone_low", "entry_zone_high", "entry_zone_edge",
  "lf_atr", "lf_gate", "lf_type", "lf_zone_low", "lf_zone_high", "limit_life_ms",
  "trade_agent", "trade_pattern", "grid_cell", "probation", "risk_scale", "htf_context", "smc_confirm",
  "awaiting_signal_id", "awaiting_side", "awaiting_reason", "awaiting_expires_ms",
]);

/**
 * Pure: the council's signal with Algo Labs' plan as its trade: the council's management fields (kill, pause, blackout,
 * the feed basis, the trading mode, the agents' confidences for open positions) stay; its own trade is replaced.
 */
export function algoEntrySignal(signal, plan) {
  const base = { ...(signal ?? {}) };
  for (const k of COUNCIL_TRADE_KEYS) delete base[k];
  return {
    ...base,
    signal_id: `algo5m:${iso(plan.bar_close_ms)}:${plan.side}`,
    side: plan.side,
    action: plan.order_type === "LIMIT" ? "ENTER_LIMIT" : "ENTER_MARKET",
    entry: plan.entry, stop: plan.stop, tp1: plan.tp1,
    risk_reward: finite(plan.net_rrr) ? plan.net_rrr : 0,
    confidence: 0,
    issued_ms: plan.bar_close_ms, decided_ms: plan.decided_ms, expires_ms: plan.expires_ms,
    trade_agent: AL_ENTRY_SOURCE,
    ...(plan.pattern ? { trade_pattern: plan.pattern } : {}),
    entry_source: AL_ENTRY_SOURCE,
    al_bar_close_ms: plan.bar_close_ms,
  };
}

/** Pure: the council's signal with its own entry taken away (as applyArmGate does), its management fields kept. */
export function suppressCouncilEntry(signal) {
  if (!signal || (signal.side !== "BUY" && signal.side !== "SELL")) return signal;
  return { ...signal, awaiting_signal_id: signal.signal_id, awaiting_side: signal.side, awaiting_reason: "al_entry_on", signal_id: "", side: "NONE", action: "", entry: 0, stop: 0, tp1: 0 };
}

/**
 * The sync's stage E step. Never throws. Returns { mode, plan, verdict, algoSignal, signal }: `signal` is the signal
 * Omega plans with under "on" (the Algo Labs trade, or the council's with its entry suppressed); null otherwise (the
 * council's signal stands). `readDecision` and `minConfidence` are the council's reader and floor (injected).
 */
export async function alEntryStep(env, { signal = null, now = Date.now(), readDecision = null, minConfidence = 0.6 } = {}) {
  const mode = alEntryMode(env);
  if (mode === "off") return { mode, plan: null, verdict: null, algoSignal: null, signal: null };
  const plan = await readAlEntryPlan(env, { now });
  let decision = null;
  if (plan && typeof readDecision === "function") { try { decision = await readDecision(env); } catch { decision = null; } }
  const verdict = plan ? councilFilter(plan, { signal, decision, minConfidence, now }) : null;
  const algoSignal = plan && signal ? algoEntrySignal(signal, plan) : null;
  if (mode !== "on") return { mode, plan, verdict, algoSignal, signal: null };
  // "on": Algo Labs is the only entry source. Without the council's signal (unreadable) nothing enters.
  if (!signal) return { mode, plan, verdict, algoSignal, signal: null };
  return { mode, plan, verdict, algoSignal, signal: algoSignal && !verdict.hold ? algoSignal : suppressCouncilEntry(signal) };
}

/** Pure: the plan in R and ATR (no price): side, order type, stop in ATR, TP1 and TP2 in R. */
export function alEntryPlanForm(plan) {
  if (!plan) return null;
  const dir = plan.side === "BUY" ? 1 : -1;
  const risk = (plan.entry - plan.stop) * dir;
  if (!(risk > 0)) return null;
  return {
    side: plan.side, order_type: plan.order_type,
    stop_atr: finite(plan.atr_5m) ? r2(risk / plan.atr_5m) : null,
    tp1_r: r2(((plan.tp1 - plan.entry) * dir) / risk),
    tp2_r: finite(plan.tp2) ? r2(((plan.tp2 - plan.entry) * dir) / risk) : null,
    net_rrr: plan.net_rrr, pattern: plan.pattern, session: plan.session,
  };
}

// ---------------------------------------------------------------- the record (D1 al_entry_record, price-free)

export const AL_ENTRY_SCHEMA_SQL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS al_entry_record (
    bar_close_ms INTEGER PRIMARY KEY,
    mode TEXT NOT NULL,
    side TEXT NOT NULL,
    plan_json TEXT NOT NULL,
    filter_hold INTEGER NOT NULL,
    filter_json TEXT NOT NULL,
    would_enter INTEGER NOT NULL,
    omega_notes TEXT,
    intent_id TEXT,
    at_ms INTEGER NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_al_entry_record_at ON al_entry_record(at_ms)",
]);
let schemaReady = new WeakSet();
export function resetAlEntrySchemaForTests() { schemaReady = new WeakSet(); recordedMemo = 0; }
export async function ensureAlEntrySchema(db) {
  if (schemaReady.has(db)) return;
  for (const sql of AL_ENTRY_SCHEMA_SQL) await db.prepare(sql).run();
  schemaReady.add(db);
}

let recordedMemo = 0;
/** True when this plan's bar is not yet recorded by this isolate (the D1 primary key keeps one row per bar anyway). */
export const alEntryNeedsRecord = (plan) => Boolean(plan) && plan.bar_close_ms > recordedMemo;

/**
 * Stores what Omega would do (record) or did (on) with a plan, once per bar: the plan in R and ATR, the filter's verdict,
 * would_enter (an entry intent came out of planIntents) and the plan's notes when none did. Price-free. Never throws.
 */
export async function recordAlEntry(db, { mode, plan, verdict, wouldEnter = false, notes = [], intentId = null, now = Date.now() } = {}) {
  if (!db?.prepare || !plan) return { status: "skipped" };
  try {
    await ensureAlEntrySchema(db);
    const res = await db.prepare("INSERT OR IGNORE INTO al_entry_record (bar_close_ms, mode, side, plan_json, filter_hold, filter_json, would_enter, omega_notes, intent_id, at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(plan.bar_close_ms, mode, plan.side, JSON.stringify(alEntryPlanForm(plan)), verdict?.hold ? 1 : 0, JSON.stringify(verdict ?? null), wouldEnter ? 1 : 0,
        notes.length ? notes.map((n) => n.code).join(",").slice(0, 400) : null, intentId, now)
      .run();
    recordedMemo = Math.max(recordedMemo, plan.bar_close_ms);
    if ((res?.meta?.changes ?? 0) > 0 && plan.bar_close_ms % (64 * M5) === 0) {
      await db.prepare("DELETE FROM al_entry_record WHERE at_ms < ?").bind(now - AL_ENTRY_RETENTION_DAYS * 86_400_000).run();
    }
    return { status: "recorded" };
  } catch {
    return { status: "failed" };
  }
}
