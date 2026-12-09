// Room run documents, ADR-0015 phase 2a, in shadow (owner 2026-11-15: "setuju semuanya", item c;
// docs/RFC_ROOM_CELLS.md §4-§5). Once an hour the concluded runs of the 15m War Room and the 1H/4H/D1 rooms are
// derived from their stored messages into one D1 row each (room_runs: queryable columns plus a JSON body with
// every agent's final position and the conclusion). An hourly comparison checks that the statements outcome scoring
// builds from them equal the ones it reads from agent_thread_messages (room_runs_compare, GET /api/room-runs/status).
// P2b reader 1 (owner 2026-11-16): outcome scoring reads its room statements from these documents (docStatements,
// ROOM_RUNS_READ); the other readers still read the messages, and no room changes.
// The full transcript (R2, transcript_key) is added once the bucket is bound; until then transcript_key is null.
import { agentStatements } from "./outcome-scoring.mjs";
import { warRoomThreadIds } from "./thread-windows.mjs";

// v2 (owner 2026-11-16, "lanjutkan semua pembaca ke room_runs"): the document also carries every step of its run as
// stored (all columns, ordered by id), so each reader can rebuild the exact message rows (docRows) it reads today.
export const RUN_DOC_VERSION = "cryptophys.room-run.v2";
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** The rooms derived in this phase: the thread(s), its timeframe, and the bar length. */
export const RUN_ROOMS = Object.freeze({
  warroom: { timeframe: "15", ms: 900_000 },
  "tf:H1": { timeframe: "60", ms: HOUR_MS },
  "tf:H4": { timeframe: "240", ms: 4 * HOUR_MS },
  "tf:D1": { timeframe: "1D", ms: DAY_MS }
});
/** Runs derived per hourly pass, at most (a backlog drains over several hours). */
export const MAX_RUNS_PER_PASS = 200;
/** How far back a pass looks for concluded runs. */
export const DERIVE_WINDOW_MS = 2 * DAY_MS;
/** The one-time backfill (and v1 → v2 upgrade) looks this far back, hourly, until a pass finds nothing left. */
export const BACKFILL_WINDOW_MS = 58 * DAY_MS; // within warRoomThreadIds' 62 daily threads

export function roomRunsEnabled(env) {
  return String(env?.ROOM_RUNS_SHADOW ?? "off").trim().toLowerCase() === "on";
}

/**
 * ADR-0015 P2b, reader 1 (owner 2026-11-16: "tidak perlu menunggu, langsung pindah ke room_runs"): outcome scoring
 * reads its room statements from the run documents. Needs the documents to be derived (ROOM_RUNS_SHADOW on);
 * ROOM_RUNS_READ "off" returns scoring to agent_thread_messages (the rollback flag).
 */
export function roomRunsReadEnabled(env) {
  return roomRunsEnabled(env) && String(env?.ROOM_RUNS_READ ?? "off").trim().toLowerCase() === "on";
}
/** The room whose run documents hold a scored timeframe's statements. */
export const ROOM_OF_TIMEFRAME = Object.freeze({ "15": "warroom", "60": "tf:H1", "240": "tf:H4", "1D": "tf:D1" });

