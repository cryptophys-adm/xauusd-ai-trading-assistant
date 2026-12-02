// PR-RFC2b (xauusd#798, the owner-ratified Addendum "Harmonic PRZ as Target Projection & Key Level"): the harmonic PRZ
// of the 1H, 4H and daily charts as Key Level Agent levels, behind HARMONIC_PRZ_LEVEL_MODE (off | record | on).
//
//   PRZ_PROJECTED       (leg C -> D active) one target-projection waypoint at the PRZ's near edge, and a Caution for the
//                       side that trades INTO the pattern's reversal (a short into a bullish PRZ, a long into a bearish
//                       one) while distance_to_prz_atr < PRZ_CAUTION_ATR (0.75, in the chart's own ATR).
//   D_IN_PRZ,           a reaction Key Level (the PRZ's low, mid and high), only when microstructure confirms the
//   REVERSAL_CONFIRMED  reversal on the pattern's side (microConfirmation). A Key Level Agent zone is direction-blind (a
//                       zone is support or resistance by where price stands), so the only way to keep a PRZ from serving
//                       a blind reversal entry is to keep it out of the zones: unconfirmed, the pattern is recorded as
//                       "held" and adds no level.
//   INVALIDATED,        never a level: the scan runs on every build from the closed bars, so a pattern that turns
//   EXPIRED             INVALIDATED or EXPIRED leaves the Key Levels at the next build ("removed" in the telemetry).
//
// The gate (every condition required, HARMONIC_PRZ_GATE): the 1H, 4H or daily chart (never 15m, 5m or 1m),
// geometry_score >= 0.70, prz.disjoint_projections === false (#723), prz.prz_width_atr <= 1.2.
//
// The weight (HARMONIC_PRZ_WEIGHT = 0.6, x the chart's timeframe weight in the Key Level Agent): the bottom of the
// Addendum's 0.6-0.7 band. A PRZ is built from Fibonacci ratios of the same swings the Projection Agent already reads, so
// it is a member of the projection family (it never adds a family to a zone that already has a Fibonacci level), and it
// sits level with Fibonacci 0.5 and PA lines (0.6), under the Fibonacci extensions (0.7), Fibonacci OTE (0.8), Whale/QM
// (0.9) and RBS/SBR (1.0). PR-RFC1 measured no harmonic setup (scripts/studies/rfc1/rfc1-report.md: "harmonic_prz ...
// not agents on main"), so an unmeasured source starts at the floor; a zone it joins gains score only through its own
// confluence with the other families (SMC OB, EQH/EQL, VAH/VAL, session opens).
//
// The microstructure confirmation of a reversal (microConfirmation), each signed +1 bullish, -1 bearish, 0 none, and
// counted only in the pattern's own direction:
//   gmi_absorption  the 15m HUD (KV hud:15:latest) `huds.fabio_amt.fields.footprint_status`, else
//                   `huds.aegis_footprint.fields.footprint_status` (gmi-core fp_status): BULL SQUEEZE, BUY WALL LIMIT,
//                   BULL ABSORPTION +1, their mirrors -1 (src/amd-inputs.mjs AMD_FOOTPRINT_SIDE, footprintStatusOf);
//   lens_b_sweep    lens B's state (KV liquidity:state:v1, read only while the lens is on): `at_ms` fresh within
//                   LIQUIDITY_STATE_FRESH_MS and `facts.sweep` with `reclaimed === true`, `age_min` (plus the time since
//                   `at_ms`) <= SWEEP_WITH_MAX_AGE_MIN; `side` "sell_side" +1, "buy_side" -1 (amdInputsOf, one rule with
//                   the AMD analyzer);
//   smc_choch_plus  the feed's closed 15m bars (KV market-data:v2:series:OANDA:XAUUSD|15m, the newest 160) through
//                   src/smc-structure.mjs analyzeSmc (SMC_V1): the newest `structure[]` event of `kind` "CHoCH+" (either
//                   tier) whose `break_idx` is at most SMC_CHOCH_MAX_BARS (12) closed bars old, with no later event of
//                   the other `direction`; its `direction`.
//
// `record` computes the same plan and the zones it would make, and keeps them OUT of the Key Levels: the reading, the
// stance, the trade, the EA signal and Omega are byte-equal to `off`; only the telemetry (strategy.harmonic_prz,
// decision.harmonic_prz) is new. The telemetry is price-free: words, counts, scores and ATR multiples.
import { detectHarmonicPatterns, HARMONIC_VIEW_BARS, isDeadHarmonicState } from "./harmonic-patterns.mjs";
import { amdInputsOf } from "./amd-inputs.mjs";
import { analyzeSmc } from "./smc-structure.mjs";

