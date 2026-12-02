// RFC2c (PR-RFC2c, owner-approved 2026-12-02 via the orchestrator): three decision-side execution controls, each behind its
// own FS1 switch (off | record | on, default "record"). The live Gating audit of 2026-12-02 16:45Z showed a SELL at market
// (pattern_bars, 1.12R) whose stop sat just under the 1H value area high and an equal-highs sweep pool, and, in scalp mode,
// the Daily room's witness weight (.124) above the 15m room's (.093).
//
//   SL_LIQUIDITY_BUFFER_MODE     a stop less than SL_LIQUIDITY_BUFFER.inside_atr x ATR(1H) inside an open liquidity pool
//                                (shorts: 1H EQH, PDH, 1H VAH; longs: 1H EQL, PDL, 1H VAL) moves beyond the pool plus
//                                SL_LIQUIDITY_BUFFER.buffer_atr x ATR(1H), and the plan's RRR is recomputed; the existing
//                                reward guardrail (and Omega's min_entry_rrr) then pass or block it (slLiquidityBuffered).
//   LIMIT_FIRST_DISCIPLINE_MODE  with Omega's limit_first on and ENTRY_ZONE_MODE "edge", a council "at market" entry taken
//                                mid-range while the edge entry zone is still away and untested becomes a limit (Omega then
//                                rests it at the zone's edge, EZ1b), unless the trade is a clear breakout in the trend's
//                                direction (limitFirstDiscipline).
//   SCALP_HORIZON_WEIGHTS_MODE   in scalp mode the D1 witness's weight never exceeds the M15 witness's (scalpHorizonCards).
//
// "record" computes and stores the outcome only (decision.execution_gating, price-free: ATR, R, words); the stance, the
// trade, the EA signal and Omega are byte-equal to "off" (test/execution-gating.test.mjs). "off" computes nothing.
// None of these modules is in ENGINE_CODE (src/ledger-omega4.mjs), so neither engine hash moves; none is an era switch.
// Pure, no I/O.

export const EXECUTION_GATING_MODES = Object.freeze(["off", "record", "on"]);
const modeOf = (raw) => { const v = String(raw ?? "record").trim().toLowerCase(); return v === "off" || v === "on" ? v : "record"; };
/** SL_LIQUIDITY_BUFFER_MODE: "record" unless set to "off" or "on" (FS1 row, group plans). */
export const slLiquidityBufferMode = (env) => modeOf(env?.SL_LIQUIDITY_BUFFER_MODE);
/** LIMIT_FIRST_DISCIPLINE_MODE: "record" unless set to "off" or "on" (FS1 row, group plans). */
export const limitFirstDisciplineMode = (env) => modeOf(env?.LIMIT_FIRST_DISCIPLINE_MODE);
/** SCALP_HORIZON_WEIGHTS_MODE: "record" unless set to "off" or "on" (FS1 row, group agents). */
export const scalpHorizonWeightsMode = (env) => modeOf(env?.SCALP_HORIZON_WEIGHTS_MODE);

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);
const EPS = 1e-9;

// ---------------------------------------------------------------- 1. the stop beyond a liquidity pool

/**
 * The rule's numbers. inside_atr: a stop counts as inside a pool when it sits on the entry's side of the pool's far edge
 * (a short's stop at or below the pool's top) by less than this x ATR(1H). buffer_atr: the moved stop sits this x ATR(1H)
 * beyond the pool's far edge (the pad tradeLevels puts behind a zone is 0.2; half of it, so the stop clears the sweep's
 * usual overshoot without doubling the risk). eq_tol_atr: two 1H swing highs (lows) within this x ATR(1H) make an
 * equal-highs (lows) pool. passes: at most this many pools are cleared in a chain.
 */
export const SL_LIQUIDITY_BUFFER = Object.freeze({ inside_atr: 0.5, buffer_atr: 0.1, eq_tol_atr: 0.1, eq_lookback: 60, passes: 3 });

/**
 * Pure: the 1H equal highs and lows not yet taken, from the closed 1H bars ({ high, low }): the 2-bar fractal swings (the
 * Key Level Agent's own rule, src/key-level-agent.mjs swings) of the last `lookback` bars, grouped when within `tol`; a
 * group of two or more whose extreme no later bar traded beyond is open. [{ kind: "EQH" | "EQL", low, high }].
 */
