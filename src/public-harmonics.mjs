// PH1 (owner 2026-12-03, for CTA: "buatkan signal harmonic pattern untuk CTA dan akan mengirimkan signal otomatis tidak
// terbatas waktu untuk semua timeframe, untuk setiap pattern yang terbentuk fit, lengkap dengan informasi PRZ & Risk
// Boundaries"): a cheap, read-only path for the harmonic XABCD patterns of every chart the Harmonics view shows (1m, 5m,
// 15m, 1H, 4H, daily), the sibling of PT1's public patterns (src/public-patterns.mjs). This repository builds the feed
// only; the CTA Worker builds and sends the posts.
//
//   - Writer (runHarmonicsStep, in the existing 5-minute ledger step, no new cron): reads the six series the Harmonics
//     view reads (the same KV keys and windows: 240 closed 1m bars, 192 closed 5m bars, 160 of the others) and the stored
//     value (7 KV reads). A chart is detected (detectHarmonicPatterns, the detector the view runs, untouched) only on a
//     new close of that chart; the others keep their stored patterns. In practice the 1m and 5m charts close on every
//     run, so each run detects those two, 15m every third run, 1H, 4H and daily on their own closes. It writes one KV
//     key only when the value changed (about every 5 minutes while the market trades, as the 1m chart moves).
//   - Reader (readHarmonics, PublicProjection.harmonics()): that one KV key and nothing else: no detector run, no
//     strategy, decision, feature-switch or D1 read per call. With `sinceCloseMs` equal to the stored at_close_ms it
//     answers { unchanged: true } without the patterns; each chart's `closed_ms` lets a reader skip a chart that did not
//     move.
//   - Only while HARMONIC_PATTERNS_MODE is "on" (FS1 resolved, as every scheduled step): "record" or "off" stores and
//     answers a well-formed empty value (no charts read, no patterns).
//
// A pattern here is the detector's own reading, projected to public fields: its points (price and bar close time), the
// PRZ, the invalidation level by the detector's own rule (harmonicInvalidation, so a reader never re-derives it), T1/T2
// from the bar after D (src/harmonic-targets.mjs { from: "d" }, the same reading as the Harmonics page, so a D_IN_PRZ
// pattern already carries them), the geometry score
// and whether it is provisional, when D formed and when the reversal confirmed, and for a dead pattern when and why it
// ended, and (PR-H4) `trend`: the swing trend of the charts above its chart at its chart's latest close (chartTrend).
// Each chart's patterns are in the Harmonics page's stage order (byHarmonicStage: REVERSAL_CONFIRMED, D_IN_PRZ,
// PRZ_PROJECTED, FORMING_XABC, then INVALIDATED / EXPIRED; geometry_score then scale_k within a stage). Never a decision, a plan, a guardrail, a Nexus or Omega field, and nothing from the harmonic navigator
// (src/harmonic-nav.mjs). The targets are the conventional harmonic ones and UNTESTED here: a reading aid, never a
// signal this system trades.
import { HARMONIC_VIEW_BARS, detectHarmonicPatterns, harmonicPatternsMode, isDeadHarmonicState } from "./harmonic-patterns.mjs";
import { harmonicTargets } from "./harmonic-targets.mjs";
import { HARMONICS_CHARTS, byHarmonicStage } from "./harmonics-view.mjs";
import { htfBiasOf, trendOf } from "./ict-setup.mjs";

