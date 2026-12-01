// Canonical offline research dataset validation, SHA-256 provenance, and no-lookahead verification
// (`xauusd#716` Workstream 3.1 / Q1). Reuses closed-market and rollover clock helpers from src/market-hours.mjs.

import { goldPausedMsBetween, rolloverQuarantineAt } from "./market-hours.mjs";

export const QUANT_DATASET_SCHEMA = "cryptophys.quant-dataset.v1";
export const DEFAULT_SETTLE_SECONDS = 60;
export const TIMEFRAME_SECONDS = Object.freeze({
  M1: 60,
  M5: 300,
  M15: 900,
  H1: 3600,
  H4: 14400,
  D1: 86400
});

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

function parseTimestampSec(value) {
  if (isNum(value)) return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
  if (typeof value === "string") {
    const ms = Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  return null;
}

function normalizeBar(bar, tfSeconds) {
  const openSec = parseTimestampSec(bar?.time ?? bar?.open_time);
  const openMs = openSec != null ? openSec * 1000 : null;
  const closeSec = bar?.close_time != null ? parseTimestampSec(bar.close_time) : openSec != null ? openSec + tfSeconds : null;
  const closeMs = closeSec != null ? closeSec * 1000 : null;
  if (openSec == null || closeSec == null || closeMs <= openMs) return null;
  const { open, high, low, close } = bar || {};
  if (![open, high, low, close].every(isNum)) return null;
  if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) return null;
  const vol = bar?.volume == null ? null : isNum(bar.volume) && bar.volume >= 0 ? bar.volume : null;
  if (bar?.volume != null && vol === null) return null;
  return {
    time: openSec,
    open_time: new Date(openMs).toISOString(),
    close_time: new Date(closeMs).toISOString(),
    open,
    high,
    low,
    close,
    volume: vol,
    rollover: rolloverQuarantineAt(openMs)
  };
}

/**
 * Pure: validates, sorts, deduplicates, filters closed candles (`close_ms + settleSeconds*1000 <= asOfMs`),
 * and detects non-weekend/non-pause missing-bar holes.
 */
export function validateQuantBars(bars = [], { timeframe = "M1", asOfMs = Date.now(), settleSeconds = DEFAULT_SETTLE_SECONDS, gapMultiplier = 1 } = {}) {
  const tfSeconds = TIMEFRAME_SECONDS[timeframe];
  if (!tfSeconds) throw new Error(`Unsupported timeframe: ${timeframe}`);
  const barMs = tfSeconds * 1000;
  const settleMs = Math.max(0, Number(settleSeconds) || 0) * 1000;

  let invalidDropped = 0;
  let formingExcluded = 0;
  const sorted = [];
  for (const raw of Array.isArray(bars) ? bars : []) {
    const norm = normalizeBar(raw, tfSeconds);
    if (!norm) {
      invalidDropped += 1;
      continue;
    }
    // The bar's own close time (a declared close_time later than open + timeframe is kept by normalizeBar), so a bar
    // still open at asOfMs never passes as closed (the #720 review, P2).
    const closeMs = Date.parse(norm.close_time);
    if (closeMs + settleMs > asOfMs) {
      formingExcluded += 1;
      continue;
    }
    sorted.push(norm);
  }
  sorted.sort((a, b) => a.time - b.time);

  let duplicatesDropped = 0;
  const deduped = [];
  for (const b of sorted) {
    if (deduped.length && deduped.at(-1).time === b.time) {
      duplicatesDropped += 1;
      continue;
    }
    deduped.push(b);
  }

  const holes = [];
  const stepMs = barMs * Math.max(1, Number(gapMultiplier) || 1);
  for (let i = 1; i < deduped.length; i += 1) {
    const prevMs = deduped[i - 1].time * 1000;
    const curMs = deduped[i].time * 1000;
    // The gap's trading time: the market's own pauses (the weekend, the daily break) are taken out, and what is left
    // must fit the cadence. Before, any gap that crossed a pause was excused whole, so trading hours missing on either
    // side of a weekend never showed (the #720 review, P2).
    const tradingMs = (curMs - prevMs) - goldPausedMsBetween(prevMs, curMs);
    if (curMs - prevMs > stepMs && tradingMs > stepMs) {
      holes.push({
        after_open_time: deduped[i - 1].open_time,
        before_open_time: deduped[i].open_time,
        missing_bars: Math.max(1, Math.round(tradingMs / barMs) - 1)
      });
    }
  }

  return {
    bars: deduped,
    stats: {
      raw_count: Array.isArray(bars) ? bars.length : 0,
      valid_count: deduped.length,
      duplicates_dropped: duplicatesDropped,
      forming_excluded: formingExcluded,
      invalid_dropped: invalidDropped,
      rollover_bars: deduped.filter((b) => b.rollover).length,
      holes_count: holes.length,
      holes
    }
  };
}