export const HARMONIC_PRZ_LEVEL_VERSION = "cryptophys.harmonic-prz-levels.v1";
export const HARMONIC_PRZ_LEVEL_MODES = Object.freeze(["off", "record", "on"]);

/** HARMONIC_PRZ_LEVEL_MODE: "off" (the code default) | "record" | "on"; anything else is "off". */
export function harmonicPrzLevelMode(env) {
  const v = String(env?.HARMONIC_PRZ_LEVEL_MODE ?? "off").trim().toLowerCase();
  return HARMONIC_PRZ_LEVEL_MODES.includes(v) ? v : "off";
}

/** The charts whose PRZ may become a level: 1H, 4H and daily only (the Key Level Agent's timeframe keys and the feed's intervals). */
export const HARMONIC_PRZ_CHARTS = Object.freeze([
  Object.freeze({ tf: "60", label: "1H", interval: "1h" }),
  Object.freeze({ tf: "240", label: "4H", interval: "4h" }),
  Object.freeze({ tf: "D", label: "1D", interval: "1D" })
]);
/** The gate, every condition required. */
export const HARMONIC_PRZ_GATE = Object.freeze({ geometry_min: 0.7, disjoint_projections: false, prz_width_atr_max: 1.2 });
/** The base weight of a PRZ level (the Key Level Agent multiplies it by the chart's timeframe weight). */
export const HARMONIC_PRZ_WEIGHT = 0.6;
/** PRZ_PROJECTED: the opposing Caution while the PRZ's mid is nearer than this many of the chart's ATR. */
export const PRZ_CAUTION_ATR = 0.75;
/** At most this many patterns per chart and role (key level, waypoint): the detector's order (live first, geometry) decides. */
export const HARMONIC_PRZ_PER_CHART = 2;
/** smc_choch_plus: the 15m CHoCH+ counts while no later event points the other way and it is at most this many closed bars old. */
export const SMC_CHOCH_MAX_BARS = 12;
/** The telemetry's pattern rows (the counts cover every pattern). */
export const HARMONIC_PRZ_ROWS_MAX = 24;
/** The Key Level Agent's level kind (family: projection). */
export const HARMONIC_PRZ_KIND = "harmonic";
/** The reaction states (a Key Level with microstructure) and the projected one (a waypoint). */
const REACTION_STATES = Object.freeze(["D_IN_PRZ", "REVERSAL_CONFIRMED"]);
const MICRO_KEYS = Object.freeze(["gmi_absorption", "lens_b_sweep", "smc_choch_plus"]);

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const r4 = (v) => (finite(v) ? Math.round(v * 10000) / 10000 : null);
const closeMs = (c) => (typeof c?.close_time === "number" ? c.close_time : Date.parse(String(c?.close_time ?? "")));
const sideWord = (dir) => (dir > 0 ? "bullish" : "bearish");

/** Pure: the conditions of the gate a pattern fails ([] passes): geometry, disjoint, width (a missing width fails). */
export function harmonicPrzGateFailures(p) {
  const failed = [];
  if (!(finite(p?.geometry_score) && p.geometry_score >= HARMONIC_PRZ_GATE.geometry_min)) failed.push("geometry");
  if (p?.prz?.disjoint_projections !== false) failed.push("disjoint");
  if (!(finite(p?.prz?.prz_width_atr) && p.prz.prz_width_atr <= HARMONIC_PRZ_GATE.prz_width_atr_max)) failed.push("width");
  return failed;
}

