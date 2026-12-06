// Gating phase 2, PR-G2.6: the owner's strategy veto list (FS1 STRATEGY_VETOES_OFF, an emergency stop). Synthetic only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { STRATEGY_VETO_IDS, vetoesOff, vetoesOffRuleToken, riskChecks } from "../src/strategy-engine.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { GATING_FS1_CONTROLS, GATING_FS1_READ_ONLY } from "../src/gating-view.mjs";
import { ENGINE_CODE } from "../src/ledger-omega4.mjs";

const row = FEATURE_SWITCHES.find((e) => e.key === "STRATEGY_VETOES_OFF");
// A 1H snapshot whose Prophet says "ruthless cut loss" (t_enc 4) and whose GMI verdict is a strong sell (-3).
const h1 = { huds: { prophet: { fields: { t_enc: 4 } }, decision_matrix: { fields: { verdict: -3 } } } };
const longRisk = (env, extra = {}) => riskChecks(1, { h1Snapshot: h1, m15Snapshot: null, news: null, env, ...extra });

test("G26-1 the row: three tokens, all on by default, an emergency stop that restarts the mode evidence; a Gating control since its UI", () => {
  assert.deepEqual([...STRATEGY_VETO_IDS], ["prophet", "gmi", "swing_sentiment"]);
  assert.deepEqual([row.group, row.emergency_stop, row.restarts_mode_evidence, row.era_switch, row.config_value], ["plans", true, true, false, null]);
  assert.deepEqual(row.values, { type: "tokens", tokens: ["prophet", "gmi", "swing_sentiment"] });
  assert.deepEqual([...row.default_value], ["prophet", "gmi", "swing_sentiment"]);
  assert.deepEqual(row.read(undefined), ["prophet", "gmi", "swing_sentiment"], "nothing off: all three on");
  assert.deepEqual(row.read("gmi, swing_sentiment"), ["prophet"]);
  assert.equal(row.toEnv(["prophet", "swing_sentiment"]), "gmi", "the env holds the vetoes left off");
  assert.equal(row.toEnv(["prophet", "gmi", "swing_sentiment"]), "");
  assert.deepEqual([vetoesOff({}), vetoesOff({ STRATEGY_VETOES_OFF: "GMI, nonsense ,prophet" })], [[], ["prophet", "gmi"]], "known ids only, in order");
  assert.ok(GATING_FS1_CONTROLS.includes("STRATEGY_VETOES_OFF") && !GATING_FS1_READ_ONLY.includes("STRATEGY_VETOES_OFF"), "changed on the Gating page (its token toggles and typed-key confirm) and on Feature switches");
});

test("G26-2 the rule version: all on leaves it as before; any veto off adds +vetoes_off:<tokens>", () => {
  assert.equal(ruleVersionOf({}), "tp1_kz:on+witness_rule@sw1b");
  assert.equal(ruleVersionOf({ STRATEGY_VETOES_OFF: "" }), "tp1_kz:on+witness_rule@sw1b");
  assert.equal(ruleVersionOf({ STRATEGY_VETOES_OFF: "gmi" }), "tp1_kz:on+vetoes_off:gmi+witness_rule@sw1b");
  assert.equal(ruleVersionOf({ STRATEGY_VETOES_OFF: "swing_sentiment,prophet", TP1_MIN_R: "1.2" }), "tp1_kz:on+tp1_min_r:1.2+vetoes_off:prophet,swing_sentiment+witness_rule@sw1b");
  assert.deepEqual([vetoesOffRuleToken({}), vetoesOffRuleToken({ STRATEGY_VETOES_OFF: "x" })], [null, null]);
});

test("G26-3 riskChecks: a veto left off no longer blocks, adds no caution and is named in waived; all on, the result as before", () => {
  const on = longRisk({});
  assert.equal(on.vetoes.length, 2, "Prophet and GMI both veto the long");
  assert.equal("waived" in on, false, "all on: the result's shape as before");
  assert.deepEqual(longRisk(null), on, "no env: as all on");
  const noGmi = longRisk({ STRATEGY_VETOES_OFF: "gmi" });
  assert.deepEqual(noGmi.vetoes, [on.vetoes[0]], "only Prophet's veto stands");
  assert.deepEqual(noGmi.waived.map((w) => w.id), ["gmi"]);
  assert.deepEqual(noGmi.cautions, on.cautions, "no caution added");
  const none = longRisk({ STRATEGY_VETOES_OFF: "prophet,gmi" });
  assert.deepEqual([none.vetoes, none.waived.map((w) => w.id)], [[], ["prophet", "gmi"]]);
  // Prophet's t_enc 4 supports a short whatever the switch: only its veto of a long is the owner's to take off.
  assert.deepEqual(riskChecks(-1, { h1Snapshot: h1, env: { STRATEGY_VETOES_OFF: "prophet" } }).supports, riskChecks(-1, { h1Snapshot: h1, env: {} }).supports);
  // swing_sentiment: swing mode, composite sentiment at -0.6 or worse against the trade.
  const swing = (env) => riskChecks(1, { h1Snapshot: null, composite: -0.7, mode: "swing", env });
  assert.equal(swing({}).vetoes.length, 1);
  assert.deepEqual([swing({ STRATEGY_VETOES_OFF: "swing_sentiment" }).vetoes, swing({ STRATEGY_VETOES_OFF: "swing_sentiment" }).waived.map((w) => w.id)], [[], ["swing_sentiment"]]);
  assert.equal(riskChecks(1, { h1Snapshot: null, composite: -0.3, mode: "swing", env: { STRATEGY_VETOES_OFF: "swing_sentiment" } }).cautions.length, 1, "the milder sentiment caution is not the owner's switch");
});

test("G26-4 the guard records the waived vetoes; not an Omega era (no ENGINE_CODE function reads the row)", () => {
  const de = readFileSync(new URL("../src/decision-engine.mjs", import.meta.url), "utf8");
  assert.match(de, /\{ waived_vetoes: risk\.waived\.map\(\(w\) => w\.id\) \}/);
  const hashed = Object.values(ENGINE_CODE).flatMap(([, names]) => names);
  for (const n of ["riskChecks", "vetoesOff", "vetoesOffRuleToken", "ruleVersionOf"]) assert.ok(!hashed.includes(n), `${n} is not in ENGINE_CODE`);
});
