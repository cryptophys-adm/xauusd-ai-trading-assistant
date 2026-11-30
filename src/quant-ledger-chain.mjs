// ADR-0021 tamper-evident hash-chained ledger and platform `ledger_anchor.v1` digest builder (`xauusd#716` Q6).
// Matches cryptophys-cloud-platform/workers/recovery-manager/src/anchor.ts contract verbatim while leaving
// anchor R2 storage strictly write-only through the existing platform reports bridge.

import { sha256Hex } from "./quant-dataset.mjs";

export const LEDGER_ANCHOR_SCHEMA = "ledger_anchor.v1";
export const LEDGER_DIGEST_KIND = "xauusd_digest";
export const GENESIS_HASH = "0".repeat(64);
export const LEDGER_NAME_RE = /^[a-z][a-z0-9_]{2,39}$/;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const HEX64_RE = /^[0-9a-f]{64}$/;

function canonicalSort(value) {
  if (Array.isArray(value)) return value.map(canonicalSort);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((k) => [k, canonicalSort(value[k])])
  );
}

/** Deterministic SHA-256 hash of a single ledger event linked via `prev_hash`. */
export async function computeEventHash({ prev_hash, seq, event_type, ts_utc, payload }) {
  const canonical = JSON.stringify({
    prev_hash: String(prev_hash),
    seq: Number(seq),
    event_type: String(event_type),
    ts_utc: String(ts_utc),
    payload: canonicalSort(payload ?? {})
  });
  return sha256Hex(canonical);
}

/** Appends a new hash-chained event without mutating the caller's array. */
export async function appendChainedEvent(chain = [], { event_type, ts_utc = new Date().toISOString(), payload = {} } = {}) {
  if (!event_type || typeof event_type !== "string") throw new Error("event_type_required");
  const prevHash = chain.length ? chain.at(-1).event_hash : GENESIS_HASH;
  if (!HEX64_RE.test(prevHash)) throw new Error("invalid_previous_event_hash");
  const seq = chain.length + 1;
  const eventHash = await computeEventHash({ prev_hash: prevHash, seq, event_type, ts_utc, payload });
  return { seq, prev_hash: prevHash, event_type, ts_utc, payload: canonicalSort(payload), event_hash: eventHash };
}

/** Recomputes every link in `chain` from genesis; detects gaps, altered payloads, or broken prev_hash links. */
export async function verifyLedgerChain(chain = []) {
  if (!Array.isArray(chain)) {
    return { valid: false, events: 0, head_hash: null, first_invalid_index: 0, reason: "chain_not_array" };
  }
  let expectedPrev = GENESIS_HASH;
  for (let i = 0; i < chain.length; i += 1) {
    const ev = chain[i];
    if (!ev || ev.seq !== i + 1) {
      return { valid: false, events: chain.length, head_hash: null, first_invalid_index: i, reason: "seq_mismatch" };
    }
    if (ev.prev_hash !== expectedPrev) {
      return { valid: false, events: chain.length, head_hash: null, first_invalid_index: i, reason: "prev_hash_mismatch" };
    }
    const recomputed = await computeEventHash(ev);
    if (ev.event_hash !== recomputed || !HEX64_RE.test(recomputed)) {
      return { valid: false, events: chain.length, head_hash: null, first_invalid_index: i, reason: "event_hash_mismatch" };
    }
    expectedPrev = ev.event_hash;
  }
  return {
    valid: true,
    events: chain.length,
    head_hash: chain.length ? chain.at(-1).event_hash : GENESIS_HASH,
    first_invalid_index: null,
    reason: "ok"
  };
}

/** ADR-0021 rule: autonomous rollouts are blocked whenever the hash chain fails verification. */
export function canAutoDeployFromChain(verification) {
  return Boolean(verification && verification.valid === true && HEX64_RE.test(String(verification.head_hash || "")));
}

/** Builds a platform-compatible `ledger_anchor.v1` digest report (`xauusd_digest`). */
export async function buildLedgerAnchorReport({ ledger, day, chain = [], agentId = "xauusd-quant-validator" } = {}) {
  if (!LEDGER_NAME_RE.test(String(ledger || ""))) throw new Error("invalid_ledger_name");
  if (!DAY_RE.test(String(day || ""))) throw new Error("invalid_day_format");
  if (!String(agentId).startsWith("xauusd-")) throw new Error("invalid_agent_id_prefix");
  const verification = await verifyLedgerChain(chain);
  if (!verification.valid) {
    throw new Error(`ledger_chain_invalid:${verification.reason}@${verification.first_invalid_index}`);
  }
  return {
    kind: LEDGER_DIGEST_KIND,
    agent_id: agentId,
    body: {
      schema: LEDGER_ANCHOR_SCHEMA,
      ledger,
      day,
      head_hash: verification.head_hash,
      events: verification.events
    }
  };
}
