// MZ1 / B26: The Mizan Oracle witness (cryptophys-aether#47, canon rules mizan_witness & parity_trust_only).
// Reads `net_witness` and `prior_edge` from the 15m Mizan Probe local record (`engine: "probe_mizan"`), with
// Markov and dollar dials neutral, counting s17 & s20 in its vote, and never reading `action_label` or prices.
// Parity exception (`parity.mizan_before_parity`) defaults to `false` until the owner's Cerebrum amendment
// executes and syncs from Aether; any parity mismatch on `probe_mizan_witness` freezes weight at 0 until 24
// consecutive matches restore approval. Auto-floors to 0 across all 4 modes when hit share < floor over
// the window once >= min_readings scored readings accumulate; only a newer Aether doctrine lifts the floor.
import {
  ensureSchema as ensureParitySchema,
  compareWithWebhooks,
  groupCompareOptions,
  groupIdentityOf,
  policyFromEnv,
  recordComparison,
  registerIdentity
} from "./parity-registry.mjs";
import { ensureLensReadingsSchema, lensReadingStatements, lensScore, weightsKeyOf } from "./lens-policy.mjs";
import { scoreStance } from "./outcome-scoring.mjs";
import { UNTRUSTED_IDENTITIES } from "./trusted-identities.mjs";
import { webhookIngestMode } from "./webhook-retirement.mjs";

export const MIZAN_MODES = Object.freeze(["scalp", "intraday", "swing", "range"]);
export const MIZAN_POLICY_KEY = "mizan:policy:v1";
export const MIZAN_FLOOR_KEY = "mizan:floor:v1";
export const MIZAN_LATEST_KEY = "mizan:probe:latest:v1";
export const MIZAN_STALE_MS = 45 * 60_000;
export const MIZAN_SCORE_HORIZON = 6;
export const MIZAN_SCORE_MIN_N = 40;
export const MIZAN_READINGS_KEEP_DAYS = 90;
/** The parity group "runs alongside" (canon parity_trust_only) only while its registry row was updated this recently. */
export const MIZAN_PARITY_RUNNING_MS = 2 * 60 * 60_000;

export const MIZAN_BOUNDS = Object.freeze({
  "mizan.de_weight_scalp": Object.freeze({ kind: "number", min: 0, max: 0.04 }),
  "mizan.de_weight_intraday": Object.freeze({ kind: "number", min: 0, max: 0.04 }),
  "mizan.de_weight_swing": Object.freeze({ kind: "number", min: 0, max: 0.04 }),
  "mizan.de_weight_range": Object.freeze({ kind: "number", min: 0, max: 0.04 }),
  "mizan.score_floor": Object.freeze({ kind: "number", min: 0.4, max: 0.6 }),
  "mizan.score_window": Object.freeze({ kind: "integer", min: 50, max: 200 }),
  "mizan.min_readings": Object.freeze({ kind: "integer", min: 20, max: 100 })
});

export const MIZAN_DEFAULTS = Object.freeze({
  "mizan.de_weight_scalp": 0.02,
  "mizan.de_weight_intraday": 0.02,
  "mizan.de_weight_swing": 0.02,
  "mizan.de_weight_range": 0.02,
  "mizan.score_floor": 0.45,
  "mizan.score_window": 100,
  "mizan.min_readings": 40,
  "parity.mizan_before_parity": false
});

export const MIZAN_PROMPT = "MIZAN is the 15m Mizan Probe statistical witness (`net_witness` and `prior_edge`, with Markov and dollar dials held neutral): weigh its directional lean alongside the room and macro witnesses; it never outweighs the guardrails.";

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const r3 = (v) => (finite(v) ? Math.round(v * 1000) / 1000 : null);
const modeOf = (m) => (MIZAN_MODES.includes(m) ? m : "intraday");
const parse = (s, d = null) => { try { return typeof s === "string" ? JSON.parse(s) : (s ?? d); } catch { return d; } };

const HEX64 = /^[0-9a-f]{64}$/;
const isSha = (v) => typeof v === "string" && HEX64.test(v);

let memo = { at: 0, kv: null, value: null };
export function resetMizanStateMemoForTests() { memo = { at: 0, kv: null, value: null }; }

