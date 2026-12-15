// Gating phase 2 (owner "Ok fase 2", relayed by the orchestrator 2026-12-02; the proposal phase2-proposal.md), PR-G2.1:
// FS1 rows for SQUEEZE_GUARD and RANGE_CELL_GATE (emergency stops; SQUEEZE_GUARD restarts the mode evidence),
// BLACKOUT_BEFORE_MINUTES / BLACKOUT_AFTER_MINUTES (the number row type) and COUNCIL_SKIP_BLOCKED, on the existing
// override store. The defaults are today's values, so without an override every reader answers as before. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { switchByKey, readSwitch, envForm, normalizeValue, validOverride, switchRow, FEATURE_SWITCH_OVERRIDE_KEY } from "../src/feature-switches.mjs";
import { withFeatureSwitches, resetFeatureSwitchMemoForTests } from "../src/feature-switch-store.mjs";
import { squeezeGuardEnabled, SQUEEZE_OFF_RULE } from "../src/strategy-engine.mjs";
import { squeezeGuardEnabled as deSqueeze, councilSkipBlockedEnabled } from "../src/decision-engine.mjs";
import { blackoutWindow, blackoutBeforeMinutes, blackoutAfterMinutes, rangeCellGateMode, BLACKOUT_DEFAULTS } from "../src/ea-signal.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { configPart } from "../src/gating-view.mjs";
import { wranglerVars } from "./support/zone-aim-inert.mjs";

const VARS = Object.freeze(wranglerVars(new URL("../wrangler.jsonc", import.meta.url)));
const KEYS = ["SQUEEZE_GUARD", "RANGE_CELL_GATE", "COUNCIL_SKIP_BLOCKED", "BLACKOUT_BEFORE_MINUTES", "BLACKOUT_AFTER_MINUTES"];

function kvStore(doc = null) {
  const m = new Map(doc ? [[FEATURE_SWITCH_OVERRIDE_KEY, JSON.stringify(doc)]] : []);
  return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } };
}
const override = (value) => ({ value, actor: "owner", at: "2026-12-02T20:00:00.000Z" });

test("G21-1 the five rows: groups, flags, values and defaults; the number rows list every step", () => {
  for (const k of KEYS) assert.ok(switchByKey(k), k);
  const sq = switchByKey("SQUEEZE_GUARD"), cell = switchByKey("RANGE_CELL_GATE"), skip = switchByKey("COUNCIL_SKIP_BLOCKED");
  const before = switchByKey("BLACKOUT_BEFORE_MINUTES"), after = switchByKey("BLACKOUT_AFTER_MINUTES");
  assert.deepEqual([sq.group, sq.emergency_stop, sq.restarts_mode_evidence, sq.era_switch, sq.default_value, [...sq.values]], ["plans", true, true, false, "on", ["on", "off"]]);
  assert.deepEqual([cell.group, cell.emergency_stop, cell.restarts_mode_evidence, cell.era_switch, cell.default_value], ["plans", true, false, false, "on"]);
  assert.deepEqual([skip.group, skip.emergency_stop, skip.restarts_mode_evidence, skip.default_value, skip.config_value], ["agents", false, false, "off", "on"]);
  assert.deepEqual({ ...before.number }, { min: 30, max: 240, step: 15, unit: "minutes" });
  assert.deepEqual([...before.values], ["30", "45", "60", "75", "90", "105", "120", "135", "150", "165", "180", "195", "210", "225", "240"]);
  assert.deepEqual({ ...after.number }, { min: 0, max: 90, step: 15, unit: "minutes" });
  assert.deepEqual([...after.values], ["0", "15", "30", "45", "60", "75", "90"]);
  for (const e of [before, after]) assert.equal(e.emergency_stop || e.restarts_mode_evidence || e.era_switch, false, e.key);
  // Defaults: today's values, the accessors' own.
  assert.deepEqual([before.default_value, after.default_value], [String(BLACKOUT_DEFAULTS.before), String(BLACKOUT_DEFAULTS.after)]);
  assert.deepEqual([BLACKOUT_DEFAULTS.before, BLACKOUT_DEFAULTS.after], [120, 30]);
  // The config: only COUNCIL_SKIP_BLOCKED is set in wrangler.jsonc.
  for (const k of KEYS) assert.deepEqual(switchByKey(k).config_value, k in VARS ? readSwitch(switchByKey(k), VARS[k]) : null, k);
  assert.equal(VARS.COUNCIL_SKIP_BLOCKED, "on");
  // The payload: the number rows carry `number`, the others do not.
  assert.deepEqual(switchRow(before, { value: "120", source: "default" }).number, { min: 30, max: 240, step: 15, unit: "minutes" });
  assert.equal("number" in switchRow(sq, { value: "on", source: "default" }), false);
});

