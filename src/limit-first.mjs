// E1, limit-first (owner 2026-11-27 via the orchestrator: "harus mengikuti strateginya, jika memang strategi fallback
// harusnya tunggu di limit dan berada di zone, supply and demmand juga harus menjadi concern"). The entry follows the
// strategy's own plan: a pullback strategy (LIMIT_FIRST_AGENTS: zone_pullback, the default agent, and breakout_retest)
// always rests a limit and never becomes a market order through the at-level band or the entry council. Every other
// agent (sweep_reversal, range_fade, pattern_inside, orb_breakout, the pattern families) is unchanged.
//
// Placement (limitFirstPlacement, Omega's planner, broker scale): the plan's entry moved LIMIT_FIRST_DEPTH_ATR (0.1) of
// the 1H ATR toward the stop. When an own-type zone holds the entry (a BUY in demand, a SELL in supply, medium or
// strong; the decision's typed key levels and supply/demand boxes), the limit stays inside it (never past its far edge),
// and rests at its near edge when that edge is already at least 0.1 ATR from price. The stop, the targets, the fill
// window and zoneLimit's guards (at least ZONE_MIN_RISK_SHARE of the plan's risk, ZONE_MIN_RR to the target) as today.
//
// Recorded only (no live effect): the type of the zone at the entry (demand, supply, mixed or untyped) and
// zone_type_gate (pass when an own-type zone holds the entry, else block): what a gate "a pullback needs an own-type
// zone" would have done.
//
// Switch: the Omega setting limit_first ("on" default | "off"; FS1, an era switch). Its named auto-revert
// (limitFirstRevert, the 5-minute ledger step beside cd_gate's): after LIMIT_FIRST_REVERT.trades closed limit-first
// trades, when their mean broker R is below the e0 replay of the same setups (plan_setups by decision, side and agent),
// limit_first is set to "off" once (writeSettings, actor agent:limit-first) with one Omega event and one Telegram line.
// Pure, except limitFirstRevert.

import { parseConfidences } from "./agent-confidence.mjs";

export const LIMIT_FIRST_MODES = Object.freeze(["on", "off"]);
export const LIMIT_FIRST_AGENTS = Object.freeze(["zone_pullback", "breakout_retest"]);
export const LIMIT_FIRST_DEFAULT_AGENT = "zone_pullback";
export const LIMIT_FIRST_DEPTH_ATR = 0.1;
export const LIMIT_FIRST_REVERT = Object.freeze({ trades: 30 });
export const LIMIT_FIRST_REVERT_KEY = "limit-first:revert:v1";
export const LIMIT_FIRST_BASIS = "limit_first";
const OWN = Object.freeze({ BUY: "demand", SELL: "supply" });
const STRONG_ENOUGH = Object.freeze(["medium", "strong"]);
const EPS = 1e-9;
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const isPrice = (x) => finite(x) && x > 0;
const r3 = (x) => (finite(x) ? Math.round(x * 1000) / 1000 : null);
const roundTo = (x, d) => { const f = Math.pow(10, d); return Math.round(x * f) / f; };

/** The setting: "on" unless the stored value is "off". */
export const limitFirstOn = (settings) => String(settings?.limit_first ?? "on") !== "off";

/**
 * LF-CONF (owner 2026-12-06: "pullback harusnya tidak limit first jika confidence tertentu"): a pullback signal whose
 * agent is confident on its side, and whose entry council answered enter_market, may take the market entry instead of the
 * limit-first limit. The Omega setting limit_first_conf: "off" (E1 as before), "record" (the default: E1 as before, the
 * plan notes stamp what "on" would do), "on" (the exemption acts); limit_first_conf_min the confidence threshold, in
 * [0.5, 1], default 0.80. A council skip stays a skip; a silent council stays limit-first. The owner flips; no session.
 */
