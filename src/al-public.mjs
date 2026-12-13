// AL_INTEGRATION surface `public` (owner 2026-12-11: "Bangun semua, switch default off"): price-free readings from the
// Algo Labs bar-close context beside PublicProjection.analysis(), for CTA's education posts only. This module is the
// reader: it reads one KV key (the snapshot src/al-public-snapshot.mjs writes at each Algo Labs 5m run) and nothing else.
// It never builds a structure frame, never imports the Algo Labs engine or src/algo-structure-frame.mjs (test/al-public.test.mjs
// ALP-9), and imports only the switch parser.
//
//   off     nothing is read or computed; analysis() is byte for byte what it was.
//   record  the snapshot is read and the fields are computed and stamped in the Worker's log ("al_public_record"),
//           but analysis() is returned unchanged.
//   on      analysis() carries the fields below; each is optional and absent when the snapshot lacks it or is stale.
//
// The fields (all optional; the shapes CTA feature-detects):
//   R1 structure_map.zones[] and zones_by_chart[chart][]: `volume` { pattern, formation_buy_pct, retest_buy_pct
//      (shares 0-1), retest_holds, retest_touches, rel_vol_ratio, source: mt5 | proxy | no_volume }, `sd_confirmed`
//      and `sd_sources` (source names only), from the order-block volume zone of the same chart (15m, H1) that
//      overlaps the zone by half and is on its side.
//   R2 structure_map.liquidity.pools[]: { kind PDH | PDL | EQH | EQL | PWH | PWL, side above | below, status intact |
//      swept | reclaimed, touches, swept_bars_ago?, tf, price } (price: the pool's level, as levels_to_watch carries).
//   R3 structure_map.range[chart]: `pd_pct` (0-100) and `location` (premium | equilibrium | discount), 15m and H1.
//   R4 session.orb: { london, new_york }: { status, width_class? compression | balanced | rotation, breakout? { way,
//      held, invalidated, bars_ago } } (src/opening-range.mjs; width / 1H ATR < 1.2 compression, > 2.0 rotation).
//   R5 amd: { state, direction?, since_ms? } (no score).
//   R6 structure[chart]: `swing_dir` and `internal_dir` (up | down), 15m and H1.
// Never: a validator, block, veto, guard, witness, boost, score or confidence, a plan, entry, stop or target, a BUY or
// SELL, or the lab's name (test/al-public.test.mjs walks the whole on payload).
import { alIntegrationMode } from "./al-integration.mjs";

export const AL_PUBLIC_SNAPSHOT_VERSION = "cryptophys.public-edu-snapshot.v1";
/** The one KV key (SIGNAL_CACHE): the latest snapshot only. */
export const AL_PUBLIC_SNAPSHOT_KEY = "al:public:snapshot:v1";
/** The stored value lives an hour; the reader takes it only while its 5m bar closed at most AL_PUBLIC_FRESH_MS ago. */
export const AL_PUBLIC_SNAPSHOT_TTL_S = 3_600;
export const AL_PUBLIC_FRESH_MS = 15 * 60_000;
/** The charts the snapshot carries (the Algo Labs frames that map to a public chart). */
export const AL_PUBLIC_CHARTS = Object.freeze(["15m", "H1"]);
/** R4: the opening range's width in 1H ATR. */
export const ORB_WIDTH_CLASS = Object.freeze({ compression_below: 1.2, rotation_above: 2.0 });
/** R1: a volume zone types a public zone when it overlaps at least this share of the smaller band. */
export const AL_PUBLIC_ZONE_OVERLAP = 0.5;