test("G21-2 without an override every reader answers as before (byte-equal decisions): the env itself, today's literals", async () => {
  const env = { ...VARS };
  const bare = { ...env, SIGNAL_CACHE: kvStore() };
  resetFeatureSwitchMemoForTests();
  assert.equal(await withFeatureSwitches(bare, { now: 1 }), bare, "no override: env itself, not a copy");
  assert.equal(squeezeGuardEnabled(env), true);
  assert.equal(deSqueeze, squeezeGuardEnabled, "decision-engine re-exports the one reader");
  assert.equal(rangeCellGateMode(env), "on");
  assert.equal(councilSkipBlockedEnabled(env), true, "wrangler's on");
  assert.deepEqual(blackoutWindow(env), { beforeMs: 120 * 60_000, afterMs: 30 * 60_000 });
  assert.deepEqual(blackoutWindow({}), { beforeMs: 120 * 60_000, afterMs: 30 * 60_000 }, "a bare env too");
  // The rule version is unchanged while the squeeze guard is on (its token only appears when off).
  assert.ok(!ruleVersionOf(env).includes("squeeze"), ruleVersionOf(env));
  assert.equal(ruleVersionOf(env), ruleVersionOf({ ...env, SQUEEZE_GUARD: "on" }));
  // The Gating view's config part reads the same accessors.
  const cfg = configPart(env);
  assert.deepEqual([cfg.SQUEEZE_GUARD, cfg.RANGE_CELL_GATE, cfg.COUNCIL_SKIP_BLOCKED, cfg.BLACKOUT_BEFORE_MINUTES, cfg.BLACKOUT_AFTER_MINUTES], ["on", "on", "on", 120, 30]);
});

test("G21-3 SQUEEZE_GUARD off restarts the mode evidence (rule_version + squeeze_guard:off); on adds nothing", () => {
  assert.equal(SQUEEZE_OFF_RULE, "squeeze_guard:off");
  const on = ruleVersionOf({ ...VARS }), off = ruleVersionOf({ ...VARS, SQUEEZE_GUARD: "off" });
  // SW1 / SW1b (owner "Restart"): every version ends with the witness rule's token, after the switches' own. The squeeze
  // token sits in its own place among them, before DEBIAS_QUORUM_MODE's (live "on", owner 2026-12-15).
  assert.equal(on, "tp1_kz:on+zone_ahead@1+debias_quorum@2+witness_rule@sw2");
  assert.equal(off, "tp1_kz:on+zone_ahead@1+squeeze_guard:off+debias_quorum@2+witness_rule@sw2");
  assert.equal(off.replace("+squeeze_guard:off", ""), on, "off adds the squeeze token and nothing else");
  assert.equal(ruleVersionOf({ SQUEEZE_GUARD: "OFF" }), "tp1_kz:on+squeeze_guard:off+witness_rule@sw2");
  assert.equal(ruleVersionOf({}), "tp1_kz:on+witness_rule@sw2");
});

