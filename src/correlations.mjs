// Nexus correlations panel (backlog 11.3, owner request 2026-11-07 "Nexus vs KIRA"): DXY, the US
// 10-year yield, silver and WTI crude oil (2026-11-08) beside gold, with their change and the rolling correlation of their 4h
// returns with gold's. Deterministic, read-only, from the pull adapter's cached 4h series
// (SIGNAL_CACHE). Read by the panel, the macro room and the Decision Engine's macro drivers.
//
// Alignment is as-of: each asset's close is the last one at or before each gold 4h close, and no
// older than one bar, so series whose 4h bars start at different hours still line up.
//
// TV-exit #13: while the pull adapter's daily `US10Y|1D` says mode "fred" (US10Y_SOURCE, FRED DGS10 and the Treasury's
// par curve, src/us10y-daily.mjs), the 10-year row is DAILY: its level, its 1- and 5-business-day change, and the
// correlation of its daily changes with gold's daily returns (DAILY_WINDOWS), never a forward-filled 4h bar.

import { US10Y_DAILY_KEY, us10yFresh } from "./us10y-daily.mjs";
import { withGaps, stepFlaw, barMsOfKey } from "./bar-quality.mjs";

export const CORRELATIONS_VERSION = "cryptophys.correlations.v1";
const KEY = (k) => "market-data:v2:series:" + k;
const H4 = 14_400_000;
export const GOLD = Object.freeze({ id: "gold", name: "Gold", symbol: "OANDA:XAUUSD", key: "OANDA:XAUUSD|4h", unit: "pct" });
export const ASSETS = Object.freeze([
  Object.freeze({ id: "dxy", name: "US Dollar Index", symbol: "TVC:DXY", key: "TVC:DXY|4h", unit: "pct" }),
  // A yield: its change is in basis points, and its returns are differences, not ratios.
  Object.freeze({ id: "us10y", name: "US 10-year yield", symbol: "TVC:US10Y", key: "TVC:US10Y|4h", unit: "bp" }),
  Object.freeze({ id: "silver", name: "Silver", symbol: "OANDA:XAGUSD", key: "OANDA:XAGUSD|4h", unit: "pct" }),
  // WTI crude oil (owner request 2026-11-08: oil is the geopolitical and inflation channel). It reuses
  // the 1h series GMI's ASSET GRAVITY already pulls (derived from USOIL 5m), so it costs no new
  // TradingView call; the as-of alignment samples it at gold's 4h closes, which gives 4h returns.
  Object.freeze({ id: "oil", name: "WTI crude oil", symbol: "TVC:USOIL", key: "TVC:USOIL|1h", unit: "pct" })
]);
/** Rolling windows in 4h bars: about one trading week and about one trading month. */
export const WINDOWS = Object.freeze({ short: 30, long: 120 });
/** TV-exit #13: the daily 10-year row's windows in business days, about one month and one quarter. */
export const DAILY_WINDOWS = Object.freeze({ short: 20, long: 60 });
export const GOLD_DAILY_KEY = "OANDA:XAUUSD|1D";

