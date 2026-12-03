// Gating phase 2, PR-G2.2 (owner "Ok fase 2", relayed by the orchestrator 2026-12-02; phase2-proposal.md item 1): the
// owner writes a council knob directly (decision.min_confidence, decision.min_rrr.*, decision.quorum_min.*).
// - Store: the tuner's own document, `council-knobs:v1` live[knob], marked `by: "owner"`; every reader (knobValues,
//   readKnobOverrides) applies it as any live value. The tuner never rolls an owner value back nor overwrites it, and
//   re-reads the document before its daily write so an owner write made during its run wins.
// - Two steps: a preview (no write) carries the knob's shadow evidence over the tuner's learning window; the confirm
//   repeats `from` (the value the preview showed in force) and is refused as `stale` when it moved meanwhile.
// - Bounds: the registry's min/max/step; decision.min_confidence never below 0.40 unless CONFIDENCE_CALIBRATION_MODE
//   is `on` (record, the default, keeps the floor).
// - Revert, pre-registered: once 5 closed Omega trades since the write lost (the knob's mode; all modes for
//   min_confidence) while their net R is below 0, the value before the owner's returns (the tuner's prior or the code's),
//   with an Omega event and one Telegram line. Checked hourly on the ledger step.
import { knobById, knobValues, checkKnobValue, KNOBS_KEY, resetKnobCache } from "./council-knobs.mjs";
import { knobEvidence, loadKnobRows, KNOB_GATE } from "./council-knob-tuning.mjs";
import { calibrationMode } from "./confidence-calibration.mjs";
import { ownerCheck } from "./strategy-arm.mjs";
import { entryDecisionKeySql } from "./decision-key.mjs";

export const OWNER_KNOB_REVERT = Object.freeze({ losing_trades: 5, net_below_r: 0, max_trades: 500 });
export const OWNER_CONFIDENCE_FLOOR = 0.4;
export const OWNER_KNOB_IDS = Object.freeze(["decision.min_confidence", "decision.min_rrr.intraday", "decision.min_rrr.swing", "decision.quorum_min.scalp", "decision.quorum_min.intraday", "decision.quorum_min.swing"]);
const DAY = 86_400_000;
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r3 = (x) => (finite(x) ? Math.round(x * 1000) / 1000 : null);
const parse = (s) => { try { return typeof s === "string" ? JSON.parse(s) : (s ?? null); } catch { return null; } };
const emptyDoc = () => ({ version: 1, live: {}, held: {}, retired: [] });
const isoAt = (ms) => new Date(ms).toISOString();

/** The trading mode a knob belongs to (its id's last segment), or null for a knob of every mode. */
export const ownerKnobMode = (id) => /\.(scalp|intraday|swing)$/.exec(String(id ?? ""))?.[1] ?? null;
export const isOwnerEntry = (x) => x?.by === "owner";

/** The lowest value the owner may set: the registry's, raised to 0.40 for min_confidence unless the calibration is on. */
export function ownerKnobMin(id, env) {
  const k = knobById(id);
  if (!k) return null;
  if (id === "decision.min_confidence" && calibrationMode(env) !== "on") return Math.max(k.min, OWNER_CONFIDENCE_FLOOR);
  return k.min;
}

/** Pure: the owner's value checked against the registry and the floor. */
export function checkOwnerKnob(env, id, value, live = null) {
  if (!OWNER_KNOB_IDS.includes(String(id ?? ""))) return { ok: false, error: "unknown_knob" };
  const c = checkKnobValue(id, value, live);
  if (!c.ok) return { ok: false, error: /already/.test(c.error) ? "unchanged" : "invalid_value", detail: c.error };
  const min = ownerKnobMin(id, env);
  if (c.value < min - 1e-9) return { ok: false, error: "below_floor", detail: `${id} stays at ${min} or above while the confidence calibration is not on` };
  return c;
}

/** Pure: the revert verdict over the R of the closed trades since the owner's write. */
export function ownerRevertVerdict(rs, rule = OWNER_KNOB_REVERT) {
  const r = (Array.isArray(rs) ? rs : []).filter(finite);
  const losses = r.filter((x) => x < 0).length;
  const net = r.reduce((a, x) => a + x, 0);
  return { n: r.length, losses, net_r: r3(net), revert: losses >= rule.losing_trades && net < rule.net_below_r };
}

async function readDoc(kv) { return parse(await kv.get(KNOBS_KEY)) ?? emptyDoc(); }
async function writeDoc(kv, doc, now) { await kv.put(KNOBS_KEY, JSON.stringify({ ...doc, updated_ms: now })); resetKnobCache(); }
async function omegaEvent(db, now, actor, action, detail) {
  try { await db.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, ?, ?, ?)").bind(now, actor, action, JSON.stringify(detail)).run(); } catch { /* best effort */ }
}
const evidenceSummary = (ev) => (ev ? { changed: ev.changed, removed: ev.removed, added: ev.added, switched: ev.switched, mean_gain_r: ev.mean_gain_r, recent_gain_r: ev.recent_gain_r, bootstrap_low_r: ev.bootstrap_low_r, pass: ev.pass, reason: ev.reason } : null);
const signed = (x) => (finite(x) ? `${x > 0 ? "+" : ""}${x}R` : "n/a");