export function equalPools1h(bars, { tol, lookback = SL_LIQUIDITY_BUFFER.eq_lookback } = {}) {
  const b = (bars || []).filter((x) => isNum(x?.high) && isNum(x?.low)).slice(-lookback);
  if (!(tol > 0) || b.length < 5) return [];
  const highs = [], lows = [];
  for (let i = 2; i < b.length - 2; i++) {
    const h = b[i].high, l = b[i].low;
    if (h > b[i - 1].high && h > b[i - 2].high && h >= b[i + 1].high && h >= b[i + 2].high) highs.push({ i, p: h });
    if (l < b[i - 1].low && l < b[i - 2].low && l <= b[i + 1].low && l <= b[i + 2].low) lows.push({ i, p: l });
  }
  const out = [];
  for (const [kind, list] of [["EQH", highs], ["EQL", lows]]) {
    const sorted = [...list].sort((x, y) => x.p - y.p);
    let group = [];
    const flush = () => {
      if (group.length >= 2) {
        const lo = Math.min(...group.map((g) => g.p)), hi = Math.max(...group.map((g) => g.p));
        const last = Math.max(...group.map((g) => g.i));
        const taken = b.slice(last + 1).some((x) => (kind === "EQH" ? x.high > hi + EPS : x.low < lo - EPS));
        if (!taken) out.push({ kind, low: lo, high: hi });
      }
      group = [];
    };
    for (const s of sorted) { if (group.length && s.p - group[0].p > tol) flush(); group.push(s); }
    flush();
  }
  return out;
}

/**
 * Pure: the liquidity pools a stop is checked against, from the decision's own inputs (the readers named, no new feed):
 *   1H EQH / 1H EQL  equalPools1h over inputs.h1Bars (the closed 1H bars loadStrategyInputs keeps, 60);
 *   PDH / PDL        inputs.d1Bars.at(-1).high / .low (the Key Level Agent's "previous day high/low", rawLevels);
 *   1H VAH / 1H VAL  inputs.h1Snapshot.huds.fabio_amt.fields.vah / .val (its "1H value area high/low", rawLevels).
 * Each { source, low, high } (a line is low = high). `above`: the shorts' pools, `below`: the longs'. Open: a pool still
 * beyond price on its side (a pool price stands in or has crossed is no stop's trap). Null without price or ATR.
 */
export function liquidityPools({ inputs = {}, price = null, atrH1 = null } = {}) {
  if (!isNum(price) || !(atrH1 > 0)) return null;
  const pools = [];
  for (const p of equalPools1h(inputs?.h1Bars ?? [], { tol: SL_LIQUIDITY_BUFFER.eq_tol_atr * atrH1 })) pools.push({ source: p.kind === "EQH" ? "1H EQH" : "1H EQL", side: p.kind === "EQH" ? "above" : "below", low: p.low, high: p.high });
  const pd = (inputs?.d1Bars || []).filter((x) => isNum(x?.high) && isNum(x?.low)).at(-1);
  if (pd) { pools.push({ source: "PDH", side: "above", low: pd.high, high: pd.high }); pools.push({ source: "PDL", side: "below", low: pd.low, high: pd.low }); }
  const va = inputs?.h1Snapshot?.huds?.fabio_amt?.fields ?? {};
  if (isNum(va.vah) && va.vah > 0) pools.push({ source: "1H VAH", side: "above", low: va.vah, high: va.vah });
  if (isNum(va.val) && va.val > 0) pools.push({ source: "1H VAL", side: "below", low: va.val, high: va.val });
  return {
    above: pools.filter((p) => p.side === "above" && p.low > price),
    below: pools.filter((p) => p.side === "below" && p.high < price)
  };
}

/**
 * Pure: the stop of a plan (or trade) for `dir` moved beyond the open pools it sits just inside. For a short: a pool above
 * the entry whose top is at or above the stop by less than inside_atr x ATR(1H) moves the stop to the pool's top +
 * buffer_atr x ATR(1H); a long mirrors it (the pool's bottom - the buffer). Repeated while another pool traps the new stop
 * (at most `passes`). Returns { moved: false } or { moved: true, stop, pools: [source...], move_atr, risk_from, risk_to }.
 */
