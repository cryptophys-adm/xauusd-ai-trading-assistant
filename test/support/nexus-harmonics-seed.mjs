// Issue 710: the Nexus Harmonics page's fixtures (test/fixtures/nexus-harmonics/*.json) are this seed's answers, from
// the real GET /api/harmonics view (src/harmonics-view.mjs readHarmonicsView, wrapped as src/index.ts answers it) over
// the real detector (src/harmonic-patterns.mjs) on synthetic feed bars, so the page's contract never drifts from them:
//   harmonics.json        HARMONIC_PATTERNS_MODE "record" over six synthetic series (160 closed bars each for 15m to
//                         daily, the 1m and 5m charts' own windows for those, plus one bar still open at `now` that
//                         the view leaves out):
//                           1m     the 15m geometry on 240 fresh 1m bars (status ok), then a run to the Gartley's T2;
//                           5m     the 1H geometry on 192 5m bars ending about two hours before `now` (unread:
//                                  stale);
//                           15m    a bearish Bat closed beyond X (INVALIDATED), then a bullish Gartley that touches its
//                                  PRZ and confirms the reversal two bars after D;
//                           1H     a bullish Cypher/Shark (C beyond A, judged on XC/XA and CD/XC) confirmed two bars
//                                  after D;
//                           4H     a bullish Butterfly (D beyond X allowed) confirmed after D, then T1 touched;
//                           daily  a bullish Gartley that never reaches its PRZ in over 100 bars (EXPIRED);
//   harmonics-empty.json  "record" with no feed series in KV (every chart without bars or patterns; 1m and 5m unread:
//                         no_series);
//   harmonics-off.json    "off" (the default): no KV read, charts {};
//   harmonics-intel-off.json, harmonics-error.json  src/index.ts' 404 (INTEL_VIEWS off) and 500 (the view threw) bodies.
// test/nexus-harmonics-page.test.mjs checks each file against this seed, byte for byte. After a change to the view or
// the detector, regenerate them: node test/support/nexus-harmonics-seed.mjs --write
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HARMONIC_FAST_BARS, readHarmonicsView } from "../../src/harmonics-view.mjs";

/** The view's clock: the close of the newest bar of every series (the 15m bar's). */
export const NOW = Date.parse("2026-12-01T12:00:00Z");
/** src/index.ts GET /api/harmonics: INTEL_VIEWS off answers 404 with this body, a view failure 500 with this one. */
export const INTEL_OFF_BODY = { status: "not_found", reason: "intel_views_off" };
export const ERROR_BODY = { status: "error", error: "harmonics_unavailable" };
const SYMBOL = "OANDA:XAUUSD";
const BARS = 160;
const INTERVALS = { "1m": 60, "5m": 300, "15m": 900, "1h": 3_600, "4h": 14_400, "1D": 86_400 };

/** A bar as [open, high, low, close]. */
const b = (o, h, l, c) => [o, h, l, c];
const flat = (n, p) => Array.from({ length: n }, () => b(p, p + 1, p - 1, p));

/**
 * A straight path through (offset, close) anchors, each anchor's bar a clean pivot: its extreme exactly at the anchor
 * price, every other bar 0.2 wider on both sides (the detector tests' pathFromAnchors), so the zigzag finds the anchors.
 */
function path(anchors) {
  const out = [];
  for (let s = 0; s < anchors.length - 1; s += 1) {
    const [i0, p0] = anchors[s], [i1, p1] = anchors[s + 1];
    for (let k = 0; k < i1 - i0; k += 1) {
      const cur = p0 + ((p1 - p0) * k) / (i1 - i0), nxt = p0 + ((p1 - p0) * (k + 1)) / (i1 - i0);
      const w = k === 0 ? 0 : 0.2;
      out.push(b(cur, Math.max(cur, nxt) + w, Math.min(cur, nxt) - w, nxt));
    }
  }
  return out;
}
/** The anchors' pivot bars: a low pivot's low, a high pivot's high, exactly at the anchor. */
function pivots(bars, at) {
  for (const [i, kind, p] of at) bars[i] = kind === "L" ? b(p + 2, p + 3, p, p + 1) : b(p - 3, p, p - 4, p - 1);
  return bars;
}