/** Pure: the microstructure readings that confirm a reversal in `dir` (+1 bullish, -1 bearish): a subset of MICRO_KEYS, in order. */
export function microConfirmation(dir, micro) {
  if (!(dir === 1 || dir === -1)) return [];
  return MICRO_KEYS.filter((k) => micro?.[k] === dir);
}

/** Pure: one detected pattern as the inputs carry it (the fields the plan and the telemetry read; the PRZ on the feed's scale). */
function slimPattern(p) {
  return {
    pattern: p.pattern, name: p.name, direction: p.direction, state: p.state, scale_k: p.scale_k,
    geometry_score: p.geometry_score, distance_to_prz_atr: p.distance_to_prz_atr,
    prz: { prz_low: p.prz?.prz_low ?? null, prz_high: p.prz?.prz_high ?? null, prz_mid: p.prz?.prz_mid ?? null, prz_width_atr: p.prz?.prz_width_atr ?? null, disjoint_projections: p.prz?.disjoint_projections ?? null }
  };
}

/**
 * Pure: the scan of the 1H, 4H and daily feed candles ({ "60": [...], "240": [...], D: [...] }, { open_time, close_time,
 * open, high, low, close }): per chart the newest HARMONIC_VIEW_BARS (160) bars closed at or before `now` (the Nexus
 * Harmonics page's window), through detectHarmonicPatterns. { [tf]: { status, atr, patterns: [slim] } }.
 */
export function harmonicPrzScan(series = {}, { now = Date.now() } = {}) {
  const out = {};
  for (const c of HARMONIC_PRZ_CHARTS) {
    const bars = (Array.isArray(series?.[c.tf]) ? series[c.tf] : [])
      .filter((x) => finite(x?.close) && x.close > 0 && Number.isFinite(closeMs(x)) && closeMs(x) <= now)
      .sort((a, b) => closeMs(a) - closeMs(b))
      .slice(-HARMONIC_VIEW_BARS);
    const det = detectHarmonicPatterns(bars, { timeframe: c.label });
    out[c.tf] = { status: det.status, atr: det.atr ?? null, patterns: (det.patterns ?? []).map(slimPattern) };
  }
  return out;
}

/** Pure: the smc_choch_plus reading of one SMC analysis ({ bars, structure }): +1, -1 or 0 (see the header). */
export function chochPlusOf(a) {
  const ev = Array.isArray(a?.structure) ? a.structure : [];
  const n = Number.isInteger(a?.bars) ? a.bars : 0;
  let at = -1;
  for (let i = ev.length - 1; i >= 0; i -= 1) if (ev[i]?.kind === "CHoCH+" && (ev[i].direction === 1 || ev[i].direction === -1)) { at = i; break; }
  if (at < 0) return 0;
  const e = ev[at];
  if (!Number.isInteger(e.break_idx) || n - 1 - e.break_idx > SMC_CHOCH_MAX_BARS || n - 1 - e.break_idx < 0) return 0;
  return ev.slice(at + 1).some((x) => x?.direction === -e.direction) ? 0 : e.direction;
}

/**
 * Pure: the microstructure readings (signed, price-free) from lens B's stored state (or null), the 15m HUD snapshot and
 * the feed's 15m candles. { gmi_absorption, lens_b_sweep, smc_choch_plus }.
 */
export function harmonicMicroOf({ liquidityState = null, m15Snapshot = null, m15Candles = [], now = Date.now() } = {}) {
  const { corroboration } = amdInputsOf({ liquidityState, m15Snapshot, now });
  let choch = 0;
  try { choch = chochPlusOf(analyzeSmc(m15Candles, { timeframe: "15m", now })); } catch { choch = 0; }
  return { gmi_absorption: corroboration.gmi_absorption, lens_b_sweep: corroboration.lens_b_sweep, smc_choch_plus: choch };
}

