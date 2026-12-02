// AMD per timeframe (owner 2026-12-02: "intelligence panel AMD dan SMC juga harus mengakomodir timeframe lainnya 1H, 4H,
// dan 1D"; and 5m: "perlu ditambahkan tf 5m sebagai konfirmasi di semua keputusan", display only): GET
// /api/amd?tf=15m|5m|1h|4h|1d (src/amd-view.mjs). The 15m body is today's, byte for byte; 5m, 1h, 4h and 1d run
// the same analyzer over their own closed feed bars with the inputs one step up, carry `calibrated: false`, and leave the
// shadow agents (15m only) out. Nothing reaches the Decision Engine, the 15m room or Omega. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { AMD_TF_CHARTS, AMD_TF_KEYS, amdTfOf, closedFeedBars, readAmdView, roomsBias, weeklyFromDaily } from "../src/amd-view.mjs";
import { analyzeAmd } from "../src/amd-analyzer.mjs";
import { atr } from "../src/strategy-engine.mjs";
import { BOOLEANS_CASE, amdBars, amdCase } from "./support/nexus-amd-inputs-seed.mjs";
import { BAD_TF_BODY, FILES, NOW, seedAll, seedEnv, seriesOf, strategyWith, wideShape } from "./support/nexus-amd-tf-seed.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const fixture = (dir, f) => JSON.parse(read(`test/fixtures/${dir}/${f}`));
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
const H = 3_600_000, D = 24 * H;
const r2 = (v) => Math.round(v * 100) / 100;
const KEY = (interval) => `market-data:v2:series:OANDA:XAUUSD|${interval}`;
const candlesOf = async (env, interval) => JSON.parse(await env.SIGNAL_CACHE.get(KEY(interval))).candles;
const putCandles = (env, interval, candles) => env.SIGNAL_CACHE.put(KEY(interval), JSON.stringify({ candles }));

test("AMDTF-1 the tf param: missing or empty is 15m; 5m, 15m, 1h, 4h, 1d (any case); anything else null (the route's 400)", () => {
  assert.deepEqual(AMD_TF_KEYS, ["5m", "15m", "1h", "4h", "1d"]);
  for (const x of [null, undefined, "", "  "]) assert.equal(amdTfOf(x), "15m", String(x));
  for (const [x, k] of [["5m", "5m"], ["5M", "5m"], ["15m", "15m"], ["1h", "1h"], ["4H", "4h"], [" 1D ", "1d"]]) assert.equal(amdTfOf(x), k, x);
  for (const x of ["1m", "5", "15", "60", "h1", "H4", "D", "1w", "weekly", "1d;", "__proto__", "constructor"]) assert.equal(amdTfOf(x), null, x);
  const src = read("src/index.ts");
  const route = src.slice(src.indexOf('if (url.pathname === "/api/amd")'), src.indexOf('if (url.pathname === "/api/harmonics")'));
  assert.match(route, /const tf = amdTfOf\(url\.searchParams\.get\("tf"\)\);/);
  assert.match(route, /if \(!tf\) return dashboardJson\(\{ status: "error", error: "invalid_tf", allowed: AMD_TF_KEYS \}, 400\);/);
  assert.match(route, /readAmdView\(env, \{ strategy, tf \}\)/);
  assert.deepEqual(fixture("nexus-amd-tf", "amd-400.json"), BAD_TF_BODY);
});

