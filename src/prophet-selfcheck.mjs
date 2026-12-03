// Prophet r38 self-consistency check (the owner 2026-12-03 via the orchestrator: "ini perlu penyesuaian karena masih
// demo jadi kerjakan sekarang saja"). Record only.
//
// Why: a market entry waits for a Prophet r38 confirmation on 5m (or 15m), computed by the pull adapter
// (local-engines/producer/src/m5-local-producer.mjs, m15-local-producer.mjs). Until 2026-11-27 TradingView's own alerts
// were compared with those records (src/parity-registry.mjs). Parity removal S2/S3 (2026-11-27) stopped the comparisons
// and retired the webhooks, and TV-exit #7 (2026-11-30) retired the TradingView gateway, so no reference is left that
// this Worker can reach without a new credential. Confirmations are rare by design, so a silent drift would hide.
//
// What: a few times a day (PARITY_SWEEP_CRON, the first run of every SELFCHECK_EVERY_HOURS-th UTC hour, while gold
// trades) this Worker takes the newest closed 5m and 15m bars that have a stored local record, rebuilds each bar from the
// stored 1m bars (the pull adapter's own aggregation rule), recomputes Prophet r38 on the same shared KV series the
// producer read (its window, the higher timeframes cut at the bar's close, its mintick) and compares the stored record
// with the recomputation by the old comparator and tolerance (compareWithWebhooks, DEFAULT_POLICY: abs 1e-6, rel 1e-9;
// booleans and integers exact). One row per bar goes to engine_parity_comparisons as `prophet_m5_selfcheck` /
// `prophet_m15_selfcheck` with the record's own hashes. No registry row, promotion or revocation: nothing reads these
// rows for trust or for a decision (since S5 only the legacy webhook mode reads the table at all).
//
// It is WEAKER than a TradingView parity: the same code on the same bars. It catches a skew between the pull adapter's
// and this Worker's deploys, nondeterminism, a record missing or late, a bar revised after publish, a 1m to 5m / 15m
// aggregation fault and a higher-timeframe cut error. It cannot catch the shared implementation drifting from the Pine
// original; only an external reference can.
//
// Price-free: a row's detail names the input fields that differ, never their values; the indicator fields are codes
// and flags. Health (src/health-alerts.mjs): `prophet_selfcheck_stale` and `prophet_selfcheck_mismatch`.

import { calculateProphetR38Core } from "../local-engines/prophet-r38/src/core.mjs";
import { prophetR38TEnc } from "../local-engines/producer/src/h1-producer.mjs";
import { compareWithWebhooks, DEFAULT_POLICY, PARITY_FIELDS, INPUT_FIELDS, normalizeHash, ensureSchema } from "./parity-registry.mjs";
import { goldPausedAt } from "./market-hours.mjs";
import { BROKER_TRIGGER_KEY } from "./broker-trigger.mjs";

export const PROPHET_SELFCHECK_VERSION = "cryptophys.prophet-selfcheck.v1";
/** The UTC hours the check runs: every 3rd (00, 03, ..., 21), so about 8 runs a trading day. */
export const SELFCHECK_EVERY_HOURS = 3;
/** The chart mintick of the pull adapter (market-data-ingestion/wrangler.jsonc CHART_MINTICK). */
export const SELFCHECK_MINTICK = 0.001;
/** A bar is sampled once it closed at least this long ago (its record is published about 35 s after the close). */
export const SELFCHECK_SETTLE_MS = 3 * 60_000;
/** The check counts as stale after this many trading hours without a row (src/health-alerts.mjs). */
export const SELFCHECK_STALE_TRADING_HOURS = 24;
/** The check shipped this day: with no row at all, staleness counts from here. */
export const SELFCHECK_SINCE = "2026-12-03T14:00:00.000Z";

const SERIES_PREFIX = "market-data:v2:series:OANDA:XAUUSD|";
const OBSERVED_PREFIX = "localcalc-observed:";
const SYMBOL = "OANDA:XAUUSD";

