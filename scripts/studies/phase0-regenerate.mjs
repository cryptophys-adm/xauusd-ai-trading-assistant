#!/usr/bin/env node
// F5 (#932): regenerates the Phase 0 summaries of #899 (scripts/studies/lei/lei-phase0-summary.json and
// scripts/studies/price-projection/projection-phase0-summary.json) from the KV series they were computed on. Read-only.
//
// Inputs: the four KV values `market-data:v2:series:OANDA:XAUUSD|<tf>` (tf 15m, 1h, 4h, 1D) of namespace SIGNAL_CACHE,
// either saved as JSON files (--kv-dir <dir> holding 15m.json, 1h.json, 4h.json, 1D.json; e.g.
//   npx wrangler kv key get --remote --namespace-id <SIGNAL_CACHE id> "market-data:v2:series:OANDA:XAUUSD|15m" > 15m.json
// which only reads), or fetched with a read-only GET (--fetch; env CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN,
// SIGNAL_CACHE_NAMESPACE_ID). Nothing is written to KV or D1.
//
// The window: each series is cut to the candles closed by --end (default the summaries' generated_at,
// 2026-12-07T14:20:00Z), then to its last N candles (15m 2000, 1h 1000, 4h 500, 1D 500), the counts #899 used. The KV
// series are rolling (2000 / 1000 / 500 / 500 candles), so a later read holds a later window: the output's
// `reproduction` block states, per timeframe, the window the summary needs, the one the input holds, and whether the
// input covers it (`complete`). Only a complete window reproduces the committed figures.
//
// The studies: scripts/lei-study.mjs runLeiStudy (M15, H1, H4; onlyReclaim true and false; asOfMs = --end) and
// scripts/price-projection-study.mjs evaluateProjectionCalibration (15m, 1H, 4H, 1D; step 1; synthetic false), as #899.
// Output: summary statistics only (counts, R, rates, CRPS, ECE; the window's start and end times), never a price.
//
// Usage: node scripts/studies/phase0-regenerate.mjs (--kv-dir <dir> | --fetch) [--end <iso>] [--out-dir <dir>] [--check]
//   --check compares every number in the regenerated summaries with the committed ones and lists the ones that differ.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { runLeiStudy } from "../lei-study.mjs";
import { evaluateProjectionCalibration } from "../price-projection-study.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PHASE0_END = "2026-12-07T14:20:00.000Z";
export const SOURCE = "OANDA:XAUUSD (KV market-data:v2:series)";
export const KV_KEY = (tf) => `market-data:v2:series:OANDA:XAUUSD|${tf}`;
/** The series #899 read, the count it cut to, and the timeframe names each study uses. */
export const PHASE0_SERIES = Object.freeze([
  { kv: "15m", count: 2000, lei: "M15", projection: "15m" },
  { kv: "1h", count: 1000, lei: "H1", projection: "1H" },
  { kv: "4h", count: 500, lei: "H4", projection: "4H" },
  { kv: "1D", count: 500, lei: null, projection: "1D" }
]);
export const COMMITTED = Object.freeze({
  lei: path.join(HERE, "lei", "lei-phase0-summary.json"),
  projection: path.join(HERE, "price-projection", "projection-phase0-summary.json")
});

const candlesOf = (v) => (Array.isArray(v) ? v : Array.isArray(v?.candles) ? v.candles : []);
const closeMs = (c) => Date.parse(c.close_time ?? "") || (Date.parse(c.open_time ?? "") || NaN);

/** Pure: the candles of `kvValue` closed by `endIso`, the last `count` of them, sorted by open time. */
export function windowOf(kvValue, { endIso = PHASE0_END, count }) {
  const end = Date.parse(endIso);
  const all = candlesOf(kvValue).filter((c) => Number.isFinite(closeMs(c)) && closeMs(c) <= end).sort((a, b) => Date.parse(a.open_time) - Date.parse(b.open_time));
  return all.slice(Math.max(0, all.length - count));
}
const rangeOf = (bars) => ({ start: bars[0]?.open_time ?? null, end: bars.at(-1)?.open_time ?? null, total_candles: bars.length });

/**
 * Pure: both summaries from the four KV values (`series`: { "15m": value, "1h": ..., "4h": ..., "1D": ... }), with the
 * `reproduction` block against the committed windows (`needed`: { lei, projection } as committed, or null).
 */
