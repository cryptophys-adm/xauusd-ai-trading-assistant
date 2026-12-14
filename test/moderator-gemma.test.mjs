// Owner 2026-12-13 ("lanjutkan, pakai gemma-4-26b"): the moderator role (the decision council, the war/tf/macro room
// conclusions) on gemma-4 with gpt-oss-120b as the fallback. MG-1 pins production's vars; MG-2 the council's schema-valid
// path on gemma (thinking off, the JSON schema, the council's budget); MG-3 a gemma failure answered by gpt-oss-120b; MG-4 a
// gemma-shaped BUY and SELL through the same parse, validation and decide(); MG-5 the confidence floor on gemma.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as de from "../src/decision-engine.mjs";
import { roleModels } from "../src/model-call.mjs";
import { MODELS } from "../src/model-text.mjs";

const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/^\s*\/\/.*$/, "")).join("\n").replace(/,(\s*[}\]])/g, "$1");
const prod = JSON.parse(strip(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")));
const V = prod.vars;
const VALID = { stance: "WAIT", bias: "NEUTRAL", confidence: 0.55, entry_type: "limit", target: "tp1", summary: "Decision WAIT, bias neutral: the witnesses do not line up.", reasons: ["The witnesses do not line up."], risks: [], weighed: ["H1"] };
const EVIDENCE = { bar_close: "2026-12-14T10:00:00.000Z", witnesses: [{ key: "H1", lean: 0.1 }], quorum: { bullish_share: 0.4 }, long: { allowed: false }, short: { allowed: false }, context: {} };
const env = (run) => ({ ...V, AI: { run }, MODEL_RATE_LIMIT_RETRY_MS: "0" });
const clock = () => Date.parse("2026-12-14T10:00:05Z");

test("MG-1 production: moderator gemma-4, fallback gpt-oss-120b; the room agents, news chain and Reasoner as before", () => {
  assert.equal(V.MODERATOR_MODEL, "@cf/google/gemma-4-26b-a4b-it");
  assert.equal(V.MODERATOR_FALLBACK_MODEL, "@cf/openai/gpt-oss-120b");
  assert.deepEqual(roleModels(V, "moderator"), { primary: MODELS.GEMMA_4, fallback: MODELS.GPT_OSS_120B });
  assert.deepEqual(roleModels(V, "agent"), { primary: MODELS.GEMMA_4, fallback: MODELS.GPT_OSS_20B });
  for (const k of ["AI_MODEL_ANALYST", "AI_MODEL_COUNSELOR", "AI_MODEL_REASONER"]) assert.equal(V[k], MODELS.GPT_OSS_120B, k);
});

test("MG-2 the council on gemma: thinking off, the council's JSON schema and budget; a valid answer is the answer, model recorded", async () => {
  const seen = [];
  const c = await de.askCouncil(env(async (model, input) => { seen.push({ model, input }); return { response: JSON.stringify(VALID), usage: { prompt_tokens: 4400, completion_tokens: 280 } }; }), EVIDENCE, { clock });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].model, MODELS.GEMMA_4);
  assert.deepEqual(seen[0].input.chat_template_kwargs, { enable_thinking: false }, "gemma runs with thinking off");
  assert.equal(seen[0].input.max_tokens, de.COUNCIL_MAX_TOKENS, "the council's budget (a cap; gemma's JSON uses ~280)");
  assert.ok(seen[0].input.response_format, "the strict JSON schema is sent");
  assert.equal(c.model, MODELS.GEMMA_4);
  assert.equal(c.fallback_used, false);
  assert.equal(c.answer.stance, "WAIT");
  assert.deepEqual(c.prompt_accounting.attempts.map((a) => a.kind), ["first"]);
});

test("MG-3 a gemma failure is answered by gpt-oss-120b (fallback_used, the record's model)", async () => {
  const seen = [];
  const c = await de.askCouncil(env(async (model, input) => {
    seen.push(model);
    if (model === MODELS.GEMMA_4) throw new Error("gemma down");
    return { response: JSON.stringify(VALID), usage: { prompt_tokens: 7200, completion_tokens: 600 } };
  }), EVIDENCE, { clock });
  assert.ok(seen.includes(MODELS.GEMMA_4) && seen.at(-1) === MODELS.GPT_OSS_120B, JSON.stringify(seen));
  assert.equal(c.model, MODELS.GPT_OSS_120B);
  assert.equal(c.fallback_used, true);
  assert.equal(c.answer.stance, "WAIT");
});