/** The charts checked, mirroring the producers (window, minimum history, the record's chart period). */
export const SELFCHECK_CHARTS = Object.freeze([
  Object.freeze({ id: "m5", tf: "5", minutes: 5, series: "5m", engine: "prophet_m5_selfcheck", window: 1000, min: 400 }),
  Object.freeze({ id: "m15", tf: "15", minutes: 15, series: "15m", engine: "prophet_m15_selfcheck", window: 1000, min: 400 })
]);
/** The higher-timeframe series the producers hand Prophet (bundle.timeframes M15, H1, H4, D1, W1). */
const HTF_SERIES = Object.freeze({ M15: "15m", H1: "1h", H4: "4h", D1: "1D", W1: "1W" });
const R38_FIELDS = PARITY_FIELDS.prophet.prophet_r38;

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const closeMs = (b) => Date.parse(b?.close_time);
const openMs = (b) => Date.parse(b?.open_time);

/** "on" unless PROPHET_SELFCHECK is "off". */
export function prophetSelfcheckMode(env) {
  return String(env?.PROPHET_SELFCHECK ?? "on").trim().toLowerCase() === "off" ? "off" : "on";
}

/** Pure: whether the sweep run at `now` is a check run (the first run of a check hour, gold trading). */
export function selfcheckDue(now) {
  const d = new Date(now);
  return d.getUTCHours() % SELFCHECK_EVERY_HOURS === 0 && d.getUTCMinutes() < 25 && !goldPausedAt(now);
}

/** Pure: the closed bars of a series up to `atClose` (close_time <= atClose), in time order. */
export function cutAt(candles, atClose) {
  return (Array.isArray(candles) ? candles : [])
    .filter((b) => finite(closeMs(b)) && closeMs(b) <= atClose && [b.open, b.high, b.low, b.close].every(finite))
    .sort((a, b) => openMs(a) - openMs(b));
}

/**
 * Pure: the bar opening at `startMs` of `minutes` rebuilt from 1m bars by the pull adapter's rule
 * (market-data-ingestion/src/derived-series.mjs aggregateCandles: the bucket's first open, highest high, lowest low,
 * last close, summed volume or null), with the number of 1m bars found. Null when none is found.
 */
export function rebuildFromM1(m1, startMs, minutes) {
  const end = startMs + minutes * 60_000;
  const list = (Array.isArray(m1) ? m1 : []).filter((b) => openMs(b) >= startMs && openMs(b) < end && [b.open, b.high, b.low, b.close].every(finite))
    .sort((a, b) => openMs(a) - openMs(b));
  if (!list.length) return null;
  const vols = list.map((b) => b.volume);
  return {
    open: list[0].open, high: Math.max(...list.map((b) => b.high)), low: Math.min(...list.map((b) => b.low)), close: list.at(-1).close,
    volume: vols.every(finite) ? vols.reduce((s, v) => s + v, 0) : null, minutes_found: list.length
  };
}

/**
 * Pure: Prophet r38's comparable fields on the last bar of `bars`, exactly as the 5m and 15m producers compute them
 * (local-engines/producer/src/m5-local-producer.mjs, m15-local-producer.mjs; test/prophet-selfcheck.test.mjs PSC-2
 * pins the equality on the producer itself).
 */
export function recomputeProphetR38(bars, { minutes, htf = {}, mintick = SELFCHECK_MINTICK } = {}) {
  const r38 = calculateProphetR38Core(bars.map((b) => ({ ...b, confirmed: true })), {
    timeframe_minutes: minutes,
    gmi_closed_only: true,
    mintick,
    higher_timeframes: { M15: htf.M15 ?? [], H1: htf.H1 ?? [], H4: htf.H4 ?? [], D1: htf.D1 ?? [], W1: htf.W1 ?? [] }
  });
  const o = r38.outputs.at(-1);
  const buy = o.confirmation?.buy_confirmed === true;
  const sell = o.confirmation?.sell_confirmed === true;
  const tEnc = prophetR38TEnc({
    dEnc: o.structure?.d_enc, bEnc: o.structure?.b_enc, proFast: o.oscillator?.fast,
    zScore: o.sensors?.kww_zscore_50, hurst: o.sensors?.hurst_rs_100, inten: o.sensors?.cycle_intensity,
    kaufmanEr: o.sensors?.efficiency_ratio_14, volAnom: finite(o.sensors?.volume_ratio_20) ? o.sensors.volume_ratio_20 : 1.0
  });
  return {
    direction: buy ? 1 : sell ? -1 : 0,
    buy_confirmed: buy,
    sell_confirmed: sell,
    buy_high_quality: o.confirmation?.buy_high_quality === true,
    sell_high_quality: o.confirmation?.sell_high_quality === true,
    t_enc: tEnc,
    d_enc: o.structure?.d_enc,
    structure_subtype: o.structure?.subtype_code
  };
}

