// RFC #943 stage G: the AL_INTEGRATION guard's bar-close snapshot, built from the Algo Labs 5m run's own frame and
// validator context (src/al-guard.mjs reads it at the decision). Only the Algo Labs run imports this module, so the
// decision engine never reaches the Algo Labs engine or its detectors (test HPM-4). Pure; price-free.
import { evaluateSevenValidators, htfReadingOf } from "./algo-labs-engine.mjs";
import { AL_GUARD_SCHEMA } from "./al-guard.mjs";

const isSide = (s) => s === "BUY" || s === "SELL";
const finite = (x) => typeof x === "number" && Number.isFinite(x);
const strs = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && x).map((x) => x.slice(0, 64)).slice(0, 8) : []);

/**
 * Pure: the price-free snapshot of one Algo Labs 5m run. `barCloseMs`: the close of the newest closed 5m bar the run read.
 * `frame5m` and `validatorsCtx`: the run's own frame and validator context (no new frame is built); the hard blocks are
 * evaluated per side from them. Null without a bar close.
 */
export function alGuardSnapshotFrom({ evalRes = null, frame5m = null, frame15m = null, frame1h = null, validatorsCtx = null, barCloseMs = null, now = Date.now() } = {}) {
  if (!finite(barCloseMs)) return null;
  const valFor = (dir) => {
    if (!frame5m || frame5m.available !== true) return null;
    try { return evaluateSevenValidators(dir, frame5m, validatorsCtx ?? {}); } catch { return null; }
  };
  const vb = valFor(1), vs = valFor(-1);
  const buy = vb ? strs(vb.hard_blocks) : null;
  const sell = vs ? strs(vs.hard_blocks) : null;
  return {
    schema: AL_GUARD_SCHEMA,
    bar_close_ms: barCloseMs,
    at_ms: now,
    veto_side: isSide(evalRes?.veto_side) ? evalRes.veto_side : null,
    // Null for a side: the frame was unavailable, so the validators could not be read (not "no block").
    hard_blocks: { BUY: buy, SELL: sell },
    reason: typeof evalRes?.reason === "string" ? evalRes.reason.slice(0, 80) : null,
    // Record only (the entry snapshot, 2026-12-11): each validator per side as flags (p pass, b boost, h hard block,
    // c caution; "-" none), and the HTF swing direction and dealing-range position. The guard decides on none of it.
    validators: { BUY: validatorFlags(vb), SELL: validatorFlags(vs) },
    htf: htfReadingOf(frame15m, frame1h),
  };
}

/** Pure: { name: flags } of one side's validators ("pb", "h", "-"), or null without a reading. */
export function validatorFlags(res) {
  const v = res?.validators;
  if (!v || typeof v !== "object") return null;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, `${x?.pass ? "p" : ""}${x?.boost ? "b" : ""}${x?.hard_block ? "h" : ""}${x?.caution ? "c" : ""}` || "-"]));
}