function clampMizanFact(fact, raw) {
  const b = MIZAN_BOUNDS[fact];
  const n = Number(raw);
  if (!b || raw == null || !Number.isFinite(n)) return null;
  const clamped = clamp(n, b.min, b.max);
  return b.kind === "integer" ? Math.round(clamped) : clamped;
}

/**
 * Pure: extracts the 7 `mizan.*` values (clamped to MIZAN_BOUNDS) and boolean `parity.mizan_before_parity`
 * from Aether's effective doctrine rules (never throws).
 */
export function mizanPolicyFromRules(rules = [], doctrineSha = null) {
  if (!Array.isArray(rules) || !rules.length) return null;
  const values = {};
  for (const r of rules) {
    for (const a of r?.anchors || []) {
      if (a?.fact && Object.hasOwn(MIZAN_BOUNDS, a.fact)) {
        const clamped = clampMizanFact(a.fact, a.value);
        if (clamped !== null) values[a.fact] = clamped;
      }
      if (a?.fact === "parity.mizan_before_parity" && typeof a.value === "boolean") {
        values["parity.mizan_before_parity"] = a.value;
      }
    }
  }
  if (!Object.keys(values).length) return null;
  return { values, doctrine_sha: typeof doctrineSha === "string" ? doctrineSha : null };
}

/**
 * Stores Aether's Mizan witness knobs & parity exception boolean into KV `mizan:policy:v1`.
 *
 * `doctrineSha` is Aether's effective doctrine sha (the `doctrine_sha` of its omega/lens policy pack, which moves with
 * every executed amendment). It is what the auto-floor compares, so a newer doctrine lifts the floor (canon rule
 * mizan_witness). The overview's `doctrine.version` is the canon's fixed version string, which never moves with an
 * amendment, so it is only a fallback.
 *
 * The floor itself is anchored to the Mizan weight facts (A2, `weights_key`), not to that sha. A floor without a
 * `weights_key` (written before A2, or with no policy stored) is anchored to this pull's weights (A3), so it keeps
 * holding until the council moves them rather than lifting at once.
 */
export async function storeMizanPolicy(env, overviewOrDoctrine, { now = Date.now(), doctrineSha = null } = {}) {
  const kv = env?.SIGNAL_CACHE;
  if (!kv?.put || !overviewOrDoctrine) return null;
  const rules = overviewOrDoctrine?.doctrine?.rules ?? overviewOrDoctrine?.rules ?? overviewOrDoctrine?.canon?.doctrine ?? [];
  const sha = isSha(doctrineSha)
    ? doctrineSha
    : overviewOrDoctrine?.doctrine_sha ?? overviewOrDoctrine?.doctrine?.version ?? overviewOrDoctrine?.canon?.content_sha256 ?? null;
  const policy = mizanPolicyFromRules(rules, sha);
  if (!policy) return null;
  const key = mizanWeightsKey(policy.values);
  if (key !== null) {
    try {
      const floor = parse(await kv.get(MIZAN_FLOOR_KEY), null);
      if (floor && typeof floor === "object" && finite(floor.at_ms) && typeof floor.weights_key !== "string") {
        await kv.put(MIZAN_FLOOR_KEY, JSON.stringify({ ...floor, weights_key: key, reanchored_at: new Date(now).toISOString() }));
      }
    } catch { /* the floor stays as it was: it holds (fail safe) */ }
  }
  const rec = { ...policy, pulled_at: new Date(now).toISOString() };
  await kv.put(MIZAN_POLICY_KEY, JSON.stringify(rec));
  resetMizanStateMemoForTests();
  return rec;
}

/** Reads stored Mizan policy & floor state from KV (30s isolate memo). Never throws. */
export async function readMizanState(env, { now = Date.now(), fresh = false } = {}) {
  if (!fresh && memo.value && now - memo.at < 30_000 && memo.kv === env?.SIGNAL_CACHE) return memo.value;
  let policy = null, floor = null;
  try { policy = parse(await env?.SIGNAL_CACHE?.get?.(MIZAN_POLICY_KEY), null); } catch { policy = null; }
  try { floor = parse(await env?.SIGNAL_CACHE?.get?.(MIZAN_FLOOR_KEY), null); } catch { floor = null; }
  const value = { policy: policy && typeof policy === "object" ? policy : null, floor: floor && typeof floor === "object" ? floor : null };
  memo = { at: now, kv: env?.SIGNAL_CACHE, value };
  return value;
}

