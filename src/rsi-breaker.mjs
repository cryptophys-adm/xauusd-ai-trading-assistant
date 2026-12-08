// RSI-1 P2 (docs/RFC_RSI1_RECURSIVE_SELF_IMPROVEMENT.md §6 "Drawdown circuit breaker", §9.2): the global drawdown
// breaker, in record. It trips when the rolling last 20 closed trades sum to -6 R or worse, or when an Omega account's
// drawdown from its balance peak reaches 10 %. When it would trip, "on" (P3, the owner's flip) freezes every L1 and L2
// apply step and reverts loops to last-known-good; in record it only computes the condition, keeps its state and a
// short event list in KV (rsi:breaker:v1), and the weekly report shows the events. Nothing reads it to act: no loop,
// decision, Omega or EA path. It never touches trading (§9.2): Omega's daily loss limit and the profile agent stay.
//
// Sources: the trades are the Signal Ledger's Omega policy R per closed trade (r_omega x omega_size, the measure the
// ledger's Omega blocks use; costs are not subtracted, a documented gap); the account drawdown is
// (balance_peak - last_balance) / balance_peak of each omega_accounts row (balance, not equity: a documented gap). Only
// R sums and percentages are kept: no price, no money amount, no account identity.
//
// v2 (2026-12-08, after v1 tripped at once in prod on two accounts far below old peaks): only a live account counts:
// not legacy, and seen by Omega (last_seen_ms) within RSI_BREAKER_RULES.live_hours. balance_peak is already the peak
// since the account's baseline (the owner's baseline reset sets it to the balance). The version moved, so a v1 state
// is not carried over: v2 starts from its own reading.
// The measure is "peak since baseline": deposits and withdrawals Omega detects (a balance change the deals do not
// explain, src/profile-agent.mjs) already move the peak; one it misreads stays in until the owner's baseline reset on
// the Omega page, which is the way to clear an account's leg.

export const RSI_BREAKER_VERSION = "cryptophys.rsi-breaker.v2";
export const RSI_BREAKER_KEY = "rsi:breaker:v1";
/** The owner's switch (FS1). P2: "off" (code default) | "record" (wrangler). */
export const RSI_BREAKER_MODES = Object.freeze(["off", "record"]);
/** The owner's thresholds (§9.2, immutable core): X = -6 R over the last 20 closed trades, Y = 10 % from the peak. */
export const RSI_BREAKER_RULES = Object.freeze({ trades: 20, net_r_floor: -6, dd_pct: 10, events_kept: 20, live_hours: 24 });

const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** Pure: the one reader of RSI_BREAKER_MODE: "record" or "off". */
export function rsiBreakerMode(env) {
  return String(env?.RSI_BREAKER_MODE ?? "off").trim().toLowerCase() === "record" ? "record" : "off";
}

/**
 * Pure: the breaker's condition from the last closed trades' R (newest first) and the accounts' { peak, balance }.
 * The rolling sum needs the full 20 trades; an account needs a positive peak and a balance.
 */
export function breakerOf({ rs = [], accounts = [], rules = RSI_BREAKER_RULES }) {
  const last = rs.filter(Number.isFinite).slice(0, rules.trades);
  const netR = last.length === rules.trades ? r3(last.reduce((a, b) => a + b, 0)) : null;
  const dds = accounts
    .filter((a) => Number.isFinite(a.peak) && a.peak > 0 && Number.isFinite(a.balance))
    .map((a) => Math.max(0, ((a.peak - a.balance) / a.peak) * 100));
  const dd = dds.length ? r2(Math.max(...dds)) : null;
  const reasons = [];
  if (netR !== null && netR <= rules.net_r_floor) reasons.push("rolling_net_r");
  if (dd !== null && dd >= rules.dd_pct) reasons.push("account_drawdown");
  return { tripped: reasons.length > 0, reasons, rolling: { n: last.length, net_r: netR, floor: rules.net_r_floor }, drawdown: { measure: "peak since baseline", accounts: dds.length, max_pct: dd, limit_pct: rules.dd_pct } };
}