export function slBufferMove({ dir, entry, stop, pools, atrH1 }) {
  if (!(dir === 1 || dir === -1) || ![entry, stop].every(isNum) || !(atrH1 > 0) || !pools || !(dir * (entry - stop) > 0)) return { moved: false };
  const list = dir < 0 ? pools.above ?? [] : pools.below ?? [];
  const inside = SL_LIQUIDITY_BUFFER.inside_atr * atrH1, buf = SL_LIQUIDITY_BUFFER.buffer_atr * atrH1;
  let s = stop;
  const hit = [];
  for (let k = 0; k < SL_LIQUIDITY_BUFFER.passes; k++) {
    // Far edge: a short's pool top, a long's pool bottom. Beyond the entry, at or beyond the stop by less than `inside`.
    const traps = list.filter((p) => {
      const far = dir < 0 ? p.high : p.low, near = dir < 0 ? p.low : p.high;
      const gap = dir < 0 ? far - s : s - far;
      return dir * (entry - near) > 0 && gap >= -EPS && gap < inside - EPS;
    });
    if (!traps.length) break;
    const far = dir < 0 ? Math.max(...traps.map((p) => p.high)) : Math.min(...traps.map((p) => p.low));
    s = far - dir * buf;
    for (const p of traps) if (!hit.includes(p.source)) hit.push(p.source);
  }
  if (!hit.length) return { moved: false };
  const risk0 = Math.abs(entry - stop), risk1 = Math.abs(entry - s);
  return { moved: true, stop: s, pools: hit, move_atr: r2(Math.abs(s - stop) / atrH1), risk_from: risk0, risk_to: risk1 };
}

/**
 * Pure ("on"): a plan with its stop moved beyond the pools and its RRR recomputed (rrr.tp1, rrr.tp2, risk, stop), tagged
 * sl_liquidity_buffer { pools, move_atr, rrr_from }; the plan itself when nothing traps its stop. The entry, the targets,
 * the entry zone and every other field stay. The reward guardrail and agentPlanPasses read the new RRR.
 */
export function slLiquidityBuffered(plan, dir, { pools, atrH1 } = {}) {
  if (!plan || !isNum(plan.entry) || !isNum(plan.stop)) return plan;
  const m = slBufferMove({ dir, entry: plan.entry, stop: plan.stop, pools, atrH1 });
  if (!m.moved) return plan;
  const stop = r2(m.stop), risk = Math.abs(plan.entry - stop);
  const rr = (tp) => (isNum(tp) && risk > 0 ? r2(Math.abs(tp - plan.entry) / risk) : null);
  return {
    ...plan, stop, risk: r2(risk), stop_note: `${plan.stop_note ?? "the stop"}, moved beyond the ${m.pools.join(" and ")} liquidity pool`,
    rrr: { ...(plan.rrr ?? {}), tp1: rr(plan.tp1), tp2: rr(plan.tp2) },
    sl_liquidity_buffer: { pools: m.pools, move_atr: m.move_atr, rrr_from: plan.rrr ?? null }
  };
}

/** Pure: an agent plans map ({ id: { status, plan, ... } }) with every plan buffered (slLiquidityBuffered). */
export function slBufferedPlans(plans, dir, opts) {
  if (!plans || typeof plans !== "object") return plans;
  return Object.fromEntries(Object.entries(plans).map(([id, a]) => [id, a?.plan ? { ...a, plan: slLiquidityBuffered(a.plan, dir, opts) } : a]));
}

/**
 * Pure ("record" and "on"): the decision's trade against the rule, price-free. Null without a BUY or SELL trade.
 * { mode, applies, pools, move_atr, move_r, rrr_from, rrr_to, min_rrr, reward_passes_after }: the stop's move in ATR(1H)
 * and in the trade's own R, the chosen target's RRR before and after, and whether the reward guardrail (the mode's
 * min_rrr; scalp: TP1_MIN_R on TP1) would still pass. Under "on" the trade already carries the moved stop: applied.
 */
