// Issue 780 PR-SMC3: the Nexus Market structure page's fixtures (test/fixtures/nexus-smc/*.json) are this seed's answers,
// from the real GET /api/smc-structure view (src/smc-structure-view.mjs readSmcStructureView, wrapped as src/index.ts
// answers it) over a synthetic KV (deterministic random walks, not market data), so the page's contract never drifts:
//   smc-record.json      record mode, five charts of 160 closed bars: 5m, 15m and 1H on the feed's MT5 tick volume (order
//                        blocks with a volume share), 4H with TradingView bars before the MT5 ones (mixed_source, null
//                        shares), 1D with no volume (no_volume);
//   smc-empty.json       record mode, every chart without bars (an empty chart);
//   smc-off.json         SMC_STRUCTURE_MODE off (no KV read);
//   smc-intel-off.json, smc-error.json  src/index.ts' 404 (INTEL_VIEWS off) and 500 (the view threw) bodies.
//   premium-discount-main.json  premiumDiscount() (src/smc-structure.mjs) of main 16d7e8d over each chart's closed
//                        bars (smcBars, 160), written once from main's own module (`git show 16d7e8d:src/smc-structure.mjs`
//                        into a temp folder, with its chart-patterns.mjs): the page's display bands live in the view, and
//                        test/smc-structure-view.test.mjs SV-10 checks premiumDiscount's output stays byte-equal to it.
// test/nexus-structure-page.test.mjs checks each file against this seed, byte for byte. After a change to the view,
// regenerate them: node test/support/nexus-smc-seed.mjs --write
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SMC_CHARTS, readSmcStructureView } from "../../src/smc-structure-view.mjs";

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

function kvOf(series) {
  return { async get(key) { const c = series[key]; return c ? JSON.stringify({ candles: c }) : null; }, async put() { throw new Error("read-only"); } };
}
const key = (c) => `market-data:v2:series:OANDA:XAUUSD|${c.interval}`;
const wrap = (view) => JSON.parse(JSON.stringify({ status: "ok", ...view }));

/** The seed's synthetic feed series by KV key (also the input of premium-discount-main.json, below). */
export function smcSeries() {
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
  return { record, empty, off, intelOff: INTEL_OFF_BODY, error: ERROR_BODY };
}

/** The fixture files and the seed's answer each one holds. */
export const FILES = { "smc-record.json": "record", "smc-empty.json": "empty", "smc-off.json": "off", "smc-intel-off.json": "intelOff", "smc-error.json": "error" };

// CLI: `node test/support/nexus-smc-seed.mjs --write` rewrites the fixtures from the seed.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const out = await seedSmc();
  const dir = new URL("../fixtures/nexus-smc/", import.meta.url);
  for (const [name, k] of Object.entries(FILES)) writeFileSync(new URL(name, dir), JSON.stringify(out[k], null, 2) + "\n");
  console.log(`wrote ${Object.keys(FILES).length} fixtures to test/fixtures/nexus-smc/`);
}