/** Pure: the identity of the Mizan weight facts (`mizan.de_weight_<mode>`) in a pulled policy, or null (A2). */
export function mizanWeightsKey(values) {
  return weightsKeyOf("mizan.de_weight", values, MIZAN_MODES);
}

/**
 * True while a Mizan outcome floor holds. It lifts only once Aether's policy, pulled after the floor, carries different
 * Mizan weight facts (canon mizan_witness: "only a newer doctrine lifts it", read as a newer doctrine for this witness;
 * A2). A floor without a `weights_key` holds until storeMizanPolicy re-anchors it (A3).
 */
export function mizanFloorHolds({ policy = null, floor = null } = {}) {
  if (!floor || !finite(floor.at_ms)) return false;
  if (typeof floor.weights_key !== "string") return true;
  const now = mizanWeightsKey(policy?.values);
  const pulled = Date.parse(policy?.pulled_at ?? "");
  const newer = now !== null && now !== floor.weights_key && Number.isFinite(pulled) && pulled > floor.at_ms;
  return !newer;
}

/** The pinned `probe_mizan` identity: the reviewed hashes in the frozen identity table (src/trusted-identities.mjs). */
export const MIZAN_PINNED_IDENTITY = UNTRUSTED_IDENTITIES.find((t) => t.engine === "probe_mizan") ?? null;

/**
 * Pure: whether a Mizan reading was computed by the pinned Probe port (`source_hash` and `implementation_hash` equal
 * the reviewed identity). False for a reading without hashes. This is the check that runs today: TradingView webhooks
 * are retired (parity removal S3), so the `probe_mizan_witness` parity group never compares and its mismatch freeze
 * cannot fire. Any change to the Probe port moves its hashes, which freezes the witness at 0 until a reviewed PR
 * re-pins the identity (test/trusted-identities.test.mjs fails until it does).
 */
export function mizanIdentityPinned(reading, pinned = MIZAN_PINNED_IDENTITY) {
  if (!pinned || !reading) return false;
  const same = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
  return same(reading.source_hash, pinned.source_hash) && same(reading.implementation_hash, pinned.implementation_hash);
}

/**
 * Pure: resolves Mizan witness knobs in force for `mode`, enforcing MIZAN_BOUNDS, auto-floor rollback (0),
 * `parity.mizan_before_parity` gate (off by default), the parity mismatch freeze until 24 consecutive matches, and
 * the identity pin: a reading from an unpinned Probe port (`identityPinned` false) holds the weight at 0 in every
 * case, parity approval included (fail closed: callers that do not check the identity get weight 0).
 *
 * Before parity, the canon exception (parity_trust_only) lets the witness vote only "while its parity group runs
 * alongside": `parityRunning` (the `probe_mizan_witness_m15` row updated within MIZAN_PARITY_RUNNING_MS). Without it
 * the weight is 0 (`parity_not_running`). Since S3 retired the TradingView webhooks the group cannot run, so the
 * exception gives no weight until the owner amends the canon; the identity pin does not stand in for it.
 */
