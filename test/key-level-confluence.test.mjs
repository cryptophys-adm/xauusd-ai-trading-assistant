// SMC/ICT confluence (src/key-level-confluence.mjs; owner 2026-12-04: "yang diminta itu hanya tampilkan key level di omega
// yang titiknya bertemu dengan smc/ict ..." and "cta post juga pakai filter supply/demmand yang bertemu smc/ict"): one
// pure selection for the Omega chart (GET /api/conclusion/global's key_level_confluence) and the public analysis CTA
// posts. Display and public only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { keyLevelConfluence, keyLevelConfluenceOf, smcIctZonesOf, smcTag, ZONE_SET, NO_CONFLUENCE_NOTE } from "../src/key-level-confluence.mjs";
import { publicAnalysis, analysisLeaks } from "../src/public-analysis.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, engineCodeSource, sha256Hex } from "../src/ledger-omega4.mjs";

const cand = (low, high, role = "support", strength = "medium") => ({ low, high, price: (low + high) / 2, role, strength, candidate: true, sources: 3, label: `zone ${low}`, members: [] });
const smc = (low, high, tf, basis, freshness = "fresh", side = "demand") => ({ low, high, tf, basis, side, ds: { freshness } });

test("KC-1 overlap, no overlap, adjacent: a candidate is kept when its band meets an SMC/ICT zone (touching edges meet), with the basis, chart and side of the highest-timeframe zone it meets, every tag, and worn when any is", () => {
  const k = { price: 100, candidates: [cand(90, 92), cand(95, 96), cand(103, 104, "resistance"), cand(110, 111, "resistance"), { low: "x", high: 1 }] };
  const zones = [smc(91, 91.5, "1H", "ob"), smc(96, 97, "4H", "fvg", "worn"), smc(105, 106, "15m", "breaker", "fresh", "supply")];
  const out = keyLevelConfluence(k, zones);
  // 90-92 overlaps the 1H OB; 95-96 touches the 4H FVG at 96; 103-104 and 110-111 meet nothing; the malformed one drops.
  assert.deepEqual(out.map((z) => [z.low, z.high, z.basis, z.tf, z.side, z.tags, z.worn]), [
    [95, 96, "fvg", "4H", "demand", ["4H FVG"], true],
    [90, 92, "ob", "1H", "demand", ["1H OB"], false]
  ]);
  assert.deepEqual(keyLevelConfluence(k, [smc(200, 201, "1D", "ob")]), [], "no overlap: nothing");
  assert.deepEqual(keyLevelConfluence(k, []), []);
  assert.deepEqual(keyLevelConfluence(null, zones), []);
  // Several zones: the highest timeframe's basis; every tag, highest first.
  const many = keyLevelConfluence({ price: 100, candidates: [cand(90, 95)] }, [smc(90, 91, "15m", "ob"), smc(94, 96, "1D", "fvg", "fresh", "supply")]);
  assert.deepEqual([many[0].basis, many[0].tf, many[0].side, many[0].tags], ["fvg", "1D", "supply", ["1D FVG", "15m OB"]]);
  assert.equal(smcTag({ tf: "15m", basis: "breaker" }), "15m breaker");
  assert.equal(smcTag({ basis: "sd_confirmed" }), "OB+SD");
});

test("KC-2 merge: same-role bands that meet become one (lowest low to highest high, the stronger strength, tags joined, the highest-timeframe basis); other roles stay apart; highest first", () => {
  const k = { price: 100, candidates: [cand(90, 92, "support", "medium"), cand(91.5, 93, "support", "strong"), cand(93, 94, "support"), cand(92, 93, "resistance")] };
  const out = keyLevelConfluence(k, [smc(90, 91, "15m", "ob"), smc(92.5, 94, "4H", "fvg")]);
  const sup = out.filter((z) => z.role === "support");
  assert.equal(sup.length, 1, "90-92, 91.5-93 and 93-94 (adjacent at 93) chain into one band");
  assert.deepEqual([sup[0].low, sup[0].high, sup[0].strength, sup[0].merged, sup[0].basis, sup[0].tf], [90, 94, "strong", 3, "fvg", "4H"]);
  assert.deepEqual([...sup[0].tags].sort(), ["15m OB", "4H FVG"]);
  assert.equal(out.filter((z) => z.role === "resistance").length, 1, "a resistance band over the support band is not merged into it");
  assert.ok(out.every((z, i) => i === 0 || out[i - 1].high >= z.high));
});

