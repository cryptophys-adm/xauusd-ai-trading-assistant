// SW2 (owner 2026-12-06: "sertakan agent technical yang ada di group technical analysis", "pattern semua TF, harmonic juga semua
// TF baik yang masih forming maupun sudah fit"): the Technical card's parts read from the Technical nav group's own readings,
// each a pure read of state the engine already computes at the decision. No model call, never a price: leans, words,
// timeframes, ids and bar times (src/witness-parts.d.mts). Each returns { lean, at, reason, tf, tf_leans?, refs } or null when
// its reading is not there (the part is then absent and does not count).
import { mssChartReading, MSS_CHARTS } from "./mss-witness.mjs";
import { sweepFor } from "./liquidity-lens.mjs";
import { amdReading } from "./amd-analyzer.mjs";
import { patternFactor } from "./pattern-calibration.mjs";
// The harmonic detector: the one decision-path import of it besides harmonic-prz-levels, harmonic-nav and harmonic-1m-prz (owner
// 2026-12-06: "harmonic juga semua TF baik yang masih forming maupun sudah fit"; test/harmonic-patterns-mode.test.mjs HPM-4).
// The detector and its reading only, never the display mode or the view.
import { detectHarmonicPatterns, HARMONIC_VIEW_BARS } from "./harmonic-patterns.mjs";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100 + 0; // + 0: never -0 in the record
const clamp1 = (v) => Math.max(-1, Math.min(1, v));
const TF_MS = Object.freeze({ "5": 300_000, "15": 900_000, "60": 3_600_000, "240": 14_400_000, D: 86_400_000 });
const iso = (ms) => (isNum(ms) ? new Date(ms).toISOString() : null);

/**
 * structure: the BOS/CHoCH bias on 15m and 1H by the last confirmed break (src/mss-witness.mjs mssChartReading over the MSS
 * bars), each TF its direction (a fresh break whole, an older one half), 15m 0.4 and 1H 0.6.
 */
export const STRUCTURE_TF_WEIGHTS = Object.freeze({ "15": 0.4, "60": 0.6 });
/** A 15m break no older than this many bars is the break a speaking breakout_retest or ict_sweep_mss trades (SW2 addendum 5). */
export const STRUCTURE_EXCLUDE_MAX_BARS = 8;
export function structurePart(mssBars, now, { exclude = null } = {}) {
  if (!mssBars || typeof mssBars !== "object") return null;
  const tf_leans = {}, refs = [], anchors = [];
  let lean = 0, any = false;
  for (const c of MSS_CHARTS.filter((x) => x.tf in STRUCTURE_TF_WEIGHTS)) {
    let r;
    try { r = mssChartReading(mssBars[c.tf] ?? [], c, { now, withLevel: true }); } catch { r = null; }
    if (!r || !r.dir) continue;
    const v = r.dir * (r.fresh ? 1 : 0.5);
    // SW2 addendum 5: the break a speaking agent trades votes there, not here (kept in refs, marked).
    const by = exclude?.get?.(`${c.label}|${r.dir}`) ?? null;
    const ref = { view: "structure", tf: c.label, event: r.kind, bar_time: isNum(r.bars_ago) ? iso(Math.floor(now / TF_MS[c.tf]) * TF_MS[c.tf] - r.bars_ago * TF_MS[c.tf]) : null, lean: v };
    // SW3 anchors (internal, with the price; never copied to the card): the broken swing's level; 15m only while the break is
    // at most STRUCTURE_EXCLUDE_MAX_BARS old, 1H while the part counts it.
    const anchor = isNum(r.level) && (c.tf !== "15" || (isNum(r.bars_ago) && r.bars_ago <= STRUCTURE_EXCLUDE_MAX_BARS)) ? { part: "structure", tf: c.label, id: ref.bar_time, dir: r.dir, low: r.level, high: r.level } : null;
    if (by && isNum(r.bars_ago) && r.bars_ago <= STRUCTURE_EXCLUDE_MAX_BARS) { refs.push({ ...ref, excluded_by: by }); if (anchor) anchors.push({ ...anchor, excluded_by: by }); continue; }
    if (anchor) anchors.push(anchor);
    any = true;
    tf_leans[c.label] = v;
    lean += STRUCTURE_TF_WEIGHTS[c.tf] * v;
    refs.push(ref);
  }
  if (!any && refs.some((x) => x.excluded_by)) return { lean: null, voted_elsewhere: refs.find((x) => x.excluded_by).excluded_by, at: iso(now), reason: "The structure break votes via Strategy agents.", tf: ["15m", "1H"], tf_leans, refs, anchors };
  if (!any) return { lean: 0, at: iso(now), reason: "No confirmed structure break on 15m or 1H.", tf: ["15m", "1H"], tf_leans, refs, anchors };
  return { anchors, lean: r2(clamp1(lean)), at: iso(now), reason: refs.filter((x) => !x.excluded_by).map((x) => `${x.tf} ${x.event} ${x.lean > 0 ? "up" : "down"}${Math.abs(x.lean) < 1 ? " (older)" : ""}`).join(", "), tf: ["15m", "1H"], tf_leans, refs };
}