/**
 * Pure: the next stored state from the previous one and this run's condition. In record the breaker latches as P3's
 * "on" would (only the owner unfreezes): once tripped it stays `would_freeze` and keeps the condition's later readings;
 * a condition that clears is an event, not an unfreeze.
 */
export function nextBreakerState(prev, cond, { now = Date.now(), rules = RSI_BREAKER_RULES } = {}) {
  const at = new Date(now).toISOString();
  const was = prev?.state === "would_freeze";
  const condWas = prev?.condition?.tripped === true;
  const events = Array.isArray(prev?.events) ? [...prev.events] : [];
  if (cond.tripped && !condWas) events.push({ at, kind: was ? "tripped_again" : "trip", reasons: cond.reasons, net_r: cond.rolling.net_r, max_dd_pct: cond.drawdown.max_pct });
  if (!cond.tripped && condWas) events.push({ at, kind: "condition_cleared", net_r: cond.rolling.net_r, max_dd_pct: cond.drawdown.max_pct });
  const state = was || cond.tripped ? "would_freeze" : "clear";
  return {
    version: RSI_BREAKER_VERSION, mode: "record", rules, state,
    since: state === "would_freeze" ? (was ? prev.since : at) : null,
    checked_at: at, condition: cond,
    events: events.slice(-rules.events_kept),
    note: "record: computed only; nothing is frozen and no loop is reverted (P3: the owner's flip). Only the owner unfreezes."
  };
}

/**
 * The breaker step (RSI_BREAKER_MODE "record" only; from the 5-minute ledger step): two small SELECTs and one KV read;
 * one KV write when the state, the condition or a reading changed. Never throws.
 */
export async function runRsiBreakerStep(env, { now = Date.now() } = {}) {
  if (rsiBreakerMode(env) !== "record") return { status: "off" };
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  if (!db?.prepare || !kv?.get || !kv?.put) return { status: "disabled" };
  try {
    let rs = [];
    try {
      rs = ((await db.prepare("SELECT r_omega, omega_size FROM signal_ledger WHERE omega_status = 'closed' AND r_omega IS NOT NULL ORDER BY omega_closed_at DESC LIMIT ?").bind(RSI_BREAKER_RULES.trades).all())?.results ?? [])
        .map((x) => Number(x.r_omega) * (Number.isFinite(Number(x.omega_size)) && x.omega_size !== null ? Number(x.omega_size) : 1));
    } catch { rs = []; }
    let accounts = [];
    try {
      // Live accounts only (v2): not legacy, seen by Omega within live_hours.
      accounts = ((await db.prepare("SELECT balance_peak, last_balance FROM omega_accounts WHERE balance_peak IS NOT NULL AND last_balance IS NOT NULL AND COALESCE(legacy, 0) = 0 AND last_seen_ms >= ?").bind(now - RSI_BREAKER_RULES.live_hours * 3_600_000).all())?.results ?? [])
        .map((a) => ({ peak: Number(a.balance_peak), balance: Number(a.last_balance) }));
    } catch { accounts = []; }
    const cond = breakerOf({ rs, accounts });
    const prev = parse(await kv.get(RSI_BREAKER_KEY));
    const next = nextBreakerState(prev?.version === RSI_BREAKER_VERSION ? prev : null, cond, { now });
    const same = prev && prev.state === next.state && JSON.stringify(prev.condition) === JSON.stringify(next.condition) && (prev.events?.length ?? 0) === next.events.length;
    if (!same) await kv.put(RSI_BREAKER_KEY, JSON.stringify(next));
    return { status: same ? "unchanged" : next.state === "would_freeze" && prev?.state !== "would_freeze" ? "would_freeze" : "updated", state: next.state, reasons: cond.reasons };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 120) };
  }
}

/** The stored breaker state, or null. One KV read. */
export async function readRsiBreaker(env) {
  try { const v = parse(await env?.SIGNAL_CACHE?.get?.(RSI_BREAKER_KEY)); return v?.version === RSI_BREAKER_VERSION ? v : null; } catch { return null; }
}