test("AMDTF-2 the route: ?tf=bogus answers 400; no tf and ?tf=15m answer the same body; ?tf=4h answers the 4H view", async () => {
  const { loadWorker, d1, kv } = await import("./support/webhook-harness.mjs");
  const worker = await loadWorker();
  const { env: seeded } = await seedEnv("4h");
  const env = { DB: await d1(), SIGNAL_CACHE: kv(), AMD_MODE: "record" };
  for (const k of [KEY("4h"), KEY("1D")]) await env.SIGNAL_CACHE.put(k, await seeded.SIGNAL_CACHE.get(k));
  await putCandles(env, "15m", amdBars(8));
  // The route reads the wall clock; pin it to the seed's NOW so the closed-bar count is the seed's, not today's
  // (a 4H bar that closes on the real clock would otherwise move it).
  const RealNow = Date.now;
  Date.now = () => NOW;
  const get = async (q) => { const r = await worker.fetch(new Request(`https://worker.test/api/amd${q}`), env, { waitUntil() {}, passThroughOnException() {} }); return { status: r.status, text: await r.text() }; };
  try {
    for (const q of ["?tf=bogus", "?tf=1m", "?tf=1w"]) {
      const r = await get(q);
      assert.equal(r.status, 400, q);
      assert.deepEqual(JSON.parse(r.text), BAD_TF_BODY);
    }
    const plain = await get(""), m15 = await get("?tf=15m"), upper = await get("?tf=15M");
    assert.equal(plain.status, 200);
    assert.equal(m15.text, plain.text, "?tf=15m is the default body, byte for byte");
    assert.equal(upper.text, plain.text);
    const body = JSON.parse(plain.text);
    assert.ok(!("tf" in body) && !("calibrated" in body) && "variants" in body, "the default is today's 15m body");
    assert.equal(body.analysis.state, "DISTRIBUTION", "over the 15m bars");
    const h4 = JSON.parse((await get("?tf=4h")).text);
    assert.equal(h4.status, "ok");
    assert.equal(h4.tf, "4h");
    assert.equal(h4.calibrated, false);
    assert.equal(h4.ohlcv.length, 43);
  } finally { Date.now = RealNow; }
});

test("AMDTF-3 the 15m body is today's, byte for byte: the seeded fixture from main's code, with tf omitted and with tf 15m", async () => {
  const file = read("test/fixtures/nexus-amd-inputs/amd-booleans.json");
  const main = JSON.stringify(JSON.parse(file));
  const byDefault = JSON.stringify(await quiet(() => amdCase(BOOLEANS_CASE)));
  const explicit = JSON.stringify(await quiet(() => amdCase({ ...BOOLEANS_CASE, tf: "15m" })));
  assert.equal(byDefault, main, "default: byte-equal to main's seeded answer");
  assert.equal(explicit, main, "tf 15m: byte-equal to main's seeded answer");
  assert.equal(JSON.stringify(JSON.parse(byDefault), null, 2) + "\n", file, "the file itself");
  const body = JSON.parse(byDefault);
  for (const k of ["tf", "calibrated", "ohlcv", "strategy", "atr_tf", "atr_next"]) assert.ok(!(k in body), `15m has no ${k}: a missing calibrated reads as calibrated`);
  // The live path's 15m call is the one main has (test/nexus-val1-fixes.test.mjs pins the same line).
  assert.match(read("src/amd-view.mjs"), /analyzeAmd\(bars, \{ atr15: atrM15, atr1h: atrH1, htfBias: inputs\.htfBias, corroboration: inputs\.corroboration \}\)/);
});