export const HARMONICS_PUBLIC_VERSION = "cryptophys.public-harmonics.v1";
/** The one KV key (SIGNAL_CACHE) the writer writes and the reader reads. */
export const HARMONICS_KEY = "public:harmonics:v1";
/** The stored value lives a day; a closed market keeps the last value until the next close rewrites it. */
export const HARMONICS_TTL_S = 86_400;
const SYMBOL = "OANDA:XAUUSD";
export const harmonicsSeriesKey = (interval) => `market-data:v2:series:${SYMBOL}|${interval}`;
/** The public charts, in the Harmonics view's order: { chart, interval, bars, stale_after_s }. */
export const PUBLIC_HARMONIC_CHARTS = Object.freeze(HARMONICS_CHARTS.map((c) => Object.freeze({
  chart: c.label, interval: c.interval, bars: c.bars ?? HARMONIC_VIEW_BARS, stale_after_s: c.stale_after_s ?? null
})));
/** Why a dead pattern ended: a close beyond its invalidation level, or its window ran out (the detector's k x 20 bars). */
export const HARMONIC_END_REASONS = Object.freeze(["invalidated", "expired"]);

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const isoMs = (s) => { const t = Date.parse(String(s ?? "")); return Number.isFinite(t) ? t : null; };
const hi = (b) => b?.high ?? b?.h;
const lo = (b) => b?.low ?? b?.l;

/** Pure: a chart's closed bars from its series record, as the Harmonics view reads them (closed, positive, sorted, windowed). */
export function closedBars(record, { bars = HARMONIC_VIEW_BARS, now = Date.now() } = {}) {
  return (Array.isArray(record?.candles) ? record.candles : [])
    .filter((x) => finite(x?.close) && x.close > 0 && isoMs(x?.close_time) !== null && isoMs(x.close_time) <= now)
    .sort((a, b) => isoMs(a.close_time) - isoMs(b.close_time))
    .slice(-bars);
}

/** FNV-1a (32-bit) of a string, as 8 hex digits: a short, deterministic id. */
function fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/**
 * Pure: a pattern's stable id. The same pattern keeps it across passes while the window slides: it is made of what does
 * not move once the detector has found X, A, B and C (the chart, the profile, the direction and the close times of the
 * X, A, B and C bars), never of a bar index, D, the state or a score.
 */
export function harmonicPublicId(chart, p, bars) {
  const t = (idx) => (Number.isInteger(idx) && bars[idx] ? isoMs(bars[idx].close_time) : null);
  const pts = p?.points ?? {};
  return `hp-${fnv1a([chart, p?.pattern, p?.direction, t(pts.x_idx), t(pts.a_idx), t(pts.b_idx), t(pts.c_idx)].join("|"))}`;
}

/**
 * Pure: when and why a dead pattern ended, by the detector's own rules (null for a live one). INVALIDATED: the close
 * time of the bar whose close breached the level (`invalidated_index`). EXPIRED: the close time of the first bar past
 * the detector's window (k x 20 bars after the reversal, else after the first PRZ touch, else after C).
 */
export function harmonicEnd(p, bars) {
  if (!isDeadHarmonicState(p?.state)) return null;
  const at = (idx) => (Number.isInteger(idx) && idx >= 0 && bars[idx] ? isoMs(bars[idx].close_time) : null);
  if (p.state === "INVALIDATED") return { reason: "invalidated", at_ms: at(p.invalidated_index) };
  const k = Number.isInteger(p?.scale_k) && p.scale_k > 0 ? p.scale_k : null;
  if (k === null) return { reason: "expired", at_ms: null };
  let anchor = Number.isInteger(p.confirmation_index) ? p.confirmation_index : null;
  if (anchor === null && finite(p?.prz?.prz_low) && finite(p?.prz?.prz_high) && Number.isInteger(p?.points?.c_idx)) {
    // The detector's first PRZ touch after C (D_IN_PRZ), when there was one.
    for (let i = p.points.c_idx + 1; i < bars.length; i += 1) {
      if (lo(bars[i]) <= p.prz.prz_high && hi(bars[i]) >= p.prz.prz_low) { anchor = i; break; }
    }
  }
  if (anchor === null) anchor = Number.isInteger(p?.points?.c_idx) ? p.points.c_idx : null;
  return { reason: "expired", at_ms: anchor === null ? null : at(anchor + k * 20 + 1) };
}

