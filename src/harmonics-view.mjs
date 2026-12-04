// GET /api/harmonics (#710 PR-H3): read-only Nexus Intelligence view of geometric XABCD harmonic patterns
// (`cryptophys.harmonics-view.v1`). Strictly closed-bar feed data (`scale.prices: "feed"`), zero writes/DDL,
// zero broker/account fields, and zero changes to hashed local-engines.

import {
  BC_AB_IDEAL, HARMONIC_PROFILES, HARMONIC_VIEW_BARS, detectHarmonicPatterns, harmonicPatternsMode, harmonicReading,
  isDeadHarmonicState
} from "./harmonic-patterns.mjs";
import { harmonicTargets } from "./harmonic-targets.mjs";

export const HARMONICS_VIEW_SCHEMA = "cryptophys.harmonics-view.v1";
const SYMBOL = "OANDA:XAUUSD";

/**
 * The 1m and 5m charts (owner 2026-12-02: "harmonic pattern sekalian tambah 1m dan 5m"): the same KV series the War Room
 * chart reads through /api/ohlcv (`market-data:v2:series:OANDA:XAUUSD|1m` and `|5m`, the MT5 broker's closed bars that
 * the pull adapter writes, 5m aggregated from 1m). Their own window: 240 closed 1m bars (4 hours) and 192 closed 5m bars
 * (16 hours), so the zigzag at k = 5 still holds several XABC legs plus the k × 20 bars a D may take. A chart whose series
 * is missing, has no closed bar, or whose newest closed bar is older than `stale_after_s` reads `status: "unread"` with
 * the reason, never an empty success: 600 s for 1m (the adapter's MT5 fallback stale mark) and 900 s (three bars) for 5m.
 * Display only, like every chart here: the chart patterns view and nothing on the decision path reads these two.
 */
export const HARMONIC_FAST_BARS = Object.freeze({ "1": 240, "5": 192 });

export const HARMONICS_CHARTS = Object.freeze([
  Object.freeze({ tf: "1", label: "1m", interval: "1m", interval_s: 60, bars: HARMONIC_FAST_BARS["1"], stale_after_s: 600 }),
  Object.freeze({ tf: "5", label: "5m", interval: "5m", interval_s: 300, bars: HARMONIC_FAST_BARS["5"], stale_after_s: 900 }),
  Object.freeze({ tf: "15", label: "15m", interval: "15m", interval_s: 900 }),
  Object.freeze({ tf: "60", label: "1H", interval: "1h", interval_s: 3_600 }),
  Object.freeze({ tf: "240", label: "4H", interval: "4h", interval_s: 14_400 }),
  Object.freeze({ tf: "D", label: "daily", interval: "1D", interval_s: 86_400 })
]);

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const parse = (s, d = null) => { try { return typeof s === "string" ? JSON.parse(s) : (s ?? d); } catch { return d; } };
const isoMs = (s) => { const t = Date.parse(String(s ?? "")); return Number.isFinite(t) ? t : null; };

async function kvJson(kv, key) {
  try { return parse(await kv?.get?.(key), null); } catch { return null; }
}

/** Pure: closed bar normalized to /api/ohlcv format (`time` in unix seconds = open_time). */
export function ohlcvRow(c, intervalS) {
  const close = isoMs(c?.close_time), open = isoMs(c?.open_time);
  const t = open ?? (close !== null ? close - intervalS * 1000 : null);
  return {
    time: t === null ? null : Math.floor(t / 1000),
    open: finite(c?.open) ? r2(c.open) : null,
    high: finite(c?.high) ? r2(c.high) : null,
    low: finite(c?.low) ? r2(c.low) : null,
    close: finite(c?.close) ? r2(c.close) : null,
    volume: finite(c?.volume) ? c.volume : null
  };
}

/**
 * Enriches a detected harmonic pattern with bar timestamps and profile metadata for IntelChart rendering. Every index is
 * the detector's own (`points.*_idx`, `confirmation_index`) on the same bars as `ohlcv`; none is guessed from a price:
 * a pattern without one (D not formed, no confirmation, an older detector) has a null index and time.
 */
