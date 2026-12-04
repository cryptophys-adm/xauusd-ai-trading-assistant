// Execution-boundary Plan-First Entry Validation (#730).
// Every `open` and `place_limit` intent must present a verified written Trade Plan before queueing to `omega_intents`.
// Reuses existing `goldCheckOf`, `signalEntryZone`, `openRiskAtStops`, `pendingRiskAtStops`, and `settingsFrom`
// without introducing any parallel planner, risk engine, or undocumented threshold.

import { decisionKeyFromIssuedMs } from "./decision-key.mjs";
import { goldCheckOf } from "./gold-symbol.mjs";
import { signalMaxAgeMs } from "./limit-signal.mjs";
import { openRiskAtStops, pendingRiskAtStops, omegaPendingOrders, OMEGA_DEFAULTS, signalEntryZone } from "./omega-engine.mjs";

export const PLAN_GUARD_BLOCKED_ACTION = "plan_guard_blocked";

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const positive = (x) => finite(x) && x > 0;
const roundTo = (v, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/**
 * Pure: a 1m re-entry intent (RE1, src/reentry-1m.mjs): its rule, its stop source, or its `re:<ms>:<ticket>` id. Its plan
 * is the original trade's, so its decision reference is the original trade's (VAL1 D), never the newer signal's.
 */
export function isReentryIntent(intent) {
  return intent?.reason === "pm_reentry" || intent?.reason === "reentry_1m" || intent?.stop_source === "reentry_1m" || /^re:\d+:\d+$/.test(String(intent?.id || ""));
}

/**
 * Pure: the decision an entry intent is stamped with (omega-broker bridgeSync, #735): a re-entry's from its own
 * signal_issued_ms (the original trade's), any other entry's the signal in force, else from its signal_issued_ms.
 */
export function entryDecisionKey(intent, signal = null) {
  if (isReentryIntent(intent)) return decisionKeyFromIssuedMs(intent?.signal_issued_ms);
  return (typeof signal?.signal_id === "string" && signal.signal_id) || decisionKeyFromIssuedMs(intent?.signal_issued_ms);
}

function parseLot(intent) {
  if (intent?.kind === "place_limit") {
    const rawVol = typeof intent.volume === "string" ? intent.volume.split("@")[0] : intent.lot ?? intent.volume;
    const lot = Number(rawVol);
    return positive(lot) ? lot : Number(intent.lot);
  }
  return Number(intent?.volume);
}

/**
 * Validate an outbound Omega intent right before insertion into `omega_intents`.
 * Non-entry intents (`close`, `modify_*`, `delete_order`, etc.) pass through unchanged (`validation: null`).
 * Entry intents (`open`, `place_limit`) fail closed with `{ ok: false, reason, detail, facts }` on any missing,
 * stale, out-of-zone/chasing, mis-ordered, or budget-violating plan/risk input.
 */
export function validateEntryPlanBoundary({ intent, signal = null, executor = null, settings = null, now = Date.now(), pendingOrders = null } = {}) {
  if (!intent || (intent.kind !== "open" && intent.kind !== "place_limit")) {
    return { ok: true, validation: null };
  }

  const side = String(intent.side || "").toUpperCase();
  const buy = side === "BUY";
  const isReentry = isReentryIntent(intent);
  const resolvedDecisionKey = (typeof intent.decision_key === "string" && intent.decision_key)
    || (!isReentry && typeof signal?.signal_id === "string" && signal.signal_id ? signal.signal_id : null)
    || decisionKeyFromIssuedMs(intent.signal_issued_ms);

  const fail = (reason, detail, facts = {}) => ({
    ok: false,
    reason,
    detail,
    facts: {
      decision_key: resolvedDecisionKey ?? null,
      intent_id: intent.id ?? null,
      kind: intent.kind,
      side: side === "BUY" || side === "SELL" ? side : null,
      ...facts
    }
  });

  if (side !== "BUY" && side !== "SELL") {
    return fail("plan_missing", "entry intent carries no BUY/SELL side");
  }

  const entry = Number(intent.entry);
  const sl = Number(intent.sl);
  const tp = Number(intent.tp);

  if (!isReentry) {
    if (!signal || typeof signal !== "object" || (signal.side !== "BUY" && signal.side !== "SELL") || !resolvedDecisionKey) {
      return fail("plan_missing", "no valid authorizing Trade Plan signal");
    }
    if (signal.side !== side) {
      return fail("plan_side_mismatch", `signal side ${signal.side} disagrees with intent side ${side}`);
    }
    if (![Number(signal.entry), Number(signal.stop), Number(signal.tp1)].every(positive)) {
      return fail("plan_invalid_levels", "Trade Plan signal is missing positive entry, stop, or tp1");
    }
  } else if (!resolvedDecisionKey) {
    return fail("plan_missing", "re-entry intent is missing originating decision reference");
  }

  if (![entry, sl, tp].every(positive)) {
    return fail("plan_invalid_levels", "entry intent is missing positive entry, sl, or tp");
  }

  if (!goldCheckOf(executor).ok) {
    return fail("plan_symbol_unverified", "instrument contract/currency check failed");
  }

  const cfg = { ...OMEGA_DEFAULTS, ...(settings && typeof settings === "object" ? settings : {}) };
  if (!isReentry) {
    if (!finite(signal.expires_ms) || now >= signal.expires_ms) {
      return fail("plan_expired", "Trade Plan signal has expired");
    }
    const decided = finite(signal.decided_ms) ? signal.decided_ms : signal.issued_ms;
    // LS1 (src/limit-signal.mjs): the same age limit as planIntents' signal_too_old (an ENTER_LIMIT of a LIMIT_SIGNAL_MODE
    // "on" decision is as old as its limit life allows); without limit_life_ms exactly as before.
    if (finite(cfg.max_signal_age_ms) && finite(decided) && now - decided > signalMaxAgeMs(signal, cfg.max_signal_age_ms)) {
      return fail("plan_stale", `Trade Plan age ${Math.round((now - decided) / 1000)}s exceeds max_signal_age_ms`);
    }
  }

  const ordered = buy ? (sl < entry && entry < tp) : (tp < entry && entry < sl);
  if (!ordered) {
    return fail("plan_wrong_side", `invalid ${side} level ordering (entry=${entry}, sl=${sl}, tp=${tp})`);
  }

  const sym = executor?.symbol ?? {};
  const digits = Number.isInteger(sym.digits) ? sym.digits : 2;
  const point = Number(sym.point);
  const minDist = (finite(sym.stops_level_points) ? sym.stops_level_points : 0) * (positive(point) ? point : 0);
  const stopDist = Math.abs(entry - sl);
  const tpDist = Math.abs(tp - entry);
  if (!(stopDist > minDist) || !(tpDist > minDist)) {
    return fail("plan_stops_level", "stop or target distance violates broker minimum stop level");
  }
  const rr = tpDist / stopDist;
  if (!positive(rr)) {
    return fail("plan_invalid_rrr", "reward-to-risk ratio must be positive");
  }

  // Validate current executable price against the Trade Plan's entry zone (do not chase out-of-zone market orders).
  // VAL1 (B): the zone is on the broker's scale only through a known feed basis. With `feed_basis_known` false the
  // signal carries basis 0 (src/ea-signal.mjs), and a zone built from it would hold feed-scale prices against the
  // broker's bid/ask, so the zone checks are skipped (price_vs_zone "basis_unknown"); the other checks still run.
  let priceVsZone = "no_zone";
  const basisKnown = signal?.feed_basis_known === true && finite(signal?.feed_basis);
  if (!isReentry && !basisKnown) {
    priceVsZone = "basis_unknown";
  } else if (!isReentry) {
    const zone = signalEntryZone(signal, digits);
    if (zone) {
      if (intent.kind === "open") {
        const execPrice = buy ? Number(sym.ask) : Number(sym.bid);
        if (!positive(execPrice)) {
          return fail("plan_risk_inputs_missing", "executable bid/ask price is missing");
        }
        if (buy ? execPrice > zone.high : execPrice < zone.low) {
          return fail("plan_price_chasing", `executable price ${execPrice} chased past planned zone ${zone.low}-${zone.high}`, {
            price_vs_zone: "chasing",
            exec_price: execPrice,
            zone_low: zone.low,
            zone_high: zone.high
          });
        }
        if (buy ? execPrice < zone.low : execPrice > zone.high) {
          return fail("plan_zone_passed", `executable price ${execPrice} already passed planned zone ${zone.low}-${zone.high}`, {
            price_vs_zone: "zone_passed",
            exec_price: execPrice,
            zone_low: zone.low,
            zone_high: zone.high
          });
        }
        priceVsZone = "in_zone";
      } else {
        priceVsZone = entry >= zone.low && entry <= zone.high ? "in_zone" : "limit_outside_zone";
      }
    }
  } else {
    priceVsZone = "reentry_1m";
  }

  const acct = executor?.account ?? {};
  const lot = parseLot(intent);
  const riskNums = [acct.equity, acct.day_start_balance, sym.tick_size, sym.tick_value, sym.volume_min, sym.volume_step, sym.volume_max];
  if (!riskNums.every(positive)) {
    return fail("plan_risk_inputs_missing", "missing positive account equity or symbol contract/tick sizing specifications");
  }
  if (!positive(lot) || lot < sym.volume_min - 1e-9 || lot > sym.volume_max + 1e-9) {
    return fail("plan_sizing_invalid", `lot ${lot} outside broker bounds [${sym.volume_min}, ${sym.volume_max}]`);
  }
  const steps = lot / sym.volume_step;
  if (Math.abs(steps - Math.round(steps)) > 1e-6) {
    return fail("plan_sizing_invalid", `lot ${lot} not aligned to volume_step ${sym.volume_step}`);
  }

  const lossPerLot = (stopDist / sym.tick_size) * sym.tick_value;
  const riskUsd = lossPerLot * lot;
  if (!positive(riskUsd)) {
    return fail("plan_sizing_invalid", "calculated trade risk in USD is non-positive");
  }

  const lossFloor = acct.day_start_balance * (1 - cfg.max_daily_loss_pct / 100);
  const openRisk = openRiskAtStops(executor?.positions ?? [], sym);
  const pendings = Array.isArray(pendingOrders) ? pendingOrders : omegaPendingOrders(executor ?? {});
  const pendingRisk = pendingRiskAtStops(pendings, sym);
  const budget = acct.equity - openRisk - pendingRisk - lossFloor;
  if (!(budget > 0) || riskUsd > budget + 1e-6) {
    return fail("plan_risk_budget_exceeded", `intent risk ${roundTo(riskUsd, 2)} exceeds remaining daily risk budget ${roundTo(budget, 2)}`, {
      risk_usd: roundTo(riskUsd, 2),
      budget_usd: roundTo(budget, 2)
    });
  }

  return {
    ok: true,
    validation: {
      v: 1,
      decision_key: resolvedDecisionKey,
      strategy: intent.strategy ?? signal?.trade_agent ?? null,
      price_vs_zone: priceVsZone,
      rr: roundTo(rr, 2),
      risk_usd: roundTo(riskUsd, 2),
      lot
    }
  };
}