/**
 * PR-H4 (owner 2026-12-03, via the orchestrator: "hanya posting yang didukung trend dan TF mulai 5m saja"; the CTA
 * filters, this feed supplies the trend): the charts whose swing trend a pattern's chart is read against, the two above
 * it. 1m has none (its patterns carry `trend: null`); 4H has daily alone; daily reads its own.
 */
export const HARMONIC_TREND_CHARTS = Object.freeze({
  "1m": Object.freeze([]),
  "5m": Object.freeze(["15m", "1H"]),
  "15m": Object.freeze(["1H", "4H"]),
  "1H": Object.freeze(["4H", "daily"]),
  "4H": Object.freeze(["daily"]),
  daily: Object.freeze(["daily"])
});
const INTERVAL_OF = Object.freeze(Object.fromEntries(PUBLIC_HARMONIC_CHARTS.map((c) => [c.chart, c.interval])));

/**
 * Pure: a chart's trend reading at `atMs` (its own latest close: closed bars only, no lookahead), from the series
 * records by interval: { charts: { <label>: "up" | "down" | null }, bias } with each chart's swing trend exactly as
 * src/ict-setup.mjs reads it (trendOf: SMC_V1 swing trend of the newest 160 closed bars) and the bias by its rule
 * (htfBiasOf: both agree, or one alone, else "mixed", or null). Null for a chart without trend charts (1m).
 */
export function chartTrend(chart, recordsByInterval, atMs) {
  const above = HARMONIC_TREND_CHARTS[chart];
  if (!above?.length || !Number.isFinite(atMs)) return null;
  const charts = {};
  for (const c of above) {
    const candles = recordsByInterval?.[INTERVAL_OF[c]]?.candles;
    const t = Array.isArray(candles) ? trendOf(candles, atMs) : null;
    charts[c] = t === "up" || t === "down" ? t : null;
  }
  const [a, b] = above.map((c) => charts[c]);
  const bias = htfBiasOf(a ?? null, b ?? null);
  return { charts, bias: bias === "up" || bias === "down" || bias === "mixed" ? bias : null };
}

/** Pure: a pattern's trend from its chart's reading: { charts, bias, with } (with: bias is the pattern's direction). */
export function patternTrend(reading, direction) {
  if (!reading) return null;
  const dir = direction === 1 || direction === "bullish" ? "up" : direction === -1 || direction === "bearish" ? "down" : null;
  const withTrend = reading.bias === null || dir === null ? null : reading.bias === dir;
  return { charts: { ...reading.charts }, bias: reading.bias, with: withTrend };
}

/** Pure: one detected pattern (detectHarmonicPatterns on `bars`) as its public fields. */
export function publicHarmonic(chart, p, bars, { trend = null } = {}) {
  const pts = p?.points ?? {};
  const timeOf = (idx) => (Number.isInteger(idx) && idx >= 0 && bars[idx] ? isoMs(bars[idx].close_time) : null);
  const point = (idx, price) => ({ price: r2(price), time_ms: timeOf(idx) });
  const hasD = finite(pts.D);
  const t = harmonicTargets(p, bars, { from: "d" });
  const confirmed = Number.isInteger(p?.confirmation_index) ? timeOf(p.confirmation_index) : null;
  return {
    id: harmonicPublicId(chart, p, bars),
    chart,
    pattern: p?.pattern ?? null,
    name: p?.name ?? null,
    direction: p?.direction === 1 ? "bullish" : p?.direction === -1 ? "bearish" : null,
    state: p?.state ?? null,
    live: !isDeadHarmonicState(p?.state),
    scale_k: Number.isInteger(p?.scale_k) ? p.scale_k : null,
    points: {
      X: point(pts.x_idx, pts.X),
      A: point(pts.a_idx, pts.A),
      B: point(pts.b_idx, pts.B),
      C: point(pts.c_idx, pts.C),
      D: hasD ? point(pts.d_idx, pts.D) : null
    },
    prz: { low: r2(p?.prz?.prz_low), high: r2(p?.prz?.prz_high) },
    invalidation: { level: r2(p?.invalidation?.level), basis: p?.invalidation?.basis ?? null },
    targets: {
      leg: t.leg,
      t1: r2(t.t1),
      t2: r2(t.t2),
      t1_reached: t.t1_reached_index !== null,
      t2_reached: t.t2_reached_index !== null,
      t1_reached_ms: timeOf(t.t1_reached_index),
      t2_reached_ms: timeOf(t.t2_reached_index)
    },
    progress: t.progress,
    geometry_score: finite(p?.geometry_score) ? p.geometry_score : null,
    geometry_provisional: !hasD,
    d_formed_ms: hasD ? timeOf(pts.d_idx) : null,
    reversal_confirmed_ms: confirmed,
    ended: harmonicEnd(p, bars),
    // PR-H4: the trend of the charts above this one at this chart's latest close (null on 1m)
    trend: patternTrend(trend, p?.direction)
  };
}

