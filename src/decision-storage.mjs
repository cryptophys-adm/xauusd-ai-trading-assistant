// DS1 (2026-12-08): the stored decision row carries harmonic_prz.patterns only when they change.
//
// decision.harmonic_prz (PR-RFC2b, src/harmonic-prz-levels.mjs harmonicPrzTelemetry) is about 6.9 KB on every 15m
// decision, 6.3 KB of it the `patterns` rows. They change about once an hour (their ATR multiples move with the 1H ATR):
// on 2026-12-07, 95 of 155 consecutive decisions repeated the previous decision's rows exactly. The D1 row
// (engine_decisions.decision_json) now keeps the rows only when they differ from the previous stored decision's; a repeat
// keeps `patterns_sha` and `patterns_ref` (the decision key of the row that holds them) in their place. Every row with
// rows also keeps `patterns_sha`, so the next decision compares by hash.
//
// Readers see the record as before: readLatestDecision (KV first, unchanged; the D1 fallback) and readDecisions put the
// rows back (hydrateDecisions) and drop both markers, so GET /api/engine/decision and /api/engine/decisions are
// byte-identical to before. The live record, KV decision:latest, the council, the stance, the trade, the EA signal and
// Omega are unchanged: only the stored JSON is smaller. engine_decisions has no retention, so a referenced row stays.
// Never throws: on any error the row is stored whole, as before.

const isArr = Array.isArray;
const hasPatterns = (r) => isArr(r?.harmonic_prz?.patterns);

/** The hex SHA-256 of the patterns' JSON (first 32 hex characters). */
export async function patternsSha(patterns) {
  const bytes = new TextEncoder().encode(JSON.stringify(patterns));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Pure: the record as stored, given the patterns' hash and the previous stored row's marker ({ decision_key, sha, ref }
 * or null). Same hash: the rows are dropped and `patterns_sha` and `patterns_ref` take their place (the ref follows the
 * previous row's own ref, so it always names a row that holds them). Else the rows stay and `patterns_sha` follows them.
 */
export function compactRecord(record, sha, prev) {
  if (!hasPatterns(record) || !sha) return record;
  const { patterns, ...rest } = record.harmonic_prz;
  const repeat = prev && prev.sha === sha && (prev.ref || prev.decision_key);
  const harmonic_prz = repeat ? { ...rest, patterns_sha: sha, patterns_ref: prev.ref || prev.decision_key } : { ...rest, patterns, patterns_sha: sha };
  return { ...record, harmonic_prz };
}

/**
 * The decision_json to store for `record`: compacted against the newest stored decision before its bar. Never throws;
 * the whole record on any error.
 */
export async function decisionJsonForStorage(db, record, barClose = record?.bar_close) {
  if (!hasPatterns(record)) return JSON.stringify(record);
  try {
    const sha = await patternsSha(record.harmonic_prz.patterns);
    const prev = await db.prepare(
      "SELECT decision_key, json_extract(decision_json, '$.harmonic_prz.patterns_sha') AS sha, json_extract(decision_json, '$.harmonic_prz.patterns_ref') AS ref " +
      "FROM engine_decisions WHERE bar_close < ? ORDER BY bar_close DESC LIMIT 1"
    ).bind(barClose).first();
    return JSON.stringify(compactRecord(record, sha, prev ?? null));
  } catch {
    return JSON.stringify(record);
  }
}

/** Pure: a stored record with its patterns put back (`rows` the referenced rows, or undefined) and both markers dropped. */
export function restoreRecord(d, rows) {
  const h = d?.harmonic_prz;
  if (!h || typeof h !== "object" || (!("patterns_sha" in h) && !("patterns_ref" in h))) return d;
  const { patterns_sha, patterns_ref, ...rest } = h;
  if (patterns_ref) return isArr(rows) ? { ...d, harmonic_prz: { ...rest, patterns: rows } } : { ...d, harmonic_prz: { ...rest, patterns_ref } };
  return { ...d, harmonic_prz: rest };
}

/** Stored decisions as the live record had them: each `patterns_ref` resolved in one read. Never throws. */
export async function hydrateDecisions(db, decisions) {
  const list = (decisions || []).filter(Boolean);
  const refs = [...new Set(list.map((d) => d?.harmonic_prz?.patterns_ref).filter((k) => typeof k === "string" && k))];
  let byKey = new Map();
  if (refs.length && db) {
    try {
      const res = await db.prepare(`SELECT decision_key, json_extract(decision_json, '$.harmonic_prz.patterns') AS p FROM engine_decisions WHERE decision_key IN (${refs.map(() => "?").join(", ")})`).bind(...refs).all();
      byKey = new Map((res?.results || []).map((r) => { try { return [r.decision_key, JSON.parse(r.p)]; } catch { return [r.decision_key, undefined]; } }));
    } catch { /* leave the refs */ }
  }
  return list.map((d) => restoreRecord(d, byKey.get(d?.harmonic_prz?.patterns_ref)));
}