const finite = (x) => typeof x === "number" && Number.isFinite(x);
const r = (x, d = 3) => (finite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

export function closes(record, now = Date.now()) {
  const candles = Array.isArray(record?.candles) ? record.candles : [];
  // Thin-bar guard: a bar the pull adapter marked partial (too few of its minutes) keeps the mark.
  return candles.filter((c) => finite(c.close) && c.close_time && Date.parse(c.close_time) <= now)
    .map((c) => (c.partial === true ? { t: Date.parse(c.close_time), close: c.close, partial: true } : { t: Date.parse(c.close_time), close: c.close })).sort((a, b) => a.t - b.t);
}

/** Pure: the asset's close at or before each grid time, within one bar; null otherwise. */
export function asOf(series, grid, maxAge = H4) {
  return asOfIndex(series, grid, maxAge).map((j) => (j >= 0 ? series[j].close : null));
}

/** Pure: the index of the asset's bar at or before each grid time, within one bar; -1 otherwise. */
export function asOfIndex(series, grid, maxAge = H4) {
  const out = [];
  let j = 0;
  for (const t of grid) {
    while (j + 1 < series.length && series[j + 1].t <= t) j += 1;
    const s = series[j];
    out.push(s && s.t <= t && t - s.t <= maxAge ? j : -1);
  }
  return out;
}

const ret = (unit) => (a, b) => (finite(a) && finite(b) ? (unit === "bp" ? b - a : (a > 0 && b > 0 ? Math.log(b / a) : null)) : null);

/** Pure: Pearson correlation of two equal-length arrays over the pairs where both are numbers. */
export function pearson(x, y) {
  const pairs = x.map((v, i) => [v, y[i]]).filter(([a, b]) => finite(a) && finite(b));
  const n = pairs.length;
  if (n < 10) return { r: null, n };
  const mx = pairs.reduce((s, [a]) => s + a, 0) / n, my = pairs.reduce((s, [, b]) => s + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const [a, b] of pairs) { sxy += (a - mx) * (b - my); sxx += (a - mx) ** 2; syy += (b - my) ** 2; }
  return { r: sxx > 0 && syy > 0 ? r(sxy / Math.sqrt(sxx * syy)) : null, n };
}

/** Pure: the panel from gold's and the assets' closes ({ t, close }, oldest first). */
export function buildCorrelations({ gold, assets }) {
  const grid = gold.map((g) => g.t);
  const goldRet = gold.map((g, i) => (i ? ret("pct")(gold[i - 1].close, g.close) : null));
  const changeOf = (vals, unit, bars) => {
    const last = vals.at(-1), prev = vals.length > bars ? vals[vals.length - 1 - bars] : null;
    if (!finite(last) || !finite(prev)) return null;
    return unit === "bp" ? r((last - prev) * 100, 1) : r(((last - prev) / prev) * 100, 2);
  };
  const goldCloses = gold.map((g) => g.close);
  const rows = assets.map(({ spec, series: raw }) => {
    // Thin-bar guard (src/bar-quality.mjs, per-value design): a value is refused only when what it reads crosses a
    // missing bucket or a partial bar. A change whose two ends straddle a gap or sit on a partial bar is null with its
    // reason in `change_refused`; a correlation counts only return pairs whose two bars are whole and adjacent.
    const series = withGaps(raw, barMsOfKey(spec.key) ?? H4);
    const idx = asOfIndex(series, grid);
    const aligned = idx.map((j) => (j >= 0 ? series[j].close : null));
    // An end with no bar within one bar's age inside the series (after its first bar, before its last) is a missing
    // bucket too. Past the last bar the series is stale, not gapped: the value stays null as before, with no reason.
    const missingEnd = (i) => idx[i] < 0 && series.length > 0 && grid[i] > series[0].t && grid[i] < series.at(-1).t;
    const flawAt = (i0, i1) => (missingEnd(i0) || missingEnd(i1) ? "gap" : idx[i0] < 0 || idx[i1] < 0 ? null : stepFlaw(series, idx[i0], idx[i1]));
    let dropped = 0;
    const rets = aligned.map((v, i) => {
      if (!i) return null;
      if (flawAt(i - 1, i)) { dropped += 1; return null; }
      return ret(spec.unit)(aligned[i - 1], v);
    });
    const corr = (w) => pearson(goldRet.slice(-w), rets.slice(-w));
    const short = corr(WINDOWS.short), long = corr(WINDOWS.long);
    const refused = {};
    const guardedChange = (label, bars) => {
      const n = aligned.length;
      if (n <= bars) return changeOf(aligned, spec.unit, bars);
      const flaw = flawAt(n - 1 - bars, n - 1);
      if (flaw) { refused[label] = flaw; return null; }
      return changeOf(aligned, spec.unit, bars);
    };
    const change = { "4h": guardedChange("4h", 1), "1d": guardedChange("1d", 6), "5d": guardedChange("5d", 30) };
    const since = grid.length > WINDOWS.long ? grid[grid.length - 1 - WINDOWS.long] : -Infinity;
    const inWindow = series.filter((b) => b.t > since);
    const quality = { partial_bars: inWindow.filter((b) => b.partial).length, gaps: inWindow.filter((b) => b.gap_before).length };
    const correlation = { short: short.r, short_n: short.n, long: long.r, long_n: long.n };
    if (dropped > 0 && short.r === null) correlation.short_reason = "gap";
    if (dropped > 0 && long.r === null) correlation.long_reason = "gap";
    return {
      id: spec.id, name: spec.name, symbol: spec.symbol, unit: spec.unit,
      last: series.at(-1)?.close ?? null, last_close_time: series.length ? new Date(series.at(-1).t).toISOString() : null,
      change,
      ...(Object.keys(refused).length ? { change_refused: refused } : {}),
      correlation,
      quality,
      available: series.length > 0
    };
  });
  return {
    version: CORRELATIONS_VERSION, timeframe: "4h", windows: WINDOWS,
    note: "Pearson correlation of 4h returns with gold (log returns; yield changes for US10Y), as-of aligned to gold's 4h closes. Context only.",
    gold: { name: GOLD.name, symbol: GOLD.symbol, last: gold.at(-1)?.close ?? null, last_close_time: gold.length ? new Date(gold.at(-1).t).toISOString() : null, change: { "4h": changeOf(goldCloses, "pct", 1), "1d": changeOf(goldCloses, "pct", 6), "5d": changeOf(goldCloses, "pct", 30) } },
    assets: rows
  };
}

/**
 * Pure (TV-exit #13): the 10-year row from its daily prints ({ t: close time, date, close }, oldest first) and gold's
 * daily closes. Each print pairs with gold's last daily close at or before the print's day ends (gold's D1 bar of that
 * UTC day); the change is in basis points over 1 and 5 prints; `fresh` is the daily rule (us10yFresh).
 */
export function dailyYieldRow(spec, prints, goldDaily, now = Date.now()) {
  const dayEnd = prints.map((p) => Date.parse(`${p.date}T23:59:59.999Z`));
  const goldAt = asOf(goldDaily, dayEnd, 2 * 86_400_000);
  const yields = prints.map((p) => p.close);
  const yieldChg = yields.map((v, i) => (i ? ret("bp")(yields[i - 1], v) : null));
  const goldRet = goldAt.map((v, i) => (i && goldAt[i - 1] != null && v != null && goldAt[i - 1] !== v ? ret("pct")(goldAt[i - 1], v) : null));
  const corr = (w) => pearson(goldRet.slice(-w), yieldChg.slice(-w));
  const short = corr(DAILY_WINDOWS.short), long = corr(DAILY_WINDOWS.long);
  const chg = (n) => (yields.length > n && finite(yields.at(-1)) && finite(yields.at(-1 - n)) ? r((yields.at(-1) - yields.at(-1 - n)) * 100, 1) : null);
  const last = prints.at(-1) ?? null;
  return {
    id: spec.id, name: spec.name, symbol: "US10Y", unit: spec.unit, timeframe: "1D", source: last?.src ?? null,
    last: last?.close ?? null, last_close_time: last ? new Date(last.t).toISOString() : null, date: last?.date ?? null, fresh: us10yFresh(last?.date, now),
    change: { "4h": null, "1d": chg(1), "5d": chg(5) },
    correlation: { short: short.r, short_n: short.n, long: long.r, long_n: long.n }, windows: DAILY_WINDOWS,
    available: prints.length > 0
  };
}

/** Pure: the daily record's prints for the reader, closed by `now`. */
export function dailyPrints(record, now = Date.now()) {
  const candles = Array.isArray(record?.candles) ? record.candles : [];
  return candles.filter((c) => finite(c.close) && /^\d{4}-\d{2}-\d{2}$/.test(String(c.date ?? "")) && Date.parse(c.close_time) <= now)
    .map((c) => ({ t: Date.parse(c.close_time), date: c.date, close: c.close, src: c.src ?? null })).sort((a, b) => a.t - b.t);
}

/**
 * GET /api/correlations: from the cached 4h series (oil from its 1h series, sampled at gold's 4h closes). TV-exit #13:
 * the 10-year row is daily while `US10Y|1D` says mode "fred" (the 4h series is then not read).
 */
export async function readCorrelations(env, { now = Date.now() } = {}) {
  const get = async (key) => { try { return JSON.parse((await env.SIGNAL_CACHE?.get?.(KEY(key))) || "null"); } catch { return null; } };
  const gold = closes(await get(GOLD.key), now);
  const daily = await get(US10Y_DAILY_KEY);
  const useDaily = daily?.mode === "fred" && Array.isArray(daily.candles) && daily.candles.length > 0;
  const assets = [];
  for (const spec of ASSETS) {
    if (useDaily && spec.id === "us10y") continue;
    assets.push({ spec, series: closes(await get(spec.key), now) });
  }
  const out = buildCorrelations({ gold, assets });
  if (!useDaily) return out;
  const spec = ASSETS.find((a) => a.id === "us10y");
  const row = dailyYieldRow(spec, dailyPrints(daily, now), closes(await get(GOLD_DAILY_KEY), now), now);
  const at = ASSETS.findIndex((a) => a.id === "us10y");
  out.assets.splice(at, 0, row);
  out.note = `${out.note} The US 10-year yield is daily (FRED DGS10, the Treasury's par curve): its changes in basis points over 1 and 5 business days and the correlation of its daily changes with gold's daily returns (${DAILY_WINDOWS.short} and ${DAILY_WINDOWS.long} business days).`;
  return out;
}