/** Pure: a comparison's detail without a price: input fields by name only, indicator fields as codes and flags. */
export function priceFreeDetail(comparison, extra = {}) {
  const mismatches = (comparison?.mismatches || []).map((m) => String(m.field).startsWith("input:")
    ? { field: m.field, differs: true }
    : { field: m.field, stored: m.local, recomputed: m.webhook });
  return { version: PROPHET_SELFCHECK_VERSION, compared: comparison?.compared ?? 0, mismatches: mismatches.slice(0, 20), missing: (comparison?.missing || []).slice(0, 40), ...extra };
}

/**
 * Pure: one chart's check. `series` holds the shared KV candles by key (5m, 15m, 1h, 4h, 1D, 1W, 1m); `record` the
 * stored local Prophet record of `bar`; `broker` the broker 5m trigger record (5m only, for the cross-lane note).
 * Returns { status: "match" | "mismatch" | "input_mismatch" | "incomplete" | "skipped", reason?, detail }.
 */
export function checkBar({ chart, bar, record, series, broker = null, mintick = SELFCHECK_MINTICK }) {
  const at = closeMs(bar);
  if (!record || typeof record !== "object") return { status: "skipped", reason: "no_local_record" };
  const window = cutAt(series[chart.series], at).slice(-chart.window);
  if (window.length < chart.min || openMs(window.at(-1)) !== openMs(bar)) return { status: "skipped", reason: "insufficient_history" };
  const htf = Object.fromEntries(Object.entries(HTF_SERIES).map(([k, s]) => [k, cutAt(series[s], at)]));
  const recomputed = recomputeProphetR38(window, { minutes: chart.minutes, htf, mintick });
  // The reference side: the recomputation, on the bar rebuilt from the stored 1m bars when they cover it (the series
  // bar otherwise, said in the detail).
  const rebuilt = rebuildFromM1(series["1m"], openMs(bar), chart.minutes);
  const last = window.at(-1);
  const input = rebuilt ?? { open: last.open, high: last.high, low: last.low, close: last.close, volume: last.volume };
  const reference = { ...recomputed, o: input.open, h: input.high, l: input.low, c: input.close, ...(finite(input.volume) ? { volume: input.volume } : {}) };
  const comparison = compareWithWebhooks(record, { prophet_r38: reference }, DEFAULT_POLICY, { fieldMap: { prophet_r38: R38_FIELDS } });
  const sameBar = (a, b) => ["open", "high", "low", "close"].every((k) => finite(a?.[k]) && finite(b?.[k]) && Math.abs(a[k] - b[k]) <= DEFAULT_POLICY.absTolerance + DEFAULT_POLICY.relTolerance * Math.max(Math.abs(a[k]), Math.abs(b[k])));
  const aggregation = rebuilt
    ? { from_m1: true, minutes_found: rebuilt.minutes_found, minutes_expected: chart.minutes, series_bar_equal: sameBar(rebuilt, last) }
    : { from_m1: false, reason: "m1_not_covering_the_bar" };
  let cross = null;
  if (chart.id === "m5" && broker && Array.isArray(broker.recent)) {
    const b = broker.recent.find((x) => Number(x?.close_ms) === at);
    const local = record?.values?.comparable?.prophet_r38 ?? {};
    cross = b
      ? { broker_ready: b.ready === true, agree: b.ready === true ? (b.buy_confirmed === true) === (local.buy_confirmed === true) && (b.sell_confirmed === true) === (local.sell_confirmed === true) : null,
          broker_buy: b.buy_confirmed === true, broker_sell: b.sell_confirmed === true, local_buy: local.buy_confirmed === true, local_sell: local.sell_confirmed === true }
      : { broker_ready: null, agree: null, reason: "no_broker_bar" };
  }
  const status = ["match", "mismatch", "input_mismatch", "incomplete"].includes(comparison.status) ? comparison.status : "incomplete";
  return {
    status,
    detail: priceFreeDetail(comparison, {
      chart: chart.series, window_bars: window.length, confirmations: { buy: recomputed.buy_confirmed, sell: recomputed.sell_confirmed },
      aggregation, ...(cross ? { broker_5m: cross } : {}), ...(status === "incomplete" && comparison.status !== status ? { reason: comparison.reason ?? comparison.status } : {})
    })
  };
}

