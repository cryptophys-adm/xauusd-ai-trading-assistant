// Issue 780 PR-SMC3: the Nexus Market structure page's fixtures (test/fixtures/nexus-smc/*.json) are this seed's answers,
// from the real GET /api/smc-structure view (src/smc-structure-view.mjs readSmcStructureView, wrapped as src/index.ts
// answers it) over a synthetic KV (deterministic random walks, not market data), so the page's contract never drifts:
//   smc-record.json      record mode, five charts, each 500 closed bars in KV (the Toolkit profile analyses all 500 and
//                        draws the newest 160): 5m a designed swing leg (below), 15m and 1H on the feed's MT5 tick volume
//                        (order blocks with a volume share), 4H with TradingView bars before the MT5 ones (mixed_source,
//                        null shares), 1D with no volume (no_volume). Order block volume (owner 2026-12-02): 5m, 15m and
//                        1H carry vol_total, vol_buy, vol_sell, buy_pct and vol_share_drawn on every order block and
//                        breaker (the drawn set sums to 1); 4H is `ob_volume.partial` (some spans reach the TradingView
//                        bars: their fields are null, the others' shares are of the boxes with MT5 volume); 1D has none;
//   smc-empty.json       record mode, every chart without bars (an empty chart);
//   smc-off.json         SMC_STRUCTURE_MODE off (no KV read);
//   smc-intel-off.json, smc-error.json  src/index.ts' 404 (INTEL_VIEWS off) and 500 (the view threw) bodies.
//   premium-discount-main.json  premiumDiscount() (src/smc-structure.mjs) of main 16d7e8d over each chart's closed
//                        bars (smcBars, 160) of smcSeriesV1 (main's 200-bar walks, kept as they were), written once from
//                        main's own module (`git show 16d7e8d:src/smc-structure.mjs` into a temp folder, with its
//                        chart-patterns.mjs): test/smc-structure-view.test.mjs SV-10 checks premiumDiscount's default (V1)
//                        output stays byte-equal to it.
// The 5m leg (owner 2026-12-02, the Toolkit comparison): a range, a 50-bar swing high, a decline into a 50-bar swing low,
// a rally of about 60 points and a 15-bar pause at its top. The Toolkit's P/E/D spans the whole leg (premium); V1's spans
// the last 5-bar pivots of the pause (a few points).
// test/nexus-structure-page.test.mjs checks each file against this seed, byte for byte. After a change to the view,
// regenerate them: node test/support/nexus-smc-seed.mjs --write
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SMC_CHARTS, readSmcStructureView } from "../../src/smc-structure-view.mjs";
import { ictSetupBars } from "./ict-setup-bars.mjs";

export const NOW = Date.parse("2026-12-02T04:00:00Z");
export const INTEL_OFF_BODY = { status: "not_found", reason: "intel_views_off" };
export const ERROR_BODY = { status: "error", error: "smc_structure_unavailable" };
const BASE = 2000;

/** A seeded random walk of `n` closed bars of `intervalS`, the last one closing one interval before NOW. */
function walk(n, intervalS, seed, src) {
  let s = seed, p = 0;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const end = NOW - intervalS * 1000, out = [];
  for (let i = 0; i < n; i += 1) {
    const close = end - (n - 1 - i) * intervalS * 1000;
    const o = p; p += (rnd() - 0.5) * 6;
    const h = Math.max(o, p) + rnd() * 2, l = Math.min(o, p) - rnd() * 2;
    const r2 = (x) => Math.round((BASE + x) * 100) / 100;
    out.push({ open_time: new Date(close - intervalS * 1000).toISOString(), close_time: new Date(close).toISOString(), open: r2(o), high: r2(h), low: r2(l), close: r2(p), volume: src(i) === "none" ? 0 : 40 + Math.round(rnd() * 200), src: src(i) === "none" ? "mt5" : src(i) });
  }
  return out;
}

/** The 5m leg's anchors [bar, offset from BASE]: a range, a swing high at 300, a swing low at 380, a rally to 485, a pause. */
export const LEG_ANCHORS = Object.freeze([[0, 0], [120, 12], [200, -6], [300, 10], [380, -20], [485, 40], [499, 38]]);
/**
 * The 5m leg (500 closed 5m bars, MT5 tick volume): closes along LEG_ANCHORS plus an 11-bar wave of 2.2 (so 5-bar pivots
 * form all along, the pause included) and a seeded wobble of at most 0.9, wicks of at most 0.6; the anchors at 300 and
 * 380 are 50-bar swings and the last 15 bars pause near the top.
 */
