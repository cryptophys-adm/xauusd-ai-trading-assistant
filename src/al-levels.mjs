// RFC #943, AL_INTEGRATION surface `levels` (owner 2026-12-11 via the orchestrator: "jangan tiru cara entry-nya tapi
// gunakan knowledge yang ada di algo labs"). The engine keeps its own entry path: the council decides, and the strategy's
// plans, Omega's entry zone, limit-first and the stop rules place the order. This surface only adds Algo Labs' levels to
// the Key Level Agent's existing sources:
//   zones      Algo Labs' 5m order blocks and breakers, and any primary zone it marks `sd_confirmed` (an SMC box that a
//              Prophet / GMI / whale supply-demand box overlaps by half; src/algo-structure-frame.mjs dedupeSdZones);
//   structure  the swing high and low of each Algo Labs frame's dealing range (5m, 15m, 1H) and its last BOS / CHoCH level;
//   prev_day   PDH and PDL (src/algo-labs-view.mjs computePrevDayLevels).
// Each joins as a raw level tagged `source: "algo_labs"` (alRawLevels), in the family its kind already has: an order
// block or breaker edge in the order-block family, an FVG edge in the liquidity family, a structure level in the swing
// family, PDH/PDL in the previous-day family. So an Algo Labs level confirms a zone only where no level of that family
// and timeframe already does (the Key Level Agent's independence rule), and it never removes a source.
//
// Integration point: the Key Level Agent's raw levels (src/key-level-agent.mjs rawLevels, through buildStrategy's
// buildKeyLevelsWithHarmonic), the same path the SMC OB levels (SMC_ZONE_AHEAD_MODE), the harmonic navigator's targets
// and the 1m PRZ levels join under their own "on". Every plan reads the clustered zones (zoneLevels), so the entry, the
// stop and the targets see Algo Labs' levels as they see the others; nothing downstream needs a new path. The zone typing
// (src/zone-types.mjs dsEvidence, the Prophet / GMI / whale boxes) is left as it is: Algo Labs' `sd_confirmed` flag is
// computed from those same boxes (computeAlgoLabsContext passes dsEvidence's boxes as the frame's externalSdBoxes), so
// adding Algo Labs' boxes to the typing would count the same evidence twice.
//
// Closed bars only, and no second frame build: the Algo Labs 5m run (runAlgoLabsPaperCron, about 8 s after every 5m
// close, only while ALGO_LABS_MODE is "paper") builds its frames anyway. When this surface is not "off" (or KEY_LEVEL_SET
// is "record" or "algo_labs", whose TP1 reads the snapshot's v2 targets: src/kls-algo-labs.mjs) it stores the
// levels at KV AL_LEVELS_SNAPSHOT_KEY, a ring of the last AL_LEVELS_RING bar closes (src/al-levels-snapshot.mjs builds
// it; only the Algo Labs view imports that module, so the decision path reaches no Algo Labs engine or detector, test
// HPM-4). The strategy inputs (loadStrategyInputs) take the newest snapshot whose 5m bar closed at or before the 15m
// close and at most AL_LEVELS_MAX_AGE_MS before it (no lookahead). With none, nothing is added and the record says
// "unavailable". The snapshot holds prices (internal state, on the feed's scale, like the strategy's own bars).
//
// Modes: "off" reads and writes nothing (today's behaviour byte for byte). "record": the levels ride in the inputs but
// buildStrategy does not read them; the decision stores `al_levels` (counts per kind and each level as a signed distance
// from price in ATR(1H): price-free). "on": the levels join the raw levels, and `al_levels.joined` counts the recorded
// key levels they are part of (decision.key_levels already holds prices; a zone with an Algo Labs member carries
// `al_levels`, the count of them).
//
// KEY_LEVEL_SET: under "all" and "record" the reading in force is the Key Level Agent's, so Algo Labs' levels are in it
// under "on". Under "smc_ict" they are not: the set is SMC_TOOLKIT's own boxes on the 15m, 1H, 4H and daily bars, and
// rule (d) reads only the reading's Z6 boxes (sd_levels). An Algo Labs box is not a Z6 box, and its `sd_confirmed` is
// derived from the Z6 boxes, so it adds no independent confirmation. Under "smc_ict_confluence" the Key Level Agent's
// candidates that meet the set are the zones: an Algo Labs level can help a candidate form, never qualify a zone alone.
//
// Hash impact: none. The strategy, the key-level agent and the decision engine are outside ENGINE_CODE
// (src/ledger-omega4.mjs), and v4 replays each decision's recorded key_levels.
import { alIntegrationMode } from "./al-integration.mjs";

