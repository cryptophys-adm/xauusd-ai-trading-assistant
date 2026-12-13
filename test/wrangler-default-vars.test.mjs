// Text-binding cleanup (owner 2026-12-12 "setuju"): 26 AI Worker vars left out of wrangler.jsonc with no behaviour
// change. Three had no code reader; 23 were set to the value their reader already takes when the var is unset.
// The proof: for every removed key, the effective value with today's wrangler value (hard-coded below) and with the var
// unset is the same, read through the run's own path: withFeatureSwitches + the code accessor for the FS1 rows, the
// reader itself for the others.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { wranglerVars } from "./support/zone-aim-inert.mjs";
import { withFeatureSwitches, resetFeatureSwitchMemoForTests } from "../src/feature-switch-store.mjs";
import { FEATURE_SWITCH_OVERRIDE_KEY, switchByKey, readSwitch } from "../src/feature-switches.mjs";
import { zoneAheadMode, keyLevelZoneTypesMode, zoneAimTpMode } from "../src/zone-types.mjs";
import { zoneReadingsMode } from "../src/zone-readings.mjs";
import { entryZoneMode, tp1KeyZoneMode } from "../src/strategy-engine.mjs";
import { chartPatternsMode } from "../src/projection-agent.mjs";
import { amdGuardScope } from "../src/amd-guard.mjs";
import { agentPolicyMode, strategyExecutionEnabled } from "../src/strategy-agents.mjs";
import { modeShadowEvidence } from "../src/mode-shadow.mjs";
import { liquidityWitnessEnabled, heartbeatMinutes } from "../src/decision-engine.mjs";
import { lensRoomLine, lensLevelReadings } from "../src/lens-steps.mjs";
import { cmcShadowMode } from "../src/cmc-usdt-shadow.mjs";
import { eaSignalTailMode } from "../src/ea-signal.mjs";
import { patternHorizonMode } from "../src/pattern-calibration.mjs";
import { publicManagedSource } from "../src/public-track-record.mjs";
import { intelViewsOn } from "../src/intel-memo.mjs";

const ROOT = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, ROOT), "utf8");

/** wrangler.jsonc's values on main 39204f9e before the cleanup. */
const DEAD = Object.freeze({ MULTI_AGENT_MAX_CALLS_PER_HOUR: "20", LIVE_ROOM_MAX_CALLS_PER_HOUR: "48", CALENDAR_SOURCE: "mt5" });
const FS1 = Object.freeze({
  ZONE_AHEAD_MODE: ["trend", (e) => zoneAheadMode({ ZONE_PRIORITY: "on", ...e })],
  KEY_LEVEL_ZONE_TYPES: ["on", (e) => keyLevelZoneTypesMode(e)],
  ZONE_AIM_TP: ["label", (e) => zoneAimTpMode(e)],
  ZONE_READINGS: ["on", (e) => zoneReadingsMode(e)],
  ENTRY_ZONE_MODE: ["edge", (e) => entryZoneMode(e)],
  TP1_KEY_ZONE_MODE: ["on", (e) => tp1KeyZoneMode(e)],
  CHART_PATTERNS_MODE: ["on", (e) => chartPatternsMode(e)],
  AMD_GUARD_SCOPE: ["all", (e) => amdGuardScope(e)],
  AGENT_POLICY_MODE: ["record", (e) => agentPolicyMode(e)],
  MODE_SHADOW_EVIDENCE: ["on", (e) => modeShadowEvidence(e)],
  LIQUIDITY_WITNESS: ["on", (e) => (liquidityWitnessEnabled(e) ? "on" : "off")],
  LENS_ROOM_LINE: ["conditions", (e) => lensRoomLine(e)],
  LENS_LEVEL_READINGS: ["on", (e) => lensLevelReadings(e)],
});
const OTHER = Object.freeze({
  STRATEGY_EXECUTION: ["on", (e) => (strategyExecutionEnabled(e) ? "on" : "off")],
  CMC_USDT_SHADOW: ["on", (e) => cmcShadowMode(e)],
  EA_SIGNAL_TAIL: ["on", (e) => eaSignalTailMode(e)],
  PATTERN_HORIZON_MODE: ["on", (e) => patternHorizonMode(e)],
  PUBLIC_MANAGED_SOURCE: ["v3", (e) => publicManagedSource(e)],
  INTEL_VIEWS: ["on", (e) => (intelViewsOn(e) ? "on" : "off")],
  DECISION_TELEGRAM_HEARTBEAT_MINUTES: ["60", (e) => String(heartbeatMinutes(e))],
});
/** Read inline (no exported accessor): `Number(env.KEY ?? n)` in one module each. */
const INLINE = Object.freeze({
  TF_THREADS_MAX_CALLS_PER_HOUR: ["140", "src/timeframe-threads.mjs"],
  MACRO_ROOM_MAX_CALLS_PER_HOUR: ["30", "src/macro-room.mjs"],
  NEWS_DAILY_MAX_CALLS_PER_HOUR: ["6", "src/news-daily.mjs"],
});
const REMOVED = [...Object.keys(DEAD), ...Object.keys(FS1), ...Object.keys(OTHER), ...Object.keys(INLINE)];