/** The Telegram line of an owner write or reset. */
export function ownerKnobLine({ knob, from, to, reset = false, evidence = null }) {
  const k = knobById(knob);
  const ev = evidence ? ` Shadow evidence: ${evidence.changed} changed decisions, ${signed(evidence.mean_gain_r)} each; the tuner's gate ${evidence.pass ? "passes" : "does not pass"} it.` : "";
  return reset
    ? `XAUUSD SYSTEM · Council knob ${k?.label ?? knob} (${knob}) reset by the owner: ${from} → ${to}.`
    : `XAUUSD SYSTEM · Council knob ${k?.label ?? knob} (${knob}) set by the owner: ${from} → ${to}.${ev} It goes back by itself after ${OWNER_KNOB_REVERT.losing_trades} losing trades while the net since then is below ${OWNER_KNOB_REVERT.net_below_r}R.`;
}

/** The Telegram line of an automatic revert. */
export function ownerKnobRevertLine({ knob, value, to, verdict }) {
  const k = knobById(knob);
  return `XAUUSD SYSTEM · Council knob ${k?.label ?? knob} (${knob}) back from the owner's ${value} to ${to}: ${verdict.losses} of the ${verdict.n} trades since the owner's value lost, net ${signed(verdict.net_r)}. The owner can set it again.`;
}

const inForceOf = (doc, id) => { const v = knobValues(doc)[id]; return finite(v) ? v : knobById(id)?.current ?? null; };

/**
 * The owner's write: { knob, value } previews (with the knob's shadow evidence), { knob, value, confirm: true, from }
 * writes, { knob, reset: true } returns the value before the owner's. The owner is checked here again.
 */
export async function setOwnerKnob(env, { knob, value, reset = false, confirm = false, from = null, actor_sub = null, now = Date.now(), send = null, rows = null } = {}) {
  if (ownerCheck(env, actor_sub) !== "owner") return { ok: false, error: "owner_only" };
  const id = String(knob ?? "");
  if (!OWNER_KNOB_IDS.includes(id) || !knobById(id)) return { ok: false, error: "unknown_knob" };
  const kv = env?.SIGNAL_CACHE, db = env?.DB;
  if (!kv?.get || !kv?.put || !db) return { ok: false, error: "unavailable" };
  try {
    const doc = await readDoc(kv);
    doc.live = doc.live ?? {};
    const current = inForceOf(doc, id);
    const entry = doc.live[id];
    if (reset === true) {
      if (!isOwnerEntry(entry)) return { ok: false, error: "not_owner_held" };
      if (entry.prior && finite(Number(entry.prior.value))) doc.live[id] = { ...entry.prior, since_ms: now };
      else delete doc.live[id];
      await writeDoc(kv, doc, now);
      const to = inForceOf(doc, id);
      await omegaEvent(db, now, "owner", "council_knob", { knob: id, from: current, to, reset: true });
      if (typeof send === "function") { try { await send(ownerKnobLine({ knob: id, from: current, to, reset: true })); } catch { /* best effort */ } }
      return { ok: true, changed: true, knob: knobState(doc, id) };
    }
    const c = checkOwnerKnob(env, id, value, knobValues(doc));
    if (!c.ok) return c;
    const evidence = knobEvidence(Array.isArray(rows) ? rows : await loadKnobRows(db, isoAt(now - KNOB_GATE.learn_days * DAY)), id, c.value);
    const preview = { knob: id, label: c.knob.label, unit: c.knob.unit, from: c.from, value: c.value, code: c.knob.current, min: ownerKnobMin(id, env), max: c.knob.max, step: c.knob.step, evidence: evidenceSummary(evidence), revert: { ...OWNER_KNOB_REVERT, mode: ownerKnobMode(id) ?? "all" } };
    if (confirm !== true) return { ok: true, confirm_required: true, preview };
    if (!(finite(Number(from)) && Math.abs(Number(from) - c.from) < 1e-9)) return { ok: false, error: "stale", preview };
    const prior = isOwnerEntry(entry) ? (entry.prior ?? null) : (entry ?? null);
    doc.live[id] = { value: c.value, from: c.from, by: "owner", since_ms: now, at: isoAt(now), prior, evidence: evidenceSummary(evidence) };
    await writeDoc(kv, doc, now);
    await omegaEvent(db, now, "owner", "council_knob", { knob: id, from: c.from, to: c.value, reset: false, evidence: evidenceSummary(evidence) });
    if (typeof send === "function") { try { await send(ownerKnobLine({ knob: id, from: c.from, to: c.value, evidence })); } catch { /* best effort */ } }
    return { ok: true, changed: true, knob: knobState(doc, id), preview };
  } catch (e) {
    return { ok: false, error: "unavailable", detail: String(e?.message ?? e).slice(0, 160) };
  }
}

