// RFC #943 (Algo Labs integration; owner 2026-12-09 "setuju ALI-D1, lanjutkan tahap A"): the switches of every Algo Labs
// integration surface in one text binding, `AL_INTEGRATION`, a comma list of `surface=mode` pairs such as
// "pm_shadow=record". The AI Worker is at Cloudflare's text-binding limit (TB-1), so the surfaces share one var.
//
//   pm_shadow     stage A: Omega position-management shadow (PR-ALI1)
//   signal_stamp  stage B: the Algo Labs stamp on the EA signal (PR-ALI2)
//   witness       stage C: the Algo Labs 5m witness card (src/al-witness.mjs): record stores it at weight 0 in effect; on
//                 counts it at w <= 0.10, every other witness scaled by 1 - w (owner 2026-12-11)
//   guard         stage G: Algo Labs' veto_side and hard blocks as a decision-time guardrail, veto only (src/al-guard.mjs)
//   levels        Algo Labs' zones, structure levels and PDH/PDL as one more key-level source (src/al-levels.mjs)
//   public        education only (owner 2026-12-11 "Bangun semua, switch default off"): price-free readings beside
//                 PublicProjection.analysis() for CTA, from a stored bar-close snapshot (src/al-public.mjs)
//   filter        the owner's all-agree checklist per decision side, veto only (src/al-filter.mjs)
//   zone_ladder   the zone ladder counterfactual in the paper measurement (owner 2026-12-11; src/al-zone-ladder.mjs):
//                 record only, it creates no order and has no on-path ("on" records like "record")
//
// Each surface is "off" | "record" | "on"; the code default is "off" for every surface (an unset or empty var turns them
// all off). An unknown surface or an unknown mode counts as "off". "on" is parsed, but no reader acts on it until the
// owner flips a surface after its evidence gate (AL-D2a): a reader that has no "on" behaviour yet treats it as "record".

export const AL_INTEGRATION_SURFACES = Object.freeze(["pm_shadow", "signal_stamp", "witness", "guard", "levels", "public", "filter", "zone_ladder"]);
export const AL_INTEGRATION_MODES = Object.freeze(["off", "record", "on"]);

/** Pure: the mode of every surface from the raw var; { pm_shadow, signal_stamp, witness, guard, levels, public, filter, zone_ladder }, each "off" | "record" | "on". */
export function parseAlIntegration(raw) {
  const out = Object.fromEntries(AL_INTEGRATION_SURFACES.map((k) => [k, "off"]));
  if (typeof raw !== "string") return out;
  for (const part of raw.split(",")) {
    const [k, v, ...rest] = part.split("=").map((x) => x.trim().toLowerCase());
    if (rest.length || !AL_INTEGRATION_SURFACES.includes(k) || !AL_INTEGRATION_MODES.includes(v)) continue;
    out[k] = v;
  }
  return out;
}

/** The raw AL_INTEGRATION of a run's env: this key's one reader (test/feature-switches.test.mjs FS-13). */
const rawOf = (env) => env?.AL_INTEGRATION;

/** The mode of one surface ("off" for an unknown surface). */
export function alIntegrationMode(env, surface) {
  if (!AL_INTEGRATION_SURFACES.includes(surface)) return "off";
  return parseAlIntegration(rawOf(env))[surface];
}

/** Pure: the canonical list form of a parsed value ("pm_shadow=record"), surfaces not "off" only, in surface order. */
export function formatAlIntegration(parsed) {
  return AL_INTEGRATION_SURFACES.filter((k) => parsed?.[k] && parsed[k] !== "off").map((k) => `${k}=${parsed[k]}`).join(",");
}

/**
 * Algo Labs cockpit (owner-approved): the surfaces whose "on" code path has shipped. guard (stage G): its holds join the
 * decision's guardrails. levels (owner 2026-12-11): its levels join the Key Level Agent's sources. witness (stage C): the card joins the decision's
 * quorum at w <= 0.10 (src/al-witness.mjs). public (2026-12-11): "on" returns the education fields on
 * PublicProjection.analysis() (src/al-public.mjs). filter: a side whose checklist is not all-pass gets the al_filter check. pm_shadow never commands Omega, signal_stamp is not built and zone_ladder is record only by design, so for them
 * "on" behaves exactly as "record".
 */
export const AL_INTEGRATION_ON_BUILT = Object.freeze(["guard", "levels", "witness", "public", "filter"]);

/** Pure: per surface, the mode requested and the mode in effect ("on" without a built on-path is in effect "record"). */
export function alIntegrationEffective(raw) {
  const parsed = parseAlIntegration(raw);
  return Object.fromEntries(AL_INTEGRATION_SURFACES.map((k) => {
    const requested = parsed[k];
    const built = AL_INTEGRATION_ON_BUILT.includes(k);
    const effective = requested === "on" && !built ? "record" : requested;
    return [k, { requested, effective, on_path_built: built, note: requested === "on" && !built ? "record (on-path not built)" : null }];
  }));
}

/** A run's AL_INTEGRATION per surface, requested beside effective (alIntegrationEffective on this env's value). */
export function alIntegrationEffectiveOf(env) {
  return alIntegrationEffective(rawOf(env));
}

/** Pure: the canonical value that runs ("pm_shadow=record"; "off" when every surface is off): requested "on" without a built on-path reads "record". */
export function alIntegrationEffectiveValue(raw) {
  const eff = alIntegrationEffective(raw);
  return formatAlIntegration(Object.fromEntries(AL_INTEGRATION_SURFACES.map((k) => [k, eff[k].effective]))) || "off";
}
