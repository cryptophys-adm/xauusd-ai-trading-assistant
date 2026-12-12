// TP_PARTIAL_1R_MODE, "Partial 1R + trail" (the owner 2026-12-12 via the orchestrator: "Partial 1R + trail", "Record +
// jalur on", option (b) "one PR, record + on, hash re-pinned").
//
// What "on" does (src/omega-engine.mjs partial1rPlan, called from manageIntents): on each Omega position, once price is
// 1R past the entry (R = the stop distance at entry, the open intent's r_dist), exactly one partial_close of half the
// volume (id p1r:<ticket>, the intent path the TP ladder's partials use), then the stop to break-even (modify_sl
// ms:<ticket>:p1r; the ladder's TP0 lock target: the profit-lock gate's first lock when the gate runs, else the entry
// plus the larger of the buffer and the round-trip costs, so never inside the costs). The rest runs to the original
// target under the existing management (the key-level SL+ and trail, the ladder's locks). No executor or EA change.
//   - only when the lot splits (partial1rLot: at least 0.02 lots, half of it on the broker's volume step at least the
//     broker's minimum, with the minimum left open); otherwise nothing, reason lot_infeasible;
//   - at most once per ticket, across worker restarts: the id is the dedupe (the sync's recent omega_intents ids, as
//     the ladder counts its partials from its pl:<ticket>:<n> ids);
//   - "1R wins" (owner 2026-12-12, "1R menang saat on"): the 1R partial owns the ticket's partial. The TP ladder takes
//     no partial on that ticket (its locks are unchanged) and the single scale-out none either, unless the 1R partial
//     cannot fire (no_r, lot_infeasible); only a ladder or scale-out partial taken before (pl:<ticket>:*, ps:<ticket>:*)
//     stands the 1R partial down (reason ladder_partial / scale_out_partial);
//   - the break-even is not held by the profit-lock gate (the owner's rule moves it right after the partial); the A8
//     loosening's hold still applies.
// What "record" does: Omega and the Position Manager exactly as "off". The v4 replay (src/ledger-omega4.mjs, the live
// engine replayed minute by minute on the feed's 1m bars) stamps each of its Omega positions in omega4_json
// tp_partial_1r, price-free (R and times only): touched_1r and touched_1r_at, the counterfactual R of "half closed at
// +1R, the stop to break-even, the rest to the original TP1 (or the exit the existing management made)" beside the
// actual R, lot_feasible, and be_after_partial_hit. Under "on" the stamp also says what the live rule did (on_status).
// What "off" does: nothing is computed, read or written.
//
// Modes: FS1 row TP_PARTIAL_1R_MODE (an AI Worker variable; the sync runs in the AI Worker's OmegaGateway); code default
// "off", wrangler "record"; only the owner sets "on". "on" changes Omega's management, so it is the parity era's token
// "tp_partial_1r=on" (src/ledger-omega4.mjs withTpPartial1rEra), as SMC_CONFIRM_MODE's; record changes nothing there.
import { partial1rLot, TP_PARTIAL_1R_RULE } from "./omega-engine.mjs";

export const TP_PARTIAL_1R_MODES = Object.freeze(["off", "record", "on"]);
export const TP_PARTIAL_1R_VERSION = "cryptophys.tp-partial-1r.v1";
/** TP_PARTIAL_1R_MODE: "off" (the code default), "record" or "on". */
export const tpPartial1rMode = (env) => { const v = String(env?.TP_PARTIAL_1R_MODE ?? "off").trim().toLowerCase(); return v === "record" || v === "on" ? v : "off"; };

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r3 = (x) => (finite(x) ? Math.round(x * 1000) / 1000 : null);
const iso = (ms) => (finite(ms) ? new Date(ms).toISOString() : null);

/**
 * Pure: a position's counterfactual track at its open, in R only: { tp1_r, be_r, lot_feasible, touched_ms, rest, rest_r,
 * be_hit }. `tp1R` the original target in R of the stop distance at entry, `beR` the break-even (the round-trip costs) in
 * R, `volume` the lot at the open and `sym` the broker's volume step and minimum.
 */