test("KC-3 the sources: KEY_LEVEL_SET record's reading, smc_ict's live set; none under all; the API's key_level_confluence and its note", () => {
  const key_levels = { price: 100, candidates: [cand(90, 92), cand(103, 104, "resistance")] };
  const record = { key_levels, key_level_set: { mode: "record", reading: { zones: [smc(91, 91.5, "1H", "ob")] } } };
  assert.equal(smcIctZonesOf(record).length, 1);
  const live = { key_levels: { ...key_levels, key_level_set: "smc_ict", zones: [smc(103, 104, "4H", "breaker", "worn", "supply")] } };
  assert.equal(smcIctZonesOf(live).length, 1);
  assert.equal(smcIctZonesOf({ key_levels }), null, "all: none");
  const c = keyLevelConfluenceOf(record);
  assert.deepEqual([c.zone_set, c.zones.length, c.note], [ZONE_SET, 1, null]);
  assert.equal(ZONE_SET, "smc_ict_confluence");
  // An empty reading: no zone, the note.
  assert.deepEqual(keyLevelConfluenceOf({ key_levels, key_level_set: { mode: "record", reading: { zones: [] } } }).note, NO_CONFLUENCE_NOTE);
  assert.equal(keyLevelConfluenceOf({ key_levels }), null);
  assert.equal(keyLevelConfluenceOf(null), null);
});

test("KC-4 the public analysis: record + reading → the confluence with zone_set (basis, tf, side, worn); smc_ict keeps key_level_set and liquidity_targets; all is byte-identical to before; nothing private", () => {
  const key_levels = { price: 100, atr_h1: 4, candidates: [cand(90, 92), cand(95, 96), cand(103, 104, "resistance")], patterns: [] };
  // all: no SMC/ICT zones; the output is today's (every candidate, no zone_set), with or without the option.
  const today = publicAnalysis(key_levels, { now: 0 });
  assert.equal(JSON.stringify(publicAnalysis(key_levels, { now: 0, smcZones: undefined })), JSON.stringify(today));
  assert.equal(today.zones.length, 3);
  assert.equal("zone_set" in today, false);
  // record + reading: only the candidates that meet; worn marked only when worn.
  const rec = publicAnalysis(key_levels, { now: 0, smcZones: [smc(91, 91.5, "1H", "ob"), smc(96, 97, "4H", "fvg", "worn")] });
  assert.equal(rec.zone_set, ZONE_SET);
  assert.deepEqual(rec.zones.map((z) => [z.role, z.low, z.high, z.basis, z.tf, z.side, z.worn]), [["demand", 95, 96, "fvg", "4H", "demand", true], ["demand", 90, 92, "ob", "1H", "demand", undefined]]);
  assert.equal("key_level_set" in rec, false);
  assert.deepEqual(analysisLeaks(rec), []);
  // An empty reading: no zones, zone_set still says what they are.
  const none = publicAnalysis(key_levels, { now: 0, smcZones: [] });
  assert.deepEqual([none.zones, none.zone_set], [[], ZONE_SET]);
  // smc_ict: the live set is the SMC/ICT set (the reading marks it); the shape keeps key_level_set and liquidity_targets.
  const smcLive = { ...key_levels, key_level_set: "smc_ict", candidates: [{ ...cand(90, 92), basis: "ob", tf: "1H", side: "demand", ds: { freshness: "fresh" } }, { ...cand(91, 93), basis: "fvg", tf: "15m", side: "demand", ds: { freshness: "fresh" } }], liquidity_targets: [{ kind: "PDH", low: 110, high: 110, tf: "1D", side: "above" }] };
  smcLive.zones = smcLive.candidates;
  const s = publicAnalysis(smcLive, { now: 0 });
  assert.deepEqual([s.zone_set, s.key_level_set, s.liquidity_targets.length], [ZONE_SET, "smc_ict", 1]);
  assert.equal(s.zones.length, 1, "the two overlapping SMC/ICT supports merge into one band");
  assert.deepEqual([s.zones[0].basis, s.zones[0].tf], ["ob", "1H"]);
  assert.deepEqual(analysisLeaks(s), []);
  for (const z of [...rec.zones, ...s.zones]) assert.deepEqual(Object.keys(z).filter((key) => !["role", "low", "high", "strength", "sources", "metrics", "basis", "tf", "side", "worn"].includes(key)), []);
});

