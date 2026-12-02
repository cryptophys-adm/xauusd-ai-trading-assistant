// PR-RFC2b (xauusd#798 Addendum): the Decision audit's harmonic PRZ panel fixtures (test/fixtures/nexus-harmonic-prz/*.json)
// are this seed's answers: GET /api/engine/decision bodies ({ status, enabled, decision }) whose decision is the real
// buildDecisionRecord over the real strategy (src/strategy-engine.mjs buildStrategy, src/key-level-agent.mjs,
// src/harmonic-prz-levels.mjs), slimmed to the fields the panel reads (decision_key, bar_close, stance, harmonic_prz):
//   decision-record.json  HARMONIC_PRZ_LEVEL_MODE "record" over the frozen production capture of 2026-11-20 22:00 UTC
//                         (test/fixtures/z2-capture-2026-11-20-22.mjs): its own 1H, 4H and daily bars through
//                         harmonicPrzScan (a 4H bearish Gartley PRZ_PROJECTED passes the gate: one waypoint; ten
//                         patterns fail it), the microstructure from its own 15m HUD and bars;
//   decision-on.json      "on" over the Z0 decision around 4000 (test/support/zone-types-fixture.mjs) with ON_SCAN: a 1H
//                         bullish Gartley REVERSAL_CONFIRMED under price confirmed by GMI absorption (a key level), a 4H
//                         bearish Bat D_IN_PRZ with no bearish microstructure (held), a 1H bearish Crab PRZ_PROJECTED 0.5
//                         ATR above (a waypoint and a Caution for a long), a daily bullish Shark INVALIDATED (removed), a 4H
//                         Cypher too wide (rejected), and a 15m pattern the scan never reads;
//   decision-off.json     "off": the same Z0 decision, no harmonic_prz.
// test/harmonic-prz-levels.test.mjs checks each file against this seed, byte for byte. Regenerate after a change:
//   node test/support/nexus-harmonic-prz-seed.mjs --write
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as se from "../../src/strategy-engine.mjs";
import * as de from "../../src/decision-engine.mjs";
import { gunzipJson } from "../../src/strategy-inputs.mjs";
import { harmonicPrzScan, harmonicMicroOf } from "../../src/harmonic-prz-levels.mjs";
import { CAPTURE_2026_11_20_22 } from "../fixtures/z2-capture-2026-11-20-22.mjs";
import { zoneInputs, zoneGlobal, NOW, ZONE_ENV, CLOSE } from "./zone-types-fixture.mjs";

const pat = (pattern, name, direction, state, prz, over = {}) => ({
  pattern, name, direction, state, scale_k: 3, geometry_score: 0.82, distance_to_prz_atr: 0.4,
  prz: { prz_low: prz[0], prz_high: prz[1], prz_mid: (prz[0] + prz[1]) / 2, prz_width_atr: 0.3, disjoint_projections: false }, ...over
});
/** The "on" scan around the Z0 decision's price 4000 (1H ATR about 10); the feed's scale. */
export const ON_SCAN = Object.freeze({
  "60": { status: "ok", atr: 10, patterns: [
    pat("gartley", "Gartley", 1, "REVERSAL_CONFIRMED", [3994.5, 3997.5]),
    pat("crab", "Crab", -1, "PRZ_PROJECTED", [4004, 4006], { distance_to_prz_atr: 0.5 })
  ] },
  "240": { status: "ok", atr: 20, patterns: [
    pat("bat", "Bat", -1, "D_IN_PRZ", [4019, 4022]),
    pat("cypher", "Cypher", 1, "PRZ_PROJECTED", [3960, 3990], { prz: { prz_low: 3960, prz_high: 3990, prz_mid: 3975, prz_width_atr: 1.5, disjoint_projections: false } })
  ] },
  D: { status: "ok", atr: 40, patterns: [pat("shark", "Shark", 1, "INVALIDATED", [3950, 3970])] },
  // Never read: the scan's charts are 1H, 4H and daily only.
  "15": { status: "ok", atr: 4, patterns: [pat("gartley", "Gartley", -1, "REVERSAL_CONFIRMED", [4001, 4002])] }
});
/** GMI absorption bullish (the 1H Gartley's side); no lens B sweep, no 15m CHoCH+. */
export const ON_MICRO = Object.freeze({ gmi_absorption: 1, lens_b_sweep: 0, smc_choch_plus: 0 });