export function legBars(n = 500, intervalS = 300, seed = 61) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const at = (i) => {
    for (let a = 1; a < LEG_ANCHORS.length; a += 1) {
      const [i0, p0] = LEG_ANCHORS[a - 1], [i1, p1] = LEG_ANCHORS[a];
      if (i <= i1) return p0 + ((p1 - p0) * (i - i0)) / (i1 - i0);
    }
    return LEG_ANCHORS.at(-1)[1];
  };
  const end = NOW - intervalS * 1000, out = [];
  const r2 = (x) => Math.round((BASE + x) * 100) / 100;
  let p = at(0);
  for (let i = 0; i < n; i += 1) {
    const close = end - (n - 1 - i) * intervalS * 1000;
    const o = p;
    p = at(i) + 2.2 * Math.sin((2 * Math.PI * i) / 11) + (rnd() - 0.5) * 1.8;
    const h = Math.max(o, p) + rnd() * 0.6, l = Math.min(o, p) - rnd() * 0.6;
    out.push({ open_time: new Date(close - intervalS * 1000).toISOString(), close_time: new Date(close).toISOString(), open: r2(o), high: r2(h), low: r2(l), close: r2(p), volume: 40 + Math.round(rnd() * 200), src: "mt5" });
  }
  return out;
}

function kvOf(series) {
  return { async get(key) { const c = series[key]; return c ? JSON.stringify({ candles: c }) : null; }, async put() { throw new Error("read-only"); } };
}
const key = (c) => `market-data:v2:series:OANDA:XAUUSD|${c.interval}`;
const wrap = (view) => JSON.parse(JSON.stringify({ status: "ok", ...view }));

/** The seed's synthetic feed series by KV key: 500 closed bars per chart (the Toolkit's analysis window). */
export function smcSeries() {
  const [m5, m15, h1, h4, d1] = SMC_CHARTS;
  return {
    [key(m5)]: legBars(500, m5.interval_s),
    [key(m15)]: walk(500, m15.interval_s, 11, () => "mt5"),
    [key(h1)]: walk(500, h1.interval_s, 23, () => "mt5"),
    [key(h4)]: walk(500, h4.interval_s, 47, (i) => (i < 440 ? "tradingview" : "mt5")),
    [key(d1)]: walk(500, d1.interval_s, 41, () => "none")
  };
}

/** Main's series (200 closed bars per chart), the input of premium-discount-main.json (SV-10), kept as they were. */
export function smcSeriesV1() {
  const [m5, m15, h1, h4, d1] = SMC_CHARTS;
  return {
    [key(m5)]: walk(200, m5.interval_s, 53, () => "mt5"),
    [key(m15)]: walk(200, m15.interval_s, 11, () => "mt5"),
    [key(h1)]: walk(200, h1.interval_s, 23, () => "mt5"),
    [key(h4)]: walk(200, h4.interval_s, 37, (i) => (i < 120 ? "tradingview" : "mt5")),
    [key(d1)]: walk(200, d1.interval_s, 41, () => "none")
  };
}

export async function seedSmc() {
  const series = smcSeries();
  const record = wrap(await readSmcStructureView({ SMC_STRUCTURE_MODE: "record", SIGNAL_CACHE: kvOf(series) }, { now: NOW }));
  const empty = wrap(await readSmcStructureView({ SMC_STRUCTURE_MODE: "record", SIGNAL_CACHE: kvOf({}) }, { now: NOW }));
  const off = wrap(await readSmcStructureView({ SIGNAL_CACHE: kvOf(series) }, { now: NOW }));
  // ICT setup layer (ICT_SETUP_MODE record): the same series with a textbook bullish ICT setup at the end of the 15m chart
  // (test/support/ict-setup-bars.mjs), so the panel shows a live setup, the other charts their own state.
  const m15 = SMC_CHARTS[1], last = series[key(m15)].at(-1);
  const ictSeries = { ...series, [key(m15)]: [...series[key(m15)].slice(0, -60), ...ictSetupBars({ price: last.close, unit: 1, close: last.close_time, stage: "retrace" }).slice(-60)] };
  const ict = wrap(await readSmcStructureView({ SMC_STRUCTURE_MODE: "record", ICT_SETUP_MODE: "record", SIGNAL_CACHE: kvOf(ictSeries) }, { now: NOW }));
  return { record, empty, off, ict, intelOff: INTEL_OFF_BODY, error: ERROR_BODY };
}

/** The fixture files and the seed's answer each one holds. */
export const FILES = { "smc-record.json": "record", "smc-empty.json": "empty", "smc-off.json": "off", "smc-ict.json": "ict", "smc-intel-off.json": "intelOff", "smc-error.json": "error" };

// CLI: `node test/support/nexus-smc-seed.mjs --write` rewrites the fixtures from the seed.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const out = await seedSmc();
  const dir = new URL("../fixtures/nexus-smc/", import.meta.url);
  for (const [name, k] of Object.entries(FILES)) writeFileSync(new URL(name, dir), JSON.stringify(out[k], null, 2) + "\n");
  console.log(`wrote ${Object.keys(FILES).length} fixtures to test/fixtures/nexus-smc/`);
}