const kvOf = (overrides = null) => ({ get: async (k) => (k === FEATURE_SWITCH_OVERRIDE_KEY && overrides ? JSON.stringify(overrides) : null) });
async function resolved(env) {
  resetFeatureSwitchMemoForTests();
  return withFeatureSwitches(env, { now: Date.parse("2026-12-12T17:00:00Z") });
}

/** Every source file a Worker, bridge or tool runs (no tests, docs or dependencies). */
function sourceFiles() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (["node_modules", ".git", "test", "docs", "fixtures"].includes(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(m?js|ts|py|mq5|mqh)$/.test(name)) out.push(p);
    }
  };
  walk(new URL(".", ROOT).pathname);
  return out;
}

test("WDV-1 wrangler: the 26 keys are not set (top-level vars), 26 fewer text bindings; previews still turn the CMC shadow off", () => {
  const vars = wranglerVars(new URL("wrangler.jsonc", ROOT));
  assert.equal(REMOVED.length, 26);
  for (const k of REMOVED) assert.equal(k in vars, false, k);
  const w = read("wrangler.jsonc");
  assert.match(w.slice(w.indexOf('"previews"')), /"CMC_USDT_SHADOW": "off"/, "previews keep their own off");
});

test("WDV-2 the three without a reader: no source file reads them (a comment or the Env type is not a reader)", () => {
  for (const file of sourceFiles()) {
    const text = readFileSync(file, "utf8");
    for (const k of Object.keys(DEAD)) assert.doesNotMatch(text, new RegExp(`env\\??\\.${k}\\b|\\[["']${k}["']\\]`), `${k} read in ${file}`);
  }
  assert.doesNotMatch(read("src/index.ts"), /MULTI_AGENT_MAX_CALLS_PER_HOUR|LIVE_ROOM_MAX_CALLS_PER_HOUR/, "the dead Env lines are gone");
});

test("WDV-3 FS1 rows: withFeatureSwitches + the code accessor give the same value with today's wrangler value and unset; an owner override still wins either way", async () => {
  const base = wranglerVars(new URL("wrangler.jsonc", ROOT));
  for (const [k, [old, accessor]] of Object.entries(FS1)) {
    const e = switchByKey(k);
    assert.equal(e.config_value, null, `${k}: no wrangler value`);
    assert.equal(e.default_value, old, `${k}: the code default is the old wrangler value`);
    const before = await resolved({ ...base, [k]: old, SIGNAL_CACHE: kvOf() });
    const after = await resolved({ ...base, SIGNAL_CACHE: kvOf() });
    assert.equal(accessor(after), accessor(before), k);
    assert.equal(accessor(after), old, k);
    assert.deepEqual(readSwitch(e, after[k]), readSwitch(e, before[k]), `${k}: the panel value`);
    // An owner override (the row's other value) reaches the code the same way with or without the wrangler var.
    const other = Array.isArray(e.values) ? e.values.find((v) => v !== old) : null;
    if (other == null) continue;
    const ov = { [k]: { value: other, actor: "owner", at: "2026-12-12T17:00:00.000Z" } };
    const b2 = await resolved({ ...base, [k]: old, SIGNAL_CACHE: kvOf(ov) });
    const a2 = await resolved({ ...base, SIGNAL_CACHE: kvOf(ov) });
    assert.equal(accessor(a2), accessor(b2), `${k} under an override`);
  }
});

test("WDV-4 the other readers: each resolves today's wrangler value and unset to the same value", () => {
  const base = wranglerVars(new URL("wrangler.jsonc", ROOT));
  for (const [k, [old, reader]] of Object.entries(OTHER)) {
    assert.equal(reader({ ...base }), reader({ ...base, [k]: old }), k);
    assert.equal(reader({ ...base }), old, k);
  }
  for (const [k, [old, file]] of Object.entries(INLINE)) {
    const src = read(file);
    const m = src.match(new RegExp(`Number\\(env\\??\\.${k} \\?\\? (\\d+)\\)`));
    assert.ok(m, `${k}: one inline reader in ${file}`);
    assert.equal(m[1], old, `${k}: its default is the old wrangler value`);
    // the only reader: no other source file reads it
    const readers = sourceFiles().filter((f) => new RegExp(`env\\??\\.${k}\\b`).test(readFileSync(f, "utf8")));
    assert.deepEqual(readers.map((f) => f.replace(new URL(".", ROOT).pathname, "")), [file], k);
  }
  // the exported readers are the only readers of their key too
  for (const k of Object.keys(OTHER)) {
    const readers = sourceFiles().filter((f) => new RegExp(`env\\??\\.${k}\\b`).test(readFileSync(f, "utf8")));
    assert.equal(readers.length, 1, `${k}: ${readers.join(", ")}`);
  }
});
