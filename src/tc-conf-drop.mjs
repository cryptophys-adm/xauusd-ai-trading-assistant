// SW3 consumer 3b-0 (owner 2026-12-06: "aturan confidence drop perlu diadjust dengan adanya technical confluence juga
// seharusnya tidak hanya memperhatikan momentum"; docs/RFC_SW3_TECHNICAL_CONFLUENCE.md §2b). A confidence drop is a
// momentum reading. Where the decision's Technical confluence in play (decision.technical_confluence, price-free) sits:
//   with the position's or entry's side, strength k = max(0, n - m - 1) >= 1: "held_by_confluence": under "on" the drop no
//     longer closes, skips or pulls a target nearer on its own; it still acts beside one more measured reason that holds
//     (quorum_share_drop, htf_against, a cluster against);
//   against the side, k >= 1: "confirmed_by_confluence": the drop acts as today, the label recorded;
//   no cluster in play, no anchor, or the mode off: today's rule (no label).
// Switch: the wrangler var TC_CONF_DROP_MODE (code "off", wrangler "record"; the owner flips). "record" labels every drop
// and changes nothing. The decision carries the stamp `tc_conf_drop` ({ mode, dir, n, m, k }, price-free) for its readers:
// the EA signal mirrors it as flat keys for Omega's strategy exit, the entry council and the Position Manager read it from
// the decision. Pure.

import { sw3RawMode } from "./sw3-consumers.mjs";
export const TC_CONF_DROP_MODES = Object.freeze(["off", "record", "on"]);
export const TC_CONF_DROP_LABELS = Object.freeze({ held: "held_by_confluence", confirmed: "confirmed_by_confluence" });
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/** TC_CONF_DROP_MODE: "off" (the code default), "record" or "on". */
export function tcConfDropMode(env) {
  const v = String(sw3RawMode(env, "TC_CONF_DROP_MODE") ?? "off").trim().toLowerCase();
  return TC_CONF_DROP_MODES.includes(v) ? v : "off";
}

/**
 * Pure: the decision's stamp from the Technical confluence record (src/technical-confluence.mjs confluenceRecord), or null
 * under "off". { mode, dir, n, m, k }: dir 0 and k 0 when no cluster is in play (status none_in_play, no_anchor, ...).
 */
export function tcConfDropStamp(mode, conf) {
  if (mode !== "record" && mode !== "on") return null;
  const c = conf?.in_play ?? null;
  const n = isNum(c?.n) ? c.n : 0, m = isNum(c?.m) ? c.m : 0, dir = c && (c.dir === 1 || c.dir === -1) ? c.dir : 0;
  return { mode, dir, n, m, k: dir ? Math.max(0, n - m - 1) : 0 };
}

/** Pure: the stamp from an EA signal's flat keys (tc_conf_drop, tc_dir, tc_k), or null. */
export function tcFromSignal(signal) {
  const mode = signal?.tc_conf_drop;
  if (mode !== "record" && mode !== "on") return null;
  const dir = Number(signal.tc_dir), k = Number(signal.tc_k);
  return { mode, dir: dir === 1 || dir === -1 ? dir : 0, k: isNum(k) && k > 0 ? k : 0 };
}

/** Pure: the drop's label on `side` ("BUY"/"SELL", or "long"/"short"): held_by_confluence, confirmed_by_confluence or null. */
export function confDropLabel(tc, side) {
  const s = side === "BUY" || side === "long" ? 1 : side === "SELL" || side === "short" ? -1 : 0;
  if (!tc || !s || !tc.dir || !(tc.k >= 1)) return null;
  return tc.dir === s ? TC_CONF_DROP_LABELS.held : TC_CONF_DROP_LABELS.confirmed;
}

/** Pure: whether the drop is held under "on": the cluster with the side and no other measured reason that holds. */
export const confDropHeld = (tc, side, otherReason = false) => tc?.mode === "on" && confDropLabel(tc, side) === TC_CONF_DROP_LABELS.held && !otherReason;
