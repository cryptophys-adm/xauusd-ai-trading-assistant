// RFC #943 (Algo Labs integration; owner 2026-12-09 "setuju ALI-D1, lanjutkan tahap A"): the switches of every Algo Labs
// integration surface in one text binding, `AL_INTEGRATION`, a comma list of `surface=mode` pairs such as
// "pm_shadow=record". The AI Worker is at Cloudflare's text-binding limit (TB-1), so the three surfaces share one var.
//
//   pm_shadow     stage A: Omega position-management shadow (PR-ALI1)
//   signal_stamp  stage B: the Algo Labs stamp on the EA signal (PR-ALI2)
//   witness       stage C: the Algo Labs witness card at weight 0 (PR-ALI3)
//
// Each surface is "off" | "record" | "on"; the code default is "off" for every surface (an unset or empty var turns them
// all off). An unknown surface or an unknown mode counts as "off". "on" is parsed, but no reader acts on it until the
// owner flips a surface after its evidence gate (AL-D2a): a reader that has no "on" behaviour yet treats it as "record".

export const AL_INTEGRATION_SURFACES = Object.freeze(["pm_shadow", "signal_stamp", "witness"]);
export const AL_INTEGRATION_MODES = Object.freeze(["off", "record", "on"]);

/** Pure: the mode of every surface from the raw var; { pm_shadow, signal_stamp, witness }, each "off" | "record" | "on". */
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

/** The mode of one surface ("off" for an unknown surface). */
export function alIntegrationMode(env, surface) {
  if (!AL_INTEGRATION_SURFACES.includes(surface)) return "off";
  return parseAlIntegration(env?.AL_INTEGRATION)[surface];
}

/** Pure: the canonical list form of a parsed value ("pm_shadow=record"), surfaces not "off" only, in surface order. */
export function formatAlIntegration(parsed) {
  return AL_INTEGRATION_SURFACES.filter((k) => parsed?.[k] && parsed[k] !== "off").map((k) => `${k}=${parsed[k]}`).join(",");
}