export const VOLUME_PATTERNS = Object.freeze(["support_confluence", "resistance_confluence", "bullish_divergence", "bearish_divergence", "neutral"]);
export const VOLUME_SOURCES = Object.freeze(["mt5", "proxy", "no_volume"]);
export const POOL_KINDS = Object.freeze(["PDH", "PDL", "EQH", "EQL", "PWH", "PWL"]);
export const POOL_STATUSES = Object.freeze(["intact", "swept", "reclaimed"]);
export const PD_LOCATIONS = Object.freeze(["premium", "equilibrium", "discount"]);
export const ORB_STATUSES = Object.freeze(["ok", "range_incomplete", "session_clock_mismatch", "range_event", "not_formed", "window_over", "market_paused"]);
export const ORB_WIDTH_CLASSES = Object.freeze(["compression", "balanced", "rotation"]);
export const AMD_PUBLIC_STATES = Object.freeze(["INSUFFICIENT_DATA", "NONE", "ACCUMULATION", "MANIPULATION", "DISTRIBUTION", "INVALIDATED", "EXPIRED"]);
const DIRS = Object.freeze(["up", "down"]);
const POOL_TFS = Object.freeze(["5m", "15m", "1H"]);
const MAX_POOLS = 12;
const MAX_ZONES = 12;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const share = (v) => (finite(v) && v >= 0 && v <= 1 ? r2(v) : null);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const pick = (v, list) => (list.includes(v) ? v : null);
const band = (z) => z && finite(z.low) && finite(z.high) && z.low > 0 && z.low <= z.high;
const overlapShare = (a, b) => {
  const inter = Math.min(a.high, b.high) - Math.max(a.low, b.low);
  if (inter < 0) return 0;
  const smaller = Math.min(a.high - a.low, b.high - b.low);
  return smaller > 0 ? inter / smaller : 1;
};
const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** The surface's mode (off | record | on) on a run's env: the one reader of AL_INTEGRATION's `public` surface. */
export function alPublicMode(env) {
  return alIntegrationMode(env, "public");
}

/** Pure: R4's width class from an opening range's width in 1H ATR (null without one). */
export function orbWidthClass(widthAtr) {
  if (!finite(widthAtr) || widthAtr < 0) return null;
  if (widthAtr < ORB_WIDTH_CLASS.compression_below) return "compression";
  if (widthAtr > ORB_WIDTH_CLASS.rotation_above) return "rotation";
  return "balanced";
}

/** Pure: a snapshot that is well formed and whose bar closed within `freshMs` of `now` (and not in the future). */
export function freshSnapshot(snap, { now = Date.now(), freshMs = AL_PUBLIC_FRESH_MS } = {}) {
  if (!isPlain(snap) || snap.version !== AL_PUBLIC_SNAPSHOT_VERSION || !finite(snap.at_ms)) return false;
  return snap.at_ms <= now + 60_000 && now - snap.at_ms <= freshMs;
}

// ---------------------------------------------------------------- the public shapes (whitelists: a malformed snapshot leaks nothing)

const zoneSide = (side) => (side === "demand" || side === "demand_breaker" ? "demand" : side === "supply" || side === "supply_breaker" ? "supply" : null);
const sourceName = (s) => {
  const n = String(s ?? "").split("@")[0].trim().toLowerCase();
  return /^[a-z][a-z_]{1,30}$/.test(n) && !/^al_|algo/.test(n) ? n : null;
};

/** Pure: R1's fields of one stored volume zone ({ volume, sd_confirmed, sd_sources }), or null. */
export function publicVolumeOf(v) {
  if (!isPlain(v)) return null;
  const volume = {
    pattern: pick(v.pattern, VOLUME_PATTERNS),
    formation_buy_pct: share(v.formation_buy_pct),
    retest_buy_pct: share(v.retest_buy_pct),
    retest_holds: typeof v.retest_holds === "boolean" ? v.retest_holds : null,
    retest_touches: count(v.retest_touches),
    rel_vol_ratio: finite(v.rel_vol_ratio) && v.rel_vol_ratio >= 0 ? r2(v.rel_vol_ratio) : null,
    source: pick(v.source, VOLUME_SOURCES)
  };
  if (!volume.pattern || !volume.source) return null;
  const names = [...new Set((Array.isArray(v.sd_sources) ? v.sd_sources : []).map(sourceName).filter(Boolean))].slice(0, 6);
  return { volume, sd_confirmed: v.sd_confirmed === true, sd_sources: names };
}

