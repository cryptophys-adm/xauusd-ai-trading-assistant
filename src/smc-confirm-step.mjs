// SMC_CONFIRM_MODE "record" and "on" (owner 2026-12-02): the 5m structure confirmation of each BUY or SELL decision,
// written on the decision's own record (engine_decisions.decision_json `smc_confirm`, price-free: status, side, the
// rule's n and tier, bars after the close, the event's kind and break time). The Decision Engine stamps a pending one
// at the decision (src/smc-confirm.mjs smcConfirmStamp); the 5-minute ledger step finishes it (smcConfirmStep) once the 5m bars after the
// close are in. "record" changes no behaviour: the EA's signal reads its own confirmation only at "on"
// (src/ea-signal.mjs applySmcConfirmGate). "off": nothing is stamped, read or written.

import { smcConfirm5m, smcConfirmMode } from "./smc-confirm.mjs";
import { keyCloseMs, DECISION_LATEST_KEY } from "./decision-engine.mjs";
import { EA_SERIES_KEY } from "./ea-signal.mjs";

/** The decisions the step looks back over: a stale feed's "unread" resolves once the bars arrive, inside this window. */
export const SMC_CONFIRM_STEP_LOOKBACK_MS = 2 * 3_600_000;
/** The statuses that never change again. */
export const SMC_CONFIRM_FINAL = Object.freeze(["confirmed", "missing"]);

const parse = (raw) => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };

/**
 * The 5-minute step: each BUY or SELL decision of the last SMC_CONFIRM_STEP_LOOKBACK_MS whose confirmation is not final
 * gets smcConfirm5m over the 5m series at `now`, written back only when its status moved (and onto the cached latest
 * decision when it is that one). An "unread" is logged, never acted on here. Returns { status, decisions }. Never throws.
 */
export async function smcConfirmStep(env, { now = Date.now() } = {}) {
  const mode = smcConfirmMode(env);
  if (mode === "off") return { status: "off" };
  if (!env?.DB?.prepare) return { status: "failed", error: "no_db" };
  try {
    const since = new Date(now - SMC_CONFIRM_STEP_LOOKBACK_MS).toISOString();
    const rows = (await env.DB.prepare("SELECT decision_key, UPPER(stance) AS side, json_extract(decision_json, '$.smc_confirm.status') AS st FROM engine_decisions WHERE bar_close >= ? AND UPPER(stance) IN ('BUY', 'SELL') ORDER BY bar_close DESC LIMIT 12").bind(since).all()).results || [];
    const open = rows.filter((r) => !SMC_CONFIRM_FINAL.includes(r.st));
    if (!open.length) return { status: "idle", decisions: [] };
    const candles = (parse(await env.SIGNAL_CACHE?.get?.(EA_SERIES_KEY))?.candles) ?? [];
    const decisions = [];
    for (const r of open) {
      const c = { ...smcConfirm5m(candles, { closeMs: keyCloseMs(r.decision_key), side: r.side, now }), mode };
      if (c.status === "unread") console.log(JSON.stringify({ event: "smc_confirm_unread", decision_key: r.decision_key, mode }));
      if (c.status === r.st) continue;
      await env.DB.prepare("UPDATE engine_decisions SET decision_json = json_set(decision_json, '$.smc_confirm', json(?)) WHERE decision_key = ?").bind(JSON.stringify(c), r.decision_key).run();
      decisions.push({ decision_key: r.decision_key, status: c.status });
      try {
        const latest = parse(await env.SIGNAL_CACHE?.get?.(DECISION_LATEST_KEY));
        if (latest?.decision_key === r.decision_key) await env.SIGNAL_CACHE.put(DECISION_LATEST_KEY, JSON.stringify({ ...latest, smc_confirm: c }), { expirationTtl: 2 * 86_400 });
      } catch { /* D1 has it */ }
    }
    return { status: decisions.length ? "written" : "unchanged", decisions };
  } catch (e) {
    return { status: "failed", error: e instanceof Error ? e.message : String(e) };
  }
}
