// AMD per timeframe (owner 2026-12-02): the fixtures of GET /api/amd?tf=5m|1h|4h|1d (test/fixtures/nexus-amd-tf/*.json) are
// this seed's answers from the real view (src/amd-view.mjs readAmdView with `tf`, wrapped as src/index.ts sends it) over
// a synthetic KV (the AMD distribution shape of test/support/nexus-amd-inputs-seed.mjs amdBars on each chart, not market
// data). No network.
//   amd-5m.json        5m: 43 closed bars of the distribution shape; the 15m series gives the next ATR; the 15m and
//                      1H rooms lean bearish (htf_bias BEARISH against a bullish box).
//   amd-1h.json        1H: 43 closed bars of the distribution shape; the 4H series gives the next ATR; the 4H and 1D
//                      rooms lean bullish (htf_bias BULLISH from both).
//   amd-4h.json        4H: the same shape on 4H bars; the 1D series gives the next ATR; the 1D room leans bearish, so
//                      the HTF bias is BEARISH against a bullish box (no weekly room exists).
//   amd-1d.json        1D: 80 quiet daily bars, then the shape; the next ATR from the weekly bars built from the closed
//                      daily bars; no room above 1D, so htf_bias is null.
//   amd-1h-few.json    1H with only 20 closed bars: INSUFFICIENT_DATA (the page's empty state, never an error).
//   amd-400.json       src/index.ts' 400 body for an unknown tf.
// The 15m tab's fixtures are test/fixtures/nexus-amd-inputs/*.json (today's body, untouched).
// test/amd-view-tf.test.mjs and test/nexus-amd-tf.test.mjs check each file against this seed, byte for byte.
// Regenerate:
//   node test/support/nexus-amd-tf-seed.mjs --write
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { kv } from "./liquidity-view-seed.mjs";

const MIN = 60_000, M5 = 5 * MIN, M15 = 15 * MIN, H = 60 * MIN, D = 24 * H;
const BASE = 4050;
export const NOW = Date.parse("2026-12-02T06:01:00Z");
const iso = (ms) => new Date(ms).toISOString();
const r2 = (x) => Math.round(x * 100) / 100;
const here = dirname(fileURLToPath(import.meta.url));
export const DIR = join(here, "../fixtures/nexus-amd-tf");
export const FILES = { "amd-5m.json": "m5", "amd-1h.json": "h1", "amd-4h.json": "h4", "amd-1d.json": "d1", "amd-1h-few.json": "few", "amd-400.json": "bad" };
export const BAD_TF_BODY = { status: "error", error: "invalid_tf", allowed: ["5m", "15m", "1h", "4h", "1d"] };

/** `n` bars of `ms` each, the last closing at or before `end`, from a shape of [o, h, l, c] offsets times `k`. */
export function seriesOf(shape, ms, end, k = 1) {
  const first = end - shape.length * ms;
  return shape.map(([o, h, l, c], i) => {
    const t = first + i * ms;
    return { open_time: iso(t), close_time: iso(t + ms), open: r2(BASE + o * k), high: r2(BASE + h * k), low: r2(BASE + l * k), close: r2(BASE + c * k), volume: 100, src: "mt5-feed" };
  });
}

/** nexus-amd-inputs-seed's amdBars shape (a 40-bar accumulation box, a reclaimed sweep of its low, a displaced MSS). */
export function amdShape() {
  const acc = Array.from({ length: 40 }, (_, i) => {
    if (i === 36) return [-0.5, 2.3, -1.2, 0.5];
    if (i === 37) return [0.5, 1.2, -2.3, -0.5];
    return i % 2 === 0 ? [-0.5, 2.0, -1.5, 0.5] : [0.5, 1.5, -2.0, -0.5];
  });
  return [...acc, [-1.0, -0.8, -4.5, -1.2], [-1.0, 3.0, -1.0, 2.8], [2.8, 4.0, 0.5, 3.6]];
}
/** Wide bars (range 8) for the next chart up: its ATR is about twice the shape's. */
export const wideShape = (n) => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? [-1, 4, -4, 1] : [1, 4, -4, -1]));
/** Quiet bars that trend gently away, before the shape on the daily chart. */
const quietShape = (n) => Array.from({ length: n }, (_, i) => { const m = -30 + i * 0.3; return [m - 0.2, m + 1.6, m - 1.6, m + 0.2]; });

