// The Wiki (owner 2026-12-15: "Grup Wiki sendiri, lengkap"; docs/METRIC_NAMING.md decision 4): a menu group of six
// read-only pages in Nexus. The static text (Architecture, Decision Pipeline, Execution, Switches, the Glossary's fixed
// terms) is one typed module, lib/wikiContent.ts; this file pins what it says to the source it describes, so the text
// cannot drift from the code: the five Worker names and the bindings (the Wrangler files), the order of the gates and
// the thresholds (src/decision-engine.mjs and its gate modules, src/ea-signal.mjs), the intent kinds, the control
// modes, the push topics and the switch families. Agents & Metrics and the Glossary's vocabulary show only what
// GET /api/wiki/metrics returns (lib/wikiMetrics.ts): nothing about an agent or a metric is written in the UI.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { LEAN, MIN_CONFIDENCE, MODE_THRESHOLDS, QUORUM_DECAY_PER_HOUR } from "../src/decision-engine.mjs";
import { PRE_GATE_IDS } from "../src/pre-council-gates.mjs";
import { SUBSTITUTE_GATE_CHECK, SUBSTITUTE_GATE_RULE } from "../src/substitute-gate.mjs";
import { SMC_ZONE_AHEAD_CHECK } from "../src/smc-zone-ahead.mjs";
import { DECIDE_PRICE_CHECK_ID } from "../src/decide-price-gate.mjs";
import { CONTROL_MODES } from "../src/ea-signal.mjs";
import { INTENT_TTL_MS } from "../src/omega-broker.mjs";
import { FEATURE_SWITCH_GROUPS } from "../src/feature-switches.mjs";
import { ARM_MAX } from "../src/strategy-arm.mjs";
import { wikiMetrics } from "../src/metric-glossary.mjs";
import { PUSH_TOPICS as HUB_TOPICS } from "../workers/xauusd-nexus-dashboard/src/push-hub.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fixture = JSON.parse(read("test/fixtures/nexus-wiki/metrics.json"));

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
      contents: 'export * as content from "./src/lib/wikiContent"; export * from "./src/lib/wikiMetrics"; export * from "./src/pages/Wiki"; export { ApiError } from "./src/lib/api";'
        + ' export { NAV_GROUPS, NAV } from "./src/components/AppShell"; export { OWNER_PAGES } from "./src/App"; export { createElement } from "react"; export { renderToStaticMarkup } from "react-dom/server";',
      resolveDir: UI, loader: "tsx"
    },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

// The Wrangler file of each production Worker, in the order docs/SSOT.md section 1 lists them (test/ssot-topology.test.mjs).
const WRANGLER = {
  "xauusd-ai-trading-assistant": "wrangler.jsonc",
  "xauusd-fundamental-news-ingestion": "fundamental-news-ingestion/wrangler.jsonc",
  "xauusd-tradingview-pull-adapter": "market-data-ingestion/wrangler.jsonc",
  "xauusd-nexus-dashboard": "workers/xauusd-nexus-dashboard/wrangler.jsonc",
  "xauusd-omega": "workers/xauusd-omega/wrangler.jsonc"
};
const nameOf = (file) => read(file).match(/^\s*"name":\s*"([^"]+)"/m)?.[1];
/** The positions of `marks` in `text`, each searched after the one before: every one found means they come in that order. */
function inOrder(text, marks) {
  let at = 0;
  return marks.map((m) => { const i = text.indexOf(m, at); if (i >= 0) at = i + m.length; return i; });
}
/** A function's source, from its declaration to the next top-level export. */
function body(text, start) {
  const i = text.indexOf(start);
  assert.ok(i >= 0, `${start} not found`);
  const j = text.indexOf("\nexport ", i + start.length);
  return text.slice(i, j < 0 ? undefined : j);
}
/** Every string a reader sees in the content module: all values but the code's own identifiers. */
const ID_KEYS = new Set(["id", "code", "key", "name", "from", "to", "binding", "kind", "value", "tone", "mode"]);
function prose(v, out = [], key = null) {
  if (typeof v === "string") { if (!ID_KEYS.has(key)) out.push(v); }
  else if (Array.isArray(v)) v.forEach((x) => prose(x, out, key));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) prose(x, out, k);
  return out;
}