/**
 * Pure: one chart's reading from its series record: { status, reason, closed_ms, patterns }. The 1m and 5m charts read
 * "unread" (no patterns) when the series is missing, has no closed bar, or its newest closed bar is older than the
 * view's stale mark (600 s and 900 s), as the Harmonics page does.
 */
export function chartHarmonics(c, record, { now = Date.now(), records = null } = {}) {
  const bars = closedBars(record, { bars: c.bars, now });
  const closedMs = bars.length ? isoMs(bars.at(-1).close_time) : null;
  const reason = !Array.isArray(record?.candles) ? "no_series" : !bars.length ? "no_closed_bars"
    : c.stale_after_s && now - closedMs > c.stale_after_s * 1000 ? "stale" : null;
  if (reason) return { status: "unread", reason, closed_ms: closedMs, patterns: [] };
  const det = detectHarmonicPatterns(bars, { timeframe: c.chart });
  // PR-H4: the trend charts read once per chart close (not per pattern), at this chart's own close.
  const trend = det.patterns?.length ? chartTrend(c.chart, records ?? { [c.interval]: record }, closedMs) : null;
  return { status: "ok", reason: null, closed_ms: closedMs, patterns: byHarmonicStage(det.patterns).map((p) => publicHarmonic(c.chart, p, bars, { trend })) };
}

/** Pure: the stored value from each chart's reading ({ "1m": {...}, ... }), in the view's chart order. */
export function harmonicsValueOf(byChart, mode) {
  const on = mode === "on";
  const charts = {};
  for (const c of PUBLIC_HARMONIC_CHARTS) {
    const r = on ? byChart?.[c.chart] : null;
    charts[c.chart] = { status: r?.status ?? (on ? "unread" : "off"), reason: r?.reason ?? null, closed_ms: r?.closed_ms ?? null };
  }
  const known = Object.values(charts).map((x) => x.closed_ms).filter((t) => t !== null);
  return {
    version: HARMONICS_PUBLIC_VERSION,
    mode: on ? "on" : mode === "record" ? "record" : "off",
    at_close_ms: known.length ? Math.max(...known) : null,
    charts,
    patterns: on ? PUBLIC_HARMONIC_CHARTS.flatMap((c) => byChart?.[c.chart]?.patterns ?? []) : []
  };
}

const readJson = async (kv, key) => { try { return JSON.parse((await kv?.get?.(key)) || "null"); } catch { return null; } };

/**
 * The writer, once per 5-minute ledger run. Mode not "on": stores the empty value (once) and reads no series. Otherwise
 * reads the six series and the stored value (7 KV reads), detects only the charts whose latest close (or read status)
 * changed, keeps the others' stored patterns, and writes only when the value differs ("written", else "unchanged").
 * Returns the charts it detected. Never throws.
 */