/** Pure: the stored volume zone of `list` that types a public zone (same chart, its side, the largest overlap of at least half). */
export function matchVolumeZone(zone, list) {
  if (!band(zone) || !Array.isArray(list)) return null;
  let best = null, bestShare = AL_PUBLIC_ZONE_OVERLAP;
  for (const v of list) {
    if (!band(v) || zoneSide(v.side) !== zone.side) continue;
    const s = overlapShare(zone, v);
    if (s >= bestShare) { best = v; bestShare = s; }
  }
  return best;
}

/** Pure: R2's pools, sanitized (a level each), nearest first is the snapshot's own order. */
export function publicPools(list) {
  return (Array.isArray(list) ? list : []).map((p) => {
    const kind = pick(p?.kind, POOL_KINDS), side = p?.side === "above" || p?.side === "below" ? p.side : null;
    const status = pick(p?.status, POOL_STATUSES), price = r2(p?.price);
    if (!kind || !side || !status || price == null || !(price > 0)) return null;
    const ago = count(p.swept_bars_ago);
    return { kind, side, status, touches: count(p.touches) ?? 1, ...(status !== "intact" && ago != null ? { swept_bars_ago: ago } : {}), ...(POOL_TFS.includes(p.tf) ? { tf: p.tf } : {}), price };
  }).filter(Boolean).slice(0, MAX_POOLS);
}

/** Pure: R4's one session, or null. */
export function publicOrbSession(s) {
  if (!isPlain(s)) return null;
  const status = pick(s.status, ORB_STATUSES);
  if (!status) return null;
  const width = pick(s.width_class, ORB_WIDTH_CLASSES);
  const b = s.breakout;
  const breakout = isPlain(b) && DIRS.includes(b.way) && typeof b.held === "boolean" && typeof b.invalidated === "boolean" && count(b.bars_ago) != null
    ? { way: b.way, held: b.held, invalidated: b.invalidated, bars_ago: b.bars_ago } : null;
  return { status, ...(width ? { width_class: width } : {}), ...(breakout ? { breakout } : {}) };
}

/** Pure: R5, or null. */
export function publicAmd(a) {
  if (!isPlain(a)) return null;
  const state = pick(a.state, AMD_PUBLIC_STATES);
  if (!state) return null;
  return { state, ...(DIRS.includes(a.direction) ? { direction: a.direction } : {}), ...(finite(a.since_ms) && a.since_ms > 0 ? { since_ms: Math.round(a.since_ms) } : {}) };
}

/** Pure: R3 for one chart, or null. */
const publicRange = (r) => {
  if (!isPlain(r)) return null;
  const pct = finite(r.pd_pct) ? Math.round(Math.min(100, Math.max(0, r.pd_pct)) * 10) / 10 : null;
  const location = pick(r.location, PD_LOCATIONS);
  return pct == null && !location ? null : { ...(pct != null ? { pd_pct: pct } : {}), ...(location ? { location } : {}) };
};
/** Pure: R6 for one chart, or null. */
const publicTrend = (t) => {
  if (!isPlain(t)) return null;
  const out = { ...(DIRS.includes(t.swing_dir) ? { swing_dir: t.swing_dir } : {}), ...(DIRS.includes(t.internal_dir) ? { internal_dir: t.internal_dir } : {}) };
  return Object.keys(out).length ? out : null;
};

/**
 * Pure: `analysis` (publicAnalysis's output) with the fields of a fresh snapshot `snap` added (a new object; `analysis`
 * is never written). Returns { analysis, fields } where `fields` names what was added (empty when nothing was).
 */
