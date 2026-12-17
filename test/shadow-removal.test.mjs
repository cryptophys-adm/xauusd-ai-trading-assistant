// Shadow removal (owner 2026-12-12, "Setuju semua", via the orchestrator, on the shadow audit): the model arena's code
// (MODEL_ARENA), the room_runs hourly comparison (room_runs_compare) and MS3's full record writer (mode_shadow_record)
// are removed. Their tables are left, orphaned (no DROP). CMC_USDT_SHADOW stays: the market-data-ingestion Worker builds
// the CRYPTOCAP:USDT|4h series from its samples (USDT_SOURCE "cmc"), so it is a live input, held for the owner.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { captureAll, captureScenario, decideOnce, SCENARIOS } from "./support/shadow-capture.mjs";
import { sha256Hex, engineCodeSource, ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const walk = (dir, out = []) => {
  if (!existsSync(join(ROOT, dir))) return out;
  for (const name of readdirSync(join(ROOT, dir))) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(join(ROOT, p)).isDirectory()) walk(p, out); else if (/\.(m?js|ts|tsx|mts|jsonc)$/.test(name)) out.push(p);
  }
  return out;
};
// Every code file a Worker, a page or a tool runs (the studies' reports are prose; the tests are this proof's own).
const CODE = [...walk("src"), ...walk("workers"), ...walk("market-data-ingestion/src"), ...walk("scripts").filter((p) => !p.startsWith("scripts/studies/")), "wrangler.jsonc", "wrangler.preview.jsonc"];

test("SR-1 byte for byte: the decision rows, the run result, mode_shadow_plans, the plan learner's run and every plan_setups row (the mode selector's inputs) and the pure shadow pass equal main b9381d6's", async () => {
  const pinned = JSON.parse(read("test/fixtures/shadow-removal/capture.json"));
  assert.deepEqual(Object.keys(pinned.scenarios), SCENARIOS.map((s) => s[0]));
  const now = await captureAll();
  for (const name of Object.keys(pinned.scenarios)) assert.deepEqual(now.scenarios[name], pinned.scenarios[name], name);
  assert.deepEqual(now.pure, pinned.pure);
  // The capture is real: shadow plans and shadow setups are in it, and MODE_SHADOW_EVIDENCE off still writes none.
  assert.ok(pinned.scenarios.buy.plan_rows > 0 && pinned.scenarios.buy.setup_sources.includes("shadow"));
  assert.equal(pinned.scenarios["shadow-off"].plan_rows, 0);
  // The arena hook was inert: MODEL_ARENA unset (the code's "on") and "off" gave the same decision on main.
  assert.equal(pinned.scenarios.buy.decisions, pinned.scenarios["buy-arena-off"].decisions);
  // And the existing MSR-1 pins (main 8548865, re-pinned at SW1b) agree with the capture's decision and plan hashes. Council doctrine
  // dedup + Step A (owner 2026-12-13): the decision rows re-pinned (no context.doctrine in the council evidence, decision.council_prompt
  // added; test/council-prompt.test.mjs CP-2); the plans, plan rows, setups and the pure shadow pass are unchanged.
  // Strong-quorum sentence (owner 2026-12-17, "Draft prompt fix"): the decision rows re-pinned again (the council's system message gains
  // STRONG_QUORUM_PROMPT on a strong quorum and decision.council_prompt its size; test/strong-quorum-prompt.test.mjs SQ-5); the plans,
  // plan rows, setups and the pure shadow pass are unchanged.
  assert.deepEqual([pinned.scenarios.buy.decisions, pinned.scenarios.buy.plans], ["cbff0d31153f8235d91f8e84947b6d9e45f5fbf62076c8d2b8e73a71d906c301", "d458986393164672adf17ff094b7ddb1e09be68e423ff9b07cda2ac75161c836"]);
});

