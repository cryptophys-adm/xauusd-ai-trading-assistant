// QUORUM_DISCOUNT_MODE (owner 2026-12-12: "diskon bobot pakai switch record"; the room-level, share-weighted map and the
// stuck sources on STRATEGY; "setuju, diskon dari stance_bias_conflict dan stuck saja"): weight discounts from the room
// agents' stance-bias conflicts and from open stuck states. Nexus Analytics' own discounts were keyed by names no quorum
// card carries, so they never applied (that lookup is left as it was).
//
// The map (explicit; nothing is guessed):
//   - compliance: a (chart, agent) row of src/compliance.mjs readCompliance is an agent speaking in a timeframe room, and
//     the room is the quorum card: chart "15" (the 15m room and the War Room) -> M15, "60" -> H1, "240" -> H4, "1D" -> D1.
//     A room card's factor is the sum over its agents of share x discount (= 1 - sum of share x (1 - discount)): share = the
//     agent's room messages over the room's messages (shadow answers excluded); discount from the agent's CONFLICT RATE only,
//     its stance_bias_conflict count per 100 of its own room messages (BUY with a bearish bias or SELL with a bullish one):
//     above 15, max(0.25, 1 - rate/100), else 1 (today's trigger and curve, src/nexus-analytics.mjs computeScorecardsMetrics).
//     The other four checks (order_wording, calibration_talk, natural_language, data_scope) stay recorded and never weigh.
//   - stuck states: an open stuck state's source (the field before its first ".") is an indicator, not an agent. The owner
//     put the three that exist on STRATEGY (prophet_r37, prophet_r38, gmi_v12_70); an open one disqualifies: factor 0.
//     Since SW1 the STRATEGY card is context only (quorum: false), so this factor is stamped but moves no quorum.
//   - anything else (a chart with no room, a stuck source not listed) is listed under `unmapped` and ignored.
//
// Modes (FS1 row, code default off, wrangler record; only the owner sets on):
//   off     nothing is read or stamped; the decision byte for byte as before.
//   record  the quorum is today's; decision.quorum_discount stamps each mapped card's weight today and under on, the
//           source, and the quorum and replayed stance with the discounts (would_flip). Price-free.
//   on      the factors scale the cards' weights before the quorum (withQuorumDiscount); "+quorum_discount@1" joins the
//           MS2 rule version (src/mode-shadow.mjs ruleVersionOf), so the mode evidence restarts.
// Hash impact: none. The decision engine, Nexus Analytics and this module are outside ENGINE_CODE (src/ledger-omega4.mjs).

export const QUORUM_DISCOUNT_MODES = Object.freeze(["off", "record", "on"]);
export const QUORUM_DISCOUNT_VERSION = "quorum-discount.v1";
export const QUORUM_DISCOUNT_RULE_TOKEN = "quorum_discount@1";

/** The compliance chart -> its room card. */
export const QD_ROOM_OF_CHART = Object.freeze({ "15": "M15", "60": "H1", "240": "H4", "1D": "D1" });
/** The stuck-state source -> its card (owner 2026-12-12: STRATEGY). */
export const QD_STUCK_CARD = Object.freeze({ prophet_r37: "STRATEGY", prophet_r38: "STRATEGY", gmi_v12_70: "STRATEGY" });
/** The compliance rule (src/nexus-analytics.mjs computeScorecardsMetrics), on the conflict rate only: above `rate_over` per 100, 1 - rate/100, at least `floor`. */
export const QD_RULE = Object.freeze({ check: "stance_bias_conflict", rate_over: 15, floor: 0.25 });

/** Pure: an agent's stance-bias conflicts per 100 of its own room messages (null without messages). */
export function conflictRate(row) {
  const n = Number(row?.messages) || 0;
  if (!(n > 0)) return null;
  const c = Number(row?.by_check?.[QD_RULE.check]?.count) || 0;
  return Math.round((c / n) * 1000) / 10;
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);

/** QUORUM_DISCOUNT_MODE: "off" unless "record" or "on". */
export function quorumDiscountMode(env) {
  const v = String(env?.QUORUM_DISCOUNT_MODE ?? "").trim().toLowerCase();
  return QUORUM_DISCOUNT_MODES.includes(v) ? v : "off";
}

/** Pure: one agent's compliance discount (1 = none). */
export function complianceDiscount(rate) {
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= QD_RULE.rate_over) return 1;
  return r4(Math.max(QD_RULE.floor, 1 - r / 100));
}

/** Pure: a stuck state's source (the field before its first "."). */
export const stuckSource = (field) => String(field ?? "").split(".")[0];