// Orchestrator 2026-12-14: the preview's decisions were all WAIT, so the directional path on gemma is proven here. A
// gemma-shaped BUY and SELL (gemma's saturated 0.95 confidence, its plan fields) go through the same askCouncil parse and
// validateCouncil path as production, then decide() on a side that passes (a unit-free fixture plan, no prices).
const DIRECTIONAL = {
  BUY: { stance: "BUY", bias: "BULLISH", confidence: 0.95, entry_type: "limit", target: "tp1", strategy: "zone_pullback", summary: "Decision BUY, bias bullish: H1 and M15 lean up at the zone.", reasons: ["H1 and M15 lean up."], risks: ["D1 is neutral."], weighed: ["H1", "M15"] },
  SELL: { stance: "SELL", bias: "BEARISH", confidence: 0.95, entry_type: "market", target: "tp2", strategy: "zone_pullback", summary: "Decision SELL, bias bearish: H1 and M15 lean down at the zone.", reasons: ["H1 and M15 lean down."], risks: ["D1 is neutral."], weighed: ["H1", "M15"] }
};
const sideOf = (dir) => ({ allowed: true, checks: [], cautions: [], plans: {}, plan: dir > 0
  ? { entry: 100, stop: 99, tp1: 102, tp2: 103, risk: 1, rrr: { tp1: 2, tp2: 3 }, at_level: true }
  : { entry: 100, stop: 101, tp1: 98, tp2: 97, risk: 1, rrr: { tp1: 2, tp2: 3 }, at_level: true } });
const GUARDS = { long: sideOf(1), short: sideOf(-1) };

test("MG-4 a gemma-shaped BUY and SELL (plan fields, 0.95) pass askCouncil's parse and validateCouncil, then decide() trades them", async () => {
  for (const [stance, ans] of Object.entries(DIRECTIONAL)) {
    assert.deepEqual(de.validateCouncil(ans), { valid: true, errors: [] }, stance);
    // gemma's raw text: the JSON in a fence, as gemma sometimes writes it with thinking off.
    const c = await de.askCouncil(env(async () => ({ response: "```json\n" + JSON.stringify(ans) + "\n```", usage: { prompt_tokens: 4400, completion_tokens: 300 } })), EVIDENCE, { clock });
    assert.equal(c.model, MODELS.GEMMA_4, stance);
    assert.equal(c.fallback_used, false, stance);
    for (const k of ["stance", "bias", "confidence", "entry_type", "target", "strategy"]) assert.equal(c.answer[k], ans[k], `${stance} ${k}`);
    const d = de.decide({ answer: c.answer, guards: GUARDS, quorum: {}, minConfidence: de.MIN_CONFIDENCE });
    assert.equal(d.stance, stance);
    assert.equal(d.overruled, null, stance);
    assert.equal(d.trade?.side, stance);
    assert.equal(d.trade.target, ans.target, `${stance}: the council's target`);
    assert.equal(d.trade.action, ans.entry_type === "market" ? "ENTER_MARKET" : "ENTER_LIMIT", `${stance}: the council's entry type`);
  }
});

// Orchestrator 2026-12-14 ("I don't want the model swap to silently loosen the confidence floor"). The council's
// confidence has one consumer that can stop an entry: decide()'s floor, which reads the raw value (calibration is
// "record" in production, so no calibrated value reaches it). No consumer sizes on it: the trade carries no size, and the
// trade is the same at any confidence above the floor. MG-5 pins that, and that a model without its own fit (gemma
// today) never gets a calibrated value even with calibration "on", so a gemma answer below the floor is still held.
test("MG-5 raw confidence cannot widen entries or size: the floor binds on gemma, the trade is the same at 0.41 and 0.95, gemma has no fit", async () => {
  const { calibrateFor, fitCalibrations } = await import("../src/confidence-calibration.mjs");
  for (const [stance, ans] of Object.entries(DIRECTIONAL)) {
    const low = de.decide({ answer: { ...ans, confidence: 0.3 }, guards: GUARDS, quorum: {}, minConfidence: de.MIN_CONFIDENCE });
    assert.equal(low.stance, "WAIT", `${stance} below the floor is held`);
    assert.equal(low.overruled?.failed?.[0]?.check, "confidence");
    const at = (x) => de.decide({ answer: { ...ans, confidence: x }, guards: GUARDS, quorum: {}, minConfidence: de.MIN_CONFIDENCE });
    const a = at(de.MIN_CONFIDENCE + 0.01), b = at(0.95);
    assert.deepEqual(a.trade, b.trade, `${stance}: the entry, stop, target and action do not depend on confidence`);
    assert.ok(!("size" in b.trade) && !("position_size_pct" in b.trade) && !("lots" in b.trade), `${stance}: no size from confidence`);
    // decide() clamps at 0.95: gemma cannot report more than gpt-oss's ceiling.
    assert.equal(at(1).confidence, 0.95);
  }
  const cc = calibrateFor(fitCalibrations([]), MODELS.GEMMA_4, 0.95);
  assert.equal(cc.applies, false, "no gemma fit: calibration never lifts or lowers gemma's guard value");
  assert.equal(cc.reason, "no_fit");
});
