// AL_INTEGRATION surface `public` (owner 2026-12-11: "Bangun semua, switch default off"): src/al-public.mjs (the reader
// beside PublicProjection.analysis()) and src/al-public-snapshot.mjs (the bar-close snapshot the Algo Labs 5m run writes).
import { parseAlIntegration } from "../src/al-integration.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  alPublicAnalysis, withAlPublic, withAlPublicFields, alPublicMode, freshSnapshot, orbWidthClass, publicPools,
  AL_PUBLIC_SNAPSHOT_KEY, AL_PUBLIC_SNAPSHOT_VERSION, AL_PUBLIC_FRESH_MS, ORB_WIDTH_CLASS
} from "../src/al-public.mjs";
import { buildAlPublicSnapshot, runAlPublicSnapshot, levelState, orbOf, amdOf, poolsOf, volumeZonesOf, closed4hOf } from "../src/al-public-snapshot.mjs";
import { buildMarketStructureFrame } from "../src/algo-structure-frame.mjs";
import { runAlgoLabsPaperCron } from "../src/algo-labs-view.mjs";
import { publicAnalysis, analysisLeaks } from "../src/public-analysis.mjs";
import { PRICE_LIKE } from "../src/public-projection.mjs";
import { priceKeysIn } from "../src/cfc-pack.mjs";
import { engineCodeSource, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";
import { generateSynthetic5mBars } from "../scripts/algo-labs-study.mjs";

const ROOT = normalize(join(dirname(fileURLToPath(import.meta.url)), ".."));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const NOW = Date.parse("2026-12-11T10:00:08.000Z");
const AT = Date.parse("2026-12-11T10:00:00.000Z");

/** A public analysis with a structure map (SM1's shape), structure on four charts and no session or amd. */
function baseAnalysis() {
  const zone = (chart, side, low, high, extra = {}) => ({ chart, type: "Order Block", name: `${chart} ${side === "demand" ? "Demand" : "Supply"} Order Block`, side, low, high, strength: "medium", freshness: "fresh", pd: side === "demand" ? "discount" : "premium", where: side === "demand" ? "below" : "above", validators: ["1H swing low"], ...extra });
  const zones = [zone("15m", "supply", 3805, 3810), zone("H1", "demand", 3778.5, 3786.6), zone("D1", "demand", 3700, 3720), zone("15m", "demand", 3760, 3762)];
  const structureMap = {
    version: "cryptophys.structure-map.v2",
    zones: [...zones].sort((a, b) => b.high - a.high),
    zones_by_chart: { D1: [zones[2]], H4: [], H1: [zones[1]], "15m": [zones[0], zones[3]] },
    range: Object.fromEntries(["D1", "H4", "H1", "15m"].map((c) => [c, { pd_of_price: "premium", high: 3830, low: 3700, eq: 3765, high_kind: "weak", low_kind: "strong" }])),
    levels_to_watch: [{ name: "previous day high", price: 3851.82, side: "above" }]
  };
  return publicAnalysis({ price: 3795, atr_h1: 9.5 }, {
    now: NOW,
    structure: { d1: { trend: "up", label: "HH" }, h4: { trend: "up", label: "HL" }, h1: { trend: "up", label: "HH" }, m15: { trend: "down", label: "LH" } },
    structureMap
  });
}

/** A full snapshot whose zones overlap the base's H1 demand and 15m supply. */
function snapshot(over = {}) {
  return {
    version: AL_PUBLIC_SNAPSHOT_VERSION, mode: "on", at_ms: AT, written_ms: AT + 8000,
    zones: {
      H1: [{ side: "demand", low: 3778.48, high: 3788.96, pattern: "support_confluence", formation_buy_pct: 0.8104, retest_buy_pct: 1, retest_holds: true, retest_touches: 1, rel_vol_ratio: 0.9777, source: "mt5", sd_confirmed: true, sd_sources: ["prophet_zone@60", "whale@240"] }],
      "15m": [{ side: "supply_breaker", low: 3804, high: 3809, pattern: "bearish_divergence", formation_buy_pct: 0.71, retest_buy_pct: null, retest_holds: false, retest_touches: 0, rel_vol_ratio: null, source: "proxy", sd_confirmed: false, sd_sources: [] }]
    },
    pools: [
      { kind: "PDH", side: "above", status: "intact", touches: 1, tf: "5m", price: 3851.82 },
      { kind: "EQL", side: "below", status: "reclaimed", touches: 3, swept_bars_ago: 4, tf: "1H", price: 3744.75 },
      { kind: "PWL", side: "below", status: "swept", touches: 1, swept_bars_ago: 30, tf: "1H", price: 3690.1 }
    ],
    range: { "15m": { pd_pct: 74.38, location: "premium" }, H1: { pd_pct: 104.2, location: "premium" } },
    trend: { "15m": { internal_dir: "up" }, H1: { swing_dir: "up", internal_dir: "down" } },
    orb: { london: { status: "window_over", width_class: "balanced", breakout: { way: "up", held: false, invalidated: true, bars_ago: 68 } }, new_york: { status: "ok", width_class: "compression" } },
    amd: { state: "MANIPULATION", direction: "down", since_ms: AT - 45 * 60_000 },
    ...over
  };
}

/** A KV with one stored value and a read counter. */
function kvWith(value) {
  const kv = { reads: [], puts: [], async get(k) { kv.reads.push(k); return k === AL_PUBLIC_SNAPSHOT_KEY && value !== undefined ? JSON.stringify(value) : null; }, async put(k, v, o) { kv.puts.push([k, v, o]); } };
  return kv;
}
const run = (mode, snap, opts = {}) => {
  const kv = kvWith(snap);
  const logs = [];
  const env = { SIGNAL_CACHE: kv, ...(mode === undefined ? {} : { AL_INTEGRATION: mode }) };
  return alPublicAnalysis(env, baseAnalysis(), { now: NOW, log: (l) => logs.push(l), ...opts }).then((r) => ({ ...r, kv, logs }));
};

// ---------------------------------------------------------------- never public

const NEVER_KEYS = ["validators", "validator", "hard_block", "hard_blocks", "veto", "veto_side", "veto_dir", "guard", "guards", "witness", "witnesses", "boost", "boosts", "boost_count", "score", "confidence", "entry", "stop", "stop_loss", "tp", "tp1", "tp2", "take_profit", "plan", "plans", "action", "stance", "risk_multiplier"];
/**
 * Pure: every path in `v` that breaks the never-public rule: a NEVER_KEYS key (except SM1's own `validators` on the
 * structure map's zones, compared equal to the off payload by the caller), a key or string naming the lab ("algo labs",
 * algo_labs, algoLabs, an "al_" word), or a BUY / SELL / LONG / SHORT string.
 */
function neverPublic(v, path = "") {
  const out = [];
  const badName = (s) => /algo[\s_-]?labs|algolabs|(^|[^a-z])al_/i.test(s);
  if (Array.isArray(v)) v.forEach((x, i) => out.push(...neverPublic(x, `${path}[${i}]`)));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      const sm1Validators = k === "validators" && /^\.structure_map\.(zones|zones_by_chart\.[^.]+)\[\d+\]$/.test(path);
      if (NEVER_KEYS.includes(k.toLowerCase()) && !sm1Validators) out.push(`${path}.${k}: never-public key`);
      if (badName(k)) out.push(`${path}.${k}: names the lab`);
      out.push(...neverPublic(x, `${path}.${k}`));
    }
  } else if (typeof v === "string") {
    if (badName(v)) out.push(`${path}: names the lab`);
    if (/^(buy|sell|long|short)$/i.test(v.trim())) out.push(`${path}: an action`);
  }
  return out;
}
/** Pure: the subtrees of `on` that `off` does not have (added keys, with their paths). */
function added(on, off, path = "") {
  if (on && typeof on === "object" && !Array.isArray(on)) {
    return Object.entries(on).flatMap(([k, x]) => (off && typeof off === "object" && k in off ? added(x, off[k], `${path}.${k}`) : [[`${path}.${k}`, x]]));
  }
  if (Array.isArray(on) && Array.isArray(off)) return on.flatMap((x, i) => added(x, off[i], `${path}[${i}]`));
  return [];
}