export const ROOM_RUNS_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS room_runs (
  room TEXT NOT NULL,
  run_id TEXT NOT NULL,
  timeframe TEXT,
  candle_key TEXT,
  bar_close TEXT,
  status TEXT NOT NULL,
  stance TEXT,
  bias TEXT,
  confidence REAL,
  agents_heard INTEGER NOT NULL DEFAULT 0,
  agents_failed INTEGER NOT NULL DEFAULT 0,
  shadow_seats INTEGER NOT NULL DEFAULT 0,
  model_calls INTEGER NOT NULL DEFAULT 0,
  fallbacks INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER,
  opened_at TEXT,
  concluded_at TEXT,
  transcript_key TEXT,
  doc_version TEXT NOT NULL,
  body_json TEXT NOT NULL,
  derived_at TEXT NOT NULL,
  PRIMARY KEY (room, run_id)
)`,
  "CREATE INDEX IF NOT EXISTS idx_room_runs_bar ON room_runs(room, bar_close)",
  "CREATE INDEX IF NOT EXISTS idx_room_runs_candle ON room_runs(candle_key)",
  `CREATE TABLE IF NOT EXISTS room_runs_compare (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  checked_at TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  keys INTEGER NOT NULL,
  equal INTEGER NOT NULL,
  missing INTEGER NOT NULL,
  mismatched INTEGER NOT NULL,
  sample_json TEXT
)`,
  "CREATE INDEX IF NOT EXISTS idx_room_runs_compare_at ON room_runs_compare(timeframe, checked_at)",
  "CREATE TABLE IF NOT EXISTS room_runs_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)"
];
let schemaReady = false;
export async function ensureRoomRunsSchema(db) {
  if (schemaReady) return;
  for (const sql of ROOM_RUNS_SCHEMA_SQL) await db.prepare(sql).run();
  schemaReady = true;
}
export function resetRoomRunsSchemaCacheForTests() { schemaReady = false; }

const parse = (t, f = null) => { try { return t ? JSON.parse(t) : f; } catch { return f; } };
const roomOf = (threadId) => (String(threadId).startsWith("warroom:") ? "warroom" : String(threadId));
const isSeat = (step) => step.startsWith("open:") || step.startsWith("debate:") || step.startsWith("shadow:");

/**
 * Pure: one run's document from its stored messages (rows of one thread and run_id). Each agent's final position
 * follows outcome scoring's rule: its debate answer, else its opening (or its shadow answer); the moderator's is
 * the conclusion. Returns null for a run without a conclusion row.
 */
export function buildRunDoc(rows, { threadId, runId }) {
  const room = roomOf(threadId);
  const spec = RUN_ROOMS[room];
  const conclusion = rows.find((r) => r.step === "conclusion");
  if (!spec || !conclusion) return null;
  const brief = rows.find((r) => r.step === "brief");
  const briefBody = parse(brief?.body_json, {}) || {};
  const barClose = conclusion.bar_time ?? brief?.bar_time ?? null;
  const candleKey = room === "warroom"
    ? (Number.isFinite(Date.parse(barClose)) ? `OANDA:XAUUSD:15:${Date.parse(barClose) - spec.ms}` : null)
    : (briefBody.candle_key ?? null);
  const agents = new Map();
  for (const r of rows.filter((x) => isSeat(x.step))) {
    const agent = String(r.agent);
    const prior = agents.get(agent);
    if (r.status !== "ok") { if (!prior) agents.set(agent, { agent, seat: r.step.startsWith("shadow:") ? "shadow" : "live", status: r.status, step: r.step }); continue; }
    if (prior?.status === "ok" && !r.step.startsWith("debate:")) continue;
    const body = parse(r.body_json, {}) || {};
    agents.set(agent, { agent, seat: r.step.startsWith("shadow:") ? "shadow" : "live", status: "ok", step: r.step, stance: r.stance ?? null, bias: body.bias ?? null, confidence: r.confidence ?? null, metrics: body.metrics ?? null, model: r.model ?? null, fallback_used: Number(r.fallback_used) === 1 });
  }
  const list = [...agents.values()].sort((a, b) => a.agent.localeCompare(b.agent));
  const cbody = parse(conclusion.body_json, {}) || {};
  const calls = rows.filter((r) => r.model);
  const ts = rows.map((r) => r.ts).filter(Boolean).sort();
  return {
    room, run_id: runId, timeframe: spec.timeframe, candle_key: candleKey, bar_close: barClose,
    status: conclusion.status === "ok" ? "concluded" : "failed",
    stance: conclusion.status === "ok" ? conclusion.stance ?? null : null, bias: conclusion.status === "ok" ? cbody.bias ?? null : null,
    confidence: conclusion.status === "ok" ? conclusion.confidence ?? null : null,
    agents_heard: list.filter((a) => a.status === "ok" && a.seat === "live").length,
    agents_failed: list.filter((a) => a.status !== "ok").length,
    shadow_seats: list.filter((a) => a.seat === "shadow").length,
    model_calls: calls.length, fallbacks: calls.filter((r) => Number(r.fallback_used) === 1).length,
    tokens: calls.reduce((s, r) => s + (Number(r.usage_tokens) || 0), 0) || null,
    opened_at: ts[0] ?? null, concluded_at: conclusion.ts ?? null, transcript_key: null, doc_version: RUN_DOC_VERSION,
    body: {
      conclusion: conclusion.status === "ok" ? { stance: conclusion.stance ?? null, confidence: conclusion.confidence ?? null, summary: cbody.summary ?? null, reasons: cbody.reasons ?? [], dissent: cbody.dissent ?? [], metrics: cbody.metrics ?? null } : null,
      agents: list,
      brief: { candle_key: briefBody.candle_key ?? candleKey, roster: Array.isArray(briefBody.roster) ? briefBody.roster : null },
      thread_id: threadId,
      steps: [...rows].sort((a, b) => Number(a.id) - Number(b.id)).map((r) => {
        const step = {};
        for (const c of STEP_COLUMNS) step[c] = r[c] ?? null;
        return step;
      })
    }
  };
}

/** The stored columns of a message kept in a v2 document's steps (thread_id and run_id come from the document). */
export const STEP_COLUMNS = Object.freeze(["id", "step", "parent_id", "agent", "bar_time", "ts", "stance", "confidence", "body_json", "refs_json", "model", "status", "latency_ms", "fallback_used", "usage_tokens"]);

/**
 * Pure: a v2 document's message rows, exactly as agent_thread_messages stores them (every column, ordered by id), so
 * a reader that moves to room_runs runs its own logic unchanged. A v1 document (no steps) gives null.
 */
export function docRows(doc) {
  const body = doc?.body ?? parse(doc?.body_json, null);
  if (!body || !Array.isArray(body.steps) || !body.thread_id) return null;
  return body.steps.map((st) => ({ thread_id: body.thread_id, run_id: doc.run_id, ...st }));
}

/**
 * Pure: the statements outcome scoring reads (agentStatements' shape), from run documents. Per key (the 15m bar
 * close, or the candle key), each agent's final position of the latest run that has it; the moderator's is the
 * conclusion.
 */
export function statementsFromDocs(docs) {
  const byKey = new Map();
  for (const d of [...docs].sort((a, b) => String(a.run_id).localeCompare(String(b.run_id)))) {
    if (d.status !== "concluded" && !(d.body?.agents || []).some((a) => a.status === "ok")) continue;
    const key = d.timeframe === "15" ? d.bar_close : d.candle_key;
    if (!key) continue;
    const list = byKey.get(key) || new Map();
    for (const a of d.body?.agents || []) {
      if (a.status !== "ok" || !a.stance) continue;
      list.set(a.agent, { subject: "agent:" + a.agent, source: a.seat === "shadow" ? "room_shadow" : "room", stance: a.stance, confidence: a.confidence ?? null });
    }
    if (d.body?.conclusion?.stance) list.set("moderator", { subject: "agent:moderator", source: "room", stance: d.body.conclusion.stance, confidence: d.body.conclusion.confidence ?? null });
    byKey.set(key, list);
  }
  return new Map([...byKey].map(([k, m]) => [k, [...m.values()]]));
}

/**
 * P2b reader: the statements of a timeframe's room from its run documents, in agentStatements' shape. First derives
 * the runs concluded since the last hourly pass, so scoring never waits for it. Bars that closed before the derive
 * window (the documents start there) come from `older` (the messages path), only when the window asks for them.
 * Returns null when the documents cannot be read (table absent): the caller keeps the messages path.
 */
export async function docStatements(env, timeframe, sinceIso, { now = Date.now(), older = null } = {}) {
  const room = ROOM_OF_TIMEFRAME[timeframe];
  const db = env?.DB;
  if (!room || !db) return null;
  try {
    await deriveRoomRuns(env, { now });
    const spec = RUN_ROOMS[room];
    const floor = new Date(Date.parse(sinceIso) - (room === "warroom" ? 0 : spec.ms + DAY_MS)).toISOString();
    const rows = (await db.prepare("SELECT run_id, timeframe, candle_key, bar_close, status, body_json FROM room_runs WHERE room = ? AND bar_close >= ?").bind(room, floor).all()).results || [];
    const map = statementsFromDocs(rows.map((r) => ({ ...r, body: parse(r.body_json, {}) })));
    const coverage = now - DERIVE_WINDOW_MS;
    if (typeof older === "function" && Date.parse(sinceIso) < coverage) {
      for (const [key, list] of await older()) {
        if (!map.has(key) && closeOfKey(key, room === "warroom" ? 0 : spec.ms) < coverage) map.set(key, list);
      }
    }
    return map;
  } catch {
    return null;
  }
}

/**
 * P2b readers 2-6 (owner 2026-11-16): whether a reader reads the documents. ROOM_RUNS_READERS lists the readers that
 * do, comma-separated (replay, compliance, allocation, cards, kernel); removing a name is that reader's rollback. One
 * list var instead of one flag per reader keeps the Worker under Cloudflare's 128 text bindings (owner 2026-12-09).
 * A per-reader ROOM_RUNS_READ_<READER> ("on" / "off"), when set, still wins over the list. Every reader needs the
 * documents to be derived (ROOM_RUNS_SHADOW).
 */
export function roomRunsReaderEnabled(env, reader) {
  if (!roomRunsEnabled(env)) return false;
  const name = String(reader).trim().toLowerCase();
  const own = env?.["ROOM_RUNS_READ_" + name.toUpperCase()];
  if (own != null && String(own).trim() !== "") return String(own).trim().toLowerCase() === "on";
  return String(env?.ROOM_RUNS_READERS ?? "").split(",").map((r) => r.trim().toLowerCase()).includes(name);
}

/**
 * P2b readers 2-6: whether the documents can stand in for the messages now. Derives the runs concluded since the last
 * pass, then requires the one-time backfill of the current version to be done and no document of an older version.
 */
export async function docsReady(env, { now = Date.now() } = {}) {
  const db = env?.DB;
  if (!db) return false;
  try {
    await deriveRoomRuns(env, { now });
    const done = await db.prepare("SELECT value FROM room_runs_meta WHERE key = ?").bind("backfill:" + RUN_DOC_VERSION).first();
    if (!done) return false;
    const old = await db.prepare("SELECT COUNT(*) AS n FROM room_runs WHERE doc_version != ?").bind(RUN_DOC_VERSION).first();
    return !(Number(old?.n) > 0);
  } catch {
    return false;
  }
}
/** The rooms that have run documents, as a SQL list for `room IN (...)`. */
export const DOC_ROOMS_SQL = "('warroom', 'tf:H1', 'tf:H4', 'tf:D1')";

/**
 * P2b readers 2-6: the message rows of a room's runs from their v2 documents, for runs whose bar closed at or after
 * `floorIso`, ordered by run then id, exactly as agent_thread_messages stores them. The steps are expanded in D1
 * (json_each), and only `fields` (default every column) are returned, so a reader never parses whole documents.
 * `status` keeps only steps of that status. First derives the runs concluded since the last pass. Returns null (the
 * caller reads the messages) until the one-time backfill of the current document version is done, or when the
 * documents cannot be read.
 */
export async function runRowsFromDocs(env, room, floorIso, { now = Date.now(), fields = STEP_COLUMNS, status = null } = {}) {
  const db = env?.DB;
  if (!db || !RUN_ROOMS[room]) return null;
  const cols = fields.filter((f) => STEP_COLUMNS.includes(f));
  try {
    await deriveRoomRuns(env, { now });
    const done = await db.prepare("SELECT value FROM room_runs_meta WHERE key = ?").bind("backfill:" + RUN_DOC_VERSION).first();
    if (!done) return null;
    const pending = await db.prepare("SELECT COUNT(*) AS n FROM room_runs WHERE room = ? AND bar_close >= ? AND doc_version != ?").bind(room, floorIso, RUN_DOC_VERSION).first();
    if (Number(pending?.n) > 0) return null;
    const select = cols.map((c) => `json_extract(s.value, '$.${c}') AS ${c}`).join(", ");
    const rows = (await db.prepare(`SELECT r.run_id AS run_id, json_extract(r.body_json, '$.thread_id') AS thread_id, ${select} FROM room_runs r, json_each(r.body_json, '$.steps') s WHERE r.room = ? AND r.bar_close >= ?${status ? " AND json_extract(s.value, '$.status') = ?" : ""} ORDER BY r.run_id, json_extract(s.value, '$.id')`)
      .bind(...[room, floorIso, ...(status ? [status] : [])]).all()).results || [];
    return rows;
  } catch {
    return null;
  }
}

/**
 * P2b reader 5 (decision cards, owner 2026-11-16): the latest `limit` runs of a room, newest first, as
 * { run_id, candle_key, rows }, with each run's message rows rebuilt from its document (docRows). For the 1H/4H/D1
 * rooms, one run per candle (its latest session), as the cards key on the candle; the room's newest run comes first,
 * from the messages, while it has no document yet (in progress). The War Room's cards are concluded runs only, so
 * they come from the documents alone. Null until the documents are ready, or when they cannot be read (the caller
 * reads the messages).
 */
export async function cardRuns(env, room, limit, { now = Date.now() } = {}) {
  const db = env?.DB;
  if (!db || !RUN_ROOMS[room] || !roomRunsReaderEnabled(env, "cards") || !(await docsReady(env, { now }))) return null;
  try {
    const out = [];
    if (room !== "warroom") {
      const latest = (await db.prepare("SELECT MAX(run_id) AS r FROM agent_thread_messages WHERE thread_id = ?").bind(room).first())?.r;
      const documented = latest ? await db.prepare("SELECT 1 AS d FROM room_runs WHERE room = ? AND run_id = ?").bind(room, latest).first() : null;
      if (latest && !documented) {
        const brief = await db.prepare("SELECT json_extract(body_json, '$.candle_key') AS k FROM agent_thread_messages WHERE thread_id = ? AND run_id = ? AND step = 'brief'").bind(room, latest).first();
        if (brief?.k) out.push({ run_id: latest, candle_key: brief.k, rows: null });
      }
    }
    const docs = room === "warroom"
      ? (await db.prepare("SELECT run_id, candle_key, body_json FROM room_runs WHERE room = ? ORDER BY run_id DESC LIMIT ?").bind(room, limit).all()).results || []
      : (await db.prepare("SELECT r.run_id, r.candle_key, r.body_json FROM room_runs r JOIN (SELECT candle_key, MAX(run_id) AS run_id FROM room_runs WHERE room = ? AND candle_key IS NOT NULL GROUP BY candle_key ORDER BY run_id DESC LIMIT ?) k ON k.run_id = r.run_id WHERE r.room = ? ORDER BY r.run_id DESC").bind(room, limit + 1, room).all()).results || [];
    for (const d of docs) {
      if (out.length >= limit) break;
      if (room !== "warroom" && out.some((o) => o.candle_key === d.candle_key)) continue;
      const rows = docRows(d);
      if (!rows?.length) return null;
      out.push({ run_id: d.run_id, candle_key: d.candle_key, rows });
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * P2b reader 6 (kernel reports, owner 2026-11-16): the room's newest run as { run_id, rows }, its rows rebuilt from
 * its document, when that run has concluded and is documented. Null while the newest run is in progress, until the
 * documents are ready, with ROOM_RUNS_READ_KERNEL off, or when the documents cannot be read: the caller then reads
 * the messages, as before.
 */
export async function latestRunFromDoc(env, room, { now = Date.now() } = {}) {
  const db = env?.DB;
  if (!db || !RUN_ROOMS[room] || !roomRunsReaderEnabled(env, "kernel") || !(await docsReady(env, { now }))) return null;
  try {
    const latest = room === "warroom"
      ? (await db.prepare("SELECT run_id AS r FROM agent_thread_messages WHERE thread_id >= 'warroom:' AND thread_id < 'warroom;' ORDER BY thread_id DESC, run_id DESC LIMIT 1").first())?.r
      : (await db.prepare("SELECT MAX(run_id) AS r FROM agent_thread_messages WHERE thread_id = ?").bind(room).first())?.r;
    if (!latest) return null;
    const doc = await db.prepare("SELECT run_id, body_json FROM room_runs WHERE room = ? AND run_id = ? AND doc_version = ?").bind(room, latest, RUN_DOC_VERSION).first();
    const rows = doc ? docRows(doc) : null;
    return rows?.length ? { run_id: latest, rows } : null;
  } catch {
    return null;
  }
}

/**
 * The concluded runs of the window not yet derived (or of an older document version, or whose conclusion was rewritten
 * after the document, as a retried failed conclusion is), per thread, at most MAX_RUNS_PER_PASS.
 */
async function pendingRuns(db, { now, windowMs = DERIVE_WINDOW_MS, limit = MAX_RUNS_PER_PASS }) {
  const since = new Date(now - windowMs).toISOString();
  const threads = [...(warRoomThreadIds(since, now) ?? []), "tf:H1", "tf:H4", "tf:D1"];
  const out = [];
  for (const threadId of threads) {
    if (out.length >= limit) break;
    const room = roomOf(threadId);
    const rows = (await db.prepare("SELECT m.run_id FROM agent_thread_messages m LEFT JOIN room_runs r ON r.room = ? AND r.run_id = m.run_id WHERE m.thread_id = ? AND m.bar_time >= ? AND m.step = 'conclusion' AND (r.run_id IS NULL OR r.doc_version != ? OR m.ts > r.derived_at) ORDER BY m.run_id LIMIT ?")
      .bind(room, threadId, since, RUN_DOC_VERSION, limit - out.length).all()).results || [];
    for (const r of rows) out.push({ threadId, runId: r.run_id });
  }
  return out;
}

/** The hourly pass: derive the window's new run documents. Never throws; returns counts. */
export async function deriveRoomRuns(env, { now = Date.now(), backfill = false, limit = MAX_RUNS_PER_PASS } = {}) {
  if (!roomRunsEnabled(env)) return { status: "disabled" };
  const db = env?.DB;
  if (!db) return { status: "unavailable" };
  await ensureRoomRunsSchema(db);
  // The hourly pass also backfills (and upgrades older document versions) over BACKFILL_WINDOW_MS until a pass
  // finds nothing left; then a marker keeps every later pass to the short window.
  const BACKFILL_KEY = "backfill:" + RUN_DOC_VERSION;
  const backfilling = backfill && !(await db.prepare("SELECT value FROM room_runs_meta WHERE key = ?").bind(BACKFILL_KEY).first());
  const pending = await pendingRuns(db, { now, windowMs: backfilling ? BACKFILL_WINDOW_MS : DERIVE_WINDOW_MS, limit });
  let derived = 0, skipped = 0;
  for (const { threadId, runId } of pending) {
    const rows = (await db.prepare("SELECT * FROM agent_thread_messages WHERE thread_id = ? AND run_id = ? ORDER BY id").bind(threadId, runId).all()).results || [];
    const doc = buildRunDoc(rows, { threadId, runId });
    if (!doc) { skipped += 1; continue; }
    await db.prepare("INSERT INTO room_runs (room, run_id, timeframe, candle_key, bar_close, status, stance, bias, confidence, agents_heard, agents_failed, shadow_seats, model_calls, fallbacks, tokens, opened_at, concluded_at, transcript_key, doc_version, body_json, derived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(room, run_id) DO UPDATE SET timeframe = excluded.timeframe, candle_key = excluded.candle_key, bar_close = excluded.bar_close, status = excluded.status, stance = excluded.stance, bias = excluded.bias, confidence = excluded.confidence, agents_heard = excluded.agents_heard, agents_failed = excluded.agents_failed, shadow_seats = excluded.shadow_seats, model_calls = excluded.model_calls, fallbacks = excluded.fallbacks, tokens = excluded.tokens, opened_at = excluded.opened_at, concluded_at = excluded.concluded_at, transcript_key = excluded.transcript_key, doc_version = excluded.doc_version, body_json = excluded.body_json, derived_at = excluded.derived_at")
      .bind(doc.room, doc.run_id, doc.timeframe, doc.candle_key, doc.bar_close, doc.status, doc.stance, doc.bias, doc.confidence, doc.agents_heard, doc.agents_failed, doc.shadow_seats, doc.model_calls, doc.fallbacks, doc.tokens, doc.opened_at, doc.concluded_at, doc.transcript_key, doc.doc_version, JSON.stringify(doc.body), new Date(now).toISOString()).run();
    derived += 1;
  }
  // The backfill is done once a pass derives every run it found (fewer than its limit), not only when a pass finds
  // none: production 2026-11-16, every hourly pass found the War Room or 1H run concluded minutes before it, so a
  // pass that found nothing never came and the marker was never set (the 05:06 pass derived the last 107 old runs).
  const drained = pending.length < limit;
  if (backfilling && drained) {
    await db.prepare("INSERT INTO room_runs_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(BACKFILL_KEY, skipped ? `done (${skipped} skipped)` : "done", new Date(now).toISOString()).run();
  }
  return { status: "ok", derived, skipped, ...(backfilling ? { backfill: drained ? "done" : "running" } : {}) };
}

const canon = (list) => JSON.stringify([...list].sort((a, b) => a.subject.localeCompare(b.subject)).map((s) => [s.subject, s.source, s.stance, s.confidence]));
const closeOfKey = (key, ms) => { const open = Number(String(key).split(":").pop()); return Number.isFinite(open) ? open + ms : Date.parse(key); };

/**
 * The shadow comparison (RFC_ROOM_CELLS §5, P2a): for the 15m and 1H rooms, the statements outcome scoring reads
 * from the messages against those built from the run documents, over the bars that closed between 42 h and 1 h ago
 * (both sides see whole bars there). Stored in room_runs_compare; returns the counts.
 */
export async function compareRoomRuns(env, { now = Date.now() } = {}) {
  if (!roomRunsEnabled(env)) return { status: "disabled" };
  const db = env?.DB;
  if (!db) return { status: "unavailable" };
  await ensureRoomRunsSchema(db);
  const since = new Date(now - DERIVE_WINDOW_MS).toISOString();
  const lo = now - 42 * HOUR_MS, hi = now - HOUR_MS;
  const out = {};
  for (const [room, tf] of [["warroom", "15"], ["tf:H1", "60"]]) {
    const ms = RUN_ROOMS[room].ms;
    const fromMessages = await agentStatements(env, tf, tf === "15" ? since : new Date(Date.parse(since) - ms).toISOString(), { now, source: "messages" });
    const rows = (await db.prepare("SELECT run_id, timeframe, candle_key, bar_close, status, body_json FROM room_runs WHERE room = ? AND bar_close >= ?").bind(room, since).all()).results || [];
    const fromDocs = statementsFromDocs(rows.map((r) => ({ ...r, body: parse(r.body_json, {}) })));
    const inWindow = (k) => { const c = closeOfKey(k, tf === "15" ? 0 : ms); return c >= lo && c <= hi; };
    const keys = [...new Set([...fromMessages.keys(), ...fromDocs.keys()])].filter(inWindow);
    let equal = 0, missing = 0, mismatched = 0;
    const sample = [];
    for (const k of keys) {
      const a = fromMessages.get(k), b = fromDocs.get(k);
      if (!b) { missing += 1; if (sample.length < 5) sample.push({ key: k, issue: "missing_in_docs" }); continue; }
      if (!a || canon(a) !== canon(b)) { mismatched += 1; if (sample.length < 5) sample.push({ key: k, issue: "mismatch", messages: a ? canon(a) : null, docs: canon(b) }); continue; }
      equal += 1;
    }
    await db.prepare("INSERT INTO room_runs_compare (checked_at, timeframe, keys, equal, missing, mismatched, sample_json) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(new Date(now).toISOString(), tf, keys.length, equal, missing, mismatched, sample.length ? JSON.stringify(sample) : null).run();
    out[tf] = { keys: keys.length, equal, missing, mismatched };
  }
  return { status: "ok", ...out };
}

/** GET /api/room-runs/status: the documents per room and the last comparisons. */
export async function roomRunsStatus(env, { limit = 24 } = {}) {
  const db = env?.DB;
  if (!db) return { status: "unavailable" };
  await ensureRoomRunsSchema(db);
  const rooms = (await db.prepare("SELECT room, COUNT(*) AS runs, MAX(bar_close) AS last_bar, SUM(status = 'concluded') AS concluded FROM room_runs GROUP BY room").all()).results || [];
  const compares = (await db.prepare("SELECT checked_at, timeframe, keys, equal, missing, mismatched, sample_json FROM room_runs_compare ORDER BY id DESC LIMIT ?").bind(Math.min(Math.max(Number(limit) || 24, 1), 200)).all()).results || [];
  return { status: "ok", enabled: roomRunsEnabled(env), doc_version: RUN_DOC_VERSION, rooms, compares: compares.map((c) => ({ ...c, sample: parse(c.sample_json, null), sample_json: undefined })) };
}
