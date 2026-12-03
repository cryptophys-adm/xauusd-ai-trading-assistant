// Gating phase 2, PR-G2.3 (owner "Ok fase 2", relayed by the orchestrator 2026-12-02; phase2-proposal.md item 4): the
// owner pins the room guardrail's value per trading mode (src/room-tuning.mjs), inside the learner's own bounds
// (ROOM_MIN to ROOM_MAX, 0.5 to 1.5 times the 1H average range), in steps of ROOM_PIN_STEP.
// - Store: the learner's own row (D1 room_tuning_state): `active` is the pin, `source_json` { pinned: "owner", learner,
//   learner_previous, learner_source } keeps the learner's value so an unpin returns it. activeRoom reports
//   "owner_pinned"; applyRoomTuning pauses that mode (no rollback, no activation) while its replay keeps scoring the
//   arms around the pin, so the Gating page shows the learner's last value beside the pin.
// - Two steps, as the council knobs (PR-G2.2): { mode, value } previews with the learner's value and its replay of that
//   mode; { mode, value, confirm: true, from } writes and is refused as `stale` when the value in force moved meanwhile;
//   { mode, reset: true } unpins.
// - ROOM_TUNING_MODE "default" (every mode frozen at 1) refuses a pin: the freeze wins.
// - Audit: an omega_events row (`room_pin`, actor owner) and one Telegram line per pin and unpin. No era: the decisions
//   already record the room they asked for (room_atr); no engine hash moves.
import { ROOM_MODES, ROOM_MIN, ROOM_MAX, ROOM_DEFAULT, roomTuningState, roomTuningFrozen, roomPinned, writeRoomState, clampRoom, readRoomTuning } from "./room-tuning.mjs";
import { ownerCheck } from "./strategy-arm.mjs";

export const ROOM_PIN_STEP = 0.05;
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r2 = (x) => Math.round(x * 100) / 100;
const parse = (s) => { try { return typeof s === "string" ? JSON.parse(s) : null; } catch { return null; } };

/** Pure: the owner's value checked against the bounds and the step (never clamped: a value outside is refused). */
export function checkRoomPin(mode, value) {
  const m = String(mode ?? "").trim().toLowerCase();
  if (!ROOM_MODES.includes(m)) return { ok: false, error: "unknown_mode" };
  const v = typeof value === "number" ? value : NaN;
  if (!Number.isFinite(v)) return { ok: false, error: "invalid_value", detail: "a number of 1H average ranges" };
  const stepped = r2(Math.round(v / ROOM_PIN_STEP) * ROOM_PIN_STEP);
  if (Math.abs(stepped - v) > 1e-9) return { ok: false, error: "invalid_value", detail: `in steps of ${ROOM_PIN_STEP}` };
  if (stepped < ROOM_MIN - 1e-9 || stepped > ROOM_MAX + 1e-9) return { ok: false, error: "invalid_value", detail: `${ROOM_MIN} to ${ROOM_MAX} times the 1H average range` };
  return { ok: true, mode: m, value: stepped };
}

async function omegaEvent(db, now, detail) {
  try { await db.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, ?, ?, ?)").bind(now, "owner", "room_pin", JSON.stringify(detail)).run(); } catch { /* best effort */ }
}

/** The Telegram line of a pin or an unpin (plain words, no price). */
export function roomPinLine({ mode, from, to, learner, reset = false }) {
  return reset
    ? `XAUUSD SYSTEM · Room guardrail (${mode}) unpinned by the owner: back to the learner's ${to} times the 1H average range (was ${from}). The learner adjusts it again.`
    : `XAUUSD SYSTEM · Room guardrail (${mode}) pinned by the owner at ${to} times the 1H average range (was ${from}; the learner's value ${learner}). The learner pauses for this mode until the owner unpins it.`;
}

/** Pure: the learner's replay of one mode as the preview shows it (values, counts and accuracies only). */
export function roomPinEvidence(replay, mode, value) {
  const m = replay?.modes?.[mode];
  if (!m) return null;
  const arm = (replay.candidates || []).find((c) => c.mode === mode && c.value === value);
  return {
    active: m.active, decisions: m.decisions, scored: m.scored, accuracy: m.accuracy, entries_taken: m.entries_taken,
    arm: arm ? { value: arm.value, verdict: arm.verdict, accuracy: arm.accuracy, control_accuracy: arm.control_accuracy, same_decisions: arm.same_decisions, differing_decisions: arm.differing_decisions } : null
  };
}

/** Pure: one mode's pin state from its learner state. */
export function roomPinState(state) {
  const pinned = roomPinned(state);
  return { mode: state?.mode ?? null, value: finite(state?.active) ? state.active : ROOM_DEFAULT, pinned, learner: pinned ? (clampRoom(state.source.learner) ?? ROOM_DEFAULT) : (finite(state?.active) ? state.active : ROOM_DEFAULT), since: pinned ? (state.activated_at ?? null) : null };
}