/** Deterministic NDJSON representation used for SHA-256 dataset hashing and reproducible export. */
export function canonicalBarLines(bars = []) {
  return bars
    .map((b) => JSON.stringify({
      time: b.time,
      open_time: b.open_time,
      close_time: b.close_time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume ?? null
    }))
    .join("\n");
}

/** Web Crypto SHA-256 hex digest (compatible with both Node.js and Cloudflare workerd). */
export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Validates bars and builds an immutable `cryptophys.quant-dataset.v1` manifest. */
export async function buildDatasetManifest({ symbol = "XAUUSD", brokerSource = null, timeframe = "M1", bars = [], asOfMs = Date.now(), settleSeconds = DEFAULT_SETTLE_SECONDS } = {}) {
  const validated = validateQuantBars(bars, { timeframe, asOfMs, settleSeconds });
  const ndjson = canonicalBarLines(validated.bars);
  const datasetSha256 = await sha256Hex(ndjson);
  const first = validated.bars[0] ?? null;
  const last = validated.bars.at(-1) ?? null;
  return {
    schema: QUANT_DATASET_SCHEMA,
    symbol,
    broker_source: brokerSource,
    timeframe,
    closed_only: true,
    settle_seconds: settleSeconds,
    as_of_utc: new Date(asOfMs).toISOString(),
    dataset_sha256: datasetSha256,
    bar_count: validated.bars.length,
    first_open_time: first?.open_time ?? null,
    last_close_time: last?.close_time ?? null,
    quality: validated.stats
  };
}

/**
 * Prefix-truncation invariance check: verifies that `computeSeries(bars.slice(0, i + 1)).at(-1)` equals
 * `computeSeries(bars)[i]` at every checkpoint `i >= warmup`, proving zero future-bar lookahead leakage.
 */
export function verifyNoLookahead(bars = [], computeSeries, { warmup = 20, checkpoints = null, tolerance = 1e-12 } = {}) {
  const full = computeSeries(bars);
  if (!Array.isArray(full) || full.length !== bars.length) {
    throw new Error("computeSeries(bars) must return an array aligned with bars.length");
  }
  const indices = Array.isArray(checkpoints)
    ? checkpoints.filter((i) => Number.isInteger(i) && i >= warmup && i < bars.length)
    : Array.from({ length: Math.max(0, bars.length - warmup) }, (_, k) => k + warmup);

  const mismatches = [];
  for (const i of indices) {
    const prefixOut = computeSeries(bars.slice(0, i + 1));
    const expected = Array.isArray(prefixOut) ? prefixOut.at(-1) : undefined;
    const got = full[i];
    const eq = isNum(got) && isNum(expected)
      ? Math.abs(got - expected) <= tolerance
      : JSON.stringify(got) === JSON.stringify(expected);
    if (!eq) {
      mismatches.push({ index: i, open_time: bars[i]?.open_time ?? null, full_value: got, prefix_value: expected });
    }
  }
  return { passed: mismatches.length === 0, checked: indices.length, mismatches };
}