// ---------------------------------------------------------------- the modes

test("ALP-1 off (unset, empty, public=off, other surfaces only): analysis() is the unset payload, nothing read or computed", async () => {
  const unset = await run(undefined, snapshot());
  assert.equal(unset.stamp, null);
  assert.deepEqual(unset.kv.reads, [], "unset: no KV read");
  for (const mode of ["", "off", "public=off", "pm_shadow=record", "pm_shadow=on,signal_stamp=record,witness=on", "public=bogus"]) {
    const r = await run(mode, snapshot());
    assert.deepEqual(r.analysis, unset.analysis, mode);
    assert.equal(JSON.stringify(r.analysis), JSON.stringify(baseAnalysis()), mode);
    assert.deepEqual(r.kv.reads, [], `${mode}: no KV read`);
    assert.equal(r.stamp, null);
    assert.deepEqual(r.logs, []);
  }
  assert.equal(alPublicMode({}), "off", "code default off");
});

test("ALP-2 record: the payload equals off byte for byte; the fields are computed and stamped in the log", async () => {
  const off = await run(undefined, snapshot());
  const r = await run("pm_shadow=record,public=record", snapshot());
  assert.deepEqual(r.analysis, off.analysis);
  assert.equal(JSON.stringify(r.analysis), JSON.stringify(off.analysis));
  assert.deepEqual(r.kv.reads, [AL_PUBLIC_SNAPSHOT_KEY]);
  assert.deepEqual(r.stamp, { surface: "public", mode: "record", fresh: true, at_ms: AT, fields: ["structure_map.zones.volume", "structure_map.liquidity.pools", "structure_map.range.pd_pct", "structure.swing_dir", "session.orb", "amd"] });
  assert.equal(r.logs.length, 1);
  assert.match(r.logs[0], /^al_public_record \{/);
  assert.deepEqual(JSON.parse(r.logs[0].slice("al_public_record ".length)), r.stamp);
  // A stale snapshot is stamped too (fresh false, no fields), the payload still unchanged.
  const stale = await run("public=record", snapshot({ at_ms: NOW - AL_PUBLIC_FRESH_MS - 1 }));
  assert.deepEqual(stale.analysis, off.analysis);
  assert.deepEqual(stale.stamp, { surface: "public", mode: "record", fresh: false, at_ms: null, fields: [] });
});

test("ALP-3 on: R1-R6 present from a fresh snapshot, in their public shapes", async () => {
  const off = (await run(undefined, snapshot())).analysis;
  const { analysis: a, stamp } = await run("public=on", snapshot());
  assert.equal(stamp.mode, "on");
  // R1: the H1 demand zone and the 15m supply zone (a breaker on its side) are typed; the D1 zone and the 15m demand are not.
  const h1 = a.structure_map.zones.find((z) => z.chart === "H1");
  assert.deepEqual(h1.volume, { pattern: "support_confluence", formation_buy_pct: 0.81, retest_buy_pct: 1, retest_holds: true, retest_touches: 1, rel_vol_ratio: 0.98, source: "mt5" });
  assert.equal(h1.sd_confirmed, true);
  assert.deepEqual(h1.sd_sources, ["prophet_zone", "whale"], "source names only");
  const m15s = a.structure_map.zones.find((z) => z.chart === "15m" && z.side === "supply");
  assert.deepEqual(m15s.volume, { pattern: "bearish_divergence", formation_buy_pct: 0.71, retest_buy_pct: null, retest_holds: false, retest_touches: 0, rel_vol_ratio: null, source: "proxy" });
  assert.equal(m15s.sd_confirmed, false);
  assert.deepEqual(m15s.sd_sources, []);
  for (const z of a.structure_map.zones.filter((x) => x.chart === "D1" || (x.chart === "15m" && x.side === "demand"))) assert.ok(!("volume" in z) && !("sd_confirmed" in z), z.name);
  assert.deepEqual(a.structure_map.zones_by_chart.H1[0], h1, "zones_by_chart typed alike");
  // Every other key of a typed zone is as off.
  const { volume, sd_confirmed, sd_sources, ...rest } = h1;
  assert.deepEqual(rest, off.structure_map.zones.find((z) => z.chart === "H1"));
  // R2
  assert.deepEqual(a.structure_map.liquidity, { pools: [
    { kind: "PDH", side: "above", status: "intact", touches: 1, tf: "5m", price: 3851.82 },
    { kind: "EQL", side: "below", status: "reclaimed", touches: 3, swept_bars_ago: 4, tf: "1H", price: 3744.75 },
    { kind: "PWL", side: "below", status: "swept", touches: 1, swept_bars_ago: 30, tf: "1H", price: 3690.1 }
  ] });
  // R3 (clamped 0-100), 15m and H1 only.
  assert.deepEqual(a.structure_map.range["15m"], { ...off.structure_map.range["15m"], pd_pct: 74.4, location: "premium" });
  assert.deepEqual(a.structure_map.range.H1, { ...off.structure_map.range.H1, pd_pct: 100, location: "premium" });
  assert.deepEqual(a.structure_map.range.D1, off.structure_map.range.D1);
  // R4, R5
  assert.deepEqual(a.session, { orb: { london: { status: "window_over", width_class: "balanced", breakout: { way: "up", held: false, invalidated: true, bars_ago: 68 } }, new_york: { status: "ok", width_class: "compression" } } });
  assert.deepEqual(a.amd, { state: "MANIPULATION", direction: "down", since_ms: AT - 45 * 60_000 });
  // R6
  assert.deepEqual(a.structure.H1, { ...off.structure.H1, swing_dir: "up", internal_dir: "down" });
  assert.deepEqual(a.structure["15m"], { ...off.structure["15m"], internal_dir: "up" });
  assert.deepEqual(a.structure.D1, off.structure.D1);
  // Nothing else moved: removing the added keys gives off back.
  const strip = (v) => JSON.parse(JSON.stringify(v, (k, x) => (["volume", "sd_confirmed", "sd_sources", "liquidity", "pd_pct", "location", "swing_dir", "internal_dir", "session", "amd"].includes(k) ? undefined : x)));
  assert.deepEqual(strip(a), off);
  assert.deepEqual(analysisLeaks(a), [], "the analysis' own forbidden keys");
  // withAlPublic (analysis()'s step) is the same answer.
  assert.deepEqual(await withAlPublic({ SIGNAL_CACHE: kvWith(snapshot()), AL_INTEGRATION: "public=on" }, baseAnalysis(), { now: NOW }), a);
});

test("ALP-4 on: each field is absent when the snapshot lacks it", async () => {
  const off = (await run(undefined, snapshot())).analysis;
  const on = async (over) => (await run("public=on", snapshot(over))).analysis;
  let a = await on({ zones: {} });
  assert.ok(a.structure_map.zones.every((z) => !("volume" in z)), "R1 absent");
  a = await on({ zones: { H1: [{ ...snapshot().zones.H1[0], side: "supply" }] } });
  assert.ok(a.structure_map.zones.every((z) => !("volume" in z)), "R1: the other side never types a zone");
  a = await on({ zones: { H1: [{ ...snapshot().zones.H1[0], low: 3786, high: 3800 }] } });
  assert.ok(a.structure_map.zones.every((z) => !("volume" in z)), "R1: under half an overlap");
  a = await on({ pools: [] });
  assert.ok(!("liquidity" in a.structure_map), "R2 absent");
  a = await on({ pools: [{ kind: "PDH", side: "above", status: "intact", touches: 1, price: -1 }, { kind: "XYZ", side: "above", status: "intact", price: 3800 }] });
  assert.ok(!("liquidity" in a.structure_map), "R2: malformed pools dropped");
  a = await on({ range: {} });
  assert.deepEqual(a.structure_map.range, off.structure_map.range, "R3 absent");
  a = await on({ orb: null });
  assert.ok(!("session" in a), "R4 absent");
  a = await on({ orb: { london: { status: "nonsense" } } });
  assert.ok(!("session" in a), "R4: unknown status dropped");
  a = await on({ amd: null });
  assert.ok(!("amd" in a), "R5 absent");
  a = await on({ amd: { state: "NONE", direction: "flat", score: 0.9 } });
  assert.deepEqual(a.amd, { state: "NONE" }, "R5: no direction without one, never a score");
  a = await on({ trend: {} });
  assert.deepEqual(a.structure, off.structure, "R6 absent");
  // A structure chart that is not in the analysis is never created; a missing structure map adds no R1-R3.
  const bare = publicAnalysis({ price: 3795 }, { now: NOW, structure: { h1: { trend: "up", label: "HH" } } });
  const got = withAlPublicFields(bare, snapshot());
  assert.ok(!("structure_map" in got.analysis));
  assert.deepEqual(Object.keys(got.analysis.structure), ["H1"]);
  assert.deepEqual(got.fields, ["structure.swing_dir", "session.orb", "amd"]);
  // Nothing at all: the same object back.
  const none = withAlPublicFields(baseAnalysis(), snapshot({ zones: {}, pools: [], range: {}, trend: {}, orb: null, amd: null }));
  assert.deepEqual(none.fields, []);
});

test("ALP-5 on: a stale, future, absent or malformed snapshot adds nothing", async () => {
  const off = (await run(undefined, snapshot())).analysis;
  for (const [label, snap] of [
    ["stale", snapshot({ at_ms: NOW - AL_PUBLIC_FRESH_MS - 1 })],
    ["future", snapshot({ at_ms: NOW + 120_000 })],
    ["absent", undefined],
    ["other version", snapshot({ version: "v0" })],
    ["no time", snapshot({ at_ms: null })],
    ["not an object", [1, 2]]
  ]) {
    const r = await run("public=on", snap);
    assert.deepEqual(r.analysis, off, label);
    assert.equal(r.stamp.fresh, false, label);
  }
  assert.equal(freshSnapshot(snapshot({ at_ms: NOW - AL_PUBLIC_FRESH_MS }), { now: NOW }), true, "15 minutes is still fresh");
  // A KV that throws: analysis() answers as off.
  const env = { AL_INTEGRATION: "public=on", SIGNAL_CACHE: { async get() { throw new Error("kv down"); } } };
  assert.deepEqual(await withAlPublic(env, baseAnalysis(), { now: NOW }), off);
});

test("ALP-6 never public: the whole on payload has no validator, block, veto, guard, witness, boost, score, confidence, plan or action, and never the lab's name", async () => {
  const off = (await run(undefined, snapshot())).analysis;
  // A snapshot laced with everything that must never pass: the reader's whitelists drop it.
  const laced = snapshot({
    zones: { H1: [{ ...snapshot().zones.H1[0], veto_dir: 1, score: 0.9, sd_sources: ["algo_labs@60", "al_engine", "prophet_zone@15"], pattern: "support_confluence", entry: 3780, stop: 3770, tp1: 3800 }] },
    pools: [{ ...snapshot().pools[0], confidence: 0.8, boost: 2, action: "BUY" }],
    orb: { london: { status: "ok", width_class: "rotation", breakout: { way: "up", held: true, invalidated: false, bars_ago: 2, plan: { entry: 1 } }, guard: "x" } },
    amd: { state: "DISTRIBUTION", direction: "up", since_ms: AT, score: 0.95, stance: "BUY" },
    trend: { H1: { swing_dir: "up", witness: "algo labs" } },
    validators: [{ id: "x" }], hard_blocks: ["y"], veto_side: "SELL", evaluation: { action: "SELL", plan: { entry: 1, stop: 2, tp1: 3, tp2: 4 } }
  });
  for (const snap of [snapshot(), laced]) {
    const { analysis: a } = await run("public=on", snap);
    assert.deepEqual(neverPublic(a), [], JSON.stringify(neverPublic(a)));
    // SM1's own validators are as off (the surface adds none).
    assert.deepEqual(a.structure_map.zones.map((z) => z.validators), off.structure_map.zones.map((z) => z.validators));
    assert.doesNotMatch(JSON.stringify(a), /algo|"al_/i);
    assert.doesNotMatch(JSON.stringify(a), /BUY|SELL|LONG|SHORT/);
  }
  const lacedOn = (await run("public=on", laced)).analysis;
  assert.deepEqual(lacedOn.structure_map.zones.find((z) => z.chart === "H1").sd_sources, ["prophet_zone"]);
  assert.deepEqual(lacedOn.amd, { state: "DISTRIBUTION", direction: "up", since_ms: AT });
  // The walker is not vacuous.
  assert.equal(neverPublic({ amd: { score: 1 } }).length, 1);
  assert.equal(neverPublic({ x: "SELL" }).length, 1);
  assert.equal(neverPublic({ al_reading: 1 }).length, 1);
  assert.equal(neverPublic({ note: "from Algo Labs" }).length, 1);
  assert.equal(neverPublic({ structure: { H1: { internal_dir: "up" } } }).length, 0, "internal_dir is not an al_ key");
  assert.equal(neverPublic({ veto_side: null }).length, 1);
});

test("ALP-7 no prices in the new fields except the pools' levels (R2), as levels_to_watch carries", async () => {
  const off = (await run(undefined, snapshot())).analysis;
  const { analysis: a } = await run("public=on", snapshot());
  const adds = added(a, off);
  assert.ok(adds.length > 0);
  const paths = adds.map(([p]) => p);
  assert.ok(paths.includes(".structure_map.liquidity") && paths.includes(".session") && paths.includes(".amd"));
  for (const [p, v] of adds) {
    const keys = priceKeysIn(v, p).filter((k) => !/^\.structure_map\.liquidity\.pools\[\d+\]\.price$/.test(k));
    assert.deepEqual(keys, [], p);
    // Every number is a share, a percentage, a ratio, a count or a time; the pools' price is their level.
    const walk = (x, q) => {
      if (Array.isArray(x)) x.forEach((y, i) => walk(y, `${q}[${i}]`));
      else if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) walk(y, `${q}.${k}`);
      else if (typeof x === "number") {
        if (/\.pools\[\d+\]\.price$/.test(q)) assert.ok(off.structure_map.levels_to_watch.length >= 0 && x > 0, q);
        else if (/_ms$/.test(q)) assert.ok(x > 1e12, q);
        else assert.ok(x >= 0 && x <= 100, `${q}: ${x} is not a price`);
      } else if (typeof x === "string") assert.doesNotMatch(x, PRICE_LIKE, q);
    };
    walk(v, p);
  }
  // The zones' bands stay off the public fields: a typed zone's low and high are the structure map's own.
  assert.equal(a.structure_map.zones.find((z) => z.chart === "H1").low, 3778.5);
});

// ---------------------------------------------------------------- the snapshot

/** Closed 5m bars aggregated to k-bar candles (open_time, close_time, OHLC, volume). */
const agg = (bars, k) => {
  const out = [];
  for (let i = 0; i + k <= bars.length; i += k) {
    const g = bars.slice(i, i + k);
    out.push({ open_time: g[0].open_time, close_time: g.at(-1).close_time, open: g[0].open, high: Math.max(...g.map((b) => b.high)), low: Math.min(...g.map((b) => b.low)), close: g.at(-1).close, volume: g.reduce((s, b) => s + b.volume, 0), src: "mt5" });
  }
  return out;
};
const withMs = (bars) => bars.map((b) => ({ ...b, open_ms: Date.parse(b.open_time), close_ms: Date.parse(b.close_time) }));

test("ALP-8 snapshot builder on synthetic frames: R1-R6's stored shapes, closed bars only, scale-free but the bands and levels", () => {
  const bars5m = generateSynthetic5mBars(3000, 903);
  const now = Date.parse(bars5m.at(-1).close_time) + 8000;
  const b15 = agg(bars5m, 3), b1h = agg(bars5m, 12), b4h = agg(bars5m, 48);
  const frame15m = buildMarketStructureFrame(b15, { timeframe: "15m", nowMs: now, detectPatterns: false });
  const frame1h = buildMarketStructureFrame(b1h, { timeframe: "1H", nowMs: now, detectPatterns: false });
  const frame5m = buildMarketStructureFrame(bars5m.slice(-500), { timeframe: "5m", nowMs: now, detectPatterns: false });
  assert.ok(frame15m.available && frame1h.available && frame5m.available);
  const closed15m = withMs(b15);
  const ctx = {
    frame5m, frame15m, frame1h, externalSdBoxes: [{ source: "prophet_zone@60", side: "demand", low: frame1h.ob_volume_zones[0]?.low ?? 1, high: frame1h.ob_volume_zones[0]?.high ?? 2 }],
    closed5m: withMs(bars5m.slice(-300)), closed15m, closed1h: withMs(b1h.slice(-120)), raw4h: b4h, pdh: 3851.82, pdl: 3744.75, atrH1: frame1h.atr,
    amdAnalysis: { state: "MANIPULATION", direction: -1, score: 0.7, manipulation: { sweep_idx: 117 } }, amdBars: closed15m.slice(-120)
  };
  const snap = buildAlPublicSnapshot(ctx, { now, mode: "record" });
  assert.equal(snap.version, AL_PUBLIC_SNAPSHOT_VERSION);
  assert.equal(snap.at_ms, Date.parse(bars5m.at(-1).close_time));
  assert.deepEqual(Object.keys(snap), ["version", "mode", "at_ms", "written_ms", "zones", "pools", "range", "trend", "orb", "amd"]);
  // R1: the frames' order-block volume zones; the external box S/D-confirms the H1 zone it covers.
  assert.ok(snap.zones.H1?.length > 0 && snap.zones["15m"]?.length > 0);
  for (const z of [...snap.zones.H1, ...snap.zones["15m"]]) {
    assert.deepEqual(Object.keys(z), ["side", "low", "high", "pattern", "formation_buy_pct", "retest_buy_pct", "retest_holds", "retest_touches", "rel_vol_ratio", "source", "sd_confirmed", "sd_sources"]);
    assert.ok(["mt5", "proxy", "no_volume"].includes(z.source));
  }
  assert.equal(snap.zones.H1[0].sd_confirmed, true);
  assert.deepEqual(snap.zones.H1[0].sd_sources, ["prophet_zone@60"]);
  // R2-R6
  assert.ok(snap.pools.some((p) => p.kind === "PDH") && snap.pools.some((p) => p.kind === "PDL"));
  for (const p of snap.pools) assert.ok(["intact", "swept", "reclaimed"].includes(p.status) && ["above", "below"].includes(p.side), JSON.stringify(p));
  assert.ok(Object.keys(snap.range).length > 0);
  for (const r of Object.values(snap.range)) assert.ok(["premium", "equilibrium", "discount"].includes(r.location) && Number.isFinite(r.pd_pct));
  assert.ok(Object.values(snap.trend).every((t) => Object.values(t).every((d) => d === "up" || d === "down")));
  assert.deepEqual(Object.keys(snap.orb), ["london", "new_york"]);
  assert.deepEqual(snap.amd, { state: "MANIPULATION", direction: "down", since_ms: closed15m.slice(-120)[117].close_ms });
  // Its public projection is clean.
  const pub = withAlPublicFields(baseAnalysis(), { ...snap, at_ms: AT }).analysis;
  assert.deepEqual(neverPublic(pub), []);
  // Deterministic: the same context gives the same snapshot (but its write time).
  assert.deepEqual({ ...buildAlPublicSnapshot(ctx, { now: now + 1, mode: "record" }), written_ms: 0 }, { ...snap, written_ms: 0 });
  // Closed bars only: a 15m bar that has not closed by `now` changes no zone (the frame drops it).
  const frame15mFuture = buildMarketStructureFrame([...b15, { ...b15.at(-1), open_time: new Date(now).toISOString(), close_time: new Date(now + 900_000).toISOString(), high: 9999 }], { timeframe: "15m", nowMs: now, detectPatterns: false });
  assert.deepEqual(volumeZonesOf(frame15mFuture), volumeZonesOf(frame15m));
  assert.equal(buildAlPublicSnapshot({ closed5m: [] }, { now }), null, "no closed bar: no snapshot");
});

test("ALP-9 the pure parts: pool states, the opening-range width class, AMD's since, the previous week", () => {
  const bars = [{ high: 10, low: 9, close: 9.5 }, { high: 10.5, low: 9.6, close: 10.2 }, { high: 10.4, low: 9.8, close: 9.9 }];
  assert.deepEqual(levelState(11, true, bars), { status: "intact" });
  assert.deepEqual(levelState(10.1, true, bars), { status: "reclaimed", swept_bars_ago: 1 });
  assert.deepEqual(levelState(9.7, true, bars), { status: "swept", swept_bars_ago: 2 });
  assert.deepEqual(levelState(9.7, false, bars), { status: "reclaimed", swept_bars_ago: 2 });
  assert.deepEqual([orbWidthClass(1.19), orbWidthClass(1.2), orbWidthClass(2.0), orbWidthClass(2.01), orbWidthClass(null)], ["compression", "balanced", "balanced", "rotation", null]);
  assert.deepEqual(ORB_WIDTH_CLASS, { compression_below: 1.2, rotation_above: 2.0 });
  assert.deepEqual(amdOf({ state: "ACCUMULATION", direction: 0, accumulation: { start_idx: 1 } }, [{ close_ms: 1 }, { close_ms: 2 }]), { state: "ACCUMULATION", since_ms: 2 });
  assert.deepEqual(amdOf({ state: "EXPIRED", direction: 1 }, []), { state: "EXPIRED", direction: "up" });
  assert.equal(amdOf(null), null);
  // The previous trading week (Sunday 20:00 UTC to Sunday 20:00 UTC) from 4H bars, its state on this week's 1H bars.
  const wk = Date.parse("2026-12-06T20:00:00.000Z"); // this week's start
  const prev = Array.from({ length: 30 }, (_, i) => ({ open_time: new Date(wk - 7 * 86_400_000 + i * 14_400_000).toISOString(), close_time: new Date(wk - 7 * 86_400_000 + (i + 1) * 14_400_000).toISOString(), high: 110 + (i === 5 ? 5 : 0), low: 90 - (i === 9 ? 4 : 0) }));
  const now = Date.parse("2026-12-09T12:00:00.000Z");
  const h1 = [{ open_ms: wk + 3_600_000, high: 116, low: 100, close: 112 }, { open_ms: wk + 7_200_000, high: 113, low: 100, close: 111 }];
  const pools = poolsOf({ frames: {}, bars: { "1H": h1, "5m": [] }, closed4h: closed4hOf(prev, now), price: 111, now });
  assert.deepEqual(pools.filter((p) => p.kind === "PWH" || p.kind === "PWL"), [
    { kind: "PWH", side: "above", status: "reclaimed", touches: 1, swept_bars_ago: 1, tf: "1H", price: 115 },
    { kind: "PWL", side: "below", status: "intact", touches: 1, tf: "1H", price: 86 }
  ]);
  assert.deepEqual(publicPools(pools).map((p) => p.kind), ["PWH", "PWL"]);
  // orbOf on bars without a session window: each session still says its status.
  const b15 = withMs(agg(generateSynthetic5mBars(600, 7), 3));
  const o = orbOf(b15, { atrH1: 5, now: b15.at(-1).close_ms });
  assert.ok(o && Object.keys(o).every((k) => ["london", "new_york"].includes(k)));
});

test("ALP-10 the Algo Labs 5m run writes the snapshot only while the surface is not off; the reader serves it", async () => {
  const bars5m = generateSynthetic5mBars(3000, 903);
  const now = Date.parse(bars5m.at(-1).close_time) + 8000;
  const series = { "|5m": bars5m, "|15m": agg(bars5m, 3), "|1h": agg(bars5m, 12), "|4h": agg(bars5m, 48) };
  const mkKv = () => {
    const store = new Map();
    return { store, async get(k) { if (store.has(k)) return store.get(k); const s = Object.entries(series).find(([suf]) => k.endsWith(suf)); return s ? JSON.stringify(s[1]) : null; }, async put(k, v, o) { store.set(k, v); store.set(`${k}#opts`, o); } };
  };
  const offKv = mkKv();
  const offRun = await runAlgoLabsPaperCron({ SIGNAL_CACHE: offKv, ALGO_LABS_MODE: "paper", AL_INTEGRATION: "pm_shadow=record" }, { now });
  assert.ok(!offKv.store.has(AL_PUBLIC_SNAPSHOT_KEY), "off: nothing written");
  assert.ok(!("public_snapshot" in offRun));
  const paperOff = mkKv();
  await runAlgoLabsPaperCron({ SIGNAL_CACHE: paperOff, AL_INTEGRATION: "public=on" }, { now });
  assert.ok(!paperOff.store.has(AL_PUBLIC_SNAPSHOT_KEY), "ALGO_LABS_MODE off: the run does not run");
  const kv = mkKv();
  const rec = await runAlgoLabsPaperCron({ SIGNAL_CACHE: kv, ALGO_LABS_MODE: "paper", AL_INTEGRATION: "pm_shadow=record,public=record" }, { now });
  assert.deepEqual(rec.public_snapshot, { status: "written", mode: "record", at_ms: Date.parse(bars5m.at(-1).close_time) });
  const stored = JSON.parse(kv.store.get(AL_PUBLIC_SNAPSHOT_KEY));
  assert.equal(stored.version, AL_PUBLIC_SNAPSHOT_VERSION);
  assert.deepEqual(kv.store.get(`${AL_PUBLIC_SNAPSHOT_KEY}#opts`), { expirationTtl: 3600 });
  assert.equal(JSON.stringify(stored).length < 16_000, true, "compact");
  // The reader on that stored value: on adds fields; record leaves the payload as off.
  const base = baseAnalysis();
  const on = await alPublicAnalysis({ SIGNAL_CACHE: kv, AL_INTEGRATION: "public=on" }, base, { now: now + 60_000 });
  assert.ok(on.stamp.fresh && on.stamp.fields.includes("session.orb"));
  assert.deepEqual(neverPublic(on.analysis), []);
  const recRead = await alPublicAnalysis({ SIGNAL_CACHE: kv, AL_INTEGRATION: "public=record" }, base, { now: now + 60_000, log: () => {} });
  assert.deepEqual(recRead.analysis, baseAnalysis());
  // A failing KV never fails the run.
  const bad = await runAlPublicSnapshot({ AL_INTEGRATION: "public=record", SIGNAL_CACHE: { async put() { throw new Error("kv"); } } }, { now, ctx: { closed5m: withMs(bars5m.slice(-2)) } });
  assert.equal(bad.status, "failed");
  assert.deepEqual(await runAlPublicSnapshot({}, { now, ctx: null }), { status: "off" });
});

// ---------------------------------------------------------------- isolation, wiring, hashes

/** The relative static and dynamic imports of a source file, as absolute paths. */
function relImports(file) {
  const text = readFileSync(file, "utf8");
  const out = [];
  for (const m of text.matchAll(/(?:import|export)\s[^;]*?from\s+["'](\.[^"']+)["']|import\(\s*["'](\.[^"']+)["']\s*\)/g)) out.push(normalize(join(dirname(file), m[1] ?? m[2])));
  return out.map((f) => (f.endsWith(".ts") || f.endsWith(".mjs") ? f : `${f}.mjs`));
}
const reach = (from) => {
  const seen = new Set(), queue = [...from];
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    try { for (const g of relImports(f)) queue.push(g); } catch { /* a type-only or missing file */ }
  }
  return seen;
};

