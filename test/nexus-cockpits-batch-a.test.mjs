// Intelligence cockpits, batch A (owner 2026-12-12: "Lakukan hal yang sama untuk semua di bawah menu Intelligent dan
// Analytic", then "Setuju semua, tambahkan animasi data flow sebagai heartbeat"): Aether, Strategy Agents, Model Lab and
// Neuron Budget as cockpits. UI only: the same reads per page, the heartbeat over those reads, the fixtures the seeds'
// real readers give (test/support/nexus-cockpit-*-seed.mjs), Neuron Budget free of the model arena (MODEL_ARENA is
// being removed), and Aether's witness rows named from the shared vocabulary.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { seedNeurons } from "./support/nexus-cockpit-neurons-seed.mjs";
import { AETHER_FILES, seedAether } from "./support/nexus-cockpit-aether-seed.mjs";
import { FILES as MODEL_FILES, seedModel } from "./support/nexus-cockpit-model-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fixture = (p) => read(`test/fixtures/nexus-cockpit/${p}`);
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: {
      contents: [
        'export { burnOf, cellsOf } from "./src/lib/neuronCockpit";',
        'export { WITNESS_WORD } from "./src/lib/gating";',
        'export { changesHint } from "./src/pages/Neurons";'
      ].join("\n"),
      resolveDir: UI, loader: "tsx"
    },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

const pretty = (v) => `${JSON.stringify(v, null, 2)}\n`;

test("CA1 the fixtures are the seeds' answers from the real readers, byte for byte", async () => {
  assert.equal(pretty(await seedNeurons()), fixture("neurons/neuron-allocation.json"), "neurons/neuron-allocation.json");
  const a = await seedAether();
  for (const [name, key] of Object.entries(AETHER_FILES)) assert.equal(pretty(a[key]), fixture(`aether/${name}`), `aether/${name}`);
  const m = await seedModel();
  for (const [name, key] of Object.entries(MODEL_FILES)) assert.equal(pretty(m[key]), fixture(`model/${name}`), `model/${name}`);
  for (const f of ["neurons/neuron-allocation.json", ...Object.keys(AETHER_FILES).map((n) => `aether/${n}`), ...Object.keys(MODEL_FILES).map((n) => `model/${n}`)]) {
    assert.doesNotMatch(fixture(f), /OANDA|@[a-z0-9-]+\.[a-z]{2,}/i, `${f}: no broker, no address`);
  }
});

const PAGES = [
  { file: "pages/Aether.tsx", id: "aether", reads: 5, beat: "[overviewPoll, statusPoll, analyticsPoll, tuningPoll, latestPoll]" },
  { file: "pages/Strategy.tsx", id: "strategy", reads: 3, beat: "[agentsPoll, armPoll, learnPoll]" },
  // Model Lab: the shadow council's poll (GET /api/council-shadow) left with Anthropic (2026-12-14): five reads.
  { file: "pages/Model.tsx", id: "model", reads: 5, beat: "[dataset, baseline, gbm, tuning, calibration]" },
  { file: "pages/Neurons.tsx", id: "neurons", reads: 1, beat: "[poll]" },
];