export function slBufferRecord(trade, { pools, atrH1, mode, minRrr = 0, tp1MinR = 1, scalp = false } = {}) {
  if (!trade || !(trade.side === "BUY" || trade.side === "SELL")) return null;
  const dir = trade.side === "BUY" ? 1 : -1;
  const m = slBufferMove({ dir, entry: trade.entry, stop: trade.stop, pools, atrH1 });
  const rrrFrom = isNum(trade.rrr) ? trade.rrr : null;
  if (!m.moved) return { mode, applies: false, pools: [], move_atr: 0, move_r: 0, rrr_from: rrrFrom, rrr_to: rrrFrom, min_rrr: scalp ? tp1MinR : minRrr, reward_passes_after: null };
  const rrrTo = isNum(trade.tp) && m.risk_to > 0 ? r2(Math.abs(trade.tp - trade.entry) / m.risk_to) : null;
  const need = scalp ? tp1MinR : minRrr;
  return {
    mode, applies: true, pools: m.pools, move_atr: m.move_atr, move_r: m.risk_from > 0 ? r2((m.risk_to - m.risk_from) / m.risk_from) : null,
    rrr_from: rrrFrom, rrr_to: rrrTo, min_rrr: need, reward_passes_after: rrrTo != null ? rrrTo + EPS >= need : false
  };
}

// ---------------------------------------------------------------- 2. limit-first discipline

/**
 * The rule's numbers. away_atr: the edge entry zone is "away" when price stands more than this x ATR(1H) short of the
 * zone's near edge (mid-range: the market entry is not at the zone). test_bars: the zone is "untested" when none of the
 * last this many closed 15m bars reached its near edge. trend_lean: the strategy's trend (D1/4H rooms, strategy.trend) is
 * with the side at this lean or more (LEAN, the quorum's neutral band).
 */
export const LIMIT_FIRST_DISCIPLINE = Object.freeze({ away_atr: 0.25, test_bars: 4, trend_lean: 0.15 });

/**
 * Pure: the edge entry zone of a side: the nearest key zone (the Key Level Agent's zones near price, candidate or not)
 * with the trade's back to it on the entry side, where an EZ1b limit would rest: a SELL's nearest zone above price, a
 * BUY's nearest zone below. { low, high, near, away_atr } or null.
 */
export function edgeZoneOf(strategy, dir) {
  const price = strategy?.price, atr = strategy?.atr_h1;
  if (!isNum(price) || !(atr > 0) || !(dir === 1 || dir === -1)) return null;
  const zones = (strategy?.key_levels?.zones || []).filter((z) => isNum(z?.low) && isNum(z?.high) && z.low <= z.high);
  const ahead = zones.filter((z) => (dir < 0 ? z.low > price : z.high < price)).sort((a, b) => (dir < 0 ? a.low - b.low : b.high - a.high));
  const z = ahead[0];
  if (!z) return null;
  const near = dir < 0 ? z.low : z.high;
  return { low: z.low, high: z.high, near, away_atr: r2(Math.abs(near - price) / atr) };
}

/** Pure: did any of the last `n` closed 15m bars reach the zone's near edge (a SELL's bar high at or above it, a BUY's low at or below)? */
export function zoneTested(m15Bars, edge, dir, n = LIMIT_FIRST_DISCIPLINE.test_bars) {
  const bars = (m15Bars || []).filter((b) => isNum(b?.high) && isNum(b?.low)).slice(-n);
  return bars.some((b) => (dir < 0 ? b.high >= edge.near - EPS : b.low <= edge.near + EPS));
}

/**
 * Pure: the clear-breakout exception, from fields the decision already has, first match wins:
 *   "fresh_pattern"  the trade is FP1's fresh 15m pattern breakout (trade.fresh_pattern);
 *   "room_waived"    RM1b waived the side's room check (a 15m close beyond the last hour's corridor, TREND_TF with it);
 *   "zone_break"     the strategy's trend leans with the side (|strategy.trend| >= trend_lean, its sign the side's) and
 *                    the last closed 15m bar closed beyond a key candidate zone in the side's direction that the bar
 *                    before closed on the other side of (a SELL: previous close >= the zone's low > last close).
 * Null when none holds.
 */
export function breakoutOf({ trade = null, roomWaived = null, strategy = null, m15Bars = [], dir }) {
  if (trade?.fresh_pattern) return "fresh_pattern";
  if (roomWaived) return "room_waived";
  const trend = strategy?.trend;
  if (!isNum(trend) || dir * trend < LIMIT_FIRST_DISCIPLINE.trend_lean) return null;
  const closes = (m15Bars || []).filter((b) => isNum(b?.close));
  if (closes.length < 2) return null;
  const prev = closes.at(-2).close, last = closes.at(-1).close;
  const zones = (strategy?.key_levels?.zones || []).filter((z) => z?.candidate === true && isNum(z.low) && isNum(z.high));
  const broke = zones.some((z) => (dir < 0 ? prev >= z.low && last < z.low : prev <= z.high && last > z.high));
  return broke ? "zone_break" : null;
}