test("AMDTF-4 5m, 1h, 4h, 1d: the seed's answers byte for byte; calibrated false; no shadow agent; read-only (two series keys, no D1)", async () => {
  const seed = await seedAll();
  for (const [f, k] of Object.entries(FILES)) assert.deepEqual(fixture("nexus-amd-tf", f), seed[k], `${f}: regenerate with \`node test/support/nexus-amd-tf-seed.mjs --write\``);
  for (const k of ["m5", "h1", "h4", "d1", "few"]) {
    const b = seed[k];
    assert.equal(b.calibrated, false, k);
    assert.equal(b.schema, "cryptophys.amd-view.v1");
    assert.deepEqual(b.scale, { prices: "feed", symbol: "OANDA:XAUUSD" });
    assert.equal(b.strategy, "15m_only");
    for (const x of ["plans", "record", "variants", "recent", "decision", "atr_h1", "atr_m15"]) assert.ok(!(x in b), `${k}: no ${x}`);
    assert.equal(b.inputs.corroboration, null, "corroboration is 15m evidence: none here");
    assert.equal(b.provenance.corroboration, "15m_only");
  }
  assert.deepEqual([seed.m5.tf, seed.h1.tf, seed.h4.tf, seed.d1.tf], ["5m", "1h", "4h", "1d"]);
  assert.deepEqual([seed.m5.analysis.state, seed.h1.analysis.state, seed.h4.analysis.state, seed.d1.analysis.state, seed.few.analysis.state], ["DISTRIBUTION", "DISTRIBUTION", "DISTRIBUTION", "DISTRIBUTION", "INSUFFICIENT_DATA"]);
  // Only its own series and the next one's are read; no lens state, HUD, decision or D1 (env has no DB).
  for (const tf of ["5m", "1h", "4h", "1d"]) {
    const { env, strategy } = await seedEnv(tf);
    const keys = [];
    const get = env.SIGNAL_CACHE.get.bind(env.SIGNAL_CACHE);
    env.SIGNAL_CACHE.get = async (key, ...rest) => { keys.push(key); return get(key, ...rest); };
    env.SIGNAL_CACHE.put = async () => { throw new Error("read-only"); };
    await readAmdView(env, { now: NOW, strategy, tf });
    const c = AMD_TF_CHARTS[tf];
    assert.deepEqual(keys, c.next_interval === c.interval ? [KEY(c.interval)] : [KEY(c.interval), KEY(c.next_interval)], tf);
  }
});

test("AMDTF-5 the inputs one step up: the chart's own ATR, the next chart's ATR (1d: weekly from closed daily bars), and the analyzer gets exactly those", async () => {
  for (const [tf, next] of [["5m", "15m"], ["1h", "4h"], ["4h", "1D"], ["1d", null]]) {
    const { env, strategy } = await seedEnv(tf);
    const body = await readAmdView(env, { now: NOW, strategy, tf });
    const own = closedFeedBars(await candlesOf(env, AMD_TF_CHARTS[tf].interval), NOW, 120);
    const nextBars = next ? closedFeedBars(await candlesOf(env, next), NOW) : weeklyFromDaily(await candlesOf(env, "1D"), NOW);
    assert.equal(body.atr_tf, r2(atr(own.slice(-15))), `${tf}: its own ATR (atr15's place)`);
    assert.equal(body.atr_next, r2(atr(nextBars.slice(-15))), `${tf}: the next chart's ATR (atr1h's place)`);
    assert.equal(body.next_tf, { "5m": "15m", "1h": "4h", "4h": "1d", "1d": "1w" }[tf]);
    const again = analyzeAmd(own, { atr15: body.atr_tf, atr1h: body.atr_next, htfBias: body.inputs.htf_bias ?? "NEUTRAL", corroboration: {} });
    assert.deepEqual(JSON.parse(JSON.stringify(again)), JSON.parse(JSON.stringify(body.analysis)), `${tf}: the analysis is analyzeAmd over those inputs`);
    // A different next chart moves atr_next (and only via the next series).
    if (next) {
      const { env: e2 } = await seedEnv(tf);
      const ms = { "15m": 15 * 60_000, "4h": 4 * H, "1D": D }[next];
      await putCandles(e2, next, seriesOf(wideShape(30).map((x) => x.map((v) => v * 3)), ms, Math.floor(NOW / ms) * ms));
      const b2 = await readAmdView(e2, { now: NOW, strategy, tf });
      assert.ok(b2.atr_next > body.atr_next * 2, `${tf}: atr_next follows the ${next} series`);
      assert.equal(b2.atr_tf, body.atr_tf);
    }
  }
  // Too few next bars: none (the analyzer's own fallback, twice the chart's ATR, as on 15m without atr_h1).
  const { env, strategy } = await seedEnv("1h");
  await putCandles(env, "4h", (await candlesOf(env, "4h")).slice(-10));
  assert.equal((await readAmdView(env, { now: NOW, strategy, tf: "1h" })).atr_next, null);
});