test("KC-5 wiring: GET /api/conclusion/global adds key_level_confluence beside the strategy; PublicProjection.analysis passes the strategy's SMC/ICT zones; no decision path reads it; the engine hashes stand", async () => {
  const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(index, /key_level_confluence: confluence/);
  assert.match(index, /const smcZones = smcIctZonesOf\(\(read as any\)\?\.strategy \?\? null\)/);
  // Since KEY_LEVEL_SET smc_ict_confluence the strategy builds its zones from it (only under that mode; KCE tests);
  // the decision, the EA signal, Omega and the gates still read only the strategy's key_levels.
  for (const f of ["decision-engine", "strategy-agents", "ea-signal", "omega-engine", "pre-council-gates"]) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${f}.mjs`, import.meta.url), "utf8"), /from "\.\/key-level-confluence\.mjs"/, f);
  }
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH, "e240305dbe396d20e05e8793fd0c69df0edfcda7afb5acf8bcae2e8ab195672c");
  assert.equal(ENGINE_BEHAVIOUR_HASH, "88a589e820943866a54e652970583c3415fc877a403dd4239b5977b1b7b519a4");
});

test("KC-6 zones_by_chart (CTA's hourly maps) under record: each chart's listed zones that meet SMC/ICT, with basis, tf, side and worn; [] when none meet; smc_ict and all as before", () => {
  const key_levels = { price: 100, atr_h1: 4, candidates: [cand(90, 92)], patterns: [] };
  const charts = {
    zones: {
      H1: [cand(90, 92), { ...cand(95, 96), candidate: false, sources: 2 }, { ...cand(103, 104, "resistance"), candidate: false, sources: 1 }],
      H4: [cand(120, 121, "resistance")],
      D1: []
    },
    closed: { H1: "2026-12-04T14:00:00.000Z", H4: "2026-12-04T12:00:00.000Z", D1: null }
  };
  const smcZones = [smc(91, 91.5, "1H", "ob"), smc(96, 97, "4H", "fvg", "worn"), smc(103, 104, "15m", "breaker", "fresh", "supply")];
  const rec = publicAnalysis(key_levels, { now: 0, charts, smcZones });
  // H1: 90-92 meets the 1H OB, 95-96 (2 sources) touches the 4H FVG; 103-104 meets a breaker but has 1 source, so it was
  // never listed on the map and stays out.
  assert.deepEqual(rec.zones_by_chart.H1.map((z) => [z.low, z.high, z.basis, z.tf, z.side, z.worn, z.candidate]), [
    [95, 96, "fvg", "4H", "demand", true, false],
    [90, 92, "ob", "1H", "demand", undefined, true]
  ]);
  assert.deepEqual(rec.zones_by_chart.H4, [], "a chart whose zones meet nothing: empty");
  assert.deepEqual(rec.zones_by_chart.D1, []);
  assert.deepEqual(rec.closed, { H1: "2026-12-04T14:00:00.000Z", H4: "2026-12-04T12:00:00.000Z", D1: null });
  assert.deepEqual(analysisLeaks(rec), []);
  // all: byte-identical to before (no smcZones).
  const today = publicAnalysis(key_levels, { now: 0, charts });
  assert.equal(today.zones_by_chart.H1.length, 2, "today: the two listed zones, unfiltered");
  assert.equal(JSON.stringify(publicAnalysis(key_levels, { now: 0, charts, smcZones: undefined })), JSON.stringify(today));
  assert.ok(today.zones_by_chart.H1.every((z) => !("basis" in z) && !("worn" in z)));
  // smc_ict: the charts' zones are already the SMC/ICT set; zones_by_chart is as before even with smcZones passed.
  const live = { ...key_levels, key_level_set: "smc_ict", zones: key_levels.candidates };
  assert.equal(JSON.stringify(publicAnalysis(live, { now: 0, charts, smcZones: live.zones }).zones_by_chart), JSON.stringify(publicAnalysis(live, { now: 0, charts }).zones_by_chart));
});
