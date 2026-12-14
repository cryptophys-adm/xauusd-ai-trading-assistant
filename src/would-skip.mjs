// would_skip (orchestrator 2026-12-11, from the call-frequency study: "approved as record-only ... on the existing room-run
// and decision trace, with no new binding, no model call and no behaviour change"). Each candidate skip rule is stamped,
// never applied, so it can be scored after ~10 trading days: on a bar a rule would have skipped, was the real output or
// the carried one closer to the outcome? No rule ships before that scoring.
//
//   B  the War Room every 30 minutes instead of 15: the bars closing at :15 and :45 would not run; the previous run's
//      conclusion would stand.
//   C  the War Room's conclusion carried forward when its live openings' majority stance and majority bias are the
//      previous bar's (an unchanged majority: the moderator would not be asked).
//   D  the council skipped when the quorum's bias, its lean bucket (0.2 wide) and both sides' allowed flags are the
//      previous council bar's; the previous answer would stand. Not recommended (the study: ~30% of such bars still
//      changed, most of them stance flips); stamped so that can be judged.
//
// Where: B and C on the War Room's run document (room_runs.body_json.would_skip, written by the hourly derive pass from
// the stored messages); D on the decision record (decision.would_skip), only when the previous decision is a council
// decision of the bar 15 minutes before. Both carry `changed` (did the real output differ from the carried one) and
// `carried` (what a skip would have kept). Pure, price-free. No switch, no binding, no model call; the decision engine
// and room runs are outside ENGINE_CODE (src/ledger-omega4.mjs), so the hashes stay.

export const WOULD_SKIP_VERSION = "would-skip.v1";
export const WOULD_SKIP_RULES = Object.freeze({
  B: "warroom_every_30m",
  C: "warroom_carry_when_opening_majority_unchanged",
  D: "council_skip_when_quorum_unchanged"
});
/** D's lean bucket width (the study's). */
export const LEAN_BUCKET = 0.2;
const M15 = 900_000;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const parse = (t, f = null) => { try { return t ? JSON.parse(t) : f; } catch { return f; } };

/** Pure: the lean's bucket (floor of score / 0.2); null without a score. */
export function leanBucket(score) {
  return isNum(score) ? Math.floor(Math.round((score / LEAN_BUCKET) * 1e6) / 1e6) : null;
}

/** Pure: the value most of `values` take (ties and an empty list: null). */
function majority(values) {
  const counts = new Map();
  for (const v of values) if (v != null) counts.set(v, (counts.get(v) || 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length || (ranked[1] && ranked[1][1] === ranked[0][1])) return null;
  return ranked[0][0];
}

/** Pure: a run document's live openings (step open:<agent>, status ok): their majority stance and majority bias, and how many. */
export function openingMajority(doc) {
  const opens = (doc?.body?.steps || []).filter((s) => String(s?.step || "").startsWith("open:") && s.status === "ok");
  return {
    n: opens.length,
    stance: majority(opens.map((s) => s.stance ?? null)),
    bias: majority(opens.map((s) => parse(s.body_json, {})?.bias ?? null))
  };
}

/**
 * Pure: B and C on a War Room run document against the run of the bar before (`prev`, null when there is none). B needs
 * no previous run to say whether it would skip; its `carried` does. C needs both majorities known on both bars.
 */
export function roomWouldSkip(doc, prev = null) {
  if (doc?.room !== "warroom") return null;
  const closeMs = Date.parse(doc.bar_close);
  if (!Number.isFinite(closeMs)) return null;
  const minute = new Date(closeMs).getUTCMinutes();
  const usable = prev && prev.room === "warroom" && Date.parse(prev.bar_close) === closeMs - M15 && prev.status === "concluded";
  const now = openingMajority(doc), before = usable ? openingMajority(prev) : null;
  const known = (m) => m && m.stance != null && m.bias != null;
  const sameMajority = Boolean(known(now) && known(before) && now.stance === before.stance && now.bias === before.bias);
  const carried = usable ? { stance: prev.stance ?? null, bias: prev.bias ?? null } : null;
  return {
    version: WOULD_SKIP_VERSION,
    prev_run_id: usable ? prev.run_id ?? null : null,
    B: { rule: WOULD_SKIP_RULES.B, would_skip: minute === 15 || minute === 45 },
    C: { rule: WOULD_SKIP_RULES.C, would_skip: sameMajority, opening: { stance: now.stance, bias: now.bias, n: now.n }, prev_opening: before ? { stance: before.stance, bias: before.bias, n: before.n } : null },
    carried,
    changed: carried ? { stance: (doc.stance ?? null) !== carried.stance, bias: (doc.bias ?? null) !== carried.bias } : null
  };
}

/**
 * Pure: D on a decision against the previous decision. null unless this decision is the council's and the previous one is
 * the council's decision of the bar 15 minutes before (so no stamp on the first council bar after a gap or a skip).
 */
export function councilWouldSkip({ key, barClose, source, stance, bias, quorum, allowed, previous }) {
  if (source !== "council" || !previous || previous.source !== "council" || previous.decision_key === key) return null;
  if (Date.parse(barClose) - Date.parse(previous.bar_close) !== M15) return null;
  const pq = previous.quorum || {}, pg = previous.guardrails || {};
  const same = {
    bias: (quorum?.bias ?? null) === (pq.bias ?? null),
    lean_bucket: leanBucket(quorum?.score) != null && leanBucket(quorum?.score) === leanBucket(pq.score),
    long_allowed: Boolean(allowed?.long) === Boolean(pg.long?.allowed),
    short_allowed: Boolean(allowed?.short) === Boolean(pg.short?.allowed)
  };
  const carried = { stance: previous.stance ?? null, bias: previous.bias ?? null };
  return {
    version: WOULD_SKIP_VERSION, rule: WOULD_SKIP_RULES.D, prev_key: previous.decision_key ?? null,
    would_skip: Object.values(same).every(Boolean), same,
    lean_bucket: { now: leanBucket(quorum?.score), prev: leanBucket(pq.score) },
    carried, changed: { stance: (stance ?? null) !== carried.stance, bias: (bias ?? null) !== carried.bias }
  };
}