test("ALP-11 import isolation: the reader reaches no Algo Labs or harmonic module; only algo-labs-view imports the writer", () => {
  const src = (f) => normalize(join(ROOT, "src", f));
  assert.deepEqual(relImports(src("al-public.mjs")), [src("al-integration.mjs")]);
  for (const from of ["al-public.mjs", "public-analysis.mjs", "public-projection.mjs"]) {
    const seen = reach([src(from)]);
    for (const f of ["algo-labs-engine.mjs", "algo-structure-frame.mjs", "al-public-snapshot.mjs", "harmonic-patterns.mjs", "algo-labs-view.mjs"]) assert.ok(!seen.has(src(f)), `${from} does not reach ${f}`);
  }
  const importers = readdirSync(join(ROOT, "src")).filter((f) => /\.(mjs|ts)$/.test(f) && !f.endsWith(".d.mts") && /from\s+["']\.\/al-public-snapshot\.mjs["']/.test(read(`src/${f}`)));
  assert.deepEqual(importers, ["algo-labs-view.mjs"]);
  const readerImporters = readdirSync(join(ROOT, "src")).filter((f) => /\.(mjs|ts)$/.test(f) && !f.endsWith(".d.mts") && /from\s+["']\.\/al-public\.mjs["']/.test(read(`src/${f}`)));
  assert.deepEqual(readerImporters, ["al-public-snapshot.mjs", "index.ts"]);
  // No decision, guardrail, council, Omega, EA or mode-selector path reaches either module.
  const paths = readdirSync(join(ROOT, "src")).filter((f) => /^(decision-engine|omega|strategy-|war-room|ea-signal|position-manager|mode-).*\.mjs$/.test(f)).map(src);
  const seen = reach(paths);
  assert.ok(!seen.has(src("al-public.mjs")) && !seen.has(src("al-public-snapshot.mjs")), relative(ROOT, [...seen].find((f) => /al-public/.test(f)) ?? ""));
});

test("ALP-12 wiring: analysis() applies the surface after publicAnalysis; no new var; the hashes unchanged", () => {
  const idx = read("src/index.ts");
  assert.match(idx, /structureMap: \(read as any\)\?\.structure_map \?\? null \}\) as unknown as JsonObject;\n[^\n]*\n[^\n]*\n\s*return \(await withAlPublic\(this\.env, base\)\) as JsonObject;/);
  assert.match(idx, /import \{ withAlPublic \} from "\.\/al-public\.mjs";/);
  // AL_INTEGRATION is the only switch: neither module reads another env key.
  for (const f of ["src/al-public.mjs", "src/al-public-snapshot.mjs"]) {
    const keys = [...read(f).matchAll(/env\??\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(keys)], ["SIGNAL_CACHE"], f);
  }
  const w = read("wrangler.jsonc");
  assert.equal(parseAlIntegration(w.match(/^\s*"AL_INTEGRATION":\s*"([^"]*)"/m)?.[1]).public, "record", "wrangler records public");
  // ENGINE_CODE_HASH and ENGINE_BEHAVIOUR_HASH unchanged.
  assert.equal(crypto.createHash("sha256").update(engineCodeSource()).digest("hex"), ENGINE_CODE_HASH);
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["c4460dcd", "88a589e8"]);
  assert.ok(!/al-public/.test(engineCodeSource()));
});