test("CA2 each page is one cockpit with the heartbeat over its own polls: the same reads as before, none added", () => {
  for (const p of PAGES) {
    const s = code(src(p.file));
    assert.equal((s.match(/usePoll\(/g) ?? []).length, p.reads, `${p.file}: ${p.reads} polls, as before`);
    assert.equal((s.match(/<Cockpit /g) ?? []).length, 1, `${p.file}: one cockpit`);
    assert.ok(s.includes(`<Cockpit id="${p.id}" beat={${p.beat}}`), `${p.file}: the heartbeat takes the page's polls`);
    // Strategy's three fetches are main's (the arm's GET poll, the arm's POST and the owner's POST helper), unchanged; no other page fetches.
    assert.equal((s.match(/\bfetch\(/g) ?? []).length, p.id === "strategy" ? 3 : 0, `${p.file}: no new fetch`);
    assert.equal((s.match(/method:\s*"(POST|PUT|DELETE|PATCH)"/g) ?? []).length, p.id === "strategy" ? 2 : 0, `${p.file}: no new write`);
  }
  const kit = code(src("components/Cockpit.tsx"));
  assert.match(kit, /\{beat\?\.length \? <Heartbeat polls=\{beat\} label=\{beatLabel\} \/> : null\}/, "the kit draws the heartbeat along the cockpit's top");
  assert.doesNotMatch(kit, /\bfetch\(|usePoll|readDated|getDated/, "the kit reads nothing");
});

test("CA3 Neuron Budget neither shows nor needs the model arena: the page works the same with the field gone", { skip: NO_UI_DEPS }, async () => {
  for (const f of ["pages/Neurons.tsx", "lib/neuronCockpit.ts", "components/NeuronInstruments.tsx"]) {
    assert.doesNotMatch(code(src(f)), /model_arena|arena/i, `${f}: no model arena`);
  }
  assert.doesNotMatch(src("pages/Neurons.tsx"), /k="ARENA"|k="SHD BUDGET"|Model arena/, "no arena readout, no shadow-budget readout, no arena panel");
  const u = await ui();
  const body = JSON.parse(fixture("neurons/neuron-allocation.json"));
  assert.equal("model_arena" in body, false, "the reader no longer serves the field (MODEL_ARENA removed, #1008)");
  const old = { ...body, model_arena: { spent_today: 999, budget: 1, runs: [{ agent: "x", neurons: 999 }] } };
  assert.deepEqual(u.burnOf(old), u.burnOf(body), "a body that still carries it reads the same: the gauge");
  assert.deepEqual(u.cellsOf(old), u.cellsOf(body), "and the cells");
  assert.deepEqual(Object.keys(u.burnOf(body)).sort(), ["avg", "day", "scale", "today"]);
});

test("CA3b the allocation is frozen (owner 2026-12-14): the Allocation changes hint says so; the shadow switch gates only the notes under test", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const body = JSON.parse(fixture("neurons/neuron-allocation.json"));
  assert.equal(body.rules.frozen, true);
  const frozen = u.changesHint(body.rules);
  assert.equal(frozen, `The allocation is frozen since ${body.rules.frozen_since}: no agent is demoted or promoted; benched agents stay benched and no longer answer in shadow. The changes below are those up to the freeze.`);
  // A body without the freeze keeps the rules' own wording, with no shadow turn.
  const live = u.changesHint({ demote_below: 0.45, promote_at: 0.5, min_scored: 60, min_live: 4 });
  assert.match(live, /below 45% over at least 60 decided calls/);
  assert.doesNotMatch(live, /answers every|shadow_every|frozen/);
  assert.doesNotMatch(src("pages/Neurons.tsx"), /shadow_every/);
  // The shadow kill switch: the learned notes under test only; no metric format, no benched agents' turns.
  const card = src("components/ShadowSwitchCard.tsx");
  assert.ok(card.includes("Off stops the shadow model calls of the learned notes under test."));
  assert.ok(card.includes('"15m room (notes under test)"') && card.includes('"1H-D1 rooms (notes under test)"'));
  assert.ok(!card.includes("benched agents' turns") && !card.includes("notes / benched") && !card.includes("metric format, notes under test"));
});

test("CA4 Aether's witness rows use the shared witness words: the macro calendar and every technical witness have one", { skip: NO_UI_DEPS }, async () => {
  const s = src("pages/Aether.tsx");
  assert.match(s, /import \{ WITNESS_WORD \} from "\.\.\/lib\/gating";/);
  assert.match(s, /const witnessLabel = \(k: string\) => WITNESS_WORD\[k\] \?\? k;/);
  assert.doesNotMatch(s, /const WITNESS_LABEL/, "no page-local list left to fall behind");
  const u = await ui();
  const weighting = JSON.parse(fixture("aether/weighting-engine.json"));
  const keys = new Set(JSON.stringify(weighting).match(/\b(?:MACRO_CALENDAR|TECH_[A-Z0-9_]+)\b/g) ?? []);
  assert.ok(keys.has("MACRO_CALENDAR"), "the fixture carries the macro calendar witness");
  for (const k of keys) assert.ok(typeof u.WITNESS_WORD[k] === "string" && u.WITNESS_WORD[k].length, `${k} has a word`);
});

test("CA5 no feed or venue name on the batch A pages (owner rule): not in a label, a hint or a title", () => {
  const files = ["pages/Aether.tsx", "pages/Strategy.tsx", "pages/Model.tsx", "pages/Neurons.tsx", "components/AetherField.tsx", "components/StrategyConstellation.tsx",
    "components/ModelInstruments.tsx", "components/NeuronInstruments.tsx", "lib/aetherCockpit.ts", "lib/strategyCockpit.ts", "lib/modelCockpit.ts", "lib/neuronCockpit.ts", "components/Cockpit.tsx"];
  for (const f of files) assert.doesNotMatch(code(src(f)), /OANDA|FX_IDC|PEPPERSTONE|ICMARKETS|EXNESS/i, `${f}: no feed or venue name`);
  assert.match(src("pages/Strategy.tsx"), /Prices are on the feed's scale\."/, "the latest decision's hint names no venue");
});
