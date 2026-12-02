// The AMD analyzer's inputs beside the bars (#707; the #732 review): one rule for src/decision-engine.mjs and
// src/amd-view.mjs. Pure, price-free.
import { LIQUIDITY_STATE_FRESH_MS, SWEEP_WITH_MAX_AGE_MIN } from "./liquidity-lens.mjs";

const finite = (v) => typeof v === "number" && Number.isFinite(v);

/**
 * The AMD analyzer's HTF bias and Lens B / GMI corroboration, one rule for the decision engine (assess) and the Nexus
 * view (/api/amd), so the two can never disagree (the #732 review, P2: the view passed none and its pillar always read
 * 0; the engine read `loaded.liquidity.sweeps`, a key the stored state never has, so its lens_b_sweep was always false).
 * The bias is the strategy's direction ("LONG" / "SHORT", or a signed number). The corroboration is read from the stored state:
 * - `lens_b_sweep`: lens B's state (KV liquidity:state:v1) is fresh and holds a reclaimed sweep at most
 *   SWEEP_WITH_MAX_AGE_MIN old at read time (its stored age plus the time since the state was written);
 * - `gmi_absorption`: the latest 15m HUD's `fabio_amt.fields.footprint_status` or `aegis_footprint.fields.footprint_status`
 *   reads ABSORPTION, SQUEEZE or WALL (local-engines/producer/src/hud-snapshot.mjs; never kinetic_engine.fp_status, which does not exist).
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
  const lens_b_sweep = Boolean(lensFresh && sweep?.reclaimed === true && ageNow != null && ageNow <= SWEEP_WITH_MAX_AGE_MIN);
  const fpStatus = m15Snapshot?.huds?.fabio_amt?.fields?.footprint_status
    ?? m15Snapshot?.huds?.aegis_footprint?.fields?.footprint_status
    ?? "";
  const gmi_absorption = /ABSORPTION|SQUEEZE|WALL/i.test(String(fpStatus));
  return { htfBias, corroboration: { lens_b_sweep, gmi_absorption } };
}