test("AMDTF-6 the HTF bias one step up: 5m from the 15m and 1H rooms, 1h from the 4H and 1D rooms, 4h from the 1D room, 1d none; buildStrategy's trend rule through amdInputsOf", () => {
  const s = (leans, extra = {}) => ({ ...strategyWith(leans), ...extra });
  const bias = (tf, strategy) => roomsBias(strategy, AMD_TF_CHARTS[tf].rooms);
  assert.deepEqual(AMD_TF_CHARTS["5m"].rooms, ["M15", "H1"]);
  assert.deepEqual(AMD_TF_CHARTS["1h"].rooms, ["H4", "D1"]);
  // 5m: the 15m and 1H rooms only, equal weights; the 4H and 1D rooms never count.
  assert.deepEqual(bias("5m", s({ M15: -0.4, H1: -0.3, H4: 0.9, D1: 0.9 })), { htfBias: "BEARISH", rooms: ["M15", "H1"] });
  assert.equal(bias("5m", s({ M15: 0.3, H1: -0.1 })).htfBias, "NEUTRAL", "0.1 is inside the 0.15 lean");
  assert.equal(bias("5m", s({ M15: 0.4 })).htfBias, "BULLISH", "the 1H room missing: the 15m room alone");
  assert.deepEqual(AMD_TF_CHARTS["4h"].rooms, ["D1"]);
  assert.deepEqual(AMD_TF_CHARTS["1d"].rooms, []);
  // 1h: the 4H and 1D rooms only (the 1H and 15m rooms never count), weighted as TREND_WEIGHTS (0.5 / 0.5).
  assert.deepEqual(bias("1h", s({ D1: 0.5, H4: 0.4, H1: -0.9, M15: -0.9 })), { htfBias: "BULLISH", rooms: ["H4", "D1"] });
  assert.deepEqual(bias("1h", s({ D1: -0.5, H4: -0.4, H1: 0.9 })), { htfBias: "BEARISH", rooms: ["H4", "D1"] });
  assert.equal(bias("1h", s({ D1: 0.2, H4: -0.2 })).htfBias, "NEUTRAL", "they cancel");
  assert.equal(bias("1h", s({ D1: 0.2, H4: 0.05 })).htfBias, "NEUTRAL", "0.125 is inside the 0.15 lean");
  // A stale or unavailable room is left out, as buildStrategy's usable().
  const stale = s({ D1: 0.9, H4: -0.5 });
  stale.layers = stale.layers.map((l) => (l.key === "D1" ? { ...l, stale: true } : l));
  assert.deepEqual(bias("1h", stale), { htfBias: "BEARISH", rooms: ["H4"] });
  assert.deepEqual(bias("1h", s({ H1: 0.9 })), { htfBias: "NEUTRAL", rooms: [] });
  assert.deepEqual(bias("1h", null), { htfBias: "NEUTRAL", rooms: [] });
  // 4h: the 1D room alone (no weekly room); the 4H room is its own chart and never counts.
  assert.deepEqual(bias("4h", s({ D1: -0.5, H4: 0.9 })), { htfBias: "BEARISH", rooms: ["D1"] });
  assert.equal(bias("4h", s({ D1: 0.1, H4: 0.9 })).htfBias, "NEUTRAL");
  // 1d: no room above it: null, whatever the leans.
  assert.deepEqual(bias("1d", s({ D1: 0.9, H4: 0.9 })), { htfBias: null, rooms: [] });
  // The 1h bias is buildStrategy's own trend over the same rooms: the sign of strategy.trend outside 0.15.
  for (const [d1, h4] of [[0.5, 0.4], [-0.3, -0.1], [0.1, 0.1], [0.6, -0.6]]) {
    const trend = (d1 * 0.5 + h4 * 0.5) / 1;
    const want = Math.abs(trend) >= 0.15 ? (trend > 0 ? "BULLISH" : "BEARISH") : "NEUTRAL";
    assert.equal(bias("1h", s({ D1: d1, H4: h4 })).htfBias, want, `${d1}/${h4}`);
  }
  // Seeded answers.
  const seedOf = (f) => fixture("nexus-amd-tf", f).inputs;
  assert.deepEqual(seedOf("amd-5m.json"), { htf_bias: "BEARISH", htf_rooms: ["M15", "H1"], corroboration: null });
  assert.deepEqual(seedOf("amd-1h.json"), { htf_bias: "BULLISH", htf_rooms: ["H4", "D1"], corroboration: null });
  assert.deepEqual(seedOf("amd-4h.json"), { htf_bias: "BEARISH", htf_rooms: ["D1"], corroboration: null });
  assert.deepEqual(seedOf("amd-1d.json"), { htf_bias: null, htf_rooms: [], corroboration: null });
});