export const AL_LEVELS_SNAPSHOT_KEY = "al:levels:snapshot:v1";
export const AL_LEVELS_SCHEMA = "cryptophys.al-levels.v1";
/**
 * The snapshot's own shape (KEY_LEVEL_SET algo_labs, owner 2026-12-12): v2 adds `targets`, Algo Labs' 5m target-confluence
 * clusters. The record stamp (alLevelsStamp) keeps AL_LEVELS_SCHEMA, so no record changes; readers tolerate a v1 snapshot
 * (no `targets`: none). The KV key stays AL_LEVELS_SNAPSHOT_KEY.
 */
export const AL_LEVELS_SNAPSHOT_SCHEMA = "cryptophys.al-levels.v2";
/** At most this many target-confluence clusters a side (the nearest to the frame's price) in a snapshot. */
export const AL_LEVELS_TARGETS_PER_SIDE = 8;
export const AL_LEVELS_SOURCE = "algo_labs";
/** The snapshots kept (newest last): three 5m closes cover one 15m bar, plus one spare for a late decision run. */
export const AL_LEVELS_RING = 4;
/** The oldest a snapshot's 5m bar may be against the decision's 15m close: two 5m bars. */
export const AL_LEVELS_MAX_AGE_MS = 10 * 60_000;
/** At most this many zones a side (the nearest to price) in a snapshot; at most this many levels in the decision's record. */
export const AL_LEVELS_ZONES_PER_SIDE = 4;
export const AL_LEVELS_RECORD_MAX = 16;
/**
 * Base weights of the raw levels (before the Key Level Agent's timeframe weight; the 5m chart has none, so a 5m level
 * takes AL_LEVEL_WEIGHT.tf_5m here). An order-block edge as the agent's own (0.7), an S&D-confirmed one heavier; a swing
 * or structure level as the agent's swings (0.9); PDH/PDL as the agent's previous-day high and low (1).
 */
/**
 * The 5m Algo Labs levels' clustering weight factor (the Key Level Agent's TF_WEIGHT has no 5m entry). A judgement call
 * (orchestrator 2026-12-11: accepted, named, stamped in decision.al_levels, untested against outcomes); record measures it.
 */
export const AL_LEVEL_5M_FACTOR = 0.75;
export const AL_LEVEL_WEIGHT = Object.freeze({ zone: 0.7, zone_sd: 0.85, fvg: 0.6, structure: 0.9, prev_day: 1, tf_5m: AL_LEVEL_5M_FACTOR });
/** MS2's rule version under "on" (src/mode-shadow.mjs ruleVersionOf): the plans read the levels, so the mode evidence restarts. */
export const AL_LEVELS_RULE_TOKEN = "al_levels@1";
const KV_TTL_S = 6 * 3600;
const M15 = 900_000;

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const pos = (x) => finite(x) && x > 0;
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const TF_CODE = Object.freeze({ "5m": "5", "15m": "15", "1H": "60" });
const ZONE_WORD = Object.freeze({ order_block: "order block", breaker: "breaker", fvg: "FVG" });
const STRUCT_WORD = Object.freeze({ swing_high: "swing high", swing_low: "swing low", bos: "BOS level", choch: "CHoCH level" });

/** The levels surface's mode ("off" | "record" | "on"). */
export const alLevelsMode = (env) => alIntegrationMode(env, "levels");

/** Pure: the ring with `snap` added (one per bar close, newest last, at most AL_LEVELS_RING). */
export function alLevelsRingWith(ring, snap) {
  const prior = (Array.isArray(ring) ? ring : []).filter((s) => finite(s?.bar_close_ms) && s.bar_close_ms !== snap?.bar_close_ms);
  return snap ? [...prior, snap].sort((a, b) => a.bar_close_ms - b.bar_close_ms).slice(-AL_LEVELS_RING) : prior.slice(-AL_LEVELS_RING);
}

/**
 * Stores the snapshot into the ring. Written while the levels surface is not "off", or when the caller says KEY_LEVEL_SET
 * wants it (`klsWants`: "record" or "algo_labs", src/kls-algo-labs.mjs alLevelsSnapshotWanted; the switch is read there, by
 * its one accessor); otherwise nothing is read or written. Never throws; returns a status.
 */
export async function writeAlLevelsSnapshot(env, snap, { klsWants = false } = {}) {
  if (alLevelsMode(env) === "off" && klsWants !== true) return "off";
  const kv = env?.SIGNAL_CACHE;
  if (!kv?.put || !snap) return "skipped";
  try {
    let ring = [];
    try { ring = JSON.parse((await kv.get(AL_LEVELS_SNAPSHOT_KEY)) ?? "[]"); } catch { ring = []; }
    await kv.put(AL_LEVELS_SNAPSHOT_KEY, JSON.stringify(alLevelsRingWith(ring, snap)), { expirationTtl: KV_TTL_S });
    return "written";
  } catch {
    return "failed";
  }
}