export function mizanKnobs(mode = "intraday", { policy = null, floor = null, parityApproved = false, parityFrozen = false, parityRunning = false, identityPinned = false } = {}) {
  const m = modeOf(mode);
  const vals = policy?.values ?? {};
  const weightFact = `mizan.de_weight_${m}`;
  const rawWeight = vals[weightFact];
  const fromAether = finite(rawWeight);
  const doctrineWeight = fromAether ? clampMizanFact(weightFact, rawWeight) : MIZAN_DEFAULTS[weightFact];
  const scoreFloor = clampMizanFact("mizan.score_floor", vals["mizan.score_floor"]) ?? MIZAN_DEFAULTS["mizan.score_floor"];
  const scoreWindow = clampMizanFact("mizan.score_window", vals["mizan.score_window"]) ?? MIZAN_DEFAULTS["mizan.score_window"];
  const minReadings = clampMizanFact("mizan.min_readings", vals["mizan.min_readings"]) ?? MIZAN_DEFAULTS["mizan.min_readings"];
  const beforeParity = vals["parity.mizan_before_parity"] === true;
  const floored = mizanFloorHolds({ policy, floor });

  let weight = doctrineWeight;
  let weightSource = fromAether ? "aether" : "anchor";
  if (floored) {
    weight = 0;
    weightSource = "floor_rollback";
  } else if (!parityApproved && !beforeParity) {
    weight = 0;
    weightSource = "awaiting_parity";
  } else if (!identityPinned) {
    weight = 0;
    weightSource = "identity_unpinned";
  } else if (!parityApproved) {
    if (!parityRunning) {
      weight = 0;
      weightSource = "parity_not_running";
    } else if (parityFrozen) {
      weight = 0;
      weightSource = "parity_mismatch_freeze";
    } else {
      weightSource = fromAether ? "aether_before_parity" : "before_parity";
    }
  }

  return {
    mode: m,
    weight,
    doctrine_weight: doctrineWeight,
    weight_source: weightSource,
    floored,
    active: weight > 0,
    before_parity: beforeParity,
    parity_approved: Boolean(parityApproved),
    parity_frozen: Boolean(parityFrozen),
    parity_running: Boolean(parityRunning),
    identity_pinned: Boolean(identityPinned),
    score_floor: scoreFloor,
    score_window: scoreWindow,
    min_readings: minReadings
  };
}

/**
 * Returns the 8 Nexus doctrine facts required by `cryptophys-aether#47` (`mizan_witness` + `parity_trust_only`).
 * Always reports `parity.mizan_before_parity: false` until Aether's owner-executed amendment is in force.
 */
export async function mizanDoctrineFacts(env, { now = Date.now() } = {}) {
  const { policy, floor } = await readMizanState(env, { now }).catch(() => ({ policy: null, floor: null }));
  const floored = mizanFloorHolds({ policy, floor });
  const vals = policy?.values ?? {};
  const out = {};
  for (const m of MIZAN_MODES) {
    const f = `mizan.de_weight_${m}`;
    const k = clampMizanFact(f, vals[f]) ?? MIZAN_DEFAULTS[f];
    out[f] = floored ? 0 : k;
  }
  out["mizan.score_floor"] = clampMizanFact("mizan.score_floor", vals["mizan.score_floor"]) ?? MIZAN_DEFAULTS["mizan.score_floor"];
  out["mizan.score_window"] = clampMizanFact("mizan.score_window", vals["mizan.score_window"]) ?? MIZAN_DEFAULTS["mizan.score_window"];
  out["mizan.min_readings"] = clampMizanFact("mizan.min_readings", vals["mizan.min_readings"]) ?? MIZAN_DEFAULTS["mizan.min_readings"];
  out["parity.mizan_before_parity"] = vals["parity.mizan_before_parity"] === true;
  return out;
}

// ---------------------------------------------------------------- parity tracking & latest reading

/**
 * Queries `engine_parity_registry` for `probe_mizan_witness_m15`.
 * Returns `{ approved, frozen, running, consecutive_matches, total_mismatches, updated_at }`.
 * A mismatch freezes weight at 0 until 24 consecutive matches earn `approved`. `running`: the row was updated within
 * MIZAN_PARITY_RUNNING_MS of `now` (the group compares alongside); never true while no comparison is written.
 */
export async function mizanParityState(db, { now = Date.now() } = {}) {
  const none = { approved: false, frozen: false, running: false, consecutive_matches: 0, total_mismatches: 0, updated_at: null };
  if (!db?.prepare) return none;
  try {
    // F6: a plain read on every decision, no DDL; a missing table (nothing ever compared) reads as no row.
    const row = await db.prepare(
      "SELECT status, consecutive_matches, total_mismatches, updated_at FROM engine_parity_registry WHERE engine = ? ORDER BY updated_at DESC LIMIT 1"
    ).bind("probe_mizan_witness_m15").first();
    if (!row) return none;
    const status = String(row.status ?? "candidate");
    const mismatches = Number(row.total_mismatches) || 0;
    const updatedMs = Date.parse(String(row.updated_at ?? ""));
    return {
      approved: status === "approved",
      frozen: mismatches > 0 && status !== "approved",
      running: Number.isFinite(updatedMs) && updatedMs <= now + 60_000 && now - updatedMs <= MIZAN_PARITY_RUNNING_MS,
      consecutive_matches: Number(row.consecutive_matches) || 0,
      total_mismatches: mismatches,
      updated_at: row.updated_at ?? null
    };
  } catch {
    return none;
  }
}