export function enrichPatternPivots(p, ohlcv) {
  const pts = p?.points ?? {};
  const idxOf = (idx) => (Number.isInteger(idx) && idx >= 0 && ohlcv[idx] ? idx : null);
  const timeOf = (idx) => (idxOf(idx) !== null ? (ohlcv[idx].time ?? null) : null);
  const at = (idx, priceVal) => ({ idx: idxOf(idx), time: timeOf(idx), price: r2(priceVal) });
  const dVal = finite(pts.D) ? pts.D : null;
  const dIdx = dVal !== null ? idxOf(pts.d_idx) : null;
  const confirmIdx = p?.state === "REVERSAL_CONFIRMED" ? idxOf(p?.confirmation_index) : null;
  const profile = HARMONIC_PROFILES[p?.pattern] ?? null;

  return {
    ...p,
    // false for INVALIDATED and EXPIRED: the detector ranks those after every live pattern, and the page hides them by default.
    live: !isDeadHarmonicState(p?.state),
    pivots: {
      X: at(pts.x_idx, pts.X),
      A: at(pts.a_idx, pts.A),
      B: at(pts.b_idx, pts.B),
      C: at(pts.c_idx, pts.C),
      D: {
        idx: dIdx,
        time: timeOf(dIdx),
        price: r2(dVal),
        target_mid: r2(p?.prz?.prz_mid)
      }
    },
    // The bar that confirmed the reversal (REVERSAL_CONFIRMED only), where the page draws its confirmation marker.
    confirmation: { idx: confirmIdx, time: timeOf(confirmIdx) },
    // The detector's own rule (harmonicInvalidation): a close beyond `level` invalidates the pattern.
    invalidation: {
      d_beyond_x: Boolean(profile?.d_beyond_x),
      basis: p?.invalidation?.basis ?? null,
      atr_buffer: finite(p?.invalidation?.atr_buffer) ? p.invalidation.atr_buffer : null,
      level: r2(p?.invalidation?.level)
    },
    // The ratios the detector judges each profile on: XC/XA and CD/XC (with their ideals) for C beyond A (Cypher, Shark).
    profile_ideals: profile
      ? {
          ab_xa: profile.ab_xa,
          ab_ideal: profile.ab_ideal,
          bc_ab: profile.bc_ab,
          bc_ideal: profile.c_beyond_a ? null : BC_AB_IDEAL,
          cd_bc: profile.cd_bc ?? null,
          ad_xa: profile.ad_xa,
          ad_ideal: profile.ad_ideal,
          xc_xa: profile.xc_xa ?? null,
          xc_ideal: profile.xc_ideal ?? null,
          cd_xc: profile.cd_xc ?? null,
          cd_xc_ideal: profile.cd_xc_ideal ?? null,
          c_beyond_a: Boolean(profile.c_beyond_a),
          d_beyond_x: Boolean(profile.d_beyond_x)
        }
      : null
  };
}

/** Pure: why a 1m or 5m chart is unread, in words (null when it is read). */
export function unreadReason(reason, c, lastCloseMs = null, now = null) {
  if (reason === "no_series") return `No ${c.label} broker series in the cache`;
  if (reason === "no_closed_bars") return `No closed ${c.label} bar in the ${c.label} broker series`;
  if (reason === "stale") {
    const mins = Number.isFinite(lastCloseMs) && Number.isFinite(now) ? Math.floor((now - lastCloseMs) / 60_000) : null;
    return `The newest closed ${c.label} bar is ${mins === null ? "too old" : `${mins} min old`} (stale after ${Math.round(c.stale_after_s / 60)} min)`;
  }
  return null;
}

/**
 * PR-H1: the derived, display-only fields of a pattern, on the same closed bars the detector read (`bars`, raw prices):
 *   targets               T1/T2 (harmonicTargets: 0.382 / 0.618 of the A-D leg, C-D for Cypher and Shark, from D) and the
 *                         bar and time each was first touched after D's bar (PR-H3: from D, so a D_IN_PRZ pattern has
 *                         them too; harmonicTargets { from: "d" }), before any invalidation and within the detector's
 *                         window; null targets until D has formed;
 *   progress              "none" | "t1_reached" | "t2_reached";
 *   geometry_provisional  true while D has not formed: the detector scores AD/XA (or CD/XC) at its ideal until then, so
 *                         geometry_score is a ratio fit of X-A-B-C only. It is never a confidence or a win rate.
 * The detector's own fields (state, geometry_score, the order) are left exactly as it returned them.
 */
export function withTargets(p, bars, ohlcv) {
  const t = harmonicTargets(p, bars, { from: "d" });
  const timeOf = (idx) => (Number.isInteger(idx) && ohlcv[idx] ? ohlcv[idx].time ?? null : null);
  return {
    ...p,
    geometry_provisional: !finite(p?.points?.D),
    progress: t.progress,
    targets: {
      leg: t.leg,
      t1: r2(t.t1),
      t2: r2(t.t2),
      t1_reached: { idx: t.t1_reached_index, time: timeOf(t.t1_reached_index) },
      t2_reached: { idx: t.t2_reached_index, time: timeOf(t.t2_reached_index) }
    }
  };
}

