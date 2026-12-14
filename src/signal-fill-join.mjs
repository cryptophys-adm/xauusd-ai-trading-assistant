// The signal <-> fill join (orchestrator 2026-12-12, item 2 of the display triage; server side only, no EA or
// executor change). The executor reports each closed deal with a `signal_id` that never equals a ledger id, a
// candle key, a decision key or an intent id (D1 2026-12-12: 0 of 228), so a fill cannot be matched to its signal
// by that field. The position ticket can: the Omega open (or limit) intent's result carries the ticket the terminal
// gave the position, and since 2026-12 the intent's payload carries the decision key, which is the ledger trade's
// candle key. The join, read-only:
//
//   ea_deals.position_ticket -> omega_intents (kind open | place_limit).result.ticket -> payload.decision_key
//                            -> signal_ledger.candle_key
//
// D1 2026-12-14: 144 of 152 Omega-sourced deals reach their intent by ticket; 32 of those intents carry a decision
// key, 23 of them a ledger trade's candle key. Older intents carry no decision key, and their signal time does not
// line up with a ledger row (0 within 5 minutes), so they are counted as reaching an intent, never guessed to a trade.
// Display and report only: nothing here feeds a decision, a gate or a size, and no price, volume or ticket leaves it.

export const DEAL_LINK_VERSION = "deal-link.v1";
export const DEAL_LINK_PATH = "ea_deals.position_ticket -> omega_intents.result.ticket -> payload.decision_key -> signal_ledger.candle_key";
const CHUNK = 50;
const SLACK_MS = 60_000;
const pos = (x) => { const n = Number(x); return Number.isFinite(n) && n > 0 ? n : null; };

/**
 * Pure: the intent that opened a deal's position. Of the intents with the deal's ticket, the latest created no later
 * than the position opened (a minute of clock slack); when the deal has no open time, its close. None: null.
 */
export function pickIntent(intents, deal) {
  const at = pos(deal?.opened_ms) ?? pos(deal?.closed_ms);
  const mine = (intents || []).filter((i) => pos(i?.ticket) != null && pos(i.ticket) === pos(deal?.position_ticket) && (at == null || Number(i.created_ms) <= at + SLACK_MS));
  return mine.sort((a, b) => Number(b.created_ms) - Number(a.created_ms))[0] ?? null;
}

/**
 * Read-only: for each deal, { intent_id, kind, decision_key } of the intent that opened its position, keyed by the
 * deal's ticket; a deal with no position ticket or no matching intent is absent. SELECT only, the tickets bound in
 * chunks. Never throws (an error gives an empty map).
 */
export async function readDealLinks(db, deals) {
  const out = new Map();
  try {
    const tickets = [...new Set((deals || []).map((d) => pos(d?.position_ticket)).filter((t) => t != null))];
    const intents = [];
    for (let i = 0; i < tickets.length; i += CHUNK) {
      const part = tickets.slice(i, i + CHUNK);
      const sql = `SELECT id, kind, created_ms, json_extract(result, '$.ticket') AS ticket, json_extract(payload, '$.decision_key') AS decision_key FROM omega_intents WHERE kind IN ('open', 'place_limit') AND json_extract(result, '$.ticket') IN (${part.map(() => "?").join(", ")})`;
      intents.push(...(((await db.prepare(sql).bind(...part).all()).results) || []));
    }
    for (const d of deals || []) {
      const hit = pickIntent(intents, d);
      if (hit && d?.deal_ticket != null) out.set(String(d.deal_ticket), { intent_id: String(hit.id), kind: String(hit.kind), decision_key: typeof hit.decision_key === "string" && hit.decision_key ? hit.decision_key : null });
    }
  } catch { return new Map(); }
  return out;
}

/**
 * Pure: the join's counts over the deals. `keys` holds the ledger trades' candle keys. `matching_by_signal_id` is the
 * old match on the executor's id, kept beside the new one so the change reads in the pack. Counts only.
 */
export function dealLinkSummary(deals, links, keys) {
  const rows = deals || [];
  const got = rows.map((d) => links?.get?.(String(d?.deal_ticket)) ?? null);
  const ledger = keys instanceof Set ? keys : new Set(keys || []);
  return {
    version: DEAL_LINK_VERSION,
    joined_to_an_intent: got.filter(Boolean).length,
    with_a_decision_key: got.filter((l) => l?.decision_key).length,
    matching_a_ledger_trade: got.filter((l) => l?.decision_key && ledger.has(l.decision_key)).length,
    matching_by_signal_id: rows.filter((d) => d?.signal_id && ledger.has(d.signal_id)).length,
    path: DEAL_LINK_PATH
  };
}