async function readJson(kv, key) {
  try { return JSON.parse((await kv?.get?.(key)) || "null"); } catch { return null; }
}

/**
 * The check run (record only). Reads the shared KV series, the stored records and the broker trigger; writes one
 * engine_parity_comparisons row per checked bar. Never throws; returns a price-free summary.
 */
export async function runProphetSelfcheck(env, { now = Date.now(), force = false } = {}) {
  if (prophetSelfcheckMode(env) === "off") return { status: "off" };
  if (!force && !selfcheckDue(now)) return { status: "not_due" };
  if (!env?.DB || !env?.SIGNAL_CACHE || !env?.WEBHOOK_BUFFER) return { status: "unavailable" };
  const keys = ["1m", "5m", "15m", "1h", "4h", "1D", "1W"];
  const series = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, (await readJson(env.SIGNAL_CACHE, SERIES_PREFIX + k))?.candles ?? []])));
  const broker = await readJson(env.SIGNAL_CACHE, BROKER_TRIGGER_KEY);
  try { await ensureSchema(env.DB); } catch { return { status: "unavailable" }; }
  const out = [];
  for (const chart of SELFCHECK_CHARTS) {
    const bar = cutAt(series[chart.series], now - SELFCHECK_SETTLE_MS).at(-1);
    if (!bar) { out.push({ chart: chart.series, status: "skipped", reason: "no_closed_bar" }); continue; }
    const candleKey = `${SYMBOL}:${chart.tf}:${openMs(bar)}`;
    const record = await readJson(env.WEBHOOK_BUFFER, OBSERVED_PREFIX + candleKey + ":prophet");
    let r;
    try { r = checkBar({ chart, bar, record, series, broker }); } catch (e) { r = { status: "incomplete", detail: { version: PROPHET_SELFCHECK_VERSION, reason: "recompute_failed", error: String(e?.code ?? e?.name ?? "error").slice(0, 60) } }; }
    if (r.status === "skipped") {
      // A missing record is itself a finding: recorded as incomplete when the bar is old enough to have one.
      if (r.reason !== "no_local_record") { out.push({ chart: chart.series, candle_key: candleKey, status: "skipped", reason: r.reason }); continue; }
      r = { status: "incomplete", detail: { version: PROPHET_SELFCHECK_VERSION, reason: "no_local_record", chart: chart.series } };
    }
    const sourceHash = normalizeHash(record?.provenance?.source_hash) ?? "none";
    const implementationHash = normalizeHash(record?.provenance?.implementation_hash) ?? "none";
    try {
      await env.DB.prepare(
        `INSERT INTO engine_parity_comparisons (engine, source_hash, implementation_hash, candle_key, result, detail, compared_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(engine, source_hash, implementation_hash, candle_key) DO UPDATE SET result = excluded.result, detail = excluded.detail, compared_at = excluded.compared_at`
      ).bind(chart.engine, sourceHash, implementationHash, candleKey, r.status, JSON.stringify(r.detail), new Date(now).toISOString()).run();
    } catch { out.push({ chart: chart.series, candle_key: candleKey, status: "write_failed" }); continue; }
    out.push({ chart: chart.series, candle_key: candleKey, status: r.status, mismatched: (r.detail?.mismatches || []).map((m) => m.field), ...(r.detail?.broker_5m ? { broker_agree: r.detail.broker_5m.agree } : {}) });
  }
  return { status: "ok", checked: out };
}