const WIKI = [["Architecture", "wiki-architecture"], ["Agents & Metrics", "wiki-agents"], ["Decision Pipeline", "wiki-pipeline"], ["Execution", "wiki-execution"], ["Switches", "wiki-switches"], ["Glossary", "wiki-glossary"]];

test("NW1 the menu: the Wiki group is last, six pages in order, each routed, open to every viewer, closed by default", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const g = u.NAV_GROUPS.at(-1);
  assert.equal(g.title, "Wiki");
  assert.deepEqual(g.items.map((i) => [i.label, i.key]), WIKI);
  for (const i of g.items) assert.equal(i.href, `/#/${i.key}`);
  assert.equal(g.ownerOnly, undefined, "the Wiki describes; it shows no account data");
  assert.equal(g.defaultOpen, undefined);
  assert.deepEqual(u.content.WIKI_PAGES.map((p) => [p.label, p.key]), WIKI, "the pages' own titles are the menu's labels");
  for (const p of u.content.WIKI_PAGES) assert.ok(p.lead.length > 20 && p.lead.endsWith("."), p.key);
  const app = src("App.tsx");
  for (const [, key] of WIKI) assert.match(app, new RegExp(`"${key}": Wiki[A-Z]\\w+`), key);
  for (const [, key] of WIKI) assert.equal(key in u.OWNER_PAGES, false);
});

test("NW2 the five Workers are the Wrangler files' names, in the SSOT's order, and every binding is declared by its Worker", { skip: NO_UI_DEPS }, async () => {
  const { content: c } = await ui();
  assert.deepEqual(c.WORKERS.map((w) => w.name), Object.keys(WRANGLER));
  for (const [name, file] of Object.entries(WRANGLER)) assert.equal(nameOf(file), name, file);
  assert.equal(new Set(c.WORKERS.map((w) => w.title)).size, 5);
  for (const b of c.BINDINGS) {
    assert.ok(b.from in WRANGLER && b.to in WRANGLER, `${b.from} -> ${b.to}`);
    const text = read(WRANGLER[b.from]);
    if (b.kind === "Durable Object") {
      // The hub lives in Nexus: another Worker names Nexus as the script, Nexus itself declares the class.
      assert.match(text, new RegExp(`"name":\\s*"${b.binding}",\\s*"class_name":\\s*"PushHub",\\s*"script_name":\\s*"${b.to}"`), `${b.from} ${b.binding}`);
    } else {
      assert.match(text, new RegExp(`"binding":\\s*"${b.binding}",\\s*"service":\\s*"${b.to}"`), `${b.from} ${b.binding} -> ${b.to}`);
    }
  }
  assert.match(read(WRANGLER["xauusd-nexus-dashboard"]), /"name":\s*"PUSH_HUB",\s*"class_name":\s*"PushHub"\s*\}/, "Nexus owns the hub");
  // The stores named are bound where the text says, and the queue is the one queue.
  const root = read(WRANGLER["xauusd-ai-trading-assistant"]);
  for (const s of c.STORES.filter((x) => ["D1", "KV", "R2"].includes(x.kind) && x.owner.startsWith("AI Worker"))) assert.match(root, new RegExp(`"binding":\\s*"${s.name}"`), s.name);
  assert.match(read(WRANGLER["xauusd-fundamental-news-ingestion"]), /"binding":\s*"NEWS_SHADOW"/);
  const queue = c.STORES.find((x) => x.kind === "Queue").name;
  assert.match(root, new RegExp(`"queue":\\s*"${queue}"`));
  // The push topics are the hub's own.
  assert.deepEqual(c.PUSH_TOPICS.map((t) => t.term).sort(), Object.keys(HUB_TOPICS).sort());
});