/**
 * Pure: the plan of the inputs' `harmonicPrz` ({ mode, charts: harmonicPrzScan, micro: harmonicMicroOf }) at `price`, or
 * null when it is absent or "off":
 *   levels    [{ price, tf, label, weight, role }] for the Key Level Agent (rawLevels' harmonic list; role "waypoint" or
 *             "key_level"), the feed's scale;
 *   cautions  [{ side, tf, pattern, direction, distance_to_prz_atr, text }] (PRZ_PROJECTED only), price-free;
 *   rows      the telemetry's pattern rows (price-free), counts, and the gate and micro readings.
 * Roles: rejected (the gate), removed (INVALIDATED, EXPIRED), waypoint (PRZ_PROJECTED), key_level (D_IN_PRZ,
 * REVERSAL_CONFIRMED with microstructure), held (the same without), capped (over HARMONIC_PRZ_PER_CHART).
 */
export function harmonicPrzPlan(harmonicPrz, { price = null } = {}) {
  const mode = harmonicPrz?.mode;
  if (mode !== "record" && mode !== "on") return null;
  const micro = Object.fromEntries(MICRO_KEYS.map((k) => [k, [1, -1].includes(harmonicPrz?.micro?.[k]) ? harmonicPrz.micro[k] : 0]));
  const levels = [], cautions = [], rows = [];
  const counts = { scanned: 0, rejected: 0, removed: 0, waypoint: 0, key_level: 0, held: 0, capped: 0 };
  const seenCaution = new Set();
  for (const c of HARMONIC_PRZ_CHARTS) {
    const scan = harmonicPrz?.charts?.[c.tf];
    let kl = 0, wp = 0;
    for (const p of Array.isArray(scan?.patterns) ? scan.patterns : []) {
      counts.scanned += 1;
      const dir = p?.direction === 1 || p?.direction === -1 ? p.direction : 0;
      const failed = dir ? harmonicPrzGateFailures(p) : ["direction"];
      const confirmedBy = REACTION_STATES.includes(p?.state) ? microConfirmation(dir, micro) : [];
      const prz = p?.prz ?? {};
      let role;
      if (failed.length) role = "rejected";
      else if (isDeadHarmonicState(p.state)) role = "removed";
      else if (p.state === "PRZ_PROJECTED") role = wp < HARMONIC_PRZ_PER_CHART && finite(prz.prz_low) && finite(prz.prz_high) ? "waypoint" : "capped";
      else if (REACTION_STATES.includes(p.state)) role = !confirmedBy.length ? "held" : kl < HARMONIC_PRZ_PER_CHART && [prz.prz_low, prz.prz_mid, prz.prz_high].every(finite) ? "key_level" : "capped";
      else role = "rejected";
      counts[role] += 1;
      const name = `${sideWord(dir)} ${p?.name ?? p?.pattern ?? "harmonic"}`;
      if (role === "waypoint") {
        wp += 1;
        // The near edge: a bullish PRZ lies below price (D forms down), so its high is met first; a bearish one its low.
        levels.push({ price: dir > 0 ? prz.prz_high : prz.prz_low, tf: c.tf, label: `${name} projected PRZ (target)`, weight: HARMONIC_PRZ_WEIGHT, role });
      } else if (role === "key_level") {
        kl += 1;
        for (const [k, w] of [["prz_low", "low"], ["prz_mid", "mid"], ["prz_high", "high"]]) levels.push({ price: prz[k], tf: c.tf, label: `${name} PRZ ${w}`, weight: HARMONIC_PRZ_WEIGHT, role });
      }
      // The opposing Caution (PRZ_PROJECTED, gated, near): the side trading into the reversal, once per side and chart.
      const near = finite(p?.distance_to_prz_atr) && p.distance_to_prz_atr < PRZ_CAUTION_ATR;
      if (!failed.length && p.state === "PRZ_PROJECTED" && near) {
        const side = dir > 0 ? "short" : "long";
        const key = `${side}:${c.tf}`;
        if (!seenCaution.has(key)) {
          seenCaution.add(key);
          cautions.push({ side, tf: c.label, pattern: p.pattern, direction: sideWord(dir), distance_to_prz_atr: r2(p.distance_to_prz_atr),
            text: `a projected ${name} PRZ on the ${c.label} chart lies ${r2(p.distance_to_prz_atr)} ATR away: a ${side} runs into its reversal zone` });
        }
      }
      rows.push({ tf: c.label, pattern: p?.pattern ?? null, name: p?.name ?? null, direction: dir ? sideWord(dir) : null, state: p?.state ?? null, role,
        geometry_score: r4(p?.geometry_score), prz_width_atr: r4(prz.prz_width_atr), disjoint_projections: prz.disjoint_projections ?? null,
        distance_to_prz_atr: r4(p?.distance_to_prz_atr), failed, confirmed_by: confirmedBy });
    }
  }
  const ORDER = ["key_level", "held", "waypoint", "capped", "removed", "rejected"];
  rows.sort((a, b) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role));
  return {
    mode, levels: levels.filter((l) => finite(l.price) && l.price > 0), cautions, micro, counts,
    rows: rows.slice(0, HARMONIC_PRZ_ROWS_MAX), price_known: finite(price)
  };
}