/**
 * Reconciles the 15m Mizan Probe local record (`localcalc-observed:<candleKey>:probe_mizan`):
 * 1. Persists latest witness numbers (`net_witness`, `prior_edge`, timestamps — never `action_label` or prices)
 *    to `SIGNAL_CACHE` under `MIZAN_LATEST_KEY`.
 * 2. When `candle:<candleKey>:probe_mizan_hud` webhook exists, compares `probe_mizan_witness` and records
 *    streak / revocation in `engine_parity_registry` under `probe_mizan_witness_m15`.
 */
export async function reconcileMizanProbeParity(env, candleKey, { now = Date.now() } = {}) {
  const buf = env?.WEBHOOK_BUFFER;
  if (!buf?.get || typeof candleKey !== "string" || !candleKey.includes(":15:")) return null;
  const record = parse(await buf.get(`localcalc-observed:${candleKey}:probe_mizan`), null);
  if (!record || record.engine !== "probe_mizan") return null;

  const comparable = record?.values?.comparable?.probe_mizan_hud;
  const openMs = Number(String(candleKey).split(":").pop());
  const closeMs = Number.isFinite(openMs) ? openMs + 15 * 60_000 : Date.parse(record.candle_time ?? "");
  if (comparable && finite(comparable.net_witness) && finite(comparable.prior_edge) && finite(closeMs) && env?.SIGNAL_CACHE?.put) {
    const reading = {
      candle_key: candleKey,
      candle_time: record.candle_time ?? new Date(openMs).toISOString(),
      close_time: new Date(closeMs).toISOString(),
      close_ms: closeMs,
      net_witness: comparable.net_witness,
      prior_edge: comparable.prior_edge,
      // The Probe port's identity, for the pin check (mizanIdentityPinned); hashes only, never values or prices.
      source_hash: typeof record?.provenance?.source_hash === "string" ? record.provenance.source_hash : null,
      implementation_hash: typeof record?.provenance?.implementation_hash === "string" ? record.provenance.implementation_hash : null,
      computed_at: record.computed_at ?? new Date(now).toISOString()
    };
    const prev = parse(await env.SIGNAL_CACHE.get(MIZAN_LATEST_KEY).catch(() => null), null);
    // F6: write only a newer close (the sweep revisits recent candles every pass; an equal close is already stored).
    if (!prev || !finite(prev.close_ms) || closeMs > prev.close_ms) {
      await env.SIGNAL_CACHE.put(MIZAN_LATEST_KEY, JSON.stringify(reading), { expirationTtl: 60 * 60 * 24 * 7 });
    }
  }

  // F6: the Probe's TradingView alert can only arrive while webhooks are ingested (WEBHOOK_INGEST "on", S3's rollback);
  // otherwise the read is skipped (nothing writes the key since S3).
  if (webhookIngestMode(env) !== "on") return { stored: Boolean(comparable), compared: false };
  const hook = parse(await buf.get(`candle:${candleKey}:probe_mizan_hud`), null);
  const id = groupIdentityOf(record, "probe_mizan_witness");
  if (!hook || !id || !env?.DB?.prepare) return { stored: Boolean(comparable), compared: false };

  await ensureParitySchema(env.DB);
  const atIso = new Date(now).toISOString();
  await registerIdentity(env.DB, id, atIso);
  const policy = policyFromEnv(env);
  const cmp = compareWithWebhooks(record, { probe_mizan_hud: hook }, policy, groupCompareOptions("probe_mizan_witness"));
  const recorded = await recordComparison(env.DB, id, candleKey, cmp, policy, atIso);
  return { stored: Boolean(comparable), compared: true, status: cmp.status, recorded };
}