/**
 * Pure: the discipline for a decision. Applies only to a council (source "council") ENTER_MARKET trade, with Omega's
 * limit_first on and ENTRY_ZONE_MODE "edge". Fires when the side's edge zone is more than away_atr x ATR(1H) from price,
 * untested by the last test_bars closed 15m bars, and no breakout exception holds. Returns null (not applicable) or
 * { mode, fires, edge_away_atr, tested, breakout, would } with `would` "ENTER_LIMIT" when it fires.
 */
export function limitFirstDiscipline(record, { mode, limitFirst = true, entryZone = "edge", strategy = null, m15Bars = [] } = {}) {
  const t = record?.trade;
  if (!t || t.action !== "ENTER_MARKET" || record?.source !== "council" || !(t.side === "BUY" || t.side === "SELL")) return null;
  if (!limitFirst || entryZone !== "edge") return null;
  const dir = t.side === "BUY" ? 1 : -1;
  const edge = edgeZoneOf(strategy, dir);
  const breakout = breakoutOf({ trade: t, roomWaived: record?.room_waived ?? null, strategy, m15Bars, dir });
  if (!edge) return { mode, fires: false, edge_away_atr: null, tested: null, breakout, would: null, reason: "no edge zone on the entry side" };
  const tested = zoneTested(m15Bars, edge, dir);
  const away = edge.away_atr > LIMIT_FIRST_DISCIPLINE.away_atr;
  const fires = away && !tested && !breakout;
  const reason = breakout ? `a clear breakout with the trend (${breakout})` : tested ? "the edge zone was tested in the last hour" : !away ? "price is at the edge zone" : "a market entry mid-range: the edge zone is away and untested";
  return { mode, fires, edge_away_atr: edge.away_atr, tested, breakout, would: fires ? "ENTER_LIMIT" : null, reason };
}

/** Pure ("on"): the trade as a limit (Omega rests it at the edge zone, EZ1b): ENTER_LIMIT, no trigger. Prices unchanged. */
export function asDisciplinedLimit(trade) {
  return { ...trade, action: "ENTER_LIMIT", trigger_required: false, limit_first_discipline: true };
}

// ---------------------------------------------------------------- 4. scalp horizon weights

/**
 * Pure: the witness cards with the D1 witness's weight capped at the M15 witness's (scalp only). The weights in force come
 * from activeWitnessWeights: the tuner's arm (env.DYNAMIC_WITNESS_WEIGHTS, src/witness-tuning.mjs activeWitnessTuning)
 * else EXTENDED_WITNESS_WEIGHTS (GLOBAL_DECISION_WEIGHTED) else WITNESS_WEIGHTS, scaled by POSITIONING and MIZAN when they
 * vote; the council knobs move the quorum thresholds only (decision.quorum_min.<mode>), never a weight. The excess is not
 * handed to another witness: quorumOf renormalises over the counting weight. Unchanged cards when not capped.
 */
export function scalpHorizonCards(cards) {
  const d1 = (cards || []).find((c) => c?.key === "D1"), m15 = (cards || []).find((c) => c?.key === "M15");
  if (!d1 || !m15 || !isNum(d1.weight) || !isNum(m15.weight) || d1.weight <= m15.weight) return cards;
  return cards.map((c) => (c === d1 ? { ...c, weight: m15.weight } : c));
}

/**
 * Pure: a side passes the quorum guardrail as guardrailsFor checks it (src/decision-engine.mjs: more than quorum_min of
 * the directional weight, or a score of lean or more with the larger share). Mirrors that one line for the counterfactual.
 */
export function quorumPasses(quorum, dir, { quorum_min, lean }) {
  const share = dir > 0 ? quorum?.long_share : quorum?.short_share;
  const opposing = dir > 0 ? quorum?.short_share : quorum?.long_share;
  const scoreDir = dir * (quorum?.score ?? 0);
  return share > quorum_min || (scoreDir >= lean && share > opposing);
}

