// Preview AI cost (owner 2026-12-13 via the orchestrator, option E of the unmetered-RTN audit): the preview Worker's
// preview-e2e runs were ~1.05M Workers AI neurons per 30 days (metered in the preview D1), ~0.7M of them gpt-oss-120b on
// the moderator role (the decision council and the room conclusions) and ~85k the metric shadow arm, which production
// already had off. The preview now runs the moderator role on gemma-4 and every model-calling shadow off; production is
// untouched. This pins both, so a later PR cannot silently restore the spend. The metric arm, the news comparison and
// the shadow model router were terminated on 2026-12-13 (owner: "yg diterminate semua shadow yang menggunakan Ai
// Worker"), so their vars are gone from both configs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roleModels, MODERATOR_DEFAULT_MODEL } from "../src/model-call.mjs";
import { MODELS } from "../src/model-text.mjs";
import { shadowKnowledgeEnabled } from "../src/shadow-knowledge.mjs";
import { knowledgeVerdictPostsEnabled } from "../src/knowledge-verdicts.mjs";
import { routerMode } from "../src/provider-router.mjs";
import { shadowAllowed, gateShadowTurns } from "../src/shadow-switch.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const parseJsonc = (t) => JSON.parse(t.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => s ?? "").replace(/,(\s*[}\]])/g, "$1"));
const preview = parseJsonc(read("wrangler.preview.jsonc"));
const prod = parseJsonc(read("wrangler.jsonc"));
const PV = preview.vars;

test("PAC-1 preview: the moderator role (council, conclusions, TLDR) and its fallback are off gpt-oss-120b", () => {
  const m = roleModels(PV, "moderator");
  assert.equal(m.primary, MODELS.GEMMA_4);
  assert.notEqual(m.fallback, MODELS.GPT_OSS_120B);
  assert.notEqual(roleModels(PV, "agent").primary, MODELS.GPT_OSS_120B);
  assert.notEqual(roleModels(PV, "agent").fallback, MODELS.GPT_OSS_120B);
  // The only gpt-oss-120b left in the preview is the Reasoner probe's model, which preview-e2e asserts (one call a run).
  const oss120 = Object.entries(PV).filter(([, v]) => v === MODELS.GPT_OSS_120B).map(([k]) => k).sort();
  assert.deepEqual(oss120, ["AI_MODEL_ANALYST", "AI_MODEL_COUNSELOR", "AI_MODEL_REASONER"]);
});

test("PAC-2 preview: every shadow that calls a model is off, explicitly", async () => {
  for (const [k, v] of Object.entries({ SHADOW_MODE: "off", SHADOW_KNOWLEDGE_ENABLED: "false", ROUTER_DECISION: "off", ROUTER_TEXT: "off" })) {
    assert.equal(PV[k], v, k);
  }
  // The terminated arms (2026-12-13) have no reader, so no var: not in the preview, not in production.
  for (const k of ["METRIC_SHADOW", "METRIC_REBUTTAL", "NEWS_SHADOW_COMPARE", "SHADOW_MODEL_ROUTER"]) {
    assert.equal(k in PV, false, `${k}: its arm is gone (preview)`);
    assert.equal(k in prod.vars, false, `${k}: its arm is gone (production)`);
  }
  assert.equal(shadowKnowledgeEnabled(PV), false);
  assert.equal(knowledgeVerdictPostsEnabled(PV), false);
  // CLAUDE_SHADOW and COUNCIL_SHADOW_MODELS have no reader since Anthropic's removal (2026-12-14): not in the preview either.
  assert.equal("CLAUDE_SHADOW" in PV || "COUNCIL_SHADOW_MODELS" in PV, false);
  assert.equal(routerMode(PV, "decision"), "off");
  assert.equal(routerMode(PV, "text"), "off");
  // The kill switch off stops every gated arm and the benched agents' shadow turns, with no KV read.
  assert.equal(await shadowAllowed({ ...PV }), false);
  const split = await gateShadowTurns({ ...PV }, { live: ["a"], shadow: ["b"] });
  assert.deepEqual([split.shadow, split.shadow_off], [[], true]);
});

test("PAC-3 production is untouched: the moderator stays on gpt-oss-120b; the shadows keep their production values", () => {
  const V = prod.vars;
  assert.equal(roleModels(V, "moderator").primary, MODELS.GPT_OSS_120B);
  assert.equal(MODERATOR_DEFAULT_MODEL, MODELS.GPT_OSS_120B);
  assert.equal(V.MODERATOR_MODEL, MODELS.GPT_OSS_120B);
  for (const k of ["SHADOW_MODE", "NEWS_SHADOW_COMPARE", "SHADOW_MODEL_ROUTER", "ROUTER_DECISION", "ROUTER_TEXT"]) assert.equal(k in V, false, `${k} is not added to production`);
  assert.deepEqual([V.SHADOW_KNOWLEDGE_ENABLED, V.KNOWLEDGE_VERDICT_POSTS], ["true", "on"]);
});

test("PAC-4 the Reasoner probe (preview only) is metered", () => {
  const src = read("src/index.ts");
  const at = src.indexOf('url.pathname === "/preview/reasoner-probe"');
  assert.ok(at > 0);
  assert.match(src.slice(at, at + 2500), /meter: env\.DB \? \{ db: env\.DB, source: "preview_reasoner_probe" \} : null/);
});
