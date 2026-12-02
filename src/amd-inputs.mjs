// The AMD analyzer's inputs beside the bars (#707; the #732 review): one rule for src/decision-engine.mjs and
// src/amd-view.mjs. Pure, price-free.
import { LIQUIDITY_STATE_FRESH_MS, SWEEP_WITH_MAX_AGE_MIN } from "./liquidity-lens.mjs";

const finite = (v) => typeof v === "number" && Number.isFinite(v);

/** GMI's footprint verdicts that corroborate an AMD box, by side (gmi-core fpStatus; the rest, CVD divergences and "NO LTF DATA", do not). */
export const AMD_FOOTPRINT_SIDE = Object.freeze({
  "BULL SQUEEZE": 1, "BUY WALL LIMIT": 1, "BULL ABSORPTION": 1,
  "BEAR SQUEEZE": -1, "SELL WALL LIMIT": -1, "BEAR ABSORPTION": -1
});

/** Pure: the 15m HUD's GMI footprint verdict, from fabio_amt, else aegis_footprint (both carry gmi-core's fp_status); null if none. */
export function footprintStatusOf(snapshot) {
  for (const id of ["fabio_amt", "aegis_footprint"]) {
    const s = snapshot?.huds?.[id]?.fields?.footprint_status;
    if (typeof s === "string" && s.trim()) return s.trim();
  }
  return null;
}

/**
 * The AMD analyzer's HTF bias and Lens B / GMI corroboration, one rule for the decision engine (assess) and the Nexus
 * view (/api/amd), so the two can never disagree (the #732 review, P2: the view passed none and its pillar always read
 * 0; the engine read `loaded.liquidity.sweeps`, a key the stored state never has, so its lens_b_sweep was always false).
 * The bias is the strategy's direction ("LONG" / "SHORT", or a signed number). The corroboration is read from the stored
 * state and is signed (AMD3, the #737 audit): +1 bullish, -1 bearish, 0 none. The analyzer counts it only in its box's own
 * direction, so opposite-side evidence never raises the pillar.
 * - `lens_b_sweep`: lens B's state (KV liquidity:state:v1) is fresh and holds a reclaimed sweep at most
 *   SWEEP_WITH_MAX_AGE_MIN old at read time (its stored age plus the time since the state was written); a sell-side sweep
 *   is +1 (bullish), a buy-side sweep -1, as liquidity-lens sweepFor reads "sweep_with";
 * - `gmi_absorption`: the latest 15m HUD's GMI footprint verdict (gmi-core `diagnostics.fp_status`, which the producer
 *   stores as `huds.fabio_amt.fields.footprint_status`, the same value in `huds.aegis_footprint`; there is no
 *   `kinetic_engine` fp_status, so the old read was always false): BULL SQUEEZE / BUY WALL LIMIT / BULL ABSORPTION +1,
 *   their mirrors -1, anything else 0.
 * Pure. No price.
 */
export function amdInputsOf({ strategy = null, liquidityState = null, m15Snapshot = null, now = Date.now() } = {}) {
  // buildStrategy's direction is "LONG", "SHORT" or "NONE" (src/strategy-engine.mjs); a number is read by its sign. The
  // engine's old `direction > 0` never matched the strings, so its HTF bias was always NEUTRAL.
  const d = strategy?.direction;
  const dir = d === "LONG" ? 1 : d === "SHORT" ? -1 : finite(d) ? Math.sign(d) : 0;
  const htfBias = dir > 0 ? "BULLISH" : dir < 0 ? "BEARISH" : "NEUTRAL";
  const at = Number(liquidityState?.at_ms);
  const sweep = liquidityState?.facts?.sweep ?? null;
  const lensFresh = Number.isFinite(at) && now - at >= 0 && now - at <= LIQUIDITY_STATE_FRESH_MS;
  // The sweep's age now: `age_min` is its age when lens B wrote the state (`at_ms`), so the time since is added, the
  // same reading as liquidityFields' liquidity_sweep_age_min (src/liquidity-lens.mjs).
  const ageNow = finite(sweep?.age_min) && Number.isFinite(at) ? sweep.age_min + Math.round((now - at) / 60_000) : null;
  const sweepOk = Boolean(lensFresh && sweep?.reclaimed === true && ageNow != null && ageNow <= SWEEP_WITH_MAX_AGE_MIN);
  const lens_b_sweep = !sweepOk ? 0 : sweep.side === "sell_side" ? 1 : sweep.side === "buy_side" ? -1 : 0;
  const gmi_absorption = AMD_FOOTPRINT_SIDE[String(footprintStatusOf(m15Snapshot) ?? "").toUpperCase()] ?? 0;
  return { htfBias, corroboration: { lens_b_sweep, gmi_absorption } };
}