test("AMDTF-7 weekly bars from closed daily bars: a week by its UTC Monday; a Sunday-evening session joins the week it closes in; the forming week is left out", () => {
  const day = (openIso, closeIso, o, h, l, c) => ({ open_time: openIso, close_time: closeIso, open: o, high: h, low: l, close: c });
  const bars = [
    day("2026-11-15T22:00:00Z", "2026-11-16T22:00:00Z", 10, 12, 9, 11), // Sun 22:00 to Mon 22:00: the week of Mon 16 Nov
    day("2026-11-19T22:00:00Z", "2026-11-20T22:00:00Z", 11, 15, 10, 14), // Thu to Fri
    day("2026-11-22T22:00:00Z", "2026-11-23T22:00:00Z", 14, 16, 13, 15), // the week of Mon 23 Nov
    day("2026-11-24T22:00:00Z", "2026-11-25T22:00:00Z", 15, 17, 8, 9),
    day("2026-11-30T22:00:00Z", "2026-12-01T22:00:00Z", 9, 10, 7, 8) // the week of Mon 30 Nov: still forming at NOW
  ];
  const now = Date.parse("2026-12-02T06:01:00Z");
  const w = weeklyFromDaily([...bars, day("2026-12-01T22:00:00Z", "2026-12-02T22:00:00Z", 1, 99, 0, 50)], now);
  assert.deepEqual(w.map((x) => [x.open_time, x.open, x.high, x.low, x.close]), [
    ["2026-11-16T00:00:00.000Z", 10, 15, 9, 14],
    ["2026-11-23T00:00:00.000Z", 14, 17, 8, 9]
  ]);
  // Once the week of 30 Nov has ended (Monday 7 Dec 00:00), it counts.
  assert.equal(weeklyFromDaily(bars, Date.parse("2026-12-07T00:00:00Z")).length, 3);
  assert.deepEqual(weeklyFromDaily(null, now), []);
});

test("AMDTF-8 no lookahead, per TF: a bar still open or added after the read time (own chart and next chart) changes nothing", async () => {
  for (const tf of ["5m", "1h", "4h", "1d"]) {
    const { env, strategy } = await seedEnv(tf);
    const before = JSON.stringify(await readAmdView(env, { now: NOW, strategy, tf }));
    const c = AMD_TF_CHARTS[tf];
    for (const interval of new Set([c.interval, c.next_interval])) {
      const list = await candlesOf(env, interval);
      const ms = Date.parse(list.at(-1).close_time) - Date.parse(list.at(-1).open_time);
      const t0 = Date.parse(list.at(-1).close_time);
      // The open bar turns wild, and three later bars arrive (all closing after NOW).
      const later = [0, 1, 2].map((i) => ({ open_time: new Date(t0 + i * ms).toISOString(), close_time: new Date(t0 + (i + 1) * ms).toISOString(), open: 4000, high: 4400, low: 3600, close: 4300, volume: 1 }));
      const wild = { ...list.at(-1), high: 9999, low: 1, close: 5000 };
      await putCandles(env, interval, [...list.slice(0, -1), wild, ...later]);
    }
    assert.equal(JSON.stringify(await readAmdView(env, { now: NOW, strategy, tf })), before, `${tf}: nothing after NOW is read`);
    // And the newest bar read closed at or before NOW.
    const body = JSON.parse(before);
    assert.ok(Date.parse(body.bar_close) <= NOW, tf);
    assert.ok(body.ohlcv.every((b) => b.time * 1000 < NOW));
  }
});

