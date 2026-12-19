// Anthropic removed (owner 2026-12-13: "anthropic akan dicancel dan semua shadow akan di delete sebelum 20 dec"; relayed by
// the orchestrator with the owner's answers: the TLDR and the plain-language rewrite on gemma-4-26b, the SDK removed).
// Removed: the Claude Haiku shadow (CL1, src/claude-shadow.mjs, CLAUDE_SHADOW), the shadow council (Sonnet / Opus,
// src/council-shadow.mjs, COUNCIL_SHADOW_MODELS) and the provider router's Claude step (the chain is Beam → Workers AI).
// Their tables (claude_shadow_outputs, council_shadow_outputs, council_shadow_trades) are left, orphaned (no DROP).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { captureScenario, SCENARIOS } from "./support/shadow-capture.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import { ROUTER_PROVIDERS, readModelRouter } from "../src/provider-router.mjs";
import { roleModels } from "../src/model-call.mjs";
import { stepRole } from "../src/agent-threads.mjs";
import { MODELS } from "../src/model-text.mjs";
import { sha256Hex, engineCodeSource, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const walk = (dir, out = []) => {
  if (!existsSync(join(ROOT, dir))) return out;
  for (const name of readdirSync(join(ROOT, dir))) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(join(ROOT, p)).isDirectory()) walk(p, out); else if (/\.(m?js|ts|tsx|mts|jsonc|json)$/.test(name)) out.push(p);
  }
  return out;
};
const CODE = [...walk("src"), ...walk("workers"), ...walk("market-data-ingestion/src"), ...walk("fundamental-news-ingestion/src"), ...walk("bridge"), ...walk("scripts").filter((p) => !p.startsWith("scripts/studies/")), "wrangler.jsonc", "wrangler.preview.jsonc", "package.json"];

test("AR-1 byte for byte: with CLAUDE_SHADOW and COUNCIL_SHADOW_MODELS set, every decision, plan and selector input equals the pinned capture (the switches never reached them)", async () => {
  const pinned = JSON.parse(read("test/fixtures/shadow-removal/capture.json"));
  for (const s of SCENARIOS) {
    const got = await captureScenario([s[0], { ...s[1], CLAUDE_SHADOW: "shadow", COUNCIL_SHADOW_MODELS: "both", ANTHROPIC_API_KEY: "sk-ant-test" }, s[2], s[3]]);
    assert.deepEqual(got, pinned.scenarios[s[0]], s[0]);
  }
});

test("AR-2 nothing calls Anthropic: no SDK, no key, no Claude module, route or switch anywhere in the code a Worker, page or tool runs", () => {
  for (const f of ["src/claude-shadow.mjs", "src/council-shadow.mjs", "scripts/council-shadow-eval.mjs"]) assert.equal(existsSync(join(ROOT, f)), false, f);
  const banned = [/@anthropic-ai\/sdk/, /\bANTHROPIC_API_KEY\b/, /claude-shadow|council-shadow/, /\bCLAUDE_SHADOW\b|\bCOUNCIL_SHADOW_MODELS\b/, /api\.anthropic\.com/, /\bclaudeAttempt\b|\brunClaudeShadow\b|\bstashCouncilShadow\b|\brunCouncilShadowSweep\b/];
  for (const file of CODE) {
    const text = read(file);
    for (const re of banned) assert.doesNotMatch(text, re, `${file}: ${re}`);
  }
  const pkg = JSON.parse(read("package.json"));
  assert.equal(JSON.stringify(pkg).includes("anthropic"), false, "the SDK left package.json");
  assert.equal(FEATURE_SWITCHES.some((e) => e.key === "CLAUDE_SHADOW" || e.key === "COUNCIL_SHADOW_MODELS"), false);
  assert.deepEqual([...ROUTER_PROVIDERS], ["openrouter", "beam"], "no Claude step; OpenRouter (gpt-oss-120b) first since 2026-12-19");
  assert.equal(CODE.some((f) => /DROP TABLE[^;]*(claude_shadow_outputs|council_shadow_outputs|council_shadow_trades)/i.test(read(f))), false, "no DROP");
});

test("AR-3 the TLDR and the plain-language rewrite are on gemma-4-26b (the text role), with production's own vars", () => {
  const parseJsonc = (t) => JSON.parse(t.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => s ?? "").replace(/,(\s*[}\]])/g, "$1"));
  const vars = parseJsonc(read("wrangler.jsonc")).vars;
  assert.equal(stepRole("tldr"), "text");
  assert.deepEqual(roleModels(vars, "text"), { primary: MODELS.GEMMA_4, fallback: MODELS.GPT_OSS_20B });
  // Owner 2026-12-13 ("lanjutkan, pakai gemma-4-26b"): the council and the conclusions moved to gemma-4, gpt-oss-120b the
  // fallback (test/moderator-gemma.test.mjs MG-1); the text role here is unchanged and separate from the moderator role.
  assert.deepEqual(roleModels(vars, "moderator"), { primary: MODELS.GEMMA_4, fallback: MODELS.GPT_OSS_120B }, "the moderator role (MG-1)");
  assert.match(read("src/plain-decision.mjs"), /schemaName: "plain_decision"[\s\S]{0,200}role: "text"/);
  for (const k of ["TEXT_MODEL", "TEXT_FALLBACK_MODEL"]) assert.equal(k in vars, false, `${k}: no new var (no text binding)`);
});

test("AR-4 GET /api/model-router: OpenRouter → Beam → Workers AI, no Claude spend or breaker; claude_usd_per_day stays 0 for the deploy smoke check", async () => {
  const out = await readModelRouter({ ROUTER_DECISION: "off", ROUTER_TEXT: "on" }, { now: Date.parse("2026-12-14T02:00:00Z") });
  assert.deepEqual(out.chain, ["openrouter", "beam", "workers_ai"]);
  assert.equal(out.limits.claude_usd_per_day, 0);
  assert.equal(typeof out.limits.claude_usd_per_day, "number");
  assert.match(read(".github/workflows/deploy-nexus-dashboard.yml"), /limits\?\.claude_usd_per_day !== "number"/, "the smoke check still reads it (.github is untouched)");
});

test("AR-5 the engine hashes stand (c4460dcd / 88a589e8): nothing in ENGINE_CODE changed", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c4460dcd");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});
