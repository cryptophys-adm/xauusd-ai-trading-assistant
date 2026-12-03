// MS3 (2026-12-03, record only): the shadow modes' full record. MS2 (src/mode-shadow.mjs) stores only the shadow modes
// that would TRADE, with the decided side's plans (mode_shadow_plans). A mode's WAITs and its guardrail checks were not
// stored, so a study (MODE-OPT-20261203) could not replay a loosened quorum_min or min_rrr for intraday, swing or range.
// Here, for every 15m decision and every mode not in force, one compact row whether or not it trades (D1
// mode_shadow_record): the mode, its stance and reason, and per side the guardrail check ids with pass or fail plus the
// numbers a replay needs to re-evaluate the mode's thresholds (the quorum's shares and score, the best reward-to-risk of
// the side's plan, the room measure), and what the agents' stage of decide() gave on that side at the code thresholds.
// No price: ratios, shares, R and check ids only. mode_shadow_plans keeps the trading rows' plans as before.
//
// Behind MS2's own switch, MODE_SHADOW_EVIDENCE (on by default; off: nothing computed or written, as MS2). Nothing here
// reaches the live decision, the council call, the EA signal, Omega or the mode selector's evidence: the selector
// (src/mode-selector.mjs) and the plan learner do not read this table. Pure helpers take the thresholds as arguments, so
// this module imports nothing from the Decision Engine.
import { modeShadowEvidence, ruleVersionOf } from "./mode-shadow.mjs";