/** Reads latest 15m Mizan witness values from KV. Marks `stale` past 45 minutes. Never throws. */
export async function mizanNow(env, { now = Date.now() } = {}) {
  try {
    const r = parse(await env?.SIGNAL_CACHE?.get?.(MIZAN_LATEST_KEY), null);
    if (!r || !finite(r.net_witness) || !finite(r.prior_edge)) return null;
    const closeMs = finite(r.close_ms) ? r.close_ms : Date.parse(r.close_time ?? "");
    const stale = !finite(closeMs) || now - closeMs > MIZAN_STALE_MS;
    return { ...r, close_ms: closeMs, stale };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- lean, card, and prompt

/** Pure: directional lean in [-1, 1] from neutral `net_witness` and `prior_edge`. Never reads action labels. */
export function mizanLean(reading) {
  if (!reading || reading.stale || !finite(reading.net_witness) || !finite(reading.prior_edge)) return null;
  const nw = clamp(reading.net_witness, -1, 1);
  const pe = clamp(reading.prior_edge, -1, 1);
  return r3(clamp(0.5 * nw + 0.5 * pe, -1, 1));
}

/** Pure: plain numeric summary for council & diagnostics. Zero prices or forbidden verdict words. */
export function mizanLine(reading) {
  if (!reading) return "Mizan Probe: no closed 15m reading yet.";
  const nw = finite(reading.net_witness) ? `${reading.net_witness >= 0 ? "+" : ""}${r3(reading.net_witness)}` : "n/a";
  const pe = finite(reading.prior_edge) ? `${reading.prior_edge >= 0 ? "+" : ""}${r3(reading.prior_edge)}` : "n/a";
  const staleNote = reading.stale ? " Stale past 45m: out of quorum." : "";
  return `Mizan Probe (${reading.candle_time ?? "15m"}): net_witness ${nw}, prior_edge ${pe} (Markov and dollar dials neutral).${staleNote}`;
}

/** Pure: MIZAN witness card for Decision Engine quorum (`key: "MIZAN"`). */
export function mizanCard(reading, { weight = 0, knobs = {} } = {}) {
  const lean = mizanLean(reading);
  const side = !finite(lean) || Math.abs(lean) < 0.15 ? "NEUTRAL" : lean > 0 ? "BULLISH" : "BEARISH";
  return {
    key: "MIZAN",
    label: "Mizan Oracle",
    role: "Mizan Probe neutral witness",
    weight,
    available: Boolean(knobs?.active) && Boolean(reading) && finite(lean),
    stale: Boolean(reading?.stale),
    lean: finite(lean) ? lean : null,
    side,
    decision: null,
    confidence: null,
    summary: mizanLine(reading),
    at: reading?.close_time ?? null
  };
}

// ---------------------------------------------------------------- scoring & automatic floor

/** Records one directional 15m Mizan witness reading (`|lean| >= 0.15`) in `lens_readings`. Non-fatal. */
export async function recordMizanReading(db, { closeMs, lean, mode = null }, { now = Date.now() } = {}) {
  if (!db?.prepare || !finite(closeMs) || !finite(lean) || Math.abs(lean) < 0.15) return false;
  try {
    await ensureLensReadingsSchema(db);
    const id = `mizan:${closeMs}`;
    const side = lean > 0 ? 1 : -1;
    const stmts = lensReadingStatements(db, { id, lens: "mizan", kind: "witness", at_ms: closeMs, mode, side, outcome: null, detail: { lean: r3(lean) } }, { now });
    const r = await stmts[0].run();
    return Number(r?.meta?.changes) > 0;
  } catch {
    return false;
  }
}

/**
 * Scores pending Mizan witness readings against 15m closes in `lens_readings`. Never throws.
 * F7: only readings the cached series can still score are selected (closed at or before its last bar), so readings
 * that can never be scored do not hold the 100-row batch. A reading the series cannot score at all (older than the
 * series, a missing bar, a market gap, no ATR) is marked `void`: it leaves the queue and never counts in the floor
 * (which reads hit and miss only). A reading still inside its horizon stays pending.
 */
export async function scoreMizanReadings(env, { now = Date.now() } = {}) {
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  if (!db?.prepare || !kv?.get) return { status: "unavailable" };
  try {
    await ensureLensReadingsSchema(db);
    const series = parse(await kv.get("market-data:v2:series:OANDA:XAUUSD|15m"), null);
    const bars = Array.isArray(series?.candles) ? series.candles : [];
    if (bars.length < 30) return { status: "no_bars" };
    const firstClose = Date.parse(bars[0]?.close_time ?? "");
    const lastClose = Date.parse(bars[bars.length - 1]?.close_time ?? "");
    if (!Number.isFinite(firstClose) || !Number.isFinite(lastClose)) return { status: "no_bars" };
    const pending = (await db.prepare(
      "SELECT id, at_ms, side FROM lens_readings WHERE lens = 'mizan' AND outcome IS NULL AND at_ms <= ? ORDER BY at_ms ASC LIMIT 100"
    ).bind(lastClose).all()).results ?? [];
    let scored = 0, voided = 0;
    for (const row of pending) {
      const atMs = Number(row.at_ms);
      let outcome = null;
      if (atMs < firstClose) outcome = "void";
      else {
        const stance = Number(row.side) > 0 ? "BUY" : "SELL";
        const s = scoreStance({ stance, bars, closeMs: atMs, horizon: MIZAN_SCORE_HORIZON });
        outcome = s.result === "hit" || s.result === "miss" || s.result === "neutral" ? s.result : s.result === "no_data" ? "void" : null;
      }
      if (!outcome) continue;
      const u = await db.prepare("UPDATE lens_readings SET outcome = ?, scored_ms = ? WHERE id = ? AND outcome IS NULL").bind(outcome, now, row.id).run();
      if (Number(u?.meta?.changes) > 0) { if (outcome === "void") voided += 1; else scored += 1; }
    }
    const cutoff = now - MIZAN_READINGS_KEEP_DAYS * 86_400_000;
    await db.prepare("DELETE FROM lens_readings WHERE lens = 'mizan' AND at_ms < ?").bind(cutoff).run();
    return { status: "ok", pending: pending.length, scored, voided };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 160) };
  }
}