/**
 * Pure: the scalp weights' record: the D1 and M15 weights before and after, and the quorum with each, and whether either
 * side's quorum check would change. `quorumWith(cards)` is the decision's own quorumOf (now, analytics). Null outside
 * scalp mode or without both cards.
 */
export function scalpHorizonRecord(cards, { mode, scalp, thresholds, quorumWith, quorum }) {
  if (!scalp) return null;
  const d1 = (cards || []).find((c) => c?.key === "D1"), m15 = (cards || []).find((c) => c?.key === "M15");
  if (!d1 || !m15) return null;
  const capped = scalpHorizonCards(cards);
  const adjusted = capped !== cards;
  const q1 = adjusted ? quorumWith(capped) : quorum;
  const slim = (q) => ({ long_share: q?.long_share ?? null, short_share: q?.short_share ?? null, score: q?.score ?? null });
  const pass = (q) => ({ long: quorumPasses(q, 1, thresholds), short: quorumPasses(q, -1, thresholds) });
  const from = pass(quorum), to = pass(q1);
  return {
    mode, adjusted, d1_weight_from: r3(d1.weight), d1_weight_to: r3(adjusted ? m15.weight : d1.weight), m15_weight: r3(m15.weight),
    quorum_from: slim(quorum), quorum_to: slim(q1), pass_from: from, pass_to: to, changes: from.long !== to.long || from.short !== to.short
  };
}

// ---------------------------------------------------------------- the decision's wiring (called by src/decision-engine.mjs)

/** Pure: planForDirection's `slBuffer` ({ pools, atrH1 }) under SL_LIQUIDITY_BUFFER_MODE "on", else null (the plan as before). */
export function slBufferArgs(env, { strategy = null, inputs = {} } = {}) {
  if (slLiquidityBufferMode(env) !== "on") return null;
  const atrH1 = strategy?.atr_h1;
  const pools = liquidityPools({ inputs, price: strategy?.price, atrH1 });
  return pools ? { pools, atrH1 } : null;
}

/**
 * Pure: the decision's execution_gating record and, under LIMIT_FIRST_DISCIPLINE_MODE "on", its trade as a limit.
 * `limitFirst`: Omega's stored limit_first is on (the caller reads it, SELECT only; unreadable reads as its default, on).
 * `thresholds`: modeThresholds of the decision's mode. Returns { stamp, trade } (stamp null when every switch is off;
 * trade the record's own unless the discipline is on and fires).
 */
export function executionGatingStamp(record, { env, strategy = null, inputs = {}, assessment = null, thresholds = {}, limitFirst = true, entryZone = "edge", tp1MinR = 1 } = {}) {
  const out = {};
  const slMode = slLiquidityBufferMode(env), lfMode = limitFirstDisciplineMode(env), swMode = scalpHorizonWeightsMode(env);
  const scalp = thresholds?.target === "nearest";
  let trade = record?.trade ?? null;
  if (slMode !== "off" && trade) {
    const pools = liquidityPools({ inputs, price: strategy?.price, atrH1: strategy?.atr_h1 });
    // Under "on" the plans were buffered before the decision: the record is the moved stop's (a trade already clear of
    // every pool reads applies: false); its tag says what moved.
    const rec = slBufferRecord(trade, { pools, atrH1: strategy?.atr_h1, mode: slMode, minRrr: thresholds?.min_rrr ?? 0, tp1MinR, scalp });
    // "on": the tag of the plan the trade came from (the agent's, else the guardrail's), when its stop was moved.
    const g = trade.side === "BUY" ? assessment?.guards?.long : assessment?.guards?.short;
    const tag = slMode === "on" ? (g?.plans?.[trade.agent]?.plan?.sl_liquidity_buffer ?? g?.plan?.sl_liquidity_buffer ?? null) : null;
    if (rec) out.sl_buffer = tag ? { ...rec, applied: tag } : rec;
  }
  if (lfMode !== "off") {
    const d = limitFirstDiscipline(record, { mode: lfMode, limitFirst, entryZone, strategy, m15Bars: inputs?.m15Bars ?? [] });
    if (d) {
      out.limit_first_discipline = d;
      if (lfMode === "on" && d.fires) trade = asDisciplinedLimit(trade);
    }
  }
  if (swMode !== "off" && assessment?.scalp_weights) out.scalp_weights = assessment.scalp_weights;
  return { stamp: Object.keys(out).length ? out : null, trade };
}