/** 15m: a bearish Bat (X 4100, A 4000, B 4045, C 4015) closed beyond X, a pause, then a bullish Gartley confirmed. */
function series15() {
  const bat = pivots(path([[0, 4050], [6, 4100], [14, 4000], [21, 4045], [28, 4015], [32, 4050]]), [[6, "H", 4100], [14, "L", 4000], [21, "H", 4045], [28, "L", 4015]]);
  const batEnd = [
    ...Array.from({ length: 8 }, (_, k) => b(4048 + k * 0.5, 4050 + k * 0.5, 4047 + k * 0.5, 4049 + k * 0.5)),
    b(4095, 4105, 4094, 4104), // a close beyond X + 0.1 ATR: INVALIDATED
    ...path([[0, 4104], [10, 4040]])
  ];
  const gartley = pivots(path([[0, 4040], [6, 4000], [14, 4100], [21, 4038.2], [28, 4080], [32, 4055]]), [[6, "L", 4000], [14, "H", 4100], [21, "L", 4038.2], [28, "H", 4080]]);
  const gartleyEnd = [
    ...Array.from({ length: 8 }, (_, k) => b(4052 - k * 2, 4053 - k * 2, 4050 - k * 2, 4051 - k * 2)),
    b(4036, 4037, 4021.0, 4022.0), // D: the PRZ touch and the low since
    b(4022.5, 4026, 4021.6, 4023.0), // an inside bar: no reclaim yet
    b(4023.0, 4038.0, 4022.5, 4036.0) // the reversal confirmed: a bullish close above the PRZ mid
  ];
  const tail = [...bat, ...batEnd, ...flat(6, 4040), ...gartley, ...gartleyEnd];
  return [...flat(BARS - tail.length, 4050), ...tail];
}

/** 1H: a bullish C-beyond-A pattern (X 4000, A 4100, B 4050, C 4127.2: XC/XA 1.272), D near CD/XC 0.786, confirmed. */
function series60() {
  const xabc = pivots(path([[0, 4040], [6, 4000], [14, 4100], [21, 4050], [28, 4127.2], [33, 4080]]), [[6, "L", 4000], [14, "H", 4100], [21, "L", 4050], [28, "H", 4127.2]]);
  const end = [
    ...Array.from({ length: 7 }, (_, k) => b(4078 - k * 3, 4079 - k * 3, 4076 - k * 3, 4077 - k * 3)),
    b(4042, 4043, 4026.0, 4028.0), // D
    b(4028.5, 4031, 4026.6, 4027.5), // an inside bar
    b(4028.0, 4048.0, 4027.0, 4046.0) // confirmed
  ];
  const tail = [...xabc, ...end];
  return [...flat(BARS - tail.length, 4040), ...tail];
}

/** 4H: a bullish Butterfly (X 4000, A 4100, B 4021.4: AB/XA 0.786, C 4075), D below X, confirmed. */
function series240() {
  const xabc = pivots(path([[0, 4040], [6, 4000], [14, 4100], [21, 4021.4], [28, 4075], [34, 4005]]), [[6, "L", 4000], [14, "H", 4100], [21, "L", 4021.4], [28, "H", 4075]]);
  const end = [
    ...Array.from({ length: 6 }, (_, k) => b(4004 - k * 3, 4005 - k * 3, 4002 - k * 3, 4003 - k * 3)),
    b(3988, 3989, 3970.0, 3972.5), // D, below X
    b(3972.8, 3976, 3970.6, 3973.0), // an inside bar
    b(3972.5, 3992.0, 3971.0, 3990.0) // confirmed
  ];
  // after the reversal, a rise whose high touches T1 (0.382 of A-D from D) and stops short of T2 (progress t1_reached)
  const toT1 = [b(3990, 3997, 3989, 3996), b(3996, 4008, 3995, 4007), b(4007, 4021, 4006, 4016), b(4016, 4018, 4012, 4014)];
  const tail = [...xabc, ...end, ...toT1];
  return [...flat(BARS - tail.length, 4040), ...tail];
}

/** daily: a bullish Gartley whose price stalls above the PRZ for over 100 bars (EXPIRED at every zigzag scale). */
function seriesD() {
  const xabc = pivots(path([[0, 4040], [6, 4000], [14, 4100], [21, 4038.2], [28, 4080], [32, 4055]]), [[6, "L", 4000], [14, "H", 4100], [21, "L", 4038.2], [28, "H", 4080]]);
  const head = [...flat(4, 4040), ...xabc];
  return [...head, ...flat(BARS - head.length, 4055)];
}