/**
 * PR-H3 (owner 2026-12-03, via the orchestrator: "why the patterns with the highest % sit first instead of the ones that
 * have actually formed"): the order the Harmonics page and PublicProjection.harmonics() list a chart's patterns in, by
 * stage first: REVERSAL_CONFIRMED, D_IN_PRZ, PRZ_PROJECTED, FORMING_XABC, then INVALIDATED and EXPIRED; within a stage
 * geometry_score (highest first), then scale_k (highest first), then the detector's own order. A provisional score
 * (D not formed: AD scored at its ideal) is so never compared with a formed pattern's. View only: the detector's own sort
 * (detectHarmonicPatterns: live before dead, then geometry_score, then scale_k) is unchanged, and
 * src/harmonic-prz-levels.mjs, src/harmonic-nav.mjs and the frozen harmonic v2 study read that one.
 */
export const HARMONIC_STAGE_ORDER = Object.freeze(["REVERSAL_CONFIRMED", "D_IN_PRZ", "PRZ_PROJECTED", "FORMING_XABC", "INVALIDATED", "EXPIRED"]);
const stageRank = (state) => {
  const i = HARMONIC_STAGE_ORDER.indexOf(state);
  return i < 0 ? HARMONIC_STAGE_ORDER.length : Math.min(i, 4);
};
/** Pure: a copy of `patterns` in stage order (HARMONIC_STAGE_ORDER), then geometry_score, then scale_k; stable. */
export function byHarmonicStage(patterns = []) {
  const num = (v) => (finite(v) ? v : -Infinity);
  return (Array.isArray(patterns) ? patterns : [])
    .map((p, i) => [p, i])
    .sort(([x, i], [y, j]) => stageRank(x?.state) - stageRank(y?.state)
      || num(y?.geometry_score) - num(x?.geometry_score) || num(y?.scale_k) - num(x?.scale_k) || i - j)
    .map(([p]) => p);
}

/** Read-only Harmonics view payload (`cryptophys.harmonics-view.v1`). */
export async function readHarmonicsView(env, { now = Date.now() } = {}) {
  const mode = harmonicPatternsMode(env);
  const generatedAt = new Date(now).toISOString();
  if (mode === "off") {
    return {
      schema: HARMONICS_VIEW_SCHEMA,
      mode: "off",
      symbol: SYMBOL,
      scale: { prices: "feed" },
      generated_at: generatedAt,
      charts: {}
    };
  }

  const kv = env?.SIGNAL_CACHE;
  const charts = {};
  for (const c of HARMONICS_CHARTS) {
    const rec = await kvJson(kv, `market-data:v2:series:${SYMBOL}|${c.interval}`);
    const bars = (Array.isArray(rec?.candles) ? rec.candles : [])
      .filter((x) => finite(x?.close) && x.close > 0 && isoMs(x.close_time) !== null && isoMs(x.close_time) <= now)
      .sort((a, b) => isoMs(a.close_time) - isoMs(b.close_time))
      .slice(-(c.bars ?? HARMONIC_VIEW_BARS));
    // 1m and 5m only: their freshness, and "unread" (no bars, no patterns) when the series cannot be read as current.
    let fast = null;
    if (c.stale_after_s) {
      const lastCloseMs = bars.length ? isoMs(bars.at(-1).close_time) : null;
      const reason = !Array.isArray(rec?.candles) ? "no_series"
        : !bars.length ? "no_closed_bars"
          : now - lastCloseMs > c.stale_after_s * 1000 ? "stale" : null;
      fast = {
        status: reason ? "unread" : "ok",
        reason,
        reason_text: unreadReason(reason, c, lastCloseMs, now),
        bars: c.bars,
        stale_after_s: c.stale_after_s,
        last_close_time: lastCloseMs === null ? null : new Date(lastCloseMs).toISOString()
      };
    }
    if (fast?.status === "unread") {
      charts[c.tf] = { label: c.label, interval_s: c.interval_s, ...fast, ohlcv: [], patterns: [], reading: harmonicReading({ status: "unread" }) };
      continue;
    }
    const ohlcv = bars.map((x) => ohlcvRow(x, c.interval_s));
    const det = detectHarmonicPatterns(bars, { timeframe: c.label });
    const patterns = byHarmonicStage(det.patterns).map((p) => withTargets(enrichPatternPivots(p, ohlcv), bars, ohlcv));
    charts[c.tf] = {
      label: c.label,
      interval_s: c.interval_s,
      ...(fast ?? {}),
      ohlcv,
      patterns,
      reading: harmonicReading(det)
    };
  }

  return {
    schema: HARMONICS_VIEW_SCHEMA,
    mode,
    symbol: SYMBOL,
    scale: { prices: "feed" },
    generated_at: generatedAt,
    charts
  };
}