const KEY = `OANDA:XAUUSD:15:${Date.parse(CLOSE) - 15 * 60_000}`;
/** The Z0 decision with `harmonicPrz` (or none): { strategy, assessment, record }. */
export function zoneRun(harmonicPrz = null, env = ZONE_ENV) {
  const inputs = { ...zoneInputs(), modes: { orbLevels: "off" }, ...(harmonicPrz ? { harmonicPrz } : {}) };
  const strategy = se.buildStrategy(inputs);
  const loaded = { inputs, strategy, global: zoneGlobal(), correlations: null, regime: "normal-trending" };
  const assessment = de.assess(loaded, { now: NOW, env });
  const record = de.buildDecisionRecord({ key: KEY, barClose: CLOSE, loaded, assessment, council: null, now: NOW, env });
  return { inputs, strategy, assessment, record };
}

/** The capture's inputs, and its harmonicPrz in `mode` from its own bars, HUD and 15m bars. */
export async function captureInputs(mode = null) {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  if (!mode) return slim;
  const charts = harmonicPrzScan({ "60": slim.h1Bars, "240": slim.h4Bars, D: slim.d1Bars }, { now: slim.now });
  const micro = harmonicMicroOf({ m15Snapshot: slim.m15Snapshot, m15Candles: slim.m15Bars, now: slim.now });
  return { ...slim, harmonicPrz: { mode, at: new Date(slim.now).toISOString(), charts, micro } };
}
const CAPTURE_CLOSE = "2026-11-20T22:00:00.000Z";
/** The capture's decision: the real assessment and record over its strategy (no council: the guardrails' fallback). */
export function captureRun(inputs, env = ZONE_ENV) {
  const strategy = se.buildStrategy(inputs);
  const loaded = { inputs, strategy, global: zoneGlobal(), correlations: null, regime: "normal-trending" };
  const assessment = de.assess(loaded, { now: inputs.now, env });
  const record = de.buildDecisionRecord({ key: `OANDA:XAUUSD:15:${Date.parse(CAPTURE_CLOSE) - 15 * 60_000}`, barClose: CAPTURE_CLOSE, loaded, assessment, council: null, now: inputs.now, env });
  return { strategy, assessment, record };
}

const body = (record) => ({ status: "ok", enabled: true, decision: { decision_key: record.decision_key, bar_close: record.bar_close, stance: record.stance, ...(record.harmonic_prz ? { harmonic_prz: record.harmonic_prz } : {}) } });

export const FILES = Object.freeze({ "decision-record.json": "record", "decision-on.json": "on", "decision-off.json": "off" });

/** The seed's answers, by FILES' values. */
export async function seedHarmonicPrz() {
  return {
    record: body(captureRun(await captureInputs("record")).record),
    on: body(zoneRun({ mode: "on", at: new Date(NOW).toISOString(), charts: ON_SCAN, micro: ON_MICRO }).record),
    off: body(zoneRun(null).record)
  };
}

if (process.argv.includes("--write")) {
  const seed = await seedHarmonicPrz();
  const dir = fileURLToPath(new URL("../fixtures/nexus-harmonic-prz/", import.meta.url));
  for (const [name, key] of Object.entries(FILES)) writeFileSync(`${dir}${name}`, `${JSON.stringify(seed[key], null, 2)}\n`);
  console.log(`wrote ${Object.keys(FILES).length} files to ${dir}`);
}