export const MODE_SHADOW_RECORD_VERSION = 1;
export const MODE_SHADOW_RECORD_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS mode_shadow_record (
    decision_key TEXT NOT NULL, bar_close TEXT NOT NULL, mode TEXT NOT NULL, stance TEXT NOT NULL, reason TEXT,
    record_json TEXT NOT NULL, rule_version TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY (decision_key, mode)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_mode_shadow_record_close ON mode_shadow_record(bar_close)"
];
const ready = new WeakSet();
export async function ensureModeShadowRecordSchema(db) {
  if (!db || ready.has(db)) return;
  for (const sql of MODE_SHADOW_RECORD_SCHEMA_SQL) await db.prepare(sql).run();
  ready.add(db);
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const sideKey = (dir) => (dir > 0 ? "L" : "S");

/**
 * Pure: the compact checks of a side, in order: "id" passed, "!id" failed (decide()'s reason is the failed ids joined).
 */
export const packChecks = (checks) => (checks || []).map((c) => (c.pass ? c.id : `!${c.id}`));

/**
 * Pure: one side's part of the row. `g` the mode's guardrail side (guardrailsFor), `live` the live decision's side,
 * `room` the room measure of the bar ({ ra: the corridor between the key zones in 1H ranges, null without one }), `stage` what the
 * agents' stage of decide() gave on this side when its guardrails are taken as passed ("ok" or the failed check ids).
 */
export function sideRecord(g, { live = null, room = null, stage = null } = {}) {
  const plan = g?.plan ?? null;
  const out = { c: packChecks(g?.checks), lo: live?.allowed ? 1 : 0 };
  // The reward check's number: the best of TP1 and TP2 in R, as guardrailsFor reads it (scalp's own test is the nearest
  // key level, kept in the check; its R is recorded all the same).
  out.rr = plan ? Math.max(plan.rrr?.tp1 ?? 0, plan.rrr?.tp2 ?? 0) : null;
  if (room) { out.ra = r4(room.ra); if (g?.room_waived) out.rw = 1; }
  out.as = stage ?? null;
  return out;
}

/**
 * Pure: the row's record_json for one mode at one decision. `th` the mode's thresholds as the code ran them
 * ({ quorum_min, min_rrr, lean, target }), `room` the mode's room in 1H ranges (null when SQUEEZE_GUARD is off),
 * `floor` the confidence floor, `ask` the council's own stance ("BUY" | "SELL" | "WAIT"; null: no valid answer, the
 * fallback; "skipped": the council was not asked), `fb` the fallback's stance, `conf` the confidence decide() used,
 * `quorum` the live quorum (every mode's pass shares it), `sides` { L, S } from sideRecord. `rg` 0 when range waits
 * outside a ranging 1H regime (no pass ran).
 */
export function shadowRecordOf({ mode, th, room = null, floor, ask, fb = null, conf = null, quorum, sides = null, rg = 1 }) {
  const rec = { v: MODE_SHADOW_RECORD_VERSION, m: mode };
  if (!rg) return { ...rec, rg: 0 };
  Object.assign(rec, {
    th: { q: th.quorum_min, r: th.min_rrr, l: th.lean, n: th.target === "nearest" ? 1 : 0, ...(isNum(room) ? { room } : {}), f: floor },
    ask, ...(ask === null ? { fb } : {}), cf: conf,
    q: { l: quorum?.long_share ?? null, s: quorum?.short_share ?? null, sc: quorum?.score ?? null }
  });
  if (sides) { rec.L = sides.L; rec.S = sides.S; }
  return rec;
}

/**
 * Pure: a side's checks re-evaluated at thresholds `th` (the row's own by default) from the stored numbers: quorum
 * (share above quorum_min, or a lean of the score of at least `lean` with the larger share), reward (non-scalp: the best
 * R at least min_rrr; scalp: the nearest key level as recorded), room (no corridor, or at least `room` 1H ranges, or
 * waived). A check whose threshold is the stored one keeps its stored result unless `recompute` (the numbers are rounded
 * as recorded, so a tie could read otherwise); every other check is as stored. Returns [{ id, pass }] in order.
 */
export function replayChecks(rec, dirKey, th = null, { recompute = false } = {}) {
  const side = rec?.[dirKey];
  if (!side) return [];
  const t = { ...rec.th, ...(th || {}) };
  const dir = dirKey === "L" ? 1 : -1;
  const share = dir > 0 ? rec.q.l : rec.q.s, opposing = dir > 0 ? rec.q.s : rec.q.l;
  const same = (k) => !recompute && t[k] === rec.th[k];
  return side.c.map((s) => {
    const id = s.startsWith("!") ? s.slice(1) : s, stored = !s.startsWith("!");
    let pass = stored;
    if (id === "quorum" && !(same("q") && same("l"))) pass = share > t.q || (dir * (rec.q.sc ?? 0) >= t.l && share > opposing);
    else if (id === "reward" && !t.n && !same("r")) pass = isNum(side.rr) && side.rr >= t.r;
    else if (id === "room" && isNum(t.room) && !same("room")) pass = side.ra === null || side.ra === undefined || side.ra >= t.room || side.rw === 1;
    return { id, pass };
  });
}

/**
 * Pure: the stance a stored row gives at thresholds `th` (the row's own, the code's at the time, by default), as
 * shadowModeDecisions decides it: the council's BUY or SELL; on its WAIT the side this mode opens that the live gates had
 * closed (both: the quorum's lean); no answer: the fallback's stance; then the side's checks, the confidence floor and the
 * agents' stage on that side. Returns { stance, reason, side, known }. `known` is false when the agents' stage of the side
 * was not recorded (a side never offered), so the stance past the checks is an assumption (treated as WAIT).
 */
export function replayShadowStance(rec, th = null, opts = {}) {
  if (!rec || rec.rg === 0) return { stance: "WAIT", reason: "range_breakout", side: null, known: true };
  if (rec.ask === "skipped") return { stance: "WAIT", reason: "council_skipped", side: null, known: true };
  const t = { ...rec.th, ...(th || {}) };
  const checks = { L: replayChecks(rec, "L", t, opts), S: replayChecks(rec, "S", t, opts) };
  const allowed = (k) => checks[k].length > 0 && checks[k].every((c) => c.pass);
  let dir = rec.ask === "BUY" ? 1 : rec.ask === "SELL" ? -1 : 0;
  if (rec.ask === "WAIT") {
    const open = [[1, "L"], [-1, "S"]].filter(([, k]) => allowed(k) && !rec[k]?.lo).map(([d]) => d);
    dir = open.length === 1 ? open[0] : open.length === 2 ? Math.sign(rec.q.sc ?? 0) : 0;
  } else if (rec.ask === null) dir = rec.fb === "BUY" ? 1 : rec.fb === "SELL" ? -1 : 0;
  if (!dir) return { stance: "WAIT", reason: null, side: null, known: true };
  const k = sideKey(dir);
  const want = dir > 0 ? "BUY" : "SELL";
  if (!allowed(k)) return { stance: "WAIT", reason: checks[k].filter((c) => !c.pass).map((c) => c.id).join(","), side: k, known: true };
  if (!((rec.cf ?? 0) >= (t.f ?? 0))) return { stance: "WAIT", reason: "confidence", side: k, known: true };
  const as = rec[k]?.as;
  if (as === null || as === undefined) return { stance: "WAIT", reason: "agents_unknown", side: k, known: false };
  return as === "ok" ? { stance: want, reason: null, side: k, known: true } : { stance: "WAIT", reason: as, side: k, known: true };
}

/**
 * Writes one row per shadow mode (`rows` from shadowModeDecisions with `full`: each carries `record`) for one decision.
 * INSERT OR IGNORE, one batch. MODE_SHADOW_EVIDENCE "off": nothing. Never throws; returns the rows written.
 */
export async function writeShadowRecords(env, { record, rows, now = Date.now() }) {
  const db = env?.DB;
  if (!db || modeShadowEvidence(env) === "off") return 0;
  const full = (rows || []).filter((r) => r?.record && r.mode);
  if (!full.length) return 0;
  try {
    await ensureModeShadowRecordSchema(db);
    const rv = ruleVersionOf(env), at = new Date(now).toISOString();
    const st = full.map((r) => db.prepare("INSERT OR IGNORE INTO mode_shadow_record (decision_key, bar_close, mode, stance, reason, record_json, rule_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(record.decision_key, record.bar_close, r.mode, r.stance, r.reason ?? null, JSON.stringify(r.record), rv, at));
    if (typeof db.batch === "function") await db.batch(st); else for (const s of st) await s.run();
    return full.length;
  } catch { return 0; }
}

/** The retention, as MS2's: rows older than 90 days by their bar close, at most 5000 a run, oldest first. Never throws. */
export const MODE_SHADOW_RECORD_KEEP_DAYS = 90;
export const MODE_SHADOW_RECORD_PRUNE_MAX = 5000;
export async function pruneModeShadowRecords(env, { now = Date.now(), days = MODE_SHADOW_RECORD_KEEP_DAYS, max = MODE_SHADOW_RECORD_PRUNE_MAX } = {}) {
  const db = env?.DB;
  if (!db) return { status: "unavailable" };
  try {
    await ensureModeShadowRecordSchema(db);
    const cutoff = new Date(now - days * 86_400_000).toISOString();
    const r = await db.prepare("DELETE FROM mode_shadow_record WHERE rowid IN (SELECT rowid FROM mode_shadow_record WHERE bar_close < ? ORDER BY bar_close LIMIT ?)").bind(cutoff, max).run();
    return { status: "ok", pruned: Number(r?.meta?.changes ?? 0) };
  } catch (e) { return { status: "failed", error: e instanceof Error ? e.message : String(e) }; }
}