export const LIMIT_FIRST_CONF_MODES = Object.freeze(["off", "record", "on"]);
export const LIMIT_FIRST_CONF_MIN = Object.freeze({ default: 0.8, min: 0.5, max: 1 });
export const limitFirstConfMode = (settings) => { const v = String(settings?.limit_first_conf ?? "record"); return LIMIT_FIRST_CONF_MODES.includes(v) ? v : "record"; };
export const limitFirstConfMin = (settings) => { const v = Number(settings?.limit_first_conf_min); return finite(v) && v >= LIMIT_FIRST_CONF_MIN.min && v <= LIMIT_FIRST_CONF_MIN.max ? v : LIMIT_FIRST_CONF_MIN.default; };

/**
 * Pure: the exemption at one limit-first signal: { mode, conf, min, council, would_market }, or null under "off".
 * `conf` is the trade agent's confidence on the side (signal.agent_conf, parseConfidences; null when it is not there);
 * would_market only when conf >= min and the council answered enter_market (its measured reason already held).
 */
export function limitFirstConfOf({ settings = {}, signal = {}, agent = null, side = null, council = null } = {}) {
  const mode = limitFirstConfMode(settings);
  if (mode === "off") return null;
  const min = limitFirstConfMin(settings);
  const id = typeof agent === "string" && agent ? agent : LIMIT_FIRST_DEFAULT_AGENT;
  const c = parseConfidences(signal?.agent_conf)?.[id]?.[side === "BUY" ? "long" : side === "SELL" ? "short" : ""];
  const conf = finite(c) ? c : null;
  const answered = council?.status === "answered";
  const choice = answered ? String(council.choice ?? "") : "silent";
  return { mode, conf: conf == null ? null : r3(conf), min, council: choice, would_market: answered && choice === "enter_market" && conf != null && conf >= min - EPS, side: side === "BUY" || side === "SELL" ? side : null, agent: id };
}
/** Pure: the plan note's detail (no price): "conf=0.81 min=0.8 council=enter_market would_market=1 mode=record side=BUY agent=zone_pullback". */
export const limitFirstConfNote = (x) => `conf=${x.conf ?? "none"} min=${x.min} council=${x.council} would_market=${x.would_market ? 1 : 0} mode=${x.mode} side=${x.side ?? "none"} agent=${x.agent ?? LIMIT_FIRST_DEFAULT_AGENT}`;
/** Pure: the note's detail parsed back ({ conf, min, council, would_market, mode, side, agent }), or null. */
export function parseLimitFirstConfNote(text) {
  const m = /conf=(\S+) min=(\S+) council=(\S+) would_market=([01]) mode=(\S+) side=(\S+) agent=(\S+)/.exec(String(text ?? ""));
  if (!m) return null;
  const conf = Number(m[1]);
  return { conf: finite(conf) ? conf : null, min: Number(m[2]), council: m[3], would_market: m[4] === "1", mode: m[5], side: m[6] === "BUY" || m[6] === "SELL" ? m[6] : null, agent: m[7] };
}

/** The confidence buckets of the flip's evidence (the orchestrator's: < 0.7, 0.7-0.8, 0.8-0.9, >= 0.9). */
export const LIMIT_FIRST_CONF_BUCKETS = Object.freeze([
  Object.freeze({ key: "<0.7", lo: -Infinity, hi: 0.7 }), Object.freeze({ key: "0.7-0.8", lo: 0.7, hi: 0.8 }),
  Object.freeze({ key: "0.8-0.9", lo: 0.8, hi: 0.9 }), Object.freeze({ key: ">=0.9", lo: 0.9, hi: Infinity })
]);
/**
 * Pure: the evidence for the owner's flip, per confidence bucket, over the stamped limit-first setups ([{ conf,
 * would_market, r, e0 }]: r the setup's actual R under limit-first, a limit that never filled or never rested 0R; e0 the
 * plan replay's market R of the same setup, e0@s1). Per bucket: n (stamped), would_market (with the council's
 * enter_market), and over the would_market setups with both: n_scored, mean_actual_r, mean_e0_r, edge_r (e0 - actual: what
 * the market entry would have added). No price.
 */