/**
 * liquidity: the side of a reclaimed sweep on the broker's tick volume at most 15 minutes old (lens B's own facts, the
 * LIQUIDITY card's sweepFor rule; no agreeing witness needed: the part is the sweep's own vote), else 0. Null without a
 * lens B state.
 */
export function liquidityPart(liquidity, now) {
  const st = liquidity?.state;
  if (!st || !st.facts) return null;
  const s = st.facts.sweep ?? null;
  const age = s && isNum(s.age_min) ? s.age_min + Math.max(0, Math.round((now - Number(st.at_ms)) / 60_000)) : null;
  const facts = s && s.reclaimed === true && age != null ? { sweep: { ...s, age_min: age } } : null;
  const dir = facts && sweepFor(facts, "BUY") === "sweep_with" ? 1 : facts && sweepFor(facts, "SELL") === "sweep_with" ? -1 : 0;
  const sweepTime = s && isNum(Number(st.at_ms)) && isNum(s.age_min) ? iso(Number(st.at_ms) - s.age_min * 60_000) : null;
  // SW3 anchor (internal): the swept level on the feed's scale (lens B's levels_feed, only with a known feed basis; the
  // broker-scale levels never mix with the feed's zones), the newest sweep, while the part votes.
  const swept = dir && st.feed_basis_known === true && Array.isArray(st.levels_feed) ? st.levels_feed.filter((z) => z?.kind === "sweep" && isNum(z.low) && isNum(z.high)).at(-1) : null;
  return {
    anchors: swept ? [{ part: "liquidity", tf: "1m", id: sweepTime, dir, low: swept.low, high: swept.high }] : [],
    lean: dir, at: iso(Number(st.at_ms)), tf: ["1m"], refs: dir ? [{ view: "liquidity", sweep_time: sweepTime, lean: dir }] : [],
    reason: dir ? `A reclaimed ${dir > 0 ? "sell-side" : "buy-side"} sweep ${age} minutes ago: the reversal is ${dir > 0 ? "up" : "down"}.` : !s ? "No sweep on the broker's tick volume." : s.reclaimed !== true ? "A sweep, not reclaimed." : "The last reclaimed sweep is older than 15 minutes."
  };
}

/** amd: the distribution side once manipulation is confirmed (a market-structure shift), 0 in accumulation. */
export function amdPart(analysis, now) {
  if (!analysis || typeof analysis !== "object") return null;
  const r = amdReading(analysis);
  const voted = r.state === "DISTRIBUTION" || (r.state === "MANIPULATION" && r.mss_confirmed === true);
  const lean = voted ? Math.sign(r.direction) : 0;
  return {
    lean, at: iso(now), tf: ["15m"], refs: [{ view: "amd", phase: r.state, bar_time: iso(Math.floor(now / 900_000) * 900_000), lean }],
    reason: voted ? `AMD ${r.state.toLowerCase()} ${lean > 0 ? "up" : "down"}${r.state === "MANIPULATION" ? " (the manipulation is confirmed by a structure shift)" : ""}.` : `AMD ${String(r.state).toLowerCase()}: no side yet.`
  };
}

/**
 * patterns: every chart of the chart-patterns view (15m, 1H, 4H, D1), forming and broken out: confirmed 1.0, forming 0.4
 * toward its side (0 without one), busted/invalidated/expired 0, each x its calibration factor where active
 * (pattern-calibration patternFactor). Per TF the best pattern per side (bull - bear); the part's lean the TF-weighted sum
 * (D1 .30, 4H .30, 1H .25, 15m .15) within [-1, 1].
 */