export function withAlPublicFields(analysis, snap) {
  const fields = [];
  if (!isPlain(analysis) || !isPlain(snap)) return { analysis, fields };
  const out = { ...analysis };
  const sm = isPlain(analysis.structure_map) && Array.isArray(analysis.structure_map.zones) ? analysis.structure_map : null;
  if (sm) {
    const map = { ...sm };
    const zonesOf = isPlain(snap.zones) ? snap.zones : {};
    let typed = 0;
    const typeZone = (z) => {
      if (!AL_PUBLIC_CHARTS.includes(z?.chart)) return z;
      const v = publicVolumeOf(matchVolumeZone(z, Array.isArray(zonesOf[z.chart]) ? zonesOf[z.chart].slice(0, MAX_ZONES) : []));
      if (!v) return z;
      typed += 1;
      return { ...z, ...v };
    };
    map.zones = sm.zones.map(typeZone);
    if (isPlain(sm.zones_by_chart)) map.zones_by_chart = Object.fromEntries(Object.entries(sm.zones_by_chart).map(([c, l]) => [c, Array.isArray(l) ? l.map(typeZone) : l]));
    if (typed) fields.push("structure_map.zones.volume");
    const pools = publicPools(snap.pools);
    if (pools.length) { map.liquidity = { pools }; fields.push("structure_map.liquidity.pools"); }
    if (isPlain(sm.range)) {
      let ranged = 0;
      map.range = Object.fromEntries(Object.entries(sm.range).map(([c, r]) => {
        const add = AL_PUBLIC_CHARTS.includes(c) && isPlain(r) ? publicRange(snap.range?.[c]) : null;
        if (add) ranged += 1;
        return [c, add ? { ...r, ...add } : r];
      }));
      if (ranged) fields.push("structure_map.range.pd_pct");
    }
    out.structure_map = map;
  }
  if (isPlain(analysis.structure)) {
    let trended = 0;
    out.structure = Object.fromEntries(Object.entries(analysis.structure).map(([c, s]) => {
      const add = AL_PUBLIC_CHARTS.includes(c) && isPlain(s) ? publicTrend(snap.trend?.[c]) : null;
      if (add) trended += 1;
      return [c, add ? { ...s, ...add } : s];
    }));
    if (trended) fields.push("structure.swing_dir");
  }
  if (isPlain(snap.orb)) {
    const london = publicOrbSession(snap.orb.london), ny = publicOrbSession(snap.orb.new_york);
    if (london || ny) {
      out.session = { ...(isPlain(analysis.session) ? analysis.session : {}), orb: { ...(london ? { london } : {}), ...(ny ? { new_york: ny } : {}) } };
      fields.push("session.orb");
    }
  }
  const amd = publicAmd(snap.amd);
  if (amd) { out.amd = amd; fields.push("amd"); }
  return fields.length ? { analysis: out, fields } : { analysis, fields };
}

const readJson = async (kv, key) => { try { return JSON.parse((await kv?.get?.(key)) || "null"); } catch { return null; } };

/**
 * The surface on one analysis() answer: { analysis, stamp }. off: `analysis` itself, no read (stamp null). record: the
 * snapshot is read and the fields computed; `analysis` itself is returned and the stamp ({ mode, fresh, at_ms, fields })
 * is logged. on: the analysis with the fields of a fresh snapshot (none when it is stale or absent).
 */
export async function alPublicAnalysis(env, analysis, { now = Date.now(), log = (line) => console.log(line) } = {}) {
  const mode = alPublicMode(env);
  if (mode === "off") return { analysis, stamp: null };
  const snap = await readJson(env?.SIGNAL_CACHE, AL_PUBLIC_SNAPSHOT_KEY);
  const fresh = freshSnapshot(snap, { now });
  const got = fresh ? withAlPublicFields(analysis, snap) : { analysis, fields: [] };
  const stamp = { surface: "public", mode, fresh, at_ms: fresh ? snap.at_ms : null, fields: got.fields };
  if (mode === "record") {
    try { log(`al_public_record ${JSON.stringify(stamp)}`); } catch { /* logging never breaks the answer */ }
    return { analysis, stamp };
  }
  return { analysis: got.analysis, stamp };
}

/** PublicProjection.analysis()'s step: the answer with the surface applied (alPublicAnalysis's analysis). Never throws. */
export async function withAlPublic(env, analysis, options = {}) {
  try { return (await alPublicAnalysis(env, analysis, options)).analysis; } catch { return analysis; }
}