export function limitFirstConfEvidence(rows = []) {
  const mean = (xs) => (xs.length ? r3(xs.reduce((a, x) => a + x, 0) / xs.length) : null);
  return LIMIT_FIRST_CONF_BUCKETS.map((b) => {
    const inB = (rows || []).filter((x) => finite(Number(x?.conf)) && Number(x.conf) >= b.lo - EPS && Number(x.conf) < b.hi - EPS);
    const wm = inB.filter((x) => x.would_market === true);
    const scored = wm.filter((x) => finite(Number(x.r)) && finite(Number(x.e0)));
    const a = mean(scored.map((x) => Number(x.r))), e = mean(scored.map((x) => Number(x.e0)));
    return { bucket: b.key, n: inB.length, would_market: wm.length, n_scored: scored.length, mean_actual_r: a, mean_e0_r: e, edge_r: a == null || e == null ? null : r3(e - a) };
  });
}

/**
 * The stamped setups since `since` (ms) for limitFirstConfEvidence: the plan notes carrying limit_first_conf (one per
 * decision, side and agent), each joined to its limit-first order (filled and closed: the broker R; never filled or never
 * placed: 0R; filled and still open: left out) and to its plan setup's e0@s1 R. Never throws.
 */
export async function limitFirstConfRows(db, { since = 0, limit = 400 } = {}) {
  const out = [];
  try {
    const rows = (await db.prepare("SELECT detail FROM omega_events WHERE action = 'plan' AND ms > ? AND detail LIKE '%limit_first_conf%' ORDER BY id LIMIT ?").bind(since, limit).all()).results ?? [];
    const seen = new Set();
    for (const row of rows) {
      const d = parse(row.detail, {}) ?? {};
      const x = parseLimitFirstConfNote(d?.details?.limit_first_conf);
      const key = typeof d.decision_key === "string" ? d.decision_key : null;
      if (!x || !key || !x.side) continue;
      const k = `${key}|${x.side}|${x.agent}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const it = await db.prepare("SELECT payload, result FROM omega_intents WHERE kind = 'place_limit' AND json_extract(payload, '$.decision_key') = ? AND json_extract(payload, '$.side') = ? AND json_extract(payload, '$.limit_first') = 1 ORDER BY created_ms LIMIT 1").bind(key, x.side).first().catch(() => null);
      let r = 0;
      if (it) {
        const p = parse(it.payload, {}) ?? {}, res = parse(it.result, {}) ?? {};
        if (finite(Number(p.filled_ms))) {
          const deals = (await db.prepare("SELECT volume, exit_price FROM ea_deals WHERE position_ticket = ? AND exit_price > 0").bind(Number(res.ticket)).all().catch(() => ({ results: [] }))).results ?? [];
          const vol0 = Number(p.lot), rd = Number(p.r_dist) > 0 ? Number(p.r_dist) : Math.abs(Number(p.planned_entry ?? p.entry) - Number(p.sl_plan ?? p.sl));
          const fill = Number(p.fill_price) > 0 ? Number(p.fill_price) : Number(p.planned_entry ?? p.entry);
          const closed = deals.reduce((a, q) => a + Number(q.volume || 0), 0);
          if (!(vol0 > 0) || !(rd > 0) || closed < vol0 - 1e-9) continue; // still open: not scored yet
          const dir = x.side === "BUY" ? 1 : -1;
          r = deals.reduce((a, q) => a + dir * (Number(q.exit_price) - fill) * Number(q.volume || 0), 0) / (rd * vol0);
        }
      }
      const setup = await db.prepare("SELECT results_json FROM plan_setups WHERE decision_key = ? AND side = ? AND agent = ? AND source = 'live' AND status = 'resolved' LIMIT 1").bind(key, x.side, x.agent).first().catch(() => null);
      const e0 = Number(parse(setup?.results_json, {})?.["e0@s1"]?.r);
      out.push({ conf: x.conf, would_market: x.would_market, r: r3(r), e0: finite(e0) ? e0 : null });
    }
  } catch { /* the rows so far */ }
  return out;
}

/** Whether a trade's agent is a pullback strategy (an empty agent is the default agent's plan, of before the agents). */
export const limitFirstAgent = (agent) => LIMIT_FIRST_AGENTS.includes(typeof agent === "string" && agent ? agent : LIMIT_FIRST_DEFAULT_AGENT);

/** Pure: "pass" when the zone at the entry is the side's own type (a BUY in demand, a SELL in supply), "block" otherwise (record only). */
export const zoneTypeGate = (own) => (own ? "pass" : "block");
/** Pure: a plan setup's record-only gate from its side and entry_zone_type (plan_setups). */
export const setupZoneTypeGate = (side, entryZoneType) => zoneTypeGate(entryZoneType === OWN[side]);

/** The promotion criterion the owner set (2026-11-27, "filter zona a"): n >= 30 in each group, pass beating block by >= +0.15R. */
export const ZONE_TYPE_GATE_PROMOTION = Object.freeze({ min_n: 30, min_edge_r: 0.15 });

/**
 * Pure: the record-only gate's evidence over zone_pullback plan setups ([{ side, entry_zone_type, r, f }], the control
 * arm): per group (pass, block) n, mean R and fill rate, the edge (pass - block) and whether the promotion criterion is met.
 */
export function zoneTypeGateEvidence(setups = []) {
  const g = { pass: [], block: [] };
  for (const s of setups || []) { if (!finite(Number(s?.r))) continue; g[setupZoneTypeGate(s.side, s.entry_zone_type)].push(s); }
  const part = (list) => ({ n: list.length, mean_r: list.length ? r3(list.reduce((a, s) => a + Number(s.r), 0) / list.length) : null, fill_rate: list.length ? r3(list.filter((s) => Number(s.f) === 1).length / list.length) : null });
  const pass = part(g.pass), block = part(g.block);
  const edge = pass.mean_r != null && block.mean_r != null ? r3(pass.mean_r - block.mean_r) : null;
  const P = ZONE_TYPE_GATE_PROMOTION;
  return { pass, block, edge_r: edge, criterion: { ...P }, met: pass.n >= P.min_n && block.n >= P.min_n && edge != null && edge >= P.min_edge_r - EPS };
}

/**
 * Pure (the EA signal, src/ea-signal.mjs): the flat limit-first fields of a pullback strategy's trade, feed scale.
 * `decision`: the engine's record (key_levels with zone words, sd_levels, strategy.atr_h1); `t` its trade; `side`.
 * { lf_atr, lf_type, lf_gate, lf_zone_low?, lf_zone_high? } or {} for any other agent or without an ATR.
 */
export function limitFirstSignalFields(decision, t, side) {
  if (!limitFirstAgent(t?.agent)) return {};
  const atr = Number(decision?.strategy?.atr_h1);
  const entry = Number(t?.entry);
  if (!(atr > 0) || !isPrice(entry) || (side !== "BUY" && side !== "SELL")) return {};
  const ok = (z) => isPrice(Number(z?.low)) && isPrice(Number(z?.high)) && Number(z.low) <= Number(z.high) && entry >= Number(z.low) && entry <= Number(z.high);
  const levels = [
    ...(Array.isArray(decision?.key_levels) ? decision.key_levels : []),
    ...(Array.isArray(decision?.sd_levels) ? decision.sd_levels : [])
  ].filter(ok);
  const typed = levels.find((z) => typeof z.zone_type === "string" && z.zone_type) ?? null;
  const own = levels.filter((z) => z.zone_type === OWN[side] && STRONG_ENOUGH.includes(z.zone_strength))
    // The tightest own zone (the one the limit sits in most precisely).
    .sort((a, b) => (Number(a.high) - Number(a.low)) - (Number(b.high) - Number(b.low)))[0] ?? null;
  const type = own ? OWN[side] : typed ? String(typed.zone_type) : "untyped";
  // The record-only gate reads the zone type at the entry (any strength), as the plan setups' entry_zone_type does, so
  // the live record and the replay count the same thing; the placement uses only a medium or strong own zone.
  return {
    lf_atr: atr, lf_type: type, lf_gate: zoneTypeGate(type === OWN[side]),
    ...(own ? { lf_zone_low: Number(own.low), lf_zone_high: Number(own.high) } : {})
  };
}

/**
 * Pure (Omega's planner): the limit-first price on the broker scale, with zoneLimit's guards. `signal` the EA signal
 * (entry, stop, tp1, feed_basis, lf_*), `sym` the terminal's symbol (bid, ask, digits, spread), `planStopDist` the plan's
 * stop distance, `minDist` the broker's stop level, `knobs` limitKnobs. Returns { ok: true, price, away, away_r, sl, tp,
 * rr, moved: true, entry_basis, zone_type, gate, from, knobs } or { ok: false, code, detail }.
 */
export function limitFirstPlacement({ signal, sym = {}, digits = 2, planStopDist, minDist = 0, knobs, minRiskShare = 0.5, minRr = 1 } = {}) {
  const buy = signal?.side === "BUY", dir = buy ? 1 : -1;
  const basis = Number(signal?.feed_basis);
  const atr = Number(signal?.lf_atr);
  const out = { knobs, zone_type: typeof signal?.lf_type === "string" ? signal.lf_type : "untyped", gate: signal?.lf_gate === "pass" ? "pass" : "block" };
  if (!finite(basis) || !(atr > 0) || !(planStopDist > 0) || !finite(sym.bid) || !finite(sym.ask)) return { ok: false, code: "limit_first_inputs", detail: "no ATR, basis or live price for the limit-first price", ...out };
  const step = Math.pow(10, -digits);
  const spreadPx = finite(sym.spread_points) && finite(sym.point) && sym.spread_points > 0 && sym.point > 0 ? sym.spread_points * sym.point : Math.max(0, sym.ask - sym.bid);
  const gap = Math.max(minDist, spreadPx, step);
  const depth = LIMIT_FIRST_DEPTH_ATR * atr;
  const from = roundTo(Number(signal.entry) + basis, digits);
  let target = from - dir * depth, basisWord = LIMIT_FIRST_BASIS;
  const rawLow = Number(signal.lf_zone_low), rawHigh = Number(signal.lf_zone_high);
  const zone = isPrice(rawLow) && isPrice(rawHigh) && rawLow <= rawHigh ? { low: roundTo(rawLow + basis, digits), high: roundTo(rawHigh + basis, digits) } : null;
  if (zone) {
    const near = buy ? zone.high : zone.low, far = buy ? zone.low : zone.high;
    const nearAway = buy ? sym.ask - near : near - sym.bid;
    // The zone's near edge, when it already stands at least the depth from price.
    if (nearAway >= depth - EPS) { target = near; basisWord = "zone_edge"; }
    // Never past the zone's far edge.
    target = buy ? Math.max(target, far) : Math.min(target, far);
  }
  // Away from price by the gap (rounded away from price), never nearer the price than the target.
  const scale = Math.pow(10, digits);
  const at = buy ? Math.min(target, Math.floor((sym.ask - gap) * scale + 1e-6) / scale) : Math.max(target, Math.ceil((sym.bid + gap) * scale - 1e-6) / scale);
  const price = roundTo(at, digits);
  const away = roundTo(buy ? sym.ask - price : price - sym.bid, digits + 2);
  const awayR = r3(away / planStopDist);
  if (zone && (buy ? price < zone.low - step / 2 : price > zone.high + step / 2)) return { ok: false, code: "zone_passed", detail: `the own ${out.zone_type} zone ${zone.low}-${zone.high} is passed`, price, away, away_r: awayR, ...out };
  if (knobs && finite(knobs.placement_band) && away > knobs.placement_band * planStopDist + EPS) return { ok: false, code: "limit_out_of_band", detail: `${awayR} x the stop from price, the band is ${knobs.placement_band}`, price, away, away_r: awayR, ...out };
  const sl = roundTo(Number(signal.stop) + basis, digits), tp = roundTo(Number(signal.tp1) + basis, digits);
  const risk = buy ? price - sl : sl - price, reward = buy ? tp - price : price - tp;
  const floor = Math.max(minDist, minRiskShare * planStopDist);
  if (!(risk >= floor - EPS)) return { ok: false, code: "zone_tight", detail: `a limit at ${price} leaves ${r3(risk)} of risk to the plan's stop, under ${r3(floor)}`, price, away, away_r: awayR, ...out };
  if (!(risk > minDist) || !(reward > minDist) || !(reward / risk >= minRr - EPS)) return { ok: false, code: "zone_rr", detail: `a limit at ${price} pays ${risk > 0 ? r3(reward / risk) : "no"} R to the target, under ${minRr}`, price, away, away_r: awayR, ...out };
  return { ok: true, moved: true, price, away, away_r: awayR, sl, tp, rr: r3(reward / risk), entry_basis: basisWord, from, ...(zone ? { own_zone: zone } : {}), ...out };
}

/** Pure: the words of the entry line ("limit (limit-first, demand zone)"; "untyped" when no zone type). */
export function limitFirstWords(p) {
  const t = typeof p?.entry_zone_type === "string" && p.entry_zone_type ? p.entry_zone_type : "untyped";
  const where = p?.entry_basis === "zone_edge" ? `${t} zone edge` : t === "untyped" ? "untyped zone" : `${t} zone`;
  return `limit (limit-first, ${where})`;
}

/**
 * Pure: the auto-revert's verdict over the closed limit-first trades (oldest first: [{ r, e0 }], r the broker R, e0 the
 * replay's control-arm R of the same setup). The first LIMIT_FIRST_REVERT.trades with both; { ready, n, mean_r,
 * mean_e0, revert }.
 */
export function limitFirstVerdict(trades = [], { n: need = LIMIT_FIRST_REVERT.trades } = {}) {
  const list = (Array.isArray(trades) ? trades : []).filter((x) => finite(Number(x?.r)) && finite(Number(x?.e0))).slice(0, need);
  const mean = (xs) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : null);
  const m = mean(list.map((x) => Number(x.r))), e = mean(list.map((x) => Number(x.e0)));
  const ready = list.length >= need;
  return { ready, n: list.length, mean_r: r3(m), mean_e0: r3(e), revert: ready && m < e - EPS };
}

/** The Telegram line of the revert (R only, no price, no person). */
export function limitFirstRevertLine(v) {
  const s = (x) => `${x > 0 ? "+" : ""}${x}R`;
  return `XAUUSD OMEGA · Limit-first (limit_first) off: its first ${v.n} closed trades averaged ${s(v.mean_r)}, below the ${s(v.mean_e0)} the plan replay at the plan's own entry gave on the same setups. Entries are as before; the owner may turn it on again on the switches page.`;
}

/**
 * GET /api/limit-first: the switch as stored, the limit-first orders so far (placed, filled), the revert's state and the
 * record-only own-type gate's evidence over the zone_pullback plan setups of the last `days` (pass and block: n, mean R,
 * fill; the promotion criterion). No price. Never throws.
 */
export async function limitFirstStatus(env, { now = Date.now(), days = 30 } = {}) {
  const db = env?.DB;
  if (!db) return { status: "unavailable" };
  try {
    const row = await db.prepare("SELECT settings FROM omega_settings WHERE id = 1").first().catch(() => null);
    const settings = parse(row?.settings, {}) ?? {};
    const orders = await db.prepare("SELECT COUNT(*) AS placed, SUM(CASE WHEN json_extract(payload, '$.filled_ms') IS NOT NULL THEN 1 ELSE 0 END) AS filled FROM omega_intents WHERE kind = 'place_limit' AND json_extract(payload, '$.limit_first') = 1").first().catch(() => null);
    const since = new Date(now - days * 86_400_000).toISOString();
    const rows = (await db.prepare("SELECT side, entry_zone_type, results_json FROM plan_setups WHERE agent = ? AND source = 'live' AND status = 'resolved' AND opened_at >= ?").bind(LIMIT_FIRST_DEFAULT_AGENT, since).all().catch(() => ({ results: [] }))).results ?? [];
    const setups = rows.map((r) => { const x = parse(r.results_json, {})?.["e0@s1"] ?? {}; return { side: r.side, entry_zone_type: r.entry_zone_type ?? null, r: Number(x.r), f: Number(x.f) }; });
    let revert = null;
    try { revert = parse(await env?.SIGNAL_CACHE?.get?.(LIMIT_FIRST_REVERT_KEY), null); } catch { revert = null; }
    return {
      status: "ok", setting: limitFirstOn(settings) ? "on" : "off", agents: [...LIMIT_FIRST_AGENTS], depth_atr: LIMIT_FIRST_DEPTH_ATR,
      orders: { placed: Number(orders?.placed) || 0, filled: Number(orders?.filled) || 0 },
      revert: revert ? { status: revert.status ?? null, n: revert.n ?? null, mean_r: revert.mean_r ?? null, mean_e0: revert.mean_e0 ?? null, at: revert.at ?? null } : { status: "waiting", trades_needed: LIMIT_FIRST_REVERT.trades },
      zone_type_gate: { mode: "record", days, ...zoneTypeGateEvidence(setups) },
      // LF-CONF: the setting and the flip's evidence per confidence bucket (the G3 report reads it here).
      limit_first_conf: { mode: limitFirstConfMode(settings), min: limitFirstConfMin(settings), days, buckets: limitFirstConfEvidence(await limitFirstConfRows(db, { since: now - days * 86_400_000 })) }
    };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 200) };
  }
}