export const PATTERN_TF_WEIGHTS = Object.freeze({ "15": 0.15, "60": 0.25, "240": 0.3, D: 0.3 });
export const PATTERN_STATUS_FACTOR = Object.freeze({ confirmed: 1, forming: 0.4 });
const TF_LABEL = Object.freeze({ "1": "1m", "5": "5m", "15": "15m", "60": "1H", "240": "4H", D: "1D" });
export function patternsPart(patterns, now, { calibration = null, exclude = null } = {}) {
  if (!Array.isArray(patterns)) return null;
  const byTf = new Map(), refs = [], anchors = [];
  for (const p of patterns) {
    if (!(p?.tf in PATTERN_TF_WEIGHTS)) continue;
    const f = (PATTERN_STATUS_FACTOR[p.status] ?? 0) * patternFactor(calibration, p.id);
    const dir = Math.sign(Number(p.direction) || 0);
    const v = dir ? dir * f : 0;
    // SW2 addendum 5: a pattern a speaking pattern agent trades votes there (kept in refs, marked; one object, one vote).
    const by = exclude?.get?.(`${TF_LABEL[p.tf]}|${p.id}`) ?? null;
    refs.push({ view: "patterns", tf: TF_LABEL[p.tf], id: String(p.id), status: String(p.status), lean: r2(v), ...(by ? { excluded_by: by } : {}) });
    // SW3 anchor (internal): the breakout line (the neckline: the upper line for a bullish pattern, the lower for a bearish
    // one), confirmed and forming patterns with a side.
    const line = dir > 0 ? Number(p.upper) : dir < 0 ? Number(p.lower) : NaN;
    if (dir && (p.status === "confirmed" || p.status === "forming") && isNum(line)) anchors.push({ part: "patterns", tf: TF_LABEL[p.tf], id: String(p.id), dir, low: line, high: line, ...(by ? { excluded_by: by } : {}) });
    if (!v || by) continue;
    const t = byTf.get(p.tf) ?? { bull: 0, bear: 0 };
    if (v > 0) t.bull = Math.max(t.bull, v); else t.bear = Math.max(t.bear, -v);
    byTf.set(p.tf, t);
  }
  const tf_leans = {};
  let lean = 0;
  for (const [tf, t] of byTf) { const l = r2(t.bull - t.bear); tf_leans[TF_LABEL[tf]] = l; lean += PATTERN_TF_WEIGHTS[tf] * l; }
  // The marked refs first (always drawn), then the rest, 24 at most.
  const shown = [...refs.filter((x) => x.excluded_by), ...refs.filter((x) => !x.excluded_by)].slice(0, 24);
  if (!byTf.size && refs.some((x) => x.excluded_by && x.lean)) return { anchors, lean: null, voted_elsewhere: refs.find((x) => x.excluded_by).excluded_by, at: iso(now), tf: ["15m", "1H", "4H", "1D"], tf_leans, refs: shown, reason: "Every pattern with a side votes via Strategy agents." };
  return { anchors, lean: r2(clamp1(lean)), at: iso(now), tf: ["15m", "1H", "4H", "1D"], tf_leans, refs: shown, reason: byTf.size ? Object.entries(tf_leans).map(([tf, l]) => `${tf} ${l > 0 ? "+" : ""}${l}`).join(", ") : "No pattern with a side on 15m, 1H, 4H or D1." };
}

/**
 * harmonics: every chart the harmonic readings hold, forming and completed: REVERSAL_CONFIRMED 1.0, D_IN_PRZ 0.7,
 * PRZ_PROJECTED 0.4, FORMING_XABC 0.2, INVALIDATED/EXPIRED 0; per TF the best pattern per side; TF weights 1D .25, 4H .25,
 * 1H .20, 15m .15, 5m .10, 1m .05, renormalised over the TFs read (an unread TF drops out of the shares).
 */
export const HARMONIC_TF_WEIGHTS = Object.freeze({ "1D": 0.25, "4H": 0.25, "1H": 0.2, "15m": 0.15, "5m": 0.1, "1m": 0.05 });
export const HARMONIC_STAGE_FACTOR = Object.freeze({ REVERSAL_CONFIRMED: 1, D_IN_PRZ: 0.7, PRZ_PROJECTED: 0.4, FORMING_XABC: 0.2 });
export function harmonicsPart(patterns, now, { read = null } = {}) {
  if (!Array.isArray(patterns)) return null;
  const byTf = new Map(), refs = [];
  for (const p of patterns) {
    const tf = String(p?.tf ?? "");
    if (!(tf in HARMONIC_TF_WEIGHTS)) continue;
    const dir = p.direction === "bullish" ? 1 : p.direction === "bearish" ? -1 : Math.sign(Number(p.direction) || 0);
    const v = dir * (HARMONIC_STAGE_FACTOR[p.state ?? p.stage] ?? 0);
    refs.push({ view: "harmonics", tf, id: String(p.id ?? `${tf}:${p.pattern ?? p.name ?? "harmonic"}`), stage: String(p.state ?? p.stage ?? ""), lean: r2(v) });
    const t = byTf.get(tf) ?? { bull: 0, bear: 0 };
    if (v > 0) t.bull = Math.max(t.bull, v); else if (v < 0) t.bear = Math.max(t.bear, -v);
    byTf.set(tf, t);
  }
  // The TFs read: the given list (the charts with a reading this bar), else those with a pattern.
  const tfs = (Array.isArray(read) ? read : [...byTf.keys()]).filter((tf) => tf in HARMONIC_TF_WEIGHTS);
  const wsum = tfs.reduce((s, tf) => s + HARMONIC_TF_WEIGHTS[tf], 0);
  const tf_leans = {};
  let lean = 0;
  for (const tf of tfs) { const t = byTf.get(tf) ?? { bull: 0, bear: 0 }; const l = r2(t.bull - t.bear); tf_leans[tf] = l; lean += wsum > 0 ? (HARMONIC_TF_WEIGHTS[tf] / wsum) * l : 0; }
  return { lean: r2(clamp1(lean)), at: iso(now), tf: tfs, tf_leans, refs: refs.slice(0, 24), reason: refs.length ? Object.entries(tf_leans).filter(([, l]) => l).map(([tf, l]) => `${tf} ${l > 0 ? "+" : ""}${l}`).join(", ") || "Harmonic patterns without a side." : "No harmonic pattern on the charts read." };
}