test("AMDTF-9 too few bars is the empty state (INSUFFICIENT_DATA, status ok), not an error; no bars at all reads empty", async () => {
  const few = fixture("nexus-amd-tf", "amd-1h-few.json");
  assert.equal(few.status, "ok");
  assert.equal(few.analysis.state, "INSUFFICIENT_DATA");
  assert.equal(few.ohlcv.length, 20);
  const none = await readAmdView({ AMD_MODE: "record", SIGNAL_CACHE: { async get() { return null; } } }, { now: NOW, strategy: null, tf: "4h" });
  assert.equal(none.analysis.state, "INSUFFICIENT_DATA");
  assert.deepEqual([none.ohlcv, none.bar_close, none.price, none.atr_tf, none.atr_next, none.inputs.htf_bias], [[], null, null, null, null, "NEUTRAL"]);
  await assert.rejects(readAmdView({}, { now: NOW, tf: "1m" }), /unknown tf/);
});

test("AMDTF-10 nothing new reaches the Decision Engine, the 15m room or Omega: their AMD calls are main's; only the route reads the per-TF view", () => {
  const de = read("src/decision-engine.mjs");
  assert.match(de, /const amdIn = amdInputsOf\(\{ strategy, liquidityState: loaded\?\.liquidity\?\.state \?\? null, m15Snapshot: inputs\?\.m15Snapshot \?\? null, now \}\);/);
  assert.match(de, /return analyzeAmd\(inputs\.amdBars \?\? inputs\.m15Bars \?\? \[\], \{ atr1h: strategy\?\.atr_h1 \?\? null, htfBias: amdIn\.htfBias, corroboration: amdIn\.corroboration \}\);/);
  assert.doesNotMatch(de, /amd-view|readAmdTfView|roomsBias|weeklyFromDaily/);
  assert.match(read("src/war-room.mjs"), /const amd = amdReading\(analyzeAmd\(bars15, \{ atr1h: h1AtrOf15\(bars15\) \}\)\);/);
  // amd-inputs.mjs and the analyzer are main's (the bias rule and the 15m defaults).
  assert.match(read("src/amd-inputs.mjs"), /export function amdInputsOf\(\{ strategy = null, liquidityState = null, m15Snapshot = null, now = Date\.now\(\) \} = \{\}\) \{/);
  assert.match(read("src/amd-analyzer.mjs"), /export function analyzeAmd\(bars = \[\], \{ atr15 = null, atr1h = null, htfBias = "NEUTRAL", corroboration = \{\}, params = AMD_DEFAULTS \} = \{\}\) \{/);
  // Who imports the view: the route only (src/index.ts), never Omega or the engine modules.
  const importers = readdirSync(new URL("../src/", import.meta.url)).filter((f) => /\.(mjs|ts)$/.test(f) && /from "\.\/amd-view\.mjs"/.test(read(`src/${f}`)));
  assert.deepEqual(importers, ["index.ts"]);
  for (const f of readdirSync(new URL("../workers/xauusd-omega/src/", import.meta.url))) assert.doesNotMatch(read(`workers/xauusd-omega/src/${f}`), /amd-view|\/api\/amd/, f);
});