test("NW3 the gate order is the code's: pre-council gates, the side's guardrails, what follows them, then the signal's gates", { skip: NO_UI_DEPS }, async () => {
  const { content: c } = await ui();
  const de = read("src/decision-engine.mjs");
  assert.deepEqual(c.PRE_COUNCIL_GATES.map((g) => g.id), [...PRE_GATE_IDS]);
  // guardrailsFor adds its checks in this order (a check added on two branches counts once).
  const adds = [...body(de, "export function guardrailsFor(").matchAll(/\badd\("([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(c.GUARDRAILS.map((g) => g.id), [...new Set(adds)]);
  // decide(): the guardrails, the confidence floor, the substitute gate, the strategy agents, the arm, the structure zone.
  const decide = body(de, "export function decide(");
  const marks = ["if (!g.allowed) overruled", 'check: "confidence"', "check: SUBSTITUTE_GATE_CHECK", 'by: "strategy_agents"', 'by: "strategy_arm"', "check: SMC_ZONE_AHEAD_CHECK", 'if (overruled) stance = "WAIT"'];
  assert.ok(inOrder(decide, marks).every((i) => i >= 0), `decide() no longer runs ${marks.join(" < ")}: ${inOrder(decide, marks)}`);
  assert.deepEqual(c.GATES_AFTER.map((g) => g.id), ["confidence", SUBSTITUTE_GATE_CHECK, "strategy_agents", "strategy_arm", SMC_ZONE_AHEAD_CHECK, DECIDE_PRICE_CHECK_ID]);
  // The decide-price gate is applied to the built record, after decide().
  assert.ok(de.indexOf("applyDecidePriceGate(record") > de.indexOf("export function decide("));
  // eaSignal: the control flags, range mode, the cell gate, the 5m confirmation, the arm.
  const ea = body(read("src/ea-signal.mjs"), "export async function eaSignal(");
  const eaMarks = ["eaSignalFromDecision(", "applyRangeMode(", "applyCellGate(", "applySmcConfirmGate(", "applyArmGate("];
  assert.ok(inOrder(ea, eaMarks).every((i) => i >= 0), `eaSignal no longer runs ${eaMarks.join(" < ")}`);
  assert.deepEqual(c.SIGNAL_GATES.map((g) => g.id), ["control", "range_mode", "cell_gate", "confirm", "arm"]);
  // How each rule applies today is said for every rule, and a failure is a WAIT.
  for (const g of [...c.PRE_COUNCIL_GATES, ...c.GUARDRAILS, ...c.GATES_AFTER]) assert.ok(["always", "switch", "record"].includes(g.mode), g.id);
  assert.ok(c.PRE_COUNCIL_GATES.every((g) => g.mode === "record"));
  assert.match(c.HELD.text, /WAIT/);
});

test("NW4 the thresholds are the code's defaults: the majority rule per mode, the decay, the confidence floor, the substitute gate", { skip: NO_UI_DEPS }, async () => {
  const { content: c } = await ui();
  assert.deepEqual(c.MAJORITY.modes.map((m) => m.mode), Object.keys(MODE_THRESHOLDS));
  for (const m of c.MAJORITY.modes) {
    const t = MODE_THRESHOLDS[m.mode];
    assert.deepEqual([m.share, m.score, m.reward], [t.quorum_min, t.lean, t.min_rrr], m.mode);
  }
  assert.equal(c.MAJORITY.directionalAt, LEAN);
  assert.equal(c.MAJORITY.decayPerHour, QUORUM_DECAY_PER_HOUR);
  assert.ok(c.MAJORITY.shares.includes(String(LEAN)) && c.MAJORITY.decay.includes(String(QUORUM_DECAY_PER_HOUR)));
  const by = (id) => c.GATES_AFTER.find((g) => g.id === id).text;
  assert.ok(by("confidence").includes(MIN_CONFIDENCE.toFixed(2)) && by("confidence").includes("0.95"));
  assert.match(read("src/decision-engine.mjs"), /Math\.min\(0\.95,/, "the clamp the text names");
  assert.ok(by(SUBSTITUTE_GATE_CHECK).includes(SUBSTITUTE_GATE_RULE.share_below.toFixed(2)) && by(SUBSTITUTE_GATE_CHECK).includes(`+${SUBSTITUTE_GATE_RULE.lean_below.toFixed(2)}`));
  assert.ok(by("strategy_agents").includes(String(LEAN)));
});

test("NW5 execution and switches: the intent kinds, the control modes, the two-minute expiry, the arm limit and the switch families are the code's", { skip: NO_UI_DEPS }, async () => {
  const { content: c } = await ui();
  const omega = read("src/omega-engine.mjs") + read("src/omega-broker.mjs");
  for (const k of c.INTENT_KINDS) assert.ok(omega.includes(`kind: "${k.term}"`), `no intent of kind ${k.term} in the Omega engine`);
  assert.equal(new Set(c.INTENT_KINDS.map((k) => k.term)).size, 10);
  assert.deepEqual(c.CONTROL_MODES.map((m) => m.term), [...CONTROL_MODES]);
  assert.equal(INTENT_TTL_MS, 120_000);
  assert.match(c.INTENT_LIFE.find((s) => s.id === "expired").text, /two minutes/);
  assert.equal(ARM_MAX, 3);
  assert.match(c.SAFEGUARDS.find((s) => s.term === "Strategy arm").text, /up to three/);
  assert.match(read("src/omega-engine.mjs"), /body\.confirm !== "LIVE"/);
  assert.match(c.SAFEGUARDS.find((s) => s.term === "Live arm").text, /typed word LIVE/);
  assert.match(c.SAFEGUARDS.find((s) => s.term === "Kill switch").text, /typed word KILL/);
  assert.deepEqual(c.SWITCH_FAMILIES.map((f) => [f.id, f.label]), FEATURE_SWITCH_GROUPS.map((g) => [g.id, g.label]));
  assert.deepEqual(c.SWITCH_STATES.map((s) => s.value), ["off", "record", "on"]);
  const fs = read("src/feature-switches.mjs");
  assert.deepEqual(c.SWITCH_SOURCES.map((s) => s.id), ["override", "config", "default"]);
  assert.ok(inOrder(fs, ['source: "override"', 'source: "config"', 'source: "default"']).every((i) => i >= 0), "a switch resolves override, then config, then the default");
});

test("NW6 the text keeps the rules: the naming table's words, no venue, address, id or price, and no write or control", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const text = prose(u.content);
  assert.ok(text.length > 150);
  for (const s of text) {
    assert.doesNotMatch(s, /\bwitness(es)?\b|\bquorum\b|\blean(s|ing)?\b/i, `docs/METRIC_NAMING.md section 2 names it otherwise: ${s}`);
    assert.doesNotMatch(s, /OANDA|FX_IDC|FXCM|PEPPERSTONE|IC ?MARKETS|EXNESS|FOREX\.COM|TVC:|COMEX|CAPITALCOM|METATRADER|\bMT5\b/i, s);
    assert.doesNotMatch(s, /@|https?:|\.work\b|\.com\b|\bworkers\.dev\b/i, s);
    assert.doesNotMatch(s, /\d{4}\.\d|\$\s?\d|\bUSD\s?\d/, `no price or account figure: ${s}`);
    assert.doesNotMatch(s, /—|;\s*$/, s);
  }
  // Decision 5: the volume-pivot zones are never called supply or demand zones.
  const pivot = u.content.TERMS.find((t) => t.term === "Volume-pivot zone");
  assert.match(pivot.text, /Not the same thing as the key zones/);
  // The glossary carries the terms the pages lean on, in alphabetical order on the page.
  for (const t of ["R", "ATR", "RVOL", "CPR", "POC", "FVG"]) assert.ok(u.content.TERMS.some((x) => x.term === t), t);
  // One read, GET, and nothing else: no write helper, no method, no other path in the Wiki's files.
  assert.deepEqual(u.WIKI_READS, { metrics: { path: "/api/wiki/metrics", everyMs: 600_000 } });
  for (const f of ["pages/Wiki.tsx", "lib/wikiContent.ts", "lib/wikiMetrics.ts"]) {
    const code = src(f);
    assert.doesNotMatch(code, /\bpost\w*\(|method:|fetch\(|\/omega\/api\//, f);
    assert.deepEqual([...code.matchAll(/["'`](\/api\/[^"'`]*)/g)].map((m) => m[1]), f === "lib/wikiMetrics.ts" ? ["/api/wiki/metrics"] : [], f);
  }
  // The four static pages have no control at all; Agents & Metrics has its filter and nothing else.
  const html = (View, props = {}) => u.renderToStaticMarkup(u.createElement(View, props));
  for (const View of [u.ArchitectureView, u.PipelineView, u.ExecutionView, u.SwitchesWikiView]) assert.doesNotMatch(html(View), /<button|<input|<select|<form|role="switch"/);
  const agents = html(u.AgentsView, { answer: { kind: "ready", data: u.wikiMetricsOf(fixture) } });
  assert.equal((agents.match(/<input/g) || []).length, 1);
  assert.doesNotMatch(agents, /<button|<form|role="switch"/);
  const terms = [...html(u.GlossaryView, { answer: { kind: "unavailable" } }).matchAll(/<dt[^>]*><span[^>]*>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(terms, [...terms].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })));
  assert.equal(terms.length, u.content.TERMS.length);
});

test("NW7 the dictionary read: any body gives a model, a 404 is 'not available yet', another failure is the page's error", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const d = u.wikiMetricsOf(fixture);
  assert.equal(d.version, "cryptophys.wiki-metrics.v1");
  // The fixture is the route's own answer, to the letter (GET /api/wiki/metrics is { status: "ok", ...wikiMetrics() },
  // src/index.ts): a renamed agent, a new metric or a changed shape fails here until the fixture is regenerated, so the
  // page is always checked against what the AI Worker serves. Every agent, metric and term of it is read.
  assert.deepEqual(fixture, JSON.parse(JSON.stringify({ status: "ok", ...wikiMetrics() })), "regenerate test/fixtures/nexus-wiki/metrics.json from wikiMetrics()");
  assert.match(read("src/index.ts"), /url\.pathname === "\/api\/wiki\/metrics"[\s\S]{0,400}?dashboardJson\(\{ status: "ok", \.\.\.wikiMetrics\(\) \}\)/);
  assert.deepEqual([d.agents.length, d.vocabulary.length], [fixture.agents.length, fixture.vocabulary.length]);
  assert.ok(d.agents.length >= 20 && d.vocabulary.length >= 6);
  assert.deepEqual(d.agents.map((a) => [a.id, a.name, a.formerly, a.kind, a.family, a.rooms, a.metrics.length]),
    fixture.agents.map((a) => [a.id, a.name, a.formerly, a.kind, a.family, a.rooms, a.metrics.length]));
  assert.deepEqual(d.agents.flatMap((a) => a.metrics), fixture.agents.flatMap((a) => a.metrics));
  assert.deepEqual(d.vocabulary, fixture.vocabulary);
  // Dismantled keeps its day and its reason; the source keeps the parts the dictionary gives.
  assert.deepEqual(d.agents.filter((a) => a.dismantled).map((a) => [a.id, a.dismantled]), fixture.agents.filter((a) => a.dismantled).map((a) => [a.id, { on: a.dismantled.on, why: a.dismantled.why }]));
  assert.ok(d.agents.some((a) => a.dismantled) && d.agents.some((a) => !a.dismantled));
  for (const [i, a] of d.agents.entries()) assert.deepEqual(a.source, { indicator: null, pine: null, section: null, builtin: null, candidate: null, ...fixture.agents[i].source }, a.id);
  assert.deepEqual(u.sourceParts({ indicator: "I", pine: "p.txt", section: null, builtin: null, candidate: null }), [{ k: "Indicator", v: "I", code: false }, { k: "Script", v: "p.txt", code: true }]);
  assert.deepEqual(u.sourceParts(null), []);
  assert.deepEqual(u.wikiMetricsOf({ agents: [{ id: "a", source: "Some indicator", dismantled: true }, { id: "b", source: {}, dismantled: { why: "x" } }] }).agents.map((a) => [a.source?.indicator ?? null, a.dismantled]),
    [["Some indicator", { on: null, why: null }], [null, { on: null, why: "x" }]]);
  for (const body of [null, undefined, 7, "x", [], {}, { error: "Not found" }, { agents: "no", vocabulary: 3 }]) assert.deepEqual(u.wikiMetricsOf(body), { version: null, agents: [], vocabulary: [] });
  // Malformed entries are skipped, never shown half-filled; a metric without a label is listed under its field.
  const odd = u.wikiMetricsOf({ version: 2, agents: [null, {}, { id: "a", metrics: [null, {}, { field: "f", fields: ["f", 3, null, {}] }, { label: "L", computes: 5, fields: "no" }], rooms: ["1H", 4, null, {}] }], vocabulary: [null, { formerly: "x" }, { term: "T" }] });
  assert.equal(odd.version, "2");
  assert.deepEqual(odd.agents, [{ id: "a", name: "a", formerly: null, kind: null, family: null, rooms: ["1H", "4"], dismantled: null, source: null,
    metrics: [{ field: "f", fields: ["f", "3"], label: "f", computes: null, formerly: null, source: null }, { field: "", fields: [], label: "L", computes: null, formerly: null, source: null }] }]);
  assert.deepEqual(odd.vocabulary, [{ term: "T", formerly: null, meaning: null }]);
  // Families in the dictionary's own order; an agent without one is under "Other".
  const families = u.byFamily(d.agents);
  assert.deepEqual(families.map((g) => g.family), [...new Set(fixture.agents.map((a) => a.family))]);
  assert.equal(families.reduce((n, g) => n + g.agents.length, 0), d.agents.length);
  assert.deepEqual(u.byFamily([{ ...d.agents[0], family: null }]).map((g) => g.family), ["Other"]);
  assert.deepEqual([u.heading("order flow"), u.heading("Risk"), u.heading("")], ["Order flow", "Risk", ""]);
  assert.equal(u.formerlyText("New", "Old"), "formerly Old");
  assert.equal(u.formerlyText("Same", "Same"), null);
  assert.equal(u.formerlyText("New", null), null);
  // The filter: an agent by name, former name or id keeps all its metrics; otherwise only its matching metrics.
  const two = u.wikiMetricsOf({ agents: [
    { id: "alpha_one", name: "Alpha Levels", formerly: "The Old Alpha", kind: "hud", family: "levels", metrics: [{ field: "a / b", fields: ["a_up", "b_down"], label: "Upper / lower band", computes: "The band edges." }, { field: "c", fields: ["c"], label: "Centre", formerly: "the pivot" }] },
    { id: "beta", name: "Beta Desk", kind: "desk", family: "risk", metrics: [{ field: "x", fields: ["x_ratio"], label: "Ratio", computes: "One number over another." }] }] }).agents;
  assert.equal(u.filterAgents(d.agents, "  ").length, d.agents.length);
  assert.deepEqual(u.filterAgents(two, "OLD ALPHA").map((a) => [a.id, a.metrics.length]), [["alpha_one", 2]]);
  assert.deepEqual(u.filterAgents(two, "desk").map((a) => a.id), ["beta"]);
  assert.deepEqual(u.filterAgents(two, "b_down").map((a) => [a.id, a.metrics.map((m) => m.field)]), [["alpha_one", ["a / b"]]]);
  assert.deepEqual(u.filterAgents(two, "pivot").map((a) => [a.id, a.metrics.map((m) => m.field)]), [["alpha_one", ["c"]]]);
  assert.deepEqual(u.filterAgents(two, "number over").map((a) => a.id), ["beta"]);
  assert.deepEqual(u.filterAgents(d.agents, "zzz"), []);

  const realFetch = globalThis.fetch;
  const answer = (status, bodyText) => { globalThis.fetch = async () => new Response(bodyText, { status, headers: { "content-type": "application/json" } }); };
  try {
    answer(404, JSON.stringify({ error: "Not found" }));
    assert.deepEqual(await u.readWikiMetrics(), { kind: "unavailable" });
    answer(200, JSON.stringify(fixture));
    const ready = await u.readWikiMetrics();
    assert.equal(ready.kind, "ready");
    assert.equal(ready.data.agents.length, fixture.agents.length);
    answer(503, JSON.stringify({ error: "not_configured" }));
    await assert.rejects(u.readWikiMetrics(), (e) => e instanceof u.ApiError && e.status === 503);
  } finally { globalThis.fetch = realFetch; }
});

test("NW8 the pages: what the dictionary lists and nothing else, the not-served state, and a link to each page that shows the live values", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const html = (View, props = {}) => u.renderToStaticMarkup(u.createElement(View, props));
  const ready = { kind: "ready", data: u.wikiMetricsOf(fixture) };
  const agents = html(u.AgentsView, { answer: ready });
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
  // Every name, label, field and sentence on the page is the dictionary's own string, unchanged.
  for (const a of fixture.agents) {
    assert.ok(agents.includes(`>${esc(a.name)}</span>`), a.name);
    if (a.formerly && a.formerly !== a.name) assert.ok(agents.includes(`formerly ${esc(a.formerly)}`), a.formerly);
    assert.ok(agents.includes(`>${esc(a.source.indicator)}</dd>`), a.source.indicator);
    for (const m of a.metrics) {
      assert.ok(agents.includes(`>${esc(m.label)}</span>`), m.label);
      assert.ok(agents.includes(`>${esc(m.computes)}</span>`), m.computes);
      for (const f of m.fields) assert.ok(agents.includes(`>${esc(f)}</code>`), f);
    }
    if (a.dismantled) { assert.ok(agents.includes(`dismantled ${a.dismantled.on}<`), a.id); assert.ok(agents.includes(`>${esc(a.dismantled.why)}</p>`), `${a.id}: the reason`); }
  }
  // Owner, 2026-12-15: these two are volume-pivot zones, never supply or demand (that is the Supply & Demand page).
  assert.equal(fixture.agents.find((a) => a.id === "order_blocks").name, "Volume-Pivot Zones");
  assert.equal(fixture.agents.find((a) => a.id === "aegis_footprint").name, "Volume Delta & Volume-Pivot Zones");
  assert.doesNotMatch(agents, /supply|demand/i);
  assert.equal((agents.match(/<details/g) || []).length, fixture.agents.length);
  assert.doesNotMatch(agents, /<details[^>]* open/, "closed until a filter is typed");
  const filtered = html(u.AgentsView, { answer: ready, query: "hurst" });
  assert.equal((filtered.match(/<details/g) || []).length, (filtered.match(/<details[^>]* open/g) || []).length);
  assert.ok((filtered.match(/<details/g) || []).length >= 1 && (filtered.match(/<details/g) || []).length < fixture.agents.length);
  // The vocabulary is in the dictionary's order (signal source first), each term with its earlier word and meaning.
  const glossary = html(u.GlossaryView, { answer: ready });
  const at = fixture.vocabulary.map((t) => glossary.indexOf(`>${esc(t.term)}</span>`));
  assert.ok(at.every((i) => i > 0) && at.every((i, k) => k === 0 || i > at[k - 1]), "the dictionary's order");
  for (const t of fixture.vocabulary) assert.ok(glossary.includes(`formerly ${esc(t.formerly)}`) && glossary.includes(esc(t.meaning)), t.term);
  // No agent, metric or vocabulary term is written in the UI: with an empty dictionary none is shown.
  const empty = html(u.AgentsView, { answer: { kind: "ready", data: u.wikiMetricsOf({}) } }) + html(u.GlossaryView, { answer: { kind: "ready", data: u.wikiMetricsOf({}) } });
  assert.ok(empty.includes("No agent in the dictionary") && empty.includes("No term in the dictionary"));
  for (const a of fixture.agents) if (a.formerly) assert.ok(!empty.includes(esc(a.formerly)), a.formerly);
  for (const t of fixture.vocabulary) assert.ok(!empty.includes(`formerly ${esc(t.formerly)}`), t.term);
  const code = src("pages/Wiki.tsx") + src("lib/wikiMetrics.ts");
  for (const a of fixture.agents) assert.ok(!(a.formerly && code.includes(a.formerly)) && !code.includes(`"${a.id}"`) && !(a.formerly && code.includes(`"${a.name}"`)), `${a.id} is written in the UI`);
  // Not served yet: said once, plainly, and the fixed terms still show.
  const off = html(u.GlossaryView, { answer: { kind: "unavailable" } });
  assert.ok(off.includes("Not available yet") && off.includes(">ATR<"));
  assert.ok(html(u.AgentsView, { answer: { kind: "unavailable" } }).includes("Not available yet"));
  // The pages that show the values in force are linked from the page that describes them.
  assert.ok(html(u.PipelineView).includes('href="/#/gating"') && html(u.PipelineView).includes('href="/#/audit"'));
  assert.ok(html(u.SwitchesWikiView).includes('href="/#/switches"'));
  assert.ok(html(u.ExecutionView).includes('href="/#/omega"'));
  // The diagram is inline (no external asset) and names all five Workers' roles plus the owner's terminal.
  const arch = html(u.ArchitectureView);
  assert.match(arch, /<svg[^>]* role="img"[^>]* aria-label="Diagram:/);
  assert.doesNotMatch(arch, /<img|<image|href="http|url\(http/);
  for (const t of ["Owner&#x27;s terminal", "Omega", "AI Worker", "Market data Worker", "News Worker", "Nexus"]) assert.ok(arch.includes(`>${t}</text>`), t);
});