/**
 * Pure: the factors from readCompliance's view (its by_check counts) and the stuck states (listStuckStates rows):
 * { cards: { <key>: { factor, source: [...], agents: [{ agent, share, conflict_rate_per_100, discount }], stuck: [source] } },
 *   unmapped: [{ kind, name, chart?, reason }] }. Only cards with a factor below 1 are listed.
 */
export function quorumDiscountFactors({ compliance = null, stuck = [] } = {}) {
  const cards = {}, unmapped = [];
  const card = (key) => (cards[key] ||= { factor: 1, source: [], agents: [], stuck: [] });
  const rows = Array.isArray(compliance?.agents) ? compliance.agents : [];
  const roomTotal = {};
  for (const r of rows) {
    const key = QD_ROOM_OF_CHART[String(r?.chart)];
    if (key) roomTotal[key] = (roomTotal[key] || 0) + (Number(r.messages) || 0);
  }
  for (const r of rows) {
    const rate = conflictRate(r), d = complianceDiscount(rate);
    if (d >= 1) continue;
    const key = QD_ROOM_OF_CHART[String(r?.chart)];
    if (!key) { unmapped.push({ kind: "compliance", name: String(r?.agent ?? ""), chart: r?.chart ?? null, reason: "no room card for this chart" }); continue; }
    const total = roomTotal[key] || 0, share = total > 0 ? (Number(r.messages) || 0) / total : 0;
    if (!(share > 0)) continue;
    const c = card(key);
    c.factor = c.factor - share * (1 - d);
    c.agents.push({ agent: String(r.agent), share: r4(share), conflict_rate_per_100: rate, discount: d });
    if (!c.source.includes("stance_bias_conflict")) c.source.push("stance_bias_conflict");
  }
  for (const s of Array.isArray(stuck) ? stuck : []) {
    if (!(s?.status === "open" || !s?.status)) continue;
    const src = stuckSource(s.field);
    if (!src) continue;
    const key = QD_STUCK_CARD[src];
    if (!key) { unmapped.push({ kind: "stuck", name: src, reason: "no card for this stuck source" }); continue; }
    const c = card(key);
    c.factor = 0;
    if (!c.stuck.includes(src)) c.stuck.push(src);
    for (const t of ["stuck", "disqualified"]) if (!c.source.includes(t)) c.source.push(t);
  }
  for (const [k, c] of Object.entries(cards)) {
    c.factor = r4(Math.min(1, Math.max(0, c.factor)));
    if (!(c.factor < 1)) delete cards[k];
  }
  return { cards, unmapped };
}

/** Pure: the cards with each mapped card's weight scaled by its factor (the others as they are; no factor, the same array). */
export function withQuorumDiscount(cards, factors) {
  const f = factors?.cards ?? {};
  if (!Array.isArray(cards) || !Object.keys(f).length) return cards;
  return cards.map((c) => (f[c?.key] && isNum(c.weight) ? { ...c, weight: r4(c.weight * f[c.key].factor), quorum_discount: f[c.key].factor } : c));
}

const slimQ = (q) => (q ? { score: q.score ?? null, bias: q.bias ?? null, long_share: q.long_share ?? null, short_share: q.short_share ?? null } : null);

/**
 * Pure: decision.quorum_discount. `cards`: the decision's cards before the discount; `today` / `on`: the quorum without and
 * with it; `replay`: { today, on } replayed stances (src/mss-witness.mjs replayStance, the decision's own checks). Price-free.
 */
export function quorumDiscountStamp({ mode, factors, cards = [], today = null, on = null, replay = null } = {}) {
  const byKey = new Map((Array.isArray(cards) ? cards : []).map((c) => [c?.key, c]));
  const list = Object.entries(factors?.cards ?? {}).map(([key, c]) => {
    const w = byKey.get(key)?.weight;
    return { key, weight_today: isNum(w) ? r4(w) : null, weight_on: isNum(w) ? r4(w * c.factor) : null, factor: c.factor, counts: byKey.has(key) ? byKey.get(key)?.quorum !== false : false, source: c.source, agents: c.agents, stuck: c.stuck };
  });
  const flip = (a, b) => (a == null || b == null ? null : a !== b);
  return {
    mode, version: QUORUM_DISCOUNT_VERSION, cards: list, unmapped: factors?.unmapped ?? [],
    quorum_today: slimQ(today), quorum_on: slimQ(on),
    replay: replay ? { today: replay.today?.stance ?? null, on: replay.on?.stance ?? null } : null,
    would_flip: {
      bias: flip(today?.bias, on?.bias),
      quorum_long: replay ? flip(replay.today?.quorum_long, replay.on?.quorum_long) : null,
      quorum_short: replay ? flip(replay.today?.quorum_short, replay.on?.quorum_short) : null,
      stance: replay ? flip(replay.today?.stance, replay.on?.stance) : null
    }
  };
}