/** The strategy memo's room layers (buildStrategy `layers`), with the leans given. */
export function strategyWith(leans) {
  const layer = (key) => (key in leans
    ? { key, available: true, stale: false, lean: leans[key] }
    : { key, available: false, stale: false, lean: null });
  return { price: BASE + 3.6, atr_h1: 8, direction: "NONE", layers: ["D1", "H4", "H1", "M15"].map(layer) };
}

const KEY = (interval) => `market-data:v2:series:OANDA:XAUUSD|${interval}`;
// Each chart's last bar closed before NOW; one more bar is still open (it closes after NOW) and must change nothing.
const end = (ms) => Math.floor(NOW / ms) * ms;
const withOpen = (bars, ms) => [...bars, ...seriesOf([[3.6, 5, 3, 4.5]], ms, end(ms) + ms)];

export async function seedEnv(tf, { bars = null } = {}) {
  const store = kv();
  const put = (interval, candles) => store.put(KEY(interval), JSON.stringify({ series: `OANDA:XAUUSD|${interval}`, fetched_at: iso(NOW - MIN), candles }));
  if (tf === "5m") {
    await put("5m", withOpen(bars ?? seriesOf(amdShape(), M5, end(M5)), M5));
    await put("15m", withOpen(seriesOf(wideShape(30), M15, end(M15)), M15));
    return { env: { AMD_MODE: "record", SIGNAL_CACHE: store }, strategy: strategyWith({ D1: 0.9, H4: 0.9, H1: -0.4, M15: -0.3 }) };
  }
  if (tf === "1h") {
    await put("1h", withOpen(bars ?? seriesOf(amdShape(), H, end(H)), H));
    await put("4h", withOpen(seriesOf(wideShape(30), 4 * H, end(4 * H)), 4 * H));
    return { env: { AMD_MODE: "record", SIGNAL_CACHE: store }, strategy: strategyWith({ D1: 0.5, H4: 0.4, H1: -0.6, M15: -0.6 }) };
  }
  if (tf === "4h") {
    await put("4h", withOpen(seriesOf(amdShape(), 4 * H, end(4 * H)), 4 * H));
    await put("1D", withOpen(seriesOf(wideShape(30), D, end(D)), D));
    return { env: { AMD_MODE: "record", SIGNAL_CACHE: store }, strategy: strategyWith({ D1: -0.5, H4: 0.6, H1: 0.6, M15: 0.6 }) };
  }
  // 1d: quiet bars, then the shape with its ranges doubled (the weekly ATR spans five daily ranges).
  await put("1D", withOpen(seriesOf([...quietShape(80), ...amdShape()], D, end(D), 2), D));
  return { env: { AMD_MODE: "record", SIGNAL_CACHE: store }, strategy: strategyWith({ D1: 0.8, H4: 0.8, H1: 0.8, M15: 0.8 }) };
}

export async function seedTf(tf, opts = {}) {
  const { readAmdView } = await import("../../src/amd-view.mjs");
  const { env, strategy } = await seedEnv(tf, opts);
  return JSON.parse(JSON.stringify({ status: "ok", ...(await readAmdView(env, { now: NOW, strategy, tf })) }));
}

export async function seedAll() {
  return {
    m5: await seedTf("5m"),
    h1: await seedTf("1h"),
    h4: await seedTf("4h"),
    d1: await seedTf("1d"),
    few: await seedTf("1h", { bars: seriesOf(amdShape().slice(0, 20), H, end(H)) }),
    bad: BAD_TF_BODY
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const all = await seedAll();
  mkdirSync(DIR, { recursive: true });
  for (const [file, k] of Object.entries(FILES)) writeFileSync(join(DIR, file), JSON.stringify(all[k], null, 2) + "\n");
  console.log(`wrote ${Object.keys(FILES).join(", ")} to ${DIR}`);
}
