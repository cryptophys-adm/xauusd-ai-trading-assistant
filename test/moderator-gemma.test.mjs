// Owner 2026-12-13 ("lanjutkan, pakai gemma-4-26b"): the moderator role (the decision council, the war/tf/macro room
// conclusions) on gemma-4 with gpt-oss-120b as the fallback. MG-1 pins production's vars; MG-2 the council's schema-valid
// path on gemma (thinking off, the JSON schema, the council's budget); MG-3 a gemma failure answered by gpt-oss-120b.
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