export function p1rTrack({ tp1R, beR = 0, volume, sym = {} }) {
  return { tp1_r: r3(tp1R), be_r: r3(finite(beR) && beR > 0 ? beR : 0), lot_feasible: partial1rLot(volume, sym).feasible, touched_ms: null, rest: null, rest_r: null, be_hit: null };
}

/**
 * Pure (mutates `st`): one minute of the path, in R from the fill: `favR` the minute's favourable extreme, `advR` its
 * adverse one, `stopHit` whether the position's own stop was hit in it (the replay takes the stop first inside a
 * minute, so a minute that hit the stop touched nothing). After a touch in an earlier minute: the break-even first (be),
 * then the original target (tp1). In the touch minute itself only the target can follow (the break-even is placed
 * after the partial).
 */
export function p1rMinute(st, { now, favR, advR, stopHit = false }) {
  if (!st || st.rest != null || !finite(favR) || !finite(advR)) return st;
  const at = TP_PARTIAL_1R_RULE.at_r;
  if (st.touched_ms != null) {
    if (advR <= st.be_r + 1e-9) { st.rest = "be"; st.rest_r = st.be_r; st.be_hit = true; }
    else if (finite(st.tp1_r) && favR >= st.tp1_r - 1e-9) { st.rest = "tp1"; st.rest_r = st.tp1_r; st.be_hit = false; }
    return st;
  }
  if (stopHit || favR < at - 1e-9) return st;
  st.touched_ms = now;
  if (finite(st.tp1_r) && st.tp1_r >= at && favR >= st.tp1_r - 1e-9) { st.rest = "tp1"; st.rest_r = st.tp1_r; st.be_hit = false; }
  return st;
}

/** Pure (mutates `st`): the position's last exit in R from the fill; after a touch with neither the break-even nor TP1 reached, the rest exits there. */
export function p1rClose(st, { exitR }) {
  if (!st || st.rest != null || st.touched_ms == null || !finite(exitR)) return st;
  st.rest = "exit"; st.rest_r = r3(exitR); st.be_hit = exitR <= st.be_r + 1e-9;
  return st;
}

/** Pure (mutates `st`): what the live rule did on the position under "on" (from planIntents' partial_1r): "fired" sticks. */
export function p1rOnStatus(st, entry) {
  if (!st || !entry || st.on_status === "fired") return st;
  if (entry.status === "fired" || entry.status === "stood_down" || entry.status === "skipped") { st.on_status = entry.status; st.on_reason = entry.reason ?? null; }
  return st;
}

/**
 * Pure: the price-free stamp (omega4_json tp_partial_1r). `actualR` the position's realised R (null while open). Not
 * touched: the counterfactual is the actual R. Touched and resolved: half at +1R plus half at the rest's R. Touched and
 * still open with neither reached: null.
 */
export function p1rStamp(st, { actualR = null, mode = "record" } = {}) {
  if (!st) return null;
  const touched = st.touched_ms != null;
  const cf = !touched ? (finite(actualR) ? r3(actualR) : null)
    : finite(st.rest_r) ? r3(TP_PARTIAL_1R_RULE.share * TP_PARTIAL_1R_RULE.at_r + (1 - TP_PARTIAL_1R_RULE.share) * st.rest_r) : null;
  return {
    version: TP_PARTIAL_1R_VERSION, mode, touched_1r: touched, touched_1r_at: touched ? iso(st.touched_ms) : null,
    r_actual: finite(actualR) ? r3(actualR) : null, r_counterfactual: cf, lot_feasible: st.lot_feasible === true,
    be_after_partial_hit: touched ? (st.rest == null ? null : st.be_hit === true) : null, rest: touched ? st.rest : null,
    tp1_r: st.tp1_r, be_r: st.be_r,
    ...(st.on_status ? { on_status: st.on_status, ...(st.on_reason ? { on_reason: st.on_reason } : {}) } : {})
  };
}