/** The stored ring ([] when absent or unreadable). Never throws. */
export async function readAlLevelsRing(env) {
  try {
    const v = JSON.parse((await env?.SIGNAL_CACHE?.get?.(AL_LEVELS_SNAPSHOT_KEY)) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Pure: the newest snapshot whose bar closed at or before `closeMs` and at most AL_LEVELS_MAX_AGE_MS before it; else null. */
export function alLevelsSnapshotAt(ring, closeMs) {
  if (!finite(closeMs)) return null;
  const ok = (Array.isArray(ring) ? ring : []).filter((s) => finite(s?.bar_close_ms) && s.bar_close_ms <= closeMs && closeMs - s.bar_close_ms <= AL_LEVELS_MAX_AGE_MS);
  return ok.sort((a, b) => b.bar_close_ms - a.bar_close_ms)[0] ?? null;
}

/**
 * Pure: the strategy inputs' `alLevels` from a selected snapshot (or null): { mode, available, bar_close_ms, age_ms,
 * zones, structure, prev_day }. Unavailable: empty lists. Null under "off".
 */
export function alLevelsInputsOf(snap, { mode, closeMs = null } = {}) {
  if (!mode || mode === "off") return null;
  if (!snap) return { mode, available: false, bar_close_ms: null, age_ms: null, zones: [], structure: [], prev_day: { pdh: null, pdl: null } };
  return {
    mode,
    available: true,
    bar_close_ms: snap.bar_close_ms,
    age_ms: finite(closeMs) ? closeMs - snap.bar_close_ms : null,
    zones: Array.isArray(snap.zones) ? snap.zones : [],
    structure: Array.isArray(snap.structure) ? snap.structure : [],
    prev_day: { pdh: pos(snap.prev_day?.pdh) ? snap.prev_day.pdh : null, pdl: pos(snap.prev_day?.pdl) ? snap.prev_day.pdl : null },
  };
}

/** The 15m close a strategy read at `now` belongs to (the newest one at or before it). */
export const closeAtOrBefore = (now) => Math.floor(now / M15) * M15;

/**
 * The strategy inputs' `alLevels` at the 15m close `closeMs` (one KV read): null under "off" (nothing read). Never throws.
 */
export async function readAlLevels(env, { closeMs } = {}) {
  const mode = alLevelsMode(env);
  if (mode === "off") return null;
  return alLevelsInputsOf(alLevelsSnapshotAt(await readAlLevelsRing(env), closeMs), { mode, closeMs });
}

/**
 * Pure: the Key Level Agent's raw levels of an `alLevels` input ([{ price, kind, tf, label, weight, source }]); [] unless
 * the input is "on" and available. `tf` is the Key Level Agent's code ("5", "15", "60", "D"); the 5m weight carries
 * AL_LEVEL_WEIGHT.tf_5m (the agent's TF_WEIGHT has no 5m entry and leaves it at x 1).
 */
export function alRawLevels(alLevels) {
  if (alLevels?.mode !== "on" || !alLevels.available) return [];
  const out = [];
  const tfw = (tf) => (tf === "5" ? AL_LEVEL_WEIGHT.tf_5m : 1);
  for (const z of Array.isArray(alLevels.zones) ? alLevels.zones : []) {
    if (!pos(z?.low) || !pos(z?.high) || z.high < z.low || !ZONE_WORD[z.kind] || (z.side !== "demand" && z.side !== "supply")) continue;
    const tf = TF_CODE[z.tf] ?? "5";
    const kind = z.kind === "fvg" ? "fvg" : "order block";
    const w = r2((z.kind === "fvg" ? AL_LEVEL_WEIGHT.fvg : z.sd ? AL_LEVEL_WEIGHT.zone_sd : AL_LEVEL_WEIGHT.zone) * tfw(tf));
    const name = `${z.tf ?? "5m"} Algo Labs ${z.side} ${ZONE_WORD[z.kind]}${z.sd ? " (S&D confirmed)" : ""}`;
    out.push({ price: z.high, kind, tf, label: `${name} top`, weight: w, source: AL_LEVELS_SOURCE });
    out.push({ price: z.low, kind, tf, label: `${name} bottom`, weight: w, source: AL_LEVELS_SOURCE });
  }
  for (const s of Array.isArray(alLevels.structure) ? alLevels.structure : []) {
    if (!pos(s?.price) || !STRUCT_WORD[s.kind] || !TF_CODE[s.tf]) continue;
    const tf = TF_CODE[s.tf];
    out.push({ price: s.price, kind: "swing", tf, label: `${s.tf} Algo Labs ${STRUCT_WORD[s.kind]}`, weight: r2(AL_LEVEL_WEIGHT.structure * tfw(tf)), source: AL_LEVELS_SOURCE });
  }
  const pd = alLevels.prev_day ?? {};
  if (pos(pd.pdh)) out.push({ price: pd.pdh, kind: "previous", tf: "D", label: "Algo Labs previous day high", weight: AL_LEVEL_WEIGHT.prev_day, source: AL_LEVELS_SOURCE });
  if (pos(pd.pdl)) out.push({ price: pd.pdl, kind: "previous", tf: "D", label: "Algo Labs previous day low", weight: AL_LEVEL_WEIGHT.prev_day, source: AL_LEVELS_SOURCE });
  return out;
}

/** Pure: the count of `source: "algo_labs"` members of a zone (0 when none). */
export const alMemberCount = (z) => (Array.isArray(z?.members) ? z.members.filter((m) => m?.source === AL_LEVELS_SOURCE).length : 0);

/**
 * Pure: the decision's `al_levels` (price-free; null under "off" or without an input): counts per kind, and each level
 * as { kind, tf, side?, sd?, dist_atr, width_atr? }: its signed distance from `price` in ATR(1H) (a zone's nearer edge,
 * 0 inside it), the nearest AL_LEVELS_RECORD_MAX. `keyLevels`: the decision's recorded key_levels, for `joined` (the
 * ones an Algo Labs level is part of; "on" only, null otherwise).
 */
export function alLevelsStamp(alLevels, { price = null, atrH1 = null, keyLevels = null } = {}) {
  if (!alLevels || !alLevels.mode || alLevels.mode === "off") return null;
  const zones = Array.isArray(alLevels.zones) ? alLevels.zones : [];
  const structure = Array.isArray(alLevels.structure) ? alLevels.structure : [];
  const pd = alLevels.prev_day ?? {};
  const counts = {
    order_block: zones.filter((z) => z?.kind === "order_block").length,
    breaker: zones.filter((z) => z?.kind === "breaker").length,
    fvg: zones.filter((z) => z?.kind === "fvg").length,
    sd_confirmed: zones.filter((z) => z?.sd === true).length,
    swing: structure.filter((s) => s?.kind === "swing_high" || s?.kind === "swing_low").length,
    bos: structure.filter((s) => s?.kind === "bos").length,
    choch: structure.filter((s) => s?.kind === "choch").length,
    prev_day: (pos(pd.pdh) ? 1 : 0) + (pos(pd.pdl) ? 1 : 0),
  };
  const ok = pos(price) && pos(atrH1);
  const at = (lo, hi) => (!ok ? null : r2(price < lo ? (lo - price) / atrH1 : price > hi ? (hi - price) / atrH1 : 0));
  const levels = [
    ...zones.filter((z) => pos(z?.low) && pos(z?.high)).map((z) => ({ kind: z.kind, tf: z.tf ?? "5m", side: z.side, ...(z.sd ? { sd: true } : {}), dist_atr: at(z.low, z.high), width_atr: ok ? r2((z.high - z.low) / atrH1) : null })),
    ...structure.filter((s) => pos(s?.price)).map((s) => ({ kind: s.kind, tf: s.tf, dist_atr: at(s.price, s.price) })),
    ...(pos(pd.pdh) ? [{ kind: "pdh", tf: "1D", dist_atr: at(pd.pdh, pd.pdh) }] : []),
    ...(pos(pd.pdl) ? [{ kind: "pdl", tf: "1D", dist_atr: at(pd.pdl, pd.pdl) }] : []),
  ].sort((a, b) => Math.abs(a.dist_atr ?? Infinity) - Math.abs(b.dist_atr ?? Infinity)).slice(0, AL_LEVELS_RECORD_MAX);
  const on = alLevels.mode === "on";
  return {
    schema: AL_LEVELS_SCHEMA,
    mode: alLevels.mode,
    // The clustering weights in use (the 5m factor is the judgement call AL_LEVEL_5M_FACTOR), so a record says what ran.
    weights: { tf_5m: AL_LEVEL_5M_FACTOR },
    available: Boolean(alLevels.available),
    snapshot_bar_close: finite(alLevels.bar_close_ms) ? new Date(alLevels.bar_close_ms).toISOString() : null,
    age_s: finite(alLevels.age_ms) ? Math.round(alLevels.age_ms / 1000) : null,
    counts,
    levels,
    // "on": the recorded key levels (decision.key_levels) an Algo Labs level is part of; null under "record".
    joined: on ? (Array.isArray(keyLevels) ? keyLevels.filter((k) => finite(k?.al_levels) && k.al_levels > 0).length : 0) : null,
    applied: on && Boolean(alLevels.available),
  };
}
