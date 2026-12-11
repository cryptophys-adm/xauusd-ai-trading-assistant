// RFC #943 stage C: the AL_INTEGRATION witness card's bar-close snapshot, built from the Algo Labs 5m run's own
// evaluation, frames and noise reading (src/al-witness.mjs reduces it at the decision). Only the Algo Labs run
// (src/algo-labs-view.mjs) imports this module, so the decision engine never reaches the Algo Labs engine, its frame or
// its detectors (test HPM-4). Pure; price-free: labels, directions, counts and ratios only.
import { ALGO_LABS_VERSION } from "./algo-labs-engine.mjs";
import { AL_WITNESS_SCHEMA } from "./al-witness.mjs";

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const isSide = (s) => s === "BUY" || s === "SELL";
const str = (x, n = 80) => (typeof x === "string" && x ? x.slice(0, n) : null);
const dirNum = (x) => (finite(x) ? Math.sign(x) : null);

/** Pure: the direction of a dual-span OB volume pattern (src/algo-structure-frame.mjs), 0 for none. */
export function patternDirOf(pattern) {
  const p = String(pattern ?? "");
  if (p === "support_confluence" || p === "bullish_divergence") return 1;
  if (p === "resistance_confluence" || p === "bearish_divergence") return -1;
  return 0;
}

/**
 * Pure: why an evaluation is a WAIT, as the witness reads it: null (an entry), "execution" (the EA guard alone: session,
 * spread to stop, the paper ledger's loss limit, streak or open position), "rrr" (the net reward-to-risk floor),
 * "hard_block" (a validator hard-blocks the candidate's side), else "other".
 */
export function blockedByOf(ev) {
  if (ev?.action === "BUY" || ev?.action === "SELL") return null;
  const reason = String(ev?.reason ?? "");
  if (reason === "below_min_net_rrr") return "rrr";
  if (ev?.ea_guard?.allowed === false && Array.isArray(ev.ea_guard.blocks) && ev.ea_guard.blocks.includes(reason)) return "execution";
  if (Array.isArray(ev?.hard_blocks) && ev.hard_blocks.length) return "hard_block";
  return "other";
}

/** Pure: { name: { p, b, h, c } } of an evaluation's validators (pass, boost, hard block, caution), or null. */
export function validatorFlagsOf(validators) {
  if (!validators || typeof validators !== "object") return null;
  return Object.fromEntries(Object.entries(validators).map(([k, x]) => [k, { p: x?.pass === true, b: x?.boost === true, h: x?.hard_block === true, c: x?.caution === true }]));
}

/**
 * Pure: the price-free snapshot of one Algo Labs 5m run. `evalRes`: the run's evaluateAlgoLabs5m result; `frame5m`,
 * `frame15m`, `frame1h`: the run's own frames (only their swing trend is read); `noise`: the run's algoNoiseReading;
 * `barCloseMs`: the close of the newest closed 5m bar the run read. Null without a bar close or an evaluation.
 */
export function alWitnessSnapshotFrom({ evalRes = null, frame5m = null, frame15m = null, frame1h = null, noise = null, barCloseMs = null, now = Date.now() } = {}) {
  if (!finite(barCloseMs) || !evalRes || typeof evalRes !== "object") return null;
  const action = isSide(evalRes.action) ? evalRes.action : "WAIT";
  const pattern = str(evalRes.candidate_pattern, 40);
  const pdir = evalRes.direction === 1 || evalRes.direction === -1 ? evalRes.direction : patternDirOf(pattern);
  const cls = (tf) => (typeof noise?.tf?.[tf]?.class === "string" && noise.tf[tf].available !== false ? noise.tf[tf].class : null);
  return {
    schema: AL_WITNESS_SCHEMA,
    source: evalRes.schema === ALGO_LABS_VERSION ? ALGO_LABS_VERSION : null,
    bar_close_ms: barCloseMs,
    at_ms: now,
    action,
    pattern_dir: pdir,
    blocked_by: blockedByOf(evalRes),
    reason: str(evalRes.reason),
    veto_side: isSide(evalRes.veto_side) ? evalRes.veto_side : null,
    hard_blocks: Array.isArray(evalRes.hard_blocks) ? evalRes.hard_blocks.filter((x) => typeof x === "string").map((x) => x.slice(0, 64)).slice(0, 8) : [],
    validators: validatorFlagsOf(evalRes.validators),
    mtf: evalRes.mtf ? { aligned: typeof evalRes.mtf.aligned === "boolean" ? evalRes.mtf.aligned : null, allowed: typeof evalRes.mtf.allowed === "boolean" ? evalRes.mtf.allowed : null, regime_tag: str(evalRes.mtf.regime_tag, 40) } : null,
    trend: {
      dir_5m: frame5m?.available ? dirNum(frame5m?.trend?.swing_dir) : null,
      dir_15m: frame15m?.available ? dirNum(frame15m?.trend?.swing_dir) : null,
      dir_1h: frame1h?.available ? dirNum(frame1h?.trend?.swing_dir) : null,
    },
    ob: {
      pattern,
      is_divergence: pattern ? pattern.includes("divergence") : null,
      sd_confirmed: typeof evalRes.sd_confirmed === "boolean" ? evalRes.sd_confirmed : null,
      rel_vol_ratio: finite(evalRes.rel_vol_ratio) ? Math.round(evalRes.rel_vol_ratio * 100) / 100 : null,
    },
    noise: { "5m": cls("5m"), "15m": cls("15m") },
  };
}