/** Pure: one knob's state as the Gating page shows it. */
export function knobState(doc, id) {
  const k = knobById(id);
  const e = doc?.live?.[id];
  const owner = isOwnerEntry(e);
  return { id, value: inForceOf(doc, id), code: k?.current ?? null, set_by: owner ? "owner" : e ? "tuner" : null, since: finite(Number(e?.since_ms)) ? isoAt(Number(e.since_ms)) : null, ...(owner ? { from: e.from ?? null, revert: { ...OWNER_KNOB_REVERT, mode: ownerKnobMode(id) ?? "all" } } : {}) };
}

/** The knobs the owner holds, by id (empty when none or unreadable). */
export async function readOwnerKnobs(env) {
  try {
    const doc = parse(await env?.SIGNAL_CACHE?.get?.(KNOBS_KEY));
    return Object.fromEntries(Object.entries(doc?.live ?? {}).filter(([, e]) => isOwnerEntry(e)).map(([id]) => [id, knobState(doc, id)]));
  } catch { return {}; }
}

/** Read only: when each live knob value was set (owner or tuner), as ISO text; a knob without a live value is absent. */
export async function readKnobSince(env) {
  try {
    const doc = parse(await env?.SIGNAL_CACHE?.get?.(KNOBS_KEY));
    return Object.fromEntries(Object.entries(doc?.live ?? {}).filter(([, e]) => finite(Number(e?.since_ms))).map(([id, e]) => [id, isoAt(Number(e.since_ms))]));
  } catch { return {}; }
}

/** The closed Omega trades opened since `sinceMs` (one per decision), newest first; a mode narrows them. */
export async function ownerKnobTrades(db, { sinceMs = 0, mode = null, limit = OWNER_KNOB_REVERT.max_trades } = {}) {
  try {
    const rows = (await db.prepare(`SELECT l.candle_key AS k, l.r_omega AS r, MAX(i.created_ms) AS at FROM omega_intents i JOIN signal_ledger l ON l.candle_key = ${entryDecisionKeySql("i.payload")} WHERE i.kind IN ('open', 'place_limit') AND l.omega_status = 'closed' AND i.created_ms >= ? AND (? IS NULL OR l.trading_mode = ?) GROUP BY l.candle_key ORDER BY at DESC LIMIT ?`)
      .bind(finite(sinceMs) ? sinceMs : 0, mode, mode, limit).all()).results ?? [];
    return rows.map((x) => ({ key: x.k, r: Number(x.r), at: Number(x.at) })).filter((x) => finite(x.r));
  } catch { return []; }
}

/** Hourly: revert each owner value whose trades since the write meet the pre-registered rule. */
export async function runOwnerKnobRevert(env, { now = Date.now(), send = null } = {}) {
  const kv = env?.SIGNAL_CACHE, db = env?.DB;
  if (!kv?.get || !kv?.put || !db) return { status: "unavailable" };
  try {
    const doc = await readDoc(kv);
    const held = Object.entries(doc.live ?? {}).filter(([, e]) => isOwnerEntry(e));
    if (!held.length) return { status: "none" };
    const out = []; const reverts = [];
    for (const [id, e] of held) {
      const v = ownerRevertVerdict((await ownerKnobTrades(db, { sinceMs: Number(e.since_ms) || 0, mode: ownerKnobMode(id) })).map((x) => x.r));
      out.push({ knob: id, ...v });
      if (v.revert) reverts.push({ id, e, v });
    }
    if (!reverts.length) return { status: "kept", knobs: out };
    const fresh = await readDoc(kv);
    fresh.live = fresh.live ?? {};
    const done = [];
    for (const { id, e, v } of reverts) {
      const cur = fresh.live[id];
      if (!isOwnerEntry(cur) || Number(cur.since_ms) !== Number(e.since_ms)) continue;
      if (cur.prior && finite(Number(cur.prior.value))) fresh.live[id] = { ...cur.prior, since_ms: now };
      else delete fresh.live[id];
      fresh.owner_reverted = [...(fresh.owner_reverted ?? []), { knob: id, value: cur.value, to: inForceOf(fresh, id), at: isoAt(now), n: v.n, losses: v.losses, net_r: v.net_r }].slice(-20);
      done.push({ id, value: cur.value, to: inForceOf(fresh, id), v });
    }
    if (!done.length) return { status: "kept", knobs: out };
    await writeDoc(kv, fresh, now);
    for (const d of done) {
      await omegaEvent(db, now, "agent:knobs", "council_knob_reverted", { knob: d.id, from: d.value, to: d.to, n: d.v.n, losses: d.v.losses, net_r: d.v.net_r });
      if (typeof send === "function") { try { await send(ownerKnobRevertLine({ knob: d.id, value: d.value, to: d.to, verdict: d.v })); } catch { /* best effort */ } }
    }
    return { status: "reverted", knobs: out, reverted: done.map((d) => d.id) };
  } catch (e) {
    return { status: "failed", reason: String(e?.message ?? e).slice(0, 200) };
  }
}