/**
 * The Harmonics page's charts (its HARMONICS_CHARTS), mirrored so the vote and the page read the same
 * detections: the same closed-bar windows (1m 240, 5m 192, the rest HARMONIC_VIEW_BARS) and the same rule for the fast
 * charts (1m unread when its last close is more than 600 s old, 5m 900 s). Not imported from the view: the decision path
 * never reaches the page's module (test/sw2-technical-parts.test.mjs TP-6 holds the two equal).
 */
export const TECH_HARMONIC_CHARTS = Object.freeze([
  Object.freeze({ tf: "1", label: "1m", bars: 240, stale_after_s: 600 }),
  Object.freeze({ tf: "5", label: "5m", bars: 192, stale_after_s: 900 }),
  Object.freeze({ tf: "15", label: "15m", bars: HARMONIC_VIEW_BARS }),
  Object.freeze({ tf: "60", label: "1H", bars: HARMONIC_VIEW_BARS }),
  Object.freeze({ tf: "240", label: "4H", bars: HARMONIC_VIEW_BARS }),
  Object.freeze({ tf: "D", label: "1D", bars: HARMONIC_VIEW_BARS })
]);
const msOf = (v) => (typeof v === "number" ? v : Date.parse(v));
/**
 * harmonics from the feed's closed bars per chart ({ "1": bars, "5", "15", "60", "240", D }): per chart the page's window,
 * through the unchanged detector (its patterns, as the page lists them); a fast chart past its staleness, or a chart with
 * no closed bar, is unread and drops out of the shares. Then harmonicsPart.
 */
export function harmonicsFromBars(barsByTf, now) {
  const read = [], patterns = [];
  for (const c of TECH_HARMONIC_CHARTS) {
    const bars = (Array.isArray(barsByTf?.[c.tf]) ? barsByTf[c.tf] : [])
      .filter((x) => isNum(x?.close) && x.close > 0 && isNum(msOf(x.close_time)) && msOf(x.close_time) <= now)
      .sort((a, b) => msOf(a.close_time) - msOf(b.close_time))
      .slice(-c.bars);
    if (!bars.length) continue;
    if (c.stale_after_s && now - msOf(bars.at(-1).close_time) > c.stale_after_s * 1000) continue;
    read.push(c.label);
    let det;
    try { det = detectHarmonicPatterns(bars, { timeframe: c.label }); } catch { det = null; }
    for (const p of det?.patterns ?? []) patterns.push({ ...p, tf: c.label });
  }
  const part = harmonicsPart(patterns, now, { read });
  // SW3 anchors (internal): the PRZ band of each pattern at D_IN_PRZ, PRZ_PROJECTED or REVERSAL_CONFIRMED.
  const anchors = patterns.filter((p) => HARMONIC_ANCHOR_STAGES.includes(p.state ?? p.stage) && isNum(p.prz?.prz_low) && isNum(p.prz?.prz_high))
    .map((p) => ({ part: "harmonics", tf: p.tf, id: String(p.id ?? `${p.tf}:${p.pattern ?? p.name ?? "harmonic"}`), dir: p.direction === "bullish" ? 1 : p.direction === "bearish" ? -1 : Math.sign(Number(p.direction) || 0), low: p.prz.prz_low, high: p.prz.prz_high }));
  return part ? { ...part, anchors } : part;
}
/** The harmonic stages that anchor a confluence (SW3 RFC step 2). */
export const HARMONIC_ANCHOR_STAGES = Object.freeze(["D_IN_PRZ", "PRZ_PROJECTED", "REVERSAL_CONFIRMED"]);