/**
 * The owner's pin: { mode, value } previews, { mode, value, confirm: true, from } writes, { mode, reset: true } unpins.
 * The owner is checked here again.
 */
export async function setRoomPin(env, { mode, value, reset = false, confirm = false, from = null, actor_sub = null, now = Date.now(), send = null, replay = null } = {}) {
  if (ownerCheck(env, actor_sub) !== "owner") return { ok: false, error: "owner_only" };
  const m = String(mode ?? "").trim().toLowerCase();
  if (!ROOM_MODES.includes(m)) return { ok: false, error: "unknown_mode" };
  if (!env?.DB) return { ok: false, error: "unavailable" };
  if (roomTuningFrozen(env)) return { ok: false, error: "room_tuning_frozen", detail: "ROOM_TUNING_MODE is default: every mode holds 1" };
  try {
    const state = (await roomTuningState(env, { now, useCache: false }))[m];
    const pinned = roomPinned(state);
    const current = state.active;
    if (reset === true) {
      if (!pinned) return { ok: false, error: "not_pinned" };
      const learner = clampRoom(state.source.learner) ?? ROOM_DEFAULT;
      await writeRoomState(env, m, { active: learner, previous: clampRoom(state.source.learner_previous), source: state.source.learner_source ?? null, event: { kind: "owner_unpinned", from: current, reason: "the owner unpinned the mode" }, now });
      await omegaEvent(env.DB, now, { mode: m, from: current, to: learner, reset: true });
      if (typeof send === "function") { try { await send(roomPinLine({ mode: m, from: current, to: learner, reset: true })); } catch { /* best effort */ } }
      return { ok: true, changed: true, room: roomPinState((await roomTuningState(env, { now, useCache: false }))[m]) };
    }
    const c = checkRoomPin(m, value);
    if (!c.ok) return c;
    if (pinned && Math.abs(c.value - current) < 1e-9) return { ok: false, error: "unchanged", detail: `${m} is pinned at ${current} already` };
    const learner = pinned ? (clampRoom(state.source.learner) ?? ROOM_DEFAULT) : current;
    let rep = replay;
    if (!rep) { try { rep = await readRoomTuning(env, { now }); } catch { rep = null; } }
    const preview = { mode: m, from: current, value: c.value, learner, pinned, min: ROOM_MIN, max: ROOM_MAX, step: ROOM_PIN_STEP, unit: "x 1H average range", evidence: roomPinEvidence(rep, m, c.value) };
    if (confirm !== true) return { ok: true, confirm_required: true, preview };
    if (!(from !== null && finite(Number(from)) && Math.abs(Number(from) - current) < 1e-9)) return { ok: false, error: "stale", preview };
    const source = pinned
      ? { ...state.source, since: new Date(now).toISOString() }
      : { pinned: "owner", by: "owner", since: new Date(now).toISOString(), learner: current, learner_previous: state.previous ?? null, learner_source: state.source ?? null };
    await writeRoomState(env, m, { active: c.value, previous: state.previous ?? null, source, event: { kind: "owner_pinned", from: current, reason: "the owner pinned the mode" }, now });
    await omegaEvent(env.DB, now, { mode: m, from: current, to: c.value, learner, reset: false, evidence: preview.evidence });
    if (typeof send === "function") { try { await send(roomPinLine({ mode: m, from: current, to: c.value, learner })); } catch { /* best effort */ } }
    return { ok: true, changed: true, room: roomPinState((await roomTuningState(env, { now, useCache: false }))[m]), preview };
  } catch (e) {
    return { ok: false, error: "unavailable", detail: String(e?.message ?? e).slice(0, 160) };
  }
}

/**
 * Every mode's room for the Gating page, SELECT only (the page's read-only env refuses the learner's schema write):
 * { [mode]: { value, source: "default" | "auto_tuned" | "owner_pinned" | "frozen", learner, since } }. Never throws.
 */
export async function readRoomPins(env) {
  const frozen = roomTuningFrozen(env);
  const out = Object.fromEntries(ROOM_MODES.map((m) => [m, { value: ROOM_DEFAULT, source: frozen ? "frozen" : "default", learner: ROOM_DEFAULT, since: null }]));
  if (frozen || !env?.DB) return out;
  try {
    const rows = (await env.DB.prepare("SELECT mode, active, source_json, activated_at FROM room_tuning_state").all()).results ?? [];
    for (const r of rows) {
      if (!ROOM_MODES.includes(r.mode)) continue;
      const active = clampRoom(r.active);
      if (active === null) continue;
      const src = parse(r.source_json);
      const pinned = src?.pinned === "owner";
      out[r.mode] = pinned
        ? { value: active, source: "owner_pinned", learner: clampRoom(src.learner) ?? ROOM_DEFAULT, since: r.activated_at ?? null }
        : { value: active, source: active !== ROOM_DEFAULT ? "auto_tuned" : "default", learner: active, since: active !== ROOM_DEFAULT ? (r.activated_at ?? null) : null };
    }
  } catch { /* the defaults */ }
  return out;
}
