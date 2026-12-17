// SW3 3b (src/sw3-consumers.mjs): one text binding, SW3_CONSUMERS, for the four confluence consumers (the 128-binding cap).
// A consumer's own var and an FS1 override win over the list; FS1 reads the same value the consumers read.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as sc from "../src/sw3-consumers.mjs";
import { tcConfDropMode } from "../src/tc-conf-drop.mjs";
import { tcKeyLevelMode } from "../src/tc-key-level.mjs";
import { tcStrategyMode } from "../src/tc-strategy.mjs";
import { tcPmMode } from "../src/tc-pm.mjs";
import { switchByKey, envRawOf, resolveEnvSwitch } from "../src/feature-switches.mjs";

const MODES = { TC_CONF_DROP_MODE: tcConfDropMode, TC_KEY_LEVEL_MODE: tcKeyLevelMode, TC_STRATEGY_MODE: tcStrategyMode, TC_PM_MODE: tcPmMode };
const vars = () => {
  const t = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
  return Function(`return (${t})`)().vars;
};

test("SW3C-1 the list: pairs parsed, unknown names and malformed pairs dropped; the own var wins; nothing set is off", () => {
  const env = { SW3_CONSUMERS: " conf_drop=record , key_level=ON,strategy=,bogus=on,pm" };
  assert.deepEqual(sc.sw3ConsumersOf(env), { conf_drop: "record", key_level: "on" });
  assert.deepEqual([tcConfDropMode(env), tcKeyLevelMode(env), tcStrategyMode(env), tcPmMode(env)], ["record", "on", "off", "off"]);
  assert.equal(tcPmMode({ SW3_CONSUMERS: "pm=record", TC_PM_MODE: "on" }), "on", "the own var wins");
  assert.equal(tcPmMode({ SW3_CONSUMERS: "pm=record", TC_PM_MODE: "" }), "record", "an empty own var falls back to the list");
  for (const f of Object.values(MODES)) assert.equal(f({}), "off");
});

test("SW3C-2 FS1 reads what the consumers read: envRawOf and the row's source agree with each mode reader; an override still wins", () => {
  const envs = [{}, { SW3_CONSUMERS: "conf_drop=on,key_level=record,strategy=off,pm=record" }, { SW3_CONSUMERS: "pm=record", TC_PM_MODE: "off" }, vars()];
  for (const env of envs) for (const [key, f] of Object.entries(MODES)) {
    const e = switchByKey(key);
    assert.ok(e.list, key);
    assert.equal(e.read(envRawOf(e, env)), f(env), `${key} ${JSON.stringify(env).slice(0, 60)}`);
  }
  const e = switchByKey("TC_PM_MODE");
  assert.deepEqual([resolveEnvSwitch(e, { env: { SW3_CONSUMERS: "pm=record" } }).value, resolveEnvSwitch(e, { env: { SW3_CONSUMERS: "pm=record" } }).source], ["record", "config"]);
  assert.equal(resolveEnvSwitch(e, { env: { SW3_CONSUMERS: "pm=record" }, override: { value: "off", actor: "owner", at: "2026-12-10T00:00:00Z" } }).value, "off");
});

test("SW3C-3 wrangler: every consumer at record through SW3_CONSUMERS, none of the four own vars, and the AI Worker under 128 text bindings", () => {
  const v = vars();
  for (const [key, f] of Object.entries(MODES)) { assert.equal(key in v, false, key); assert.equal(f(v), "record", key); }
  // TP_PARTIAL_1R_MODE (owner 2026-12-12: wrangler "record") was the 87th after the #1005 cleanup (86); MODEL_ARENA left with
  // its code (owner 2026-12-12, "Setuju semua", #1008); QUORUM_DISCOUNT_MODE (owner 2026-12-12, record) is the 87th again;
  // METRIC_SHADOW and METRIC_REBUTTAL left with the metric shadow arm (owner 2026-12-13): 85 vars + 2 deploy --var + 12
  // secrets = 99 of Cloudflare's 128 (test/text-binding-budget.test.mjs TB-1 and TB-3 keep the hard limit);
  // OUTCOME_SCORING_V4_MODE (owner 2026-12-13, record) is the 86th: 100 of 128; COUNCIL_SUBSTITUTE_GATE_MODE (owner
  // 2026-12-14, record) is the 87th: 101 of 128; DEBIAS_QUORUM_MODE and MODEL_BASELINE_REGULARIZED (owner 2026-12-15, on)
  // are the 88th and 89th: 103 of 128; CALENDAR_PRIMARY_MODE (owner 2026-12-16, record) is the 90th: 104 of 128; ATHENA_MODE
  // (Nexus Local, RFC #1064; owner 2026-12-17, record) is the 91st: 105 of 128.
  assert.ok(Object.keys(v).length <= 91, `vars ${Object.keys(v).length}`);
});
