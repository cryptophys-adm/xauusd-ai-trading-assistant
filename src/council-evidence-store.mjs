// Compressed council evidence (orchestrator 2026-12-12, option iii: "storing compressed council evidence (record-only, no AI
// call), is allowed ... It builds the replay set for later"). Until now a council's exact prompt was kept nowhere: the
// decision record holds a richer witness shape and decision.council_prompt only an evidence hash and sizes (#1015), so no
// production council could be replayed offline (another model, another prompt) on the evidence it really saw.
//
// What is kept, per council decision that asked the model (a skipped council asked nothing):
//   council_evidence       one row per decision: the user message (the EVIDENCE JSON as sent, gzip, base64), its hash as
//                          decision.council_prompt has it (fnv1a32 of the user message), the system message's SHA-256, the
//                          model that answered, sizes. Pruned after RETENTION_DAYS.
//   council_prompt_texts   the system messages (instructions, doctrine, learned notes) once per distinct text (gzip), by
//                          SHA-256: the same few texts repeat on every bar, so each is stored once.
// readCouncilEvidence rebuilds the two messages byte for byte; that is the whole replay input.
//
// Record only: written after the decision is stored, best effort (a failure costs the row, never the decision). Nothing
// reads it for a decision, no model is called, no switch or binding is added. The tables hold the evidence as sent (its
// plan levels included), like engine_decisions; no API serves them. Outside ENGINE_CODE: the hashes stay.
import { gzipJson, gunzipJson } from "./strategy-inputs.mjs";

export const COUNCIL_EVIDENCE_VERSION = "council-evidence.v1";
export const RETENTION_DAYS = 60;
const DAY_MS = 86_400_000;

export const COUNCIL_EVIDENCE_SCHEMA_SQL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS council_evidence (
    decision_key TEXT PRIMARY KEY,
    bar_close TEXT NOT NULL,
    version TEXT NOT NULL,
    model TEXT,
    evidence_hash TEXT,
    system_sha256 TEXT NOT NULL,
    user_chars INTEGER NOT NULL,
    user_gz TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_council_evidence_bar ON council_evidence(bar_close)",
  `CREATE TABLE IF NOT EXISTS council_prompt_texts (
    sha256 TEXT PRIMARY KEY,
    chars INTEGER NOT NULL,
    text_gz TEXT NOT NULL,
    first_seen TEXT NOT NULL
  )`
]);

let schemaReady = false;
export function resetCouncilEvidenceSchemaForTests() { schemaReady = false; }
async function ensureSchema(db) {
  if (schemaReady) return;
  for (const sql of COUNCIL_EVIDENCE_SCHEMA_SQL) await db.prepare(sql).run();
  schemaReady = true;
}

/** SHA-256 (hex) of a text. */
export async function sha256Text(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Stores one council's two messages. `messages` is askCouncil's first request ([system, user]); `evidenceHash` is
 * decision.council_prompt.evidence_hash. Returns { stored, reason? }. Never throws.
 */
export async function storeCouncilEvidence(db, { key, barClose, messages, evidenceHash = null, model = null, now = Date.now() } = {}) {
  try {
    const system = messages?.[0]?.role === "system" ? String(messages[0].content ?? "") : null;
    const user = messages?.[1]?.role === "user" ? String(messages[1].content ?? "") : null;
    if (!db || !key || !barClose || system == null || user == null) return { stored: false, reason: "nothing_to_store" };
    await ensureSchema(db);
    const at = new Date(now).toISOString();
    const sha = await sha256Text(system);
    await db.prepare("INSERT OR IGNORE INTO council_prompt_texts (sha256, chars, text_gz, first_seen) VALUES (?, ?, ?, ?)").bind(sha, system.length, await gzipJson(system), at).run();
    const r = await db.prepare("INSERT OR IGNORE INTO council_evidence (decision_key, bar_close, version, model, evidence_hash, system_sha256, user_chars, user_gz, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(key, barClose, COUNCIL_EVIDENCE_VERSION, model, evidenceHash, sha, user.length, await gzipJson(user), at).run();
    await db.prepare("DELETE FROM council_evidence WHERE bar_close < ?").bind(new Date(now - RETENTION_DAYS * DAY_MS).toISOString()).run();
    return { stored: Number(r?.meta?.changes ?? 0) > 0 };
  } catch (e) {
    return { stored: false, reason: String(e?.message ?? e).slice(0, 120) };
  }
}

/** Read-only: one decision's council messages as sent ([system, user]), with the row's metadata; null when none. */
export async function readCouncilEvidence(db, key) {
  const row = await db.prepare("SELECT e.decision_key, e.bar_close, e.version, e.model, e.evidence_hash, e.system_sha256, e.user_gz, t.text_gz FROM council_evidence e LEFT JOIN council_prompt_texts t ON t.sha256 = e.system_sha256 WHERE e.decision_key = ?").bind(key).first();
  if (!row || !row.text_gz) return null;
  return {
    decision_key: row.decision_key, bar_close: row.bar_close, version: row.version, model: row.model, evidence_hash: row.evidence_hash,
    messages: [{ role: "system", content: await gunzipJson(row.text_gz) }, { role: "user", content: await gunzipJson(row.user_gz) }]
  };
}