/**
 * Pure: the zones' change the PRZ levels make (price-free): `base` and `with` are the Key Level Agent's zones near price
 * without and with them. A zone is named by its edges; a candidate added or removed is given by its role, its distance
 * from price in 1H ATR, its families, sources, strength and whether a PRZ level is a member.
 */
export function harmonicPrzEffect(base, withPrz, { price = null, atrH1 = null } = {}) {
  const key = (z) => `${z.low}:${z.high}`;
  const baseKeys = new Set((base || []).map(key)), withKeys = new Set((withPrz || []).map(key));
  const candKeys = (zs) => new Set((zs || []).filter((z) => z.candidate).map(key));
  const bc = candKeys(base), wc = candKeys(withPrz);
  const words = (z) => ({
    role: z.role ?? null, distance_atr: finite(price) && finite(atrH1) && atrH1 > 0 ? r2(Math.abs(z.price - price) / atrH1) : null,
    families: [...(z.families ?? [])], sources: z.sources ?? null, strength: z.strength ?? null,
    harmonic: (z.members ?? []).some((m) => m.kind === HARMONIC_PRZ_KIND)
  });
  return {
    zones_near: { without: (base || []).length, with: (withPrz || []).length },
    zones_added: (withPrz || []).filter((z) => !baseKeys.has(key(z))).length,
    zones_removed: (base || []).filter((z) => !withKeys.has(key(z))).length,
    zones_with_prz: (withPrz || []).filter((z) => (z.members ?? []).some((m) => m.kind === HARMONIC_PRZ_KIND)).length,
    candidates_added: (withPrz || []).filter((z) => z.candidate && !bc.has(key(z))).map(words),
    candidates_removed: (base || []).filter((z) => z.candidate && !wc.has(key(z))).map(words)
  };
}

/** Pure: the telemetry strategy.harmonic_prz and decision.harmonic_prz carry (price-free). */
export function harmonicPrzTelemetry(plan, effect) {
  return {
    version: HARMONIC_PRZ_LEVEL_VERSION, mode: plan.mode, applied: plan.mode === "on",
    gate: { timeframes: HARMONIC_PRZ_CHARTS.map((c) => c.label), ...HARMONIC_PRZ_GATE, weight: HARMONIC_PRZ_WEIGHT, caution_atr: PRZ_CAUTION_ATR },
    micro: plan.micro, counts: plan.counts,
    levels: { waypoint: plan.levels.filter((l) => l.role === "waypoint").length, key_level: plan.levels.filter((l) => l.role === "key_level").length },
    cautions: plan.cautions, effect, patterns: plan.rows
  };
}

/** Pure: the PRZ Cautions for a side (dir +1 long, -1 short) while the telemetry is applied ("on"), else [] (record: none). */
export function harmonicPrzCautions(dir, telemetry) {
  if (telemetry?.applied !== true || !(dir === 1 || dir === -1)) return [];
  const side = dir > 0 ? "long" : "short";
  return (Array.isArray(telemetry.cautions) ? telemetry.cautions : []).filter((c) => c.side === side).map((c) => c.text);
}