export const LIMIT_FIRST_DIGEST_KEY = "limit-first:refusals:v1";
const HOUR_MS = 3_600_000;

/** Pure: the hourly digest's line (codes and counts only, no price). */
export function limitFirstRefusalLine(counts, total) {
  const parts = Object.entries(counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([c, n]) => `${c} x${n}`).join(", ");
  return `XAUUSD OMEGA · Limit-first: ${total} pullback ${total === 1 ? "entry" : "entries"} in the last hour could not rest a limit (${parts}), so no order was placed: pullback strategies never enter at market. The plan notes on the Omega page say why for each.`;
}

/**
 * The hourly digest of limit-first refusals (the 5-minute ledger step): the Omega plan events (omega_events action
 * 'plan', written when the plan's notes change) since the last digest that carry limit_first_refused, counted by their
 * refusal code; one Telegram line an hour at most, only when there was one. One KV read a run. Never throws.
 */
export async function limitFirstRefusalDigest(env, { now = Date.now(), send = null } = {}) {
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  if (!db || !kv) return { status: "unavailable" };
  try {
    const state = parse(await kv.get(LIMIT_FIRST_DIGEST_KEY), null) ?? {};
    const last = Number(state.at_ms) || 0;
    if (now - last < HOUR_MS) return { status: "waiting" };
    // Everything since the last digest (the first one: the last hour).
    const since = last > 0 ? last : now - HOUR_MS;
    const rows = (await db.prepare("SELECT detail FROM omega_events WHERE action = 'plan' AND ms > ? AND detail LIKE '%limit_first_refused%' ORDER BY id LIMIT 200").bind(since).all()).results ?? [];
    const counts = {};
    for (const r of rows) { const code = parse(r.detail, {})?.details?.limit_first_refused; if (typeof code === "string" && code) counts[code] = (counts[code] || 0) + 1; }
    const total = Object.values(counts).reduce((a, n) => a + n, 0);
    await kv.put(LIMIT_FIRST_DIGEST_KEY, JSON.stringify({ at_ms: now, total }));
    if (!total) return { status: "quiet" };
    if (typeof send === "function") { try { await send(limitFirstRefusalLine(counts, total)); } catch { /* best effort */ } }
    return { status: "sent", total, counts };
  } catch (e) {
    return { status: "failed", reason: String(e?.message ?? e).slice(0, 200) };
  }
}

