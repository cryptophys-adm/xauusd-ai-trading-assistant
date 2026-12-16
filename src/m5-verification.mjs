// C0 step 4: the 5m execution data is labelled verified only while the 5m
// implementations are parity-approved on the 5m chart (registry ids
// prophet_m5 and gmi_m5, earned through 24 consecutive matching 5m candles).
// The verified reading is the observed local record of that 5m bar computed by
// an approved implementation, exactly like the trusted H1 local_computation
// lane. Otherwise the 5m data stays UNVERIFIED. The label switches by itself.
import { identityOf, isTrusted, ensureSchema } from "./parity-registry.mjs";
import { interpretWebhooks } from "./webhook-interpretation.mjs";
import { TRUSTED_IDENTITIES } from "./trusted-identities.mjs";

export const M5_VERIFIED_LABEL = "VERIFIED 5m";
export const M5_UNVERIFIED_LABEL = "UNVERIFIED 5m";
const OBSERVED_PREFIX = "localcalc-observed:";
const M5_MS = 5 * 60 * 1000;

function parse(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/** 5m webhook candle key for the 5m bar that closes at closeIso. */
export function m5CandleKeyForClose(closeIso, symbol = "OANDA:XAUUSD") {
  const closeMs = Date.parse(closeIso);
  return Number.isFinite(closeMs) ? `${symbol}:5:${closeMs - M5_MS}` : null;
}

/**
 * Verified 5m reading for the bar that closes at closeIso, or
 * { verified: false, reason } when no approved 5m record exists for it.
 */
export async function verifiedM5Reading(env, closeIso) {
  const candleKey = m5CandleKeyForClose(closeIso);
  if (!candleKey || !env?.WEBHOOK_BUFFER || !env?.DB) return { verified: false, reason: "unavailable" };
  const [prophet, gmi] = await Promise.all(["prophet", "gmi"].map(async engine => parse(await env.WEBHOOK_BUFFER.get(OBSERVED_PREFIX + candleKey + ":" + engine))));
  if (!prophet || !gmi) return { verified: false, reason: "no_local_5m_record", candle_key: candleKey };
  const ids = [identityOf(prophet), identityOf(gmi)];
  if (ids.some(id => !id || !id.engine.endsWith("_m5"))) return { verified: false, reason: "not_a_5m_identity", candle_key: candleKey };
  await ensureSchema(env.DB);
  const trusted = await Promise.all(ids.map(id => isTrusted(env.DB, id)));
  if (!trusted.every(Boolean)) return { verified: false, reason: "m5_parity_not_approved", candle_key: candleKey };
  // The verified comparable fields are the webhook fields (same names, same codes),
  // so the H1 plain-language reading applies unchanged.
  const reading = interpretWebhooks({
    prophetR38: prophet.values?.comparable?.prophet_r38,
    prophetR37: prophet.values?.comparable?.prophet_r37_ssot,
    gmi: gmi.values?.comparable?.gmi_v12_70
  });
  return {
    verified: true,
    candle_key: candleKey,
    bias: reading.bias,
    summary: String(reading.summary || "").replace(/the TradingView indicators/gi, "the verified 5m indicators"),
    lines: reading.lines
  };
}

/**
 * Whether the 5m Prophet confirmation of the bar that closes at closeIso is verified: the local
 * Prophet record of that 5m bar exists and its implementation (prophet_m5) is parity-approved.
 * The entry trigger is a Prophet confirmation, so it needs Prophet's parity only (owner question
 * 2026-11-09 "kenapa 5m sebagai trigger selalu no data?": requiring the GMI 5m parity too left the
 * trigger unverified all day while gmi_m5 was revoked). The combined reading above still needs both.
 */
export async function verifiedM5Confirmation(env, closeIso, { now = Date.now } = {}) {
  const candleKey = m5CandleKeyForClose(closeIso);
  // (G, the orchestrator 2026-12-16, observability only): when the record was read, in ms after the bar's close, so a
  // miss can be laid against the KV write lag (the records land 34-66 s after the close). Taken just before the KV read.
  const closeMs = Date.parse(closeIso);
  const readAt = Number.isFinite(closeMs) ? Math.round(now() - closeMs) : null;
  const at = { candle_key: candleKey, read_ms_after_close: readAt };
  if (!candleKey || !env?.WEBHOOK_BUFFER || !env?.DB) return { verified: false, reason: "unavailable", ...at };
  const prophet = parse(await env.WEBHOOK_BUFFER.get(OBSERVED_PREFIX + candleKey + ":prophet"));
  if (!prophet) return { verified: false, reason: "no_local_5m_record", ...at };
  const id = identityOf(prophet);
  if (!id || !id.engine.endsWith("_m5")) return { verified: false, reason: "not_a_5m_identity", ...at };
  await ensureSchema(env.DB);
  if (!(await isTrusted(env.DB, id))) return { verified: false, reason: "prophet_m5_parity_not_approved", ...at };
  return { verified: true, reason: null, ...at };
}

/**
 * Whether both 5m implementations are trusted. Since parity removal S1 (owner 2026-11-26) this reads the
 * frozen table (src/trusted-identities.mjs), not the registry's approvals; `db` is kept for the callers.
 */
export async function m5ParityApproved(db, table = TRUSTED_IDENTITIES) {
  if (!db) return false;
  return table.some((t) => t.engine === "prophet_m5") && table.some((t) => t.engine === "gmi_m5");
}