export function regenerate(series, { endIso = PHASE0_END, needed = null } = {}) {
  const asOfMs = Date.parse(endIso);
  const lei = { generated_at: endIso, source: SOURCE, timeframes: {} };
  const projection = { generated_at: endIso, source: SOURCE, timeframes: {} };
  const reproduction = {};
  for (const s of PHASE0_SERIES) {
    const bars = windowOf(series[s.kv], { endIso, count: s.count });
    const range = rangeOf(bars);
    const want = needed?.projection?.timeframes?.[s.projection]?.range ?? needed?.lei?.timeframes?.[s.lei]?.range ?? null;
    reproduction[s.kv] = {
      key: KV_KEY(s.kv), needed: want, held: range,
      complete: Boolean(want && range.total_candles === want.total_candles && range.start === want.start && range.end === want.end)
    };
    if (s.lei) {
      lei.timeframes[s.lei] = {
        range,
        reclaim_only: runLeiStudy(bars, { timeframe: s.lei, asOfMs, onlyReclaim: true }),
        reclaim_and_continuation: runLeiStudy(bars, { timeframe: s.lei, asOfMs, onlyReclaim: false })
      };
    }
    projection.timeframes[s.projection] = { range, report: evaluateProjectionCalibration(bars, { timeframe: s.projection, step: 1, synthetic: false }).report };
  }
  return { lei, projection, reproduction };
}

/** Pure: every numeric leaf where `a` and `b` differ (path, committed, regenerated), at `tol`. */
export function diffNumbers(a, b, { tol = 1e-9, at = "$" } = {}) {
  const out = [];
  if (typeof a === "number" || typeof b === "number") {
    if (!(typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= tol)) out.push({ path: at, committed: a ?? null, regenerated: b ?? null });
    return out;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) out.push(...diffNumbers(a[k], b[k], { tol, at: `${at}.${k}` }));
  }
  return out;
}

async function fetchKv(tf, env = process.env) {
  const { CLOUDFLARE_ACCOUNT_ID: acct, CLOUDFLARE_API_TOKEN: token, SIGNAL_CACHE_NAMESPACE_ID: ns } = env;
  if (!acct || !token || !ns) throw new Error("--fetch needs CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and SIGNAL_CACHE_NAMESPACE_ID");
  const url = `https://api.cloudflare.com/client/v4/accounts/${acct}/storage/kv/namespaces/${ns}/values/${encodeURIComponent(KV_KEY(tf))}`;
  const res = await fetch(url, { method: "GET", headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`KV GET ${KV_KEY(tf)}: HTTP ${res.status}`);
  return res.json();
}

export async function runCli(argv, { log = console.log, env = process.env } = {}) {
  let kvDir = null, doFetch = false, endIso = PHASE0_END, outDir = null, check = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--kv-dir") kvDir = argv[++i];
    else if (a === "--fetch") doFetch = true;
    else if (a === "--end") endIso = new Date(argv[++i]).toISOString();
    else if (a === "--out-dir") outDir = argv[++i];
    else if (a === "--check") check = true;
  }
  if (!kvDir && !doFetch) { log("[phase0-regenerate] refused: give --kv-dir <dir with 15m.json 1h.json 4h.json 1D.json> or --fetch"); return { status: 1 }; }
  const series = {};
  for (const s of PHASE0_SERIES) series[s.kv] = doFetch ? await fetchKv(s.kv, env) : JSON.parse(fs.readFileSync(path.join(kvDir, `${s.kv}.json`), "utf8"));
  const needed = { lei: JSON.parse(fs.readFileSync(COMMITTED.lei, "utf8")), projection: JSON.parse(fs.readFileSync(COMMITTED.projection, "utf8")) };
  const out = regenerate(series, { endIso, needed });
  for (const [tf, r] of Object.entries(out.reproduction)) log(`[phase0-regenerate] ${tf}: needed ${r.needed?.start ?? "?"}..${r.needed?.end ?? "?"} (${r.needed?.total_candles ?? "?"}), held ${r.held.start}..${r.held.end} (${r.held.total_candles}): ${r.complete ? "complete" : "INCOMPLETE, the committed figures cannot be reproduced from this input"}`);
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "lei-phase0-summary.json"), JSON.stringify(out.lei, null, 2) + "\n");
    fs.writeFileSync(path.join(outDir, "projection-phase0-summary.json"), JSON.stringify(out.projection, null, 2) + "\n");
    fs.writeFileSync(path.join(outDir, "reproduction.json"), JSON.stringify(out.reproduction, null, 2) + "\n");
    log(`[phase0-regenerate] wrote ${outDir}`);
  }
  let differing = null;
  if (check) {
    differing = { lei: diffNumbers(needed.lei.timeframes, out.lei.timeframes), projection: diffNumbers(needed.projection.timeframes, out.projection.timeframes) };
    log(`[phase0-regenerate] check: ${differing.lei.length} LEI and ${differing.projection.length} projection numbers differ from the committed summaries`);
  }
  return { status: 0, ...out, differing };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  runCli(process.argv.slice(2)).then((r) => { process.exitCode = r.status; }, (e) => { console.error(`[phase0-regenerate] ${e.message}`); process.exitCode = 1; });
}