/** 1m: after the 15m geometry's confirmed Gartley, price runs through T1 to T2 (0.618 of A-D from D: progress t2_reached). */
const RUN_TO_T2 = [b(4036, 4041, 4035, 4040), b(4040, 4053, 4039, 4052), b(4052, 4060, 4051, 4059), b(4059, 4071, 4058, 4068), b(4068, 4069, 4064, 4066)];

/** Pads a series at its start with flat bars at its first open, to `n` bars. */
const padTo = (rows, n) => [...flat(n - rows.length, rows[0][0]), ...rows];

/** The KV record of one series: candles with ISO open and close times, the newest closing at `end`, plus one still open. */
function record(rows, intervalS, end) {
  const step = intervalS * 1000;
  const first = end - rows.length * step;
  const candles = rows.map(([open, high, low, close], i) => ({
    open_time: new Date(first + i * step).toISOString(),
    close_time: new Date(first + (i + 1) * step).toISOString(),
    open: Math.round(open * 100) / 100, high: Math.round(high * 100) / 100, low: Math.round(low * 100) / 100, close: Math.round(close * 100) / 100,
    volume: 100 + (i % 7) * 10
  }));
  const last = candles.at(-1);
  candles.push({ open_time: last.close_time, close_time: new Date(end + step).toISOString(), open: last.close, high: last.close + 50, low: last.close - 50, close: last.close + 40, volume: 1 });
  return { candles };
}

/**
 * The six series, by interval (the view's KV key suffix). The daily bar closes at 00:00 UTC, the 5m two hours before
 * NOW (stale), the others at NOW.
 */
export function seedSeries() {
  const dayEnd = Date.parse("2026-12-01T00:00:00Z");
  return {
    "1m": record(padTo([...series15(), ...RUN_TO_T2], HARMONIC_FAST_BARS["1"]), INTERVALS["1m"], NOW),
    "5m": record(padTo(series60(), HARMONIC_FAST_BARS["5"]), INTERVALS["5m"], NOW - 2 * 3_600_000),
    "15m": record(series15(), INTERVALS["15m"], NOW),
    "1h": record(series60(), INTERVALS["1h"], NOW),
    "4h": record(series240(), INTERVALS["4h"], NOW),
    "1D": record(seriesD(), INTERVALS["1D"], dayEnd)
  };
}

function kvOf(series) {
  const reads = [];
  return {
    reads,
    async get(key) {
      reads.push(key);
      const m = /^market-data:v2:series:OANDA:XAUUSD\|(.+)$/.exec(key);
      return m && series[m[1]] ? JSON.stringify(series[m[1]]) : null;
    }
  };
}

/** src/index.ts GET /api/harmonics: { status: "ok", ...readHarmonicsView(env) }. */
const route = async (env) => ({ status: "ok", ...(await readHarmonicsView(env, { now: NOW })) });

export async function seedHarmonics() {
  const record_ = await route({ HARMONIC_PATTERNS_MODE: "record", SIGNAL_CACHE: kvOf(seedSeries()) });
  const empty = await route({ HARMONIC_PATTERNS_MODE: "record", SIGNAL_CACHE: kvOf({}) });
  const offKv = kvOf(seedSeries());
  const off = await route({ SIGNAL_CACHE: offKv });
  if (offKv.reads.length) throw new Error("harmonics seed: the off view read KV");
  return JSON.parse(JSON.stringify({ record: record_, empty, off, intelOff: INTEL_OFF_BODY, error: ERROR_BODY }));
}

/** The fixture files and the seed's answer each one holds. */
export const FILES = { "harmonics.json": "record", "harmonics-empty.json": "empty", "harmonics-off.json": "off", "harmonics-intel-off.json": "intelOff", "harmonics-error.json": "error" };
export { SYMBOL };

// CLI: `node test/support/nexus-harmonics-seed.mjs --write` rewrites the fixtures from the seed.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const out = await seedHarmonics();
  const dir = new URL("../fixtures/nexus-harmonics/", import.meta.url);
  for (const [name, key] of Object.entries(FILES)) writeFileSync(new URL(name, dir), JSON.stringify(out[key], null, 2) + "\n");
  console.log(`wrote ${Object.keys(FILES).length} fixtures to test/fixtures/nexus-harmonics/`);
}