/** Price-free Telegram notice when Mizan witness drops to 0. */
export function mizanFloorLine(score, floorShare) {
  return `Mizan Oracle: weight dropped to 0 in every mode. Hit share ${Math.round(score.share * 100)}% over the last ${score.n} readings (floor ${Math.round(floorShare * 100)}%). Only a newer Aether doctrine lifts it.`;
}

/**
 * Automatic floor step: once >= `min_readings` (default 40) decisive readings exist, a hit share below
 * `score_floor` (default 0.45) over the newest `score_window` (default 100) readings drops the weight to 0
 * in every mode at once, logging `mizan_weight_floor` in `omega_events` and notifying Telegram once.
 */
export async function mizanFloorStep(env, { now = Date.now(), notify = null, log = null } = {}) {
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  if (!db?.prepare || !kv?.put) return { status: "unavailable" };
  try {
    await ensureLensReadingsSchema(db);
    const { policy, floor } = await readMizanState(env, { now, fresh: true });
    const k = mizanKnobs("intraday", { policy, floor });
    const rows = (await db.prepare(
      "SELECT kind, outcome FROM lens_readings WHERE lens = 'mizan' AND outcome IN ('hit', 'miss') ORDER BY at_ms DESC LIMIT ?"
    ).bind(k.score_window).all()).results ?? [];
    const score = lensScore(rows, { window: k.score_window });
    if (k.floored || !(finite(score?.share) && score.n >= k.min_readings && score.share < k.score_floor)) {
      return { status: k.floored ? "floored" : "ok", score, floored: k.floored };
    }
    const nextFloor = {
      at_ms: now,
      doctrine_sha: policy?.doctrine_sha ?? null,
      weights_key: mizanWeightsKey(policy?.values),
      score: score.share,
      n: score.n,
      score_floor: k.score_floor,
      min_readings: k.min_readings
    };
    await kv.put(MIZAN_FLOOR_KEY, JSON.stringify(nextFloor));
    resetMizanStateMemoForTests();
    const detail = {
      score: score.share,
      n: score.n,
      score_floor: k.score_floor,
      score_window: k.score_window,
      min_readings: k.min_readings,
      modes: MIZAN_MODES
    };
    try {
      if (typeof log === "function") await log("mizan_weight_floor", detail);
      else await db.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, ?, ?, ?)").bind(now, "agent:mizan", "mizan_weight_floor", JSON.stringify(detail)).run();
    } catch { /* KV floor stands */ }
    try { if (typeof notify === "function") await notify(mizanFloorLine(score, k.score_floor)); } catch { /* best effort */ }
    return { status: "floored", dropped: true, score, floored: true };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 160) };
  }
}