test("G21-4 the owner's overrides reach every reader through the run's env copy; env itself is never written", async () => {
  const env = { ...VARS, SIGNAL_CACHE: kvStore({
    SQUEEZE_GUARD: override("off"), RANGE_CELL_GATE: override("off"), COUNCIL_SKIP_BLOCKED: override("off"),
    BLACKOUT_BEFORE_MINUTES: override("60"), BLACKOUT_AFTER_MINUTES: override("0")
  }) };
  resetFeatureSwitchMemoForTests();
  const run = await withFeatureSwitches(env, { now: 1 });
  assert.notEqual(run, env);
  assert.deepEqual([squeezeGuardEnabled(run), rangeCellGateMode(run), councilSkipBlockedEnabled(run)], [false, "off", false]);
  assert.deepEqual(blackoutWindow(run), { beforeMs: 60 * 60_000, afterMs: 0 }, "an explicit 0 after is no window");
  assert.equal(ruleVersionOf(run), "tp1_kz:on+zone_ahead@1+squeeze_guard:off+debias_quorum@2+witness_rule@sw2");
  assert.deepEqual([env.SQUEEZE_GUARD, env.BLACKOUT_AFTER_MINUTES], [undefined, undefined], "env untouched");
  resetFeatureSwitchMemoForTests();
});

test("G21-5 the number rows accept only their steps; the env form is the number as text and reads back", () => {
  const before = switchByKey("BLACKOUT_BEFORE_MINUTES"), after = switchByKey("BLACKOUT_AFTER_MINUTES");
  assert.deepEqual(normalizeValue(before, 45), { value: "45" });
  assert.deepEqual(normalizeValue(before, "240"), { value: "240" });
  for (const bad of [37, 15, 255, "abc", null, "", -15]) assert.deepEqual(normalizeValue(before, bad), { error: "invalid_value" }, String(bad));
  assert.deepEqual(normalizeValue(after, 0), { value: "0" });
  assert.deepEqual(normalizeValue(after, 105), { error: "invalid_value" });
  for (const e of [before, after]) for (const v of e.values) {
    assert.equal(envForm(e, v), v);
    assert.equal(validOverride(e, { value: v }), true, `${e.key} ${v}`);
    const minutes = e.key === "BLACKOUT_BEFORE_MINUTES" ? blackoutBeforeMinutes({ [e.key]: v }) : blackoutAfterMinutes({ [e.key]: v });
    assert.equal(String(minutes), v);
  }
  assert.equal(validOverride(before, { value: "137" }), false, "off the grid: never stored, so ignored");
  // The accessor's rule: unset or empty is the default; 0 is 0; BLACKOUT_MINUTES still sets both sides.
  assert.deepEqual([blackoutAfterMinutes({}), blackoutAfterMinutes({ BLACKOUT_AFTER_MINUTES: "" }), blackoutAfterMinutes({ BLACKOUT_AFTER_MINUTES: "0" })], [30, 30, 0]);
  assert.deepEqual(blackoutWindow({ BLACKOUT_MINUTES: "45", BLACKOUT_BEFORE_MINUTES: "240" }), { beforeMs: 45 * 60_000, afterMs: 45 * 60_000 });
});

test("G21-6 RANGE_CELL_GATE: eaSignal's inline read (hashed, ENGINE_CODE, unchanged) and rangeCellGateMode apply one rule", () => {
  const ea = readFileSync(new URL("../src/ea-signal.mjs", import.meta.url), "utf8");
  const inline = 'String(env?.RANGE_CELL_GATE ?? "on").trim().toLowerCase() === "off"';
  assert.ok(ea.includes(`const celled = ${inline} ? ranged : applyCellGate(ranged, await cellGateInputs(env, { now }));`), "eaSignal's line as on main");
  // CGE2: the accessor adds "trend" (which the inline read, like any value but "off", sends through applyCellGate).
  assert.ok(ea.includes('const v = String(env?.RANGE_CELL_GATE ?? "on").trim().toLowerCase();\n  return v === "off" ? "off" : v === "trend" ? "trend" : "on";'), "the accessor's rule is the same expression");
  // Both see the run's env copy (withFeatureSwitches at every entry point), so an override reaches the signal.
  for (const raw of [undefined, null, "", "on", "off", " OFF ", "Off", "bogus", "trend", " Trend "]) {
    const env = raw === undefined ? {} : { RANGE_CELL_GATE: raw };
    const inlineOff = String(env?.RANGE_CELL_GATE ?? "on").trim().toLowerCase() === "off";
    assert.equal(rangeCellGateMode(env) === "off", inlineOff, String(raw));
    assert.equal(rangeCellGateMode(env), inlineOff ? "off" : String(raw ?? "").trim().toLowerCase() === "trend" ? "trend" : "on", String(raw));
  }
});