export const SELFCHECK_ENGINES = Object.freeze(SELFCHECK_CHARTS.map((c) => c.engine));
export const SELFCHECK_INPUT_FIELDS = INPUT_FIELDS;
const COMPARED = ["match", "mismatch", "input_mismatch"];
const DISAGREE = ["mismatch", "input_mismatch"];
const HOUR = 3_600_000;

/** Pure: the trading time between two instants (gold's weekends and daily breaks left out), in ms. */
export function tradingMsBetween(startMs, endMs) {
  if (!(endMs > startMs)) return 0;
  let open = 0;
  for (let t = startMs; t < endMs;) {
    const next = Math.min(endMs, Math.floor(t / HOUR) * HOUR + HOUR);
    if (!goldPausedAt(t + (next - t) / 2)) open += next - t;
    t = next;
  }
  return open;
}

/**
 * Health (src/health-alerts.mjs detectHealthIssues): `prophet_selfcheck_stale` when no bar was compared (match or not)
 * for SELFCHECK_STALE_TRADING_HOURS trading hours (counted from SELFCHECK_SINCE before the first row), and one
 * `prophet_selfcheck_mismatch` per bar that disagreed in the last 24 hours. Both "late" (a record, not a stop). Never
 * throws; price-free.
 */
export async function prophetSelfcheckIssues(env, now = Date.now()) {
  if (prophetSelfcheckMode(env) === "off" || !env?.DB) return [];
  const out = [];
  const marks = SELFCHECK_ENGINES.map(() => "?").join(", ");
  let last = null, bad = [];
  try {
    await ensureSchema(env.DB);
    last = (await env.DB.prepare(`SELECT MAX(compared_at) AS last FROM engine_parity_comparisons WHERE engine IN (${marks}) AND result IN ('match', 'mismatch', 'input_mismatch')`).bind(...SELFCHECK_ENGINES).first())?.last ?? null;
    bad = (await env.DB.prepare(`SELECT engine, candle_key, result, detail, compared_at FROM engine_parity_comparisons WHERE engine IN (${marks}) AND result IN ('mismatch', 'input_mismatch') AND compared_at >= ? ORDER BY compared_at DESC LIMIT 20`)
      .bind(...SELFCHECK_ENGINES, new Date(now - 24 * HOUR).toISOString()).all())?.results ?? [];
  } catch { return []; }
  const from = Date.parse(last ?? SELFCHECK_SINCE);
  const tradingHours = tradingMsBetween(from, now) / HOUR;
  if (Number.isFinite(from) && tradingHours > SELFCHECK_STALE_TRADING_HOURS) {
    out.push({
      key: "prophet_selfcheck_stale", kind: "prophet_selfcheck_stale",
      subject: `The Prophet r38 self-check has compared no 5m or 15m bar for ${Math.round(tradingHours)} trading hours${last ? "" : " (none since it shipped)"}: a drift in the local entry confirmations would go unseen`,
      detail: { last_compared_at: last, trading_hours: Math.round(tradingHours), threshold_trading_hours: SELFCHECK_STALE_TRADING_HOURS }
    });
  }
  for (const r of bad) {
    let fields = [];
    try { fields = (JSON.parse(r.detail || "{}").mismatches || []).map((m) => String(m.field)).slice(0, 10); } catch { fields = []; }
    const chart = r.engine === "prophet_m15_selfcheck" ? "15m" : "5m";
    out.push({
      key: `prophet_selfcheck_mismatch:${r.engine}:${r.candle_key}`, kind: "prophet_selfcheck_mismatch",
      subject: `The Prophet r38 self-check disagreed on a ${chart} bar (${r.result === "input_mismatch" ? "its input bar" : "its outputs"}: ${fields.join(", ") || "see the detail"}): the stored record and its recomputation differ`,
      detail: { engine: r.engine, candle_key: r.candle_key, result: r.result, fields, compared_at: r.compared_at }
    });
  }
  return out;
}

export const SELFCHECK_RESULTS = Object.freeze({ compared: COMPARED, disagree: DISAGREE });