const parse = (s, fallback = null) => { if (s == null) return fallback; if (typeof s !== "string") return s; try { return JSON.parse(s); } catch { return fallback; } };

/**
 * The named auto-revert, on every ledger step until its window has a verdict. The window starts when limit_first was
 * last set (key_meta), else 0 (the default "on" from the deploy). `write(body, actor)` saves the settings. Returns
 * { status: inactive | waiting | kept | reverted | done | unavailable | failed, ... }. Never throws.
 */
export async function limitFirstRevert(env, { now = Date.now(), send = null, write = null } = {}) {
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  if (!db || !kv) return { status: "unavailable" };
  try {
    const row = await db.prepare("SELECT settings, key_meta FROM omega_settings WHERE id = 1").first();
    const settings = parse(row?.settings, {}) ?? {};
    if (!limitFirstOn(settings)) return { status: "inactive" };
    const at = Date.parse(String(parse(row?.key_meta, {})?.limit_first?.at ?? ""));
    const windowSince = finite(at) ? at : 0;
    const state = parse(await kv.get(LIMIT_FIRST_REVERT_KEY), null);
    if (state?.window_since === windowSince && (state.status === "kept" || state.status === "reverted")) return { status: "done", verdict: state.status };
    const intents = (await db.prepare("SELECT id, payload, result FROM omega_intents WHERE kind = 'place_limit' AND status = 'done' AND created_ms >= ? AND json_extract(payload, '$.limit_first') = 1 ORDER BY created_ms LIMIT 200").bind(windowSince).all()).results ?? [];
    const trades = [];
    for (const it of intents) {
      if (trades.length >= LIMIT_FIRST_REVERT.trades) break;
      const p = parse(it.payload, {}) ?? {}, res = parse(it.result, {}) ?? {};
      const ticket = Number(res.ticket);
      if (!finite(ticket)) continue;
      // A limit that never filled is no trade; a filled one still open stops the list there (the window waits for it).
      if (!finite(Number(p.filled_ms))) continue;
      const deals = (await db.prepare("SELECT volume, exit_price, closed_ms FROM ea_deals WHERE position_ticket = ? AND exit_price > 0").bind(ticket).all()).results ?? [];
      const vol0 = Number(p.lot), rd = Number(p.r_dist) > 0 ? Number(p.r_dist) : Math.abs(Number(p.planned_entry ?? p.entry) - Number(p.sl_plan ?? p.sl));
      const fill = Number(p.fill_price) > 0 ? Number(p.fill_price) : Number(p.planned_entry ?? p.entry);
      const closed = deals.reduce((a, d) => a + Number(d.volume || 0), 0);
      if (!(vol0 > 0) || !(rd > 0) || closed < vol0 - 1e-9) break;
      const dir = p.side === "BUY" ? 1 : -1;
      const r = deals.reduce((a, d) => a + dir * (Number(d.exit_price) - fill) * Number(d.volume || 0), 0) / (rd * vol0);
      const key = typeof p.decision_key === "string" ? p.decision_key : null;
      const setup = key ? await db.prepare("SELECT results_json FROM plan_setups WHERE decision_key = ? AND side = ? AND agent = ? AND source = 'live' AND status = 'resolved' LIMIT 1").bind(key, p.side, p.strategy ?? LIMIT_FIRST_DEFAULT_AGENT).first() : null;
      const e0 = Number(parse(setup?.results_json, {})?.["e0@s1"]?.r);
      trades.push({ r, e0 });
    }
    const v = limitFirstVerdict(trades);
    const summary = { n: v.n, mean_r: v.mean_r, mean_e0: v.mean_e0 };
    if (!v.ready) return { status: "waiting", ...summary };
    const event = async (action, detail) => { try { await db.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, 'agent:limit-first', ?, ?)").bind(now, action, JSON.stringify(detail)).run(); } catch { /* audit best effort */ } };
    if (!v.revert) {
      await kv.put(LIMIT_FIRST_REVERT_KEY, JSON.stringify({ window_since: windowSince, status: "kept", ...summary, at: new Date(now).toISOString() }));
      await event("limit_first_kept", summary);
      return { status: "kept", ...summary };
    }
    let saved = false;
    if (typeof write === "function") { try { saved = (await write({ limit_first: "off" }, "agent:limit-first"))?.ok === true; } catch { saved = false; } }
    if (!saved) return { status: "failed", reason: "the settings could not be saved", ...summary };
    await kv.put(LIMIT_FIRST_REVERT_KEY, JSON.stringify({ window_since: windowSince, status: "reverted", ...summary, at: new Date(now).toISOString() }));
    await event("limit_first_reverted", { value: "off", from: "on", ...summary });
    if (typeof send === "function") { try { await send(limitFirstRevertLine(v)); } catch { /* best effort */ } }
    return { status: "reverted", ...summary };
  } catch (e) {
    return { status: "failed", reason: String(e?.message ?? e).slice(0, 200) };
  }
}