export async function runHarmonicsStep(env, { now = Date.now() } = {}) {
  const kv = env?.SIGNAL_CACHE;
  if (!kv?.get || !kv?.put) return { status: "disabled" };
  try {
    const mode = harmonicPatternsMode(env);
    if (mode !== "on") {
      const stored = await readJson(kv, HARMONICS_KEY);
      const value = harmonicsValueOf({}, mode);
      if (stored && JSON.stringify(stored) === JSON.stringify(value)) return { status: "unchanged", mode };
      await kv.put(HARMONICS_KEY, JSON.stringify(value), { expirationTtl: HARMONICS_TTL_S });
      return { status: "written", mode, patterns: 0 };
    }
    const records = await Promise.all([...PUBLIC_HARMONIC_CHARTS.map((c) => readJson(kv, harmonicsSeriesKey(c.interval))), readJson(kv, HARMONICS_KEY)]);
    const stored = records.pop();
    // PR-H4: a value written before the trend field (a pattern without `trend`) is not reused: every chart is detected once.
    const reuse = stored?.version === HARMONICS_PUBLIC_VERSION && stored.mode === "on" && stored.charts && Array.isArray(stored.patterns)
      && stored.patterns.every((p) => p && typeof p === "object" && Object.hasOwn(p, "trend"));
    const recordsByInterval = Object.fromEntries(PUBLIC_HARMONIC_CHARTS.map((c, i) => [c.interval, records[i]]));
    const byChart = {};
    const detected = [];
    PUBLIC_HARMONIC_CHARTS.forEach((c, i) => {
      const bars = closedBars(records[i], { bars: c.bars, now });
      const closedMs = bars.length ? isoMs(bars.at(-1).close_time) : null;
      const prev = reuse ? stored.charts[c.chart] : null;
      // Unchanged close and a chart read as before: its stored patterns (a stale 1m/5m chart is judged again each run).
      if (prev && prev.status === "ok" && prev.closed_ms === closedMs && !(c.stale_after_s && now - closedMs > c.stale_after_s * 1000)) {
        byChart[c.chart] = { ...prev, patterns: stored.patterns.filter((p) => p?.chart === c.chart) };
        return;
      }
      byChart[c.chart] = chartHarmonics(c, records[i], { now, records: recordsByInterval });
      if (byChart[c.chart].status === "ok") detected.push(c.chart);
    });
    const value = harmonicsValueOf(byChart, "on");
    if (stored && JSON.stringify(stored) === JSON.stringify(value)) return { status: "unchanged", at_close_ms: value.at_close_ms, detected };
    await kv.put(HARMONICS_KEY, JSON.stringify(value), { expirationTtl: HARMONICS_TTL_S });
    return { status: "written", at_close_ms: value.at_close_ms, detected, patterns: value.patterns.length };
  } catch (e) {
    return { status: "failed", error: String(e?.message ?? e).slice(0, 120) };
  }
}

/**
 * The reader (PublicProjection.harmonics): the one KV key, nothing else. A stored value that is not "on" (or none, or
 * another version) answers the empty, well-formed value of its mode. `sinceCloseMs` equal to the stored at_close_ms
 * answers { version, mode, at_close_ms, unchanged: true }.
 */
export async function readHarmonics(env, { sinceCloseMs = null } = {}) {
  const v = await readJson(env?.SIGNAL_CACHE, HARMONICS_KEY);
  if (!v || v.version !== HARMONICS_PUBLIC_VERSION || !Array.isArray(v.patterns) || !v.charts) return harmonicsValueOf({}, "off");
  if (v.mode !== "on") return harmonicsValueOf({}, v.mode);
  const since = Number(sinceCloseMs);
  if (sinceCloseMs !== null && sinceCloseMs !== undefined && Number.isFinite(since) && since === v.at_close_ms) {
    return { version: HARMONICS_PUBLIC_VERSION, mode: "on", at_close_ms: v.at_close_ms, unchanged: true };
  }
  return { version: HARMONICS_PUBLIC_VERSION, mode: "on", at_close_ms: v.at_close_ms, charts: v.charts, patterns: v.patterns };
}