test("SR-2 no writer and no reader of the removed parts remains; the tables are left (no DROP), and nothing writes them", () => {
  assert.equal(existsSync(join(ROOT, "src/model-arena.mjs")), false);
  assert.equal(existsSync(join(ROOT, "src/mode-shadow-record.mjs")), false);
  const banned = [
    /model-arena(\.mjs)?["']/, /mode-shadow-record(\.mjs)?["']/,
    /\b(runArenaCall|arenaEnabled|isArenaBar|scoreModelArena|pruneModelArena|readModelArena|compareModelArena)\b/,
    /\b(compareRoomRuns|writeShadowRecords|pruneModeShadowRecords|replayShadowStance|shadowModeRecord)\b/,
    /(INSERT|UPDATE|DELETE|SELECT)[^"'`]*\b(model_arena_outputs|room_runs_compare|mode_shadow_record)\b/i,
    /\/api\/model-arena\b/, /\bmodel_arena\b/, /^\s*"MODEL_ARENA":/m,
    /\bfull:\s*true\b.*preGates/
  ];
  for (const file of CODE) {
    const text = read(file);
    for (const re of banned) assert.doesNotMatch(text, re, `${file}: ${re}`);
  }
  assert.equal(CODE.some((f) => /DROP TABLE[^;]*(model_arena_outputs|room_runs_compare|mode_shadow_record)/i.test(read(f))), false, "no DROP");
  // The run documents and every reader stay: ROOM_RUNS_SHADOW on, the five readers, mode_shadow_plans and its learner.
  const w = read("wrangler.jsonc");
  assert.match(w, /"ROOM_RUNS_SHADOW": "on"/);
  assert.match(w, /"ROOM_RUNS_READERS": "replay,compliance,allocation,cards,kernel"/);
  assert.match(read("src/index.ts"), /deriveRoomRuns\(env, \{ backfill: true \}\)/);
  assert.match(read("src/decision-engine.mjs"), /await writeShadowPlans\(ownerEnv, \{ record, rows: shadows, now \}\);/);
  assert.match(read("src/plan-learning.mjs"), /FROM mode_shadow_plans/);
});

test("SR-3 the decision's shadow jobs carry no arena job, with MODEL_ARENA unset (the old code's 'on')", async () => {
  const { out } = await decideOnce();
  assert.equal(out.status, "decided");
  const res = typeof out.shadow_job === "function" ? await out.shadow_job() : {};
  assert.equal("arena" in res, false);
  assert.equal(read("src/war-room.mjs").includes('"arena"'), false, "nor the 15m War Room's conclusion");
});

test("SR-4 CMC_USDT_SHADOW is kept: the ingestion Worker's USDT series reads its samples (a live input, held for the owner)", () => {
  assert.ok(existsSync(join(ROOT, "src/cmc-usdt-shadow.mjs")));
  assert.match(read("market-data-ingestion/src/cmc-usdt-series.mjs"), /from "\.\.\/\.\.\/src\/cmc-usdt-shadow\.mjs"/);
  assert.match(read("market-data-ingestion/wrangler.jsonc"), /"USDT_SOURCE": "cmc"/);
  assert.match(read("src/index.ts"), /runCmcUsdtStep\(env/);
});

test("SR-5 the engine hashes stand: no ENGINE_CODE function changed (c4460dcd / 88a589e8)", async () => {
  assert.equal(await sha256Hex(engineCodeSource()), ENGINE_CODE_HASH);
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c4460dcd");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});

test("SR-6 bindings: MODEL_ARENA left wrangler; METRIC_SHADOW and METRIC_REBUTTAL left with the metric arm; OUTCOME_SCORING_V4_MODE joined: 86 vars (100 of 128 with 2 deploy vars and 12 secrets); COUNCIL_SUBSTITUTE_GATE_MODE makes 87 (101 of 128); DEBIAS_QUORUM_MODE and MODEL_BASELINE_REGULARIZED make 89 (103 of 128); CALENDAR_PRIMARY_MODE makes 90 (104 of 128); ATHENA_MODE makes 91 (105 of 128)", () => {
  const w = read("wrangler.jsonc");
  const top = w.slice(w.indexOf('"vars"'), w.indexOf('"routes"'));
  assert.equal(/^\s*"MODEL_ARENA[A-Z0-9_]*":/m.test(top), false, "MODEL_ARENA left");
  // QUORUM_DISCOUNT_MODE (owner 2026-12-12, record) made 87 (101 of 128); METRIC_SHADOW and METRIC_REBUTTAL left with the
  // metric shadow arm (owner 2026-12-13: "yg diterminate semua shadow yang menggunakan Ai Worker"): 85 vars + 2 deploy
  // --var + 12 secrets = 99 of 128; OUTCOME_SCORING_V4_MODE (owner 2026-12-13, record) makes 86 (100 of 128);
  // COUNCIL_SUBSTITUTE_GATE_MODE (owner 2026-12-14 "Buat gate pengganti", record) makes 87 (101 of 128);
  // DEBIAS_QUORUM_MODE and MODEL_BASELINE_REGULARIZED (owner 2026-12-15 "Keduanya on sekarang", on) make 89 (103 of 128);
  // CALENDAR_PRIMARY_MODE (owner 2026-12-16, record) makes 90 (104 of 128); ATHENA_MODE (Nexus Local, RFC #1064; owner
  // 2026-12-17, record) makes 91 (105 of 128).
  for (const k of ["METRIC_SHADOW", "METRIC_REBUTTAL"]) assert.equal(new RegExp(`^\\s*"${k}":`, "m").test(top), false, `${k} left`);
  assert.equal((top.match(/^\s*"[A-Z0-9_]+":/gm) || []).length, 91);
});

test("SR-7 the harness pins one scenario the same way it pins all", async () => {
  const pinned = JSON.parse(read("test/fixtures/shadow-removal/capture.json"));
  assert.deepEqual(await captureScenario(SCENARIOS[0]), pinned.scenarios[SCENARIOS[0][0]]);
});
