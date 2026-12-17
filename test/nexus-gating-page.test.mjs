// The Nexus Gating page (Execution › Gating, owner 2026-12-02; the owner-approved mockup "Gating", phase 1): its route
// (after Omega in Execution), its read (GET /api/gating, src/gating-view.mjs, through the real AI Worker route: read only,
// price-free, secret-free), its fixtures (test/fixtures/nexus-gating/*.json, the seed's real answers:
// test/support/nexus-gating-seed.mjs), a node for every check guardrailsFor can emit, no control for a viewer, and each
// owner control posting only to its existing route on the Omega Worker.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { DECISION_LATEST_KEY, guardrailsFor } from "../src/decision-engine.mjs";
import { guardrailIds } from "../src/doctrine-facts.mjs";
import { settingsFrom } from "../src/omega-engine.mjs";
import { ERA_SWITCHES } from "../src/ledger-omega4.mjs";
import { FEATURE_SWITCHES } from "../src/feature-switches.mjs";
import {
  GATING_FS1_CONTROLS, GATING_GATES, GATING_OMEGA_BOUNDS, GATING_OMEGA_CONTROLS, GATE_REASONS, NO_PLAN_REASON, PRICE_HIDDEN, executionPart, gatesOf, harmonicPrzPart, maskDetail, maskPrices, planOf
} from "../src/gating-view.mjs";
import { ERROR_BODY, FILES, OFF_BODY, OPEN_ZONES, TIGHT_ZONES, TRIGGER_NOTE, decisionOf, freshEnv, seedGating, storeDecision, storePlan } from "./support/nexus-gating-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-gating/${f}`));
const MIXED = fixture("gating.json"), PASS = fixture("gating-pass.json"), TRIGGER = fixture("gating-trigger.json"), NOPLAN = fixture("gating-noplan.json"), EMPTY = fixture("gating-empty.json");

/** A price-like number anywhere in a body: grouped thousands ("2,345.67"), a decimal with 4+ integer digits ("2345.6") or 3+ with two decimals. */
const PRICE_LIKE = /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d{4,}\.\d+\b|\b\d{3,}\.\d{2}\b|\b\d+\.\d{2} apart\b/;
/** Every string and number of a body, with its path. */
const leaves = (v, at = "") => (v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => leaves(x, `${at}.${k}`)) : [[at, v]]);
const priceFree = (body, what) => {
  const text = JSON.stringify(body);
  for (const [at, v] of leaves(body)) {
    if (typeof v === "string") { const m = PRICE_LIKE.exec(v); assert.equal(m, null, `${what} ${at}: a price-like number "${m?.[0]}" in "${v.slice(0, 160)}"`); }
    // A number is price-like when it has a fraction and three or more integer digits (gold quotes 2,000 to 5,000).
    if (typeof v === "number") assert.ok(Number.isInteger(v) || Math.abs(v) < 100, `${what} ${at}: a price-like number ${v}`);
  }
  assert.doesNotMatch(text, /"(price|entry|stop|tp1|tp2|market_price|key_levels|management_levels|squeeze|entry_low|entry_high)"\s*:/, `${what}: no price field`);
  assert.doesNotMatch(text, /@[a-z0-9-]+\.[a-z]{2,}|owner-sub|OWNER_ACCESS_SUB|"subject"|"actor_sub"/i, `${what}: no email or identity`);
};

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/gating"; export { GATING_READS, allowedPaths } from "./src/lib/intel"; export { FS_PATH } from "./src/lib/featureSwitches"; export { GatingView, GatingLoading, graphIds } from "./src/pages/Gating"; export { render, VIEWS } from "./scripts/render-entry";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const page = async (d, props = {}) => { const u = await ui(); return u.render(() => u.GatingView({ d, ...props }), d); };

test("GT1 NAV and PAGES: Execution › Risk Gates at /#/gating, key gating, icon Network, directly after Omega", () => {
  const shell = src("components/AppShell.tsx");
  const nav = shell.slice(shell.indexOf("export const NAV_GROUPS"), shell.indexOf("export const NAV ="));
  // N1 (owner 2026-12-05): "Risk Gates", the route and key unchanged.
  assert.deepEqual([...nav.matchAll(/\{ title: "([^"]+)"/g)].map((m) => m[1]), ["Command", "Execution", "Athena", "Technical", "Fundamental", "Analytics", "Intelligence", "System", "Wiki"]); // Athena (owner 2026-12-17) after Execution; the Wiki (owner 2026-12-15) last
  const exec = nav.slice(nav.indexOf('{ title: "Execution"'), nav.indexOf('{ title: "Athena"')); // Athena (owner 2026-12-17) next
  assert.deepEqual([...exec.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]), ["Omega", "Risk Gates"]);
  assert.match(exec, /\{ label: "Risk Gates", href: "\/#\/gating", key: "gating", icon: Network \}/);
  assert.match(shell, /import \{[^}]*\bNetwork\b[^}]*\} from "lucide-react";/);
  const app = src("App.tsx");
  assert.match(app, /const Gating = lazy\(\(\) => import\("\.\/pages\/Gating"\)\);/);
  assert.match(app, /omega: Omega, gating: Gating, model: Model,/);
});

test("GT2 the fixtures are the seed's answers, byte for byte: the real engine's decisions through the real readGatingView", async () => {
  const seed = await seedGating();
  for (const [name, key] of Object.entries(FILES)) assert.deepEqual(fixture(name), seed[key], `${name}: regenerate with \`node test/support/nexus-gating-seed.mjs --write\``);
  assert.deepEqual(Object.keys(MIXED), ["status", "schema", "generated_at", "server_ms", "decision", "witnesses", "quorum", "guardrails", "thresholds", "switches", "config", "omega", "execution", "execution_gating", "harmonic_prz", "harmonic_nav", "smc_zone_ahead", "mss_witness", "cell_evidence"]);
  assert.equal(MIXED.schema, "cryptophys.gating-view.v1");
  // PR-RFC2b-SMC: the seed's decisions carry a record-mode smc_zone_ahead (a 1H swing Supply OB 0.4 ATR over the long
  // entry): every BUY decision would have been blocked; the tally reads the one stored row.
  assert.deepEqual([MIXED.smc_zone_ahead.latest.mode, MIXED.smc_zone_ahead.latest.long.block, MIXED.smc_zone_ahead.latest.long.ob.tf, MIXED.smc_zone_ahead.recent.decisions], ["record", true, "1H", 1]);
  // Mixed: the BUY held back by room; the long side fails room alone, the short quorum and room; every gate unread.
  assert.deepEqual([MIXED.decision.stance, MIXED.decision.overruled.wanted, MIXED.decision.overruled.failed.map((f) => f.check)], ["WAIT", "BUY", ["room"]]);
  assert.deepEqual(MIXED.guardrails.long.checks.filter((c) => !c.pass).map((c) => c.id), ["room"]);
  assert.deepEqual(MIXED.guardrails.short.checks.filter((c) => !c.pass).map((c) => c.id), ["quorum", "room"]);
  assert.deepEqual(MIXED.execution.gates.map((g) => g.state), ["unread", "unread", "unread", "unread", "unread"]);
  assert.equal(MIXED.execution.signal.awaiting_reason, null, "a WAIT has no awaiting_reason");
  // Pass: BUY at a limit, Omega's stored plan for it awaits nothing: the EA receives BUY; trigger: a market BUY whose
  // stored plan awaits the trigger's sentence: held at the entry trigger, the rest not reached; noplan: no stored plan for
  // this decision: the signal and every gate unread, with the reason (never computed).
  assert.deepEqual([PASS.execution.source, PASS.execution.plan.current, PASS.execution.plan.notes], ["stored", true, ["live_not_armed"]]);
  assert.equal(PASS.execution.signal.side, "BUY");
  assert.deepEqual(PASS.execution.gates.map((g) => g.state), ["skip", "pass", "skip", "skip", "pass"]);
  assert.deepEqual([TRIGGER.execution.signal.side, TRIGGER.execution.signal.awaiting_reason], ["NONE", "waiting for a verified 5m (or 15m) Prophet buy confirmation"]);
  assert.deepEqual(TRIGGER.execution.gates.map((g) => g.state), ["fail", "unread", "unread", "unread", "unread"]);
  assert.deepEqual([NOPLAN.execution.signal.side, NOPLAN.execution.plan.current, NOPLAN.execution.blackout], [null, false, null]);
  assert.match(NOPLAN.execution.unread_reason, /^no stored signal state for this decision: Omega's last plan is for OANDA:XAUUSD:15:/);
  assert.deepEqual(NOPLAN.execution.gates.map((g) => [g.state, g.words]), GATING_GATES.map(() => ["unread", NOPLAN.execution.unread_reason]));
  // Empty: no decision; the code's thresholds, the switches, the config and Omega still answer.
  assert.deepEqual([EMPTY.decision, EMPTY.guardrails, EMPTY.quorum], [null, null, null]);
  assert.deepEqual(EMPTY.thresholds.modes.intraday, { quorum_min: 0.5, min_rrr: 1.5, lean: 0.15, target: "rrr" });
  // The FS1 rows: the seven controls, then the three shown read only; the two Omega controls with settingsFrom's bounds.
  assert.deepEqual(MIXED.switches.map((r) => r.key), [...GATING_FS1_CONTROLS, "GRID_ADAPT_MODE", "HARMONIC_PRZ_LEVEL_MODE", "HARMONIC_NAV_MODE", "HARMONIC_1M_PRZ_MODE", "profit_lock_gate", "limit_first", "SL_LIQUIDITY_BUFFER_MODE", "LIMIT_FIRST_DISCIPLINE_MODE", "SCALP_HORIZON_WEIGHTS_MODE", "ICT_SETUP_MODE", "ORB_REGIME_ROUTER_MODE", "MSS_WITNESS_MODE", "PRE_COUNCIL_GATES_MODE", "CELL_GATE_EVIDENCE_MODE"]);
  // RFC2c: the switches read only (record by default), and the latest decision's execution-gating record, price-free.
  assert.ok(MIXED.switches.filter((r) => r.key.endsWith("_MODE") && ["SL_LIQUIDITY_BUFFER_MODE", "LIMIT_FIRST_DISCIPLINE_MODE", "SCALP_HORIZON_WEIGHTS_MODE", "ORB_REGIME_ROUTER_MODE"].includes(r.key)).every((r) => r.value === "record"));
  assert.ok(Array.isArray(MIXED.execution_gating));
  assert.deepEqual(GATING_FS1_CONTROLS, ["ZONE_PRIORITY", "ZONE_AHEAD_MODE", "SMC_ZONE_AHEAD_MODE", "TP1_KEY_ZONE_MODE", "ROOM_BREAKOUT_WAIVE", "AGENT_VETO_RULE", "COUNCIL_CONF_RETRY", "SMC_CONFIRM_MODE", "AMD_MANIPULATION_GUARD_MODE", "AMD_CORROBORATION_MODE",
    "AMD_GUARD_SCOPE", "SQUEEZE_GUARD", "COUNCIL_SKIP_BLOCKED", "RANGE_CELL_GATE", "BLACKOUT_BEFORE_MINUTES", "BLACKOUT_AFTER_MINUTES",
    "CELL_GATE_MIN_SETUPS", "CELL_GATE_MIN_MEAN_R", "TP1_MIN_R", "STRATEGY_VETOES_OFF"], "PR-G2.1's five rows, PR-G2.4's two, PR-G2.5's TP1_MIN_R and PR-G2.6's token row are Gating controls");
  for (const k of GATING_FS1_CONTROLS) assert.equal(FEATURE_SWITCHES.find((e) => e.key === k)?.write, "feature-switch", `${k} is an FS1 feature-switch row (SMC_CONFIRM_MODE since PR 794)`);
  assert.deepEqual(MIXED.omega.controls, ["be_commission_per_lot", "be_slippage_points"]);
  for (const k of GATING_OMEGA_CONTROLS) {
    assert.ok(ERA_SWITCHES.includes(k), `${k} is an era switch`);
    assert.equal(FEATURE_SWITCHES.some((e) => e.key === k), false, `${k} is not an FS1 row`);
    const [lo, hi] = GATING_OMEGA_BOUNDS[k];
    assert.equal(settingsFrom({ [k]: lo }).error, undefined);
    assert.equal(settingsFrom({ [k]: hi }).error, undefined);
    assert.match(settingsFrom({ [k]: hi + 0.01 }).error, new RegExp(`${k} must be a number from ${lo} to ${hi}`), "the bounds are settingsFrom's");
  }
  // The off and error bodies are src/index.ts' own.
  const idx = read("src/index.ts");
  assert.match(idx, /dashboardJson\(\{ status: "error", error: "gating_unavailable" \}, 500\)/);
  assert.deepEqual([fixture("gating-off.json"), fixture("gating-error.json")], [OFF_BODY, ERROR_BODY]);
});

test("GT3 the real route: GET /api/gating through the AI Worker answers the seed's shape, no-store, read only, behind INTEL_VIEWS", async () => {
  const { loadWorker } = await import("./support/webhook-harness.mjs");
  const worker = await loadWorker();
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const call = async (env, method = "GET") => { const r = await worker.fetch(new Request("https://worker.test/api/gating", { method }), env, ctx); return { status: r.status, headers: r.headers, body: await r.json() }; };
  const env = await freshEnv();
  const stored = decisionOf(TIGHT_ZONES, "limit"), raw = JSON.stringify(stored);
  assert.match(raw, /3990\.00–3997\.00/, "the stored decision's room and levels details print the zones' prices");
  // As the seed stores it (KV and, PR-RFC2b-SMC, its engine_decisions row for the tallies).
  await storeDecision(env, stored);
  const r = await call(env);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /json/);
  assert.match(r.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(Object.keys(r.body), Object.keys(MIXED));
  assert.equal(r.body.decision.decision_key, MIXED.decision.decision_key);
  assert.deepEqual(r.body.guardrails, MIXED.guardrails, "the masked checks, the triggers and the vetoes");
  assert.deepEqual([r.body.witnesses, r.body.quorum, r.body.switches, r.body.omega, r.body.config], [MIXED.witnesses, MIXED.quorum, MIXED.switches, MIXED.omega, MIXED.config]);
  priceFree(r.body, "the route's body");
  // Strictly read only (PR 807 ruling), from a cold bundle (every schema memo unset): D1 throws on any statement that is
  // not a SELECT (prepare, exec, batch) and KV throws on any put or delete. The route still answers 200 with every part,
  // the execution section from the stored state (the EA control and Omega's planner record), and nothing was attempted.
  const cold = await loadWorker();
  const attempted = [];
  const guard = (e) => {
    const db = e.DB, kv = e.SIGNAL_CACHE;
    const no = (what) => { attempted.push(what); throw new Error(`read-only route attempted ${what}`); };
    return { ...e,
      DB: { ...db, prepare: (sql) => (/^\s*(?:SELECT|WITH)\b/i.test(sql) ? db.prepare(sql) : no(String(sql).slice(0, 80))), exec: (sql) => no(`exec ${String(sql).slice(0, 60)}`), batch: () => no("batch") },
      SIGNAL_CACHE: { ...kv, get: (...a) => kv.get(...a), put: (k) => no(`kv put ${k}`), delete: (k) => no(`kv delete ${k}`) } };
  };
  const passEnv = await freshEnv();
  const pass = decisionOf(OPEN_ZONES, "market");
  await passEnv.SIGNAL_CACHE.put(DECISION_LATEST_KEY, JSON.stringify(pass));
  storePlan(passEnv, { notes: "no_side", decision_key: pass.decision_key, awaiting_reason: TRIGGER_NOTE, awaiting_side: "BUY" });
  for (const e of [env, passEnv]) {
    const res = await cold.fetch(new Request("https://worker.test/api/gating"), guard(e), ctx);
    const b = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(attempted, [], "no DDL, no insert or update, no KV put or delete");
    for (const k of ["decision", "witnesses", "quorum", "guardrails", "thresholds", "switches", "config", "omega", "execution"]) assert.notEqual(b[k], null, `${k} answers`);
    assert.equal(b.execution.source, "stored");
  }
  const held = await (await cold.fetch(new Request("https://worker.test/api/gating"), guard(passEnv), ctx)).json();
  assert.deepEqual([held.execution.signal.side, held.execution.signal.awaiting_reason, held.execution.gates.map((g) => g.state)], ["NONE", TRIGGER_NOTE, ["fail", "unread", "unread", "unread", "unread"]], "the stored awaiting_reason");
  assert.deepEqual(held.execution, TRIGGER.execution, "the same execution section as the seed's");
  // Its own reads are SELECTs and KV gets: it calls no eaSignal, no schema check, no readSettings, no readLatestDecision.
  const view = read("src/gating-view.mjs");
  assert.doesNotMatch(view, /\beaSignal\(|\breadSettings\(|\breadLatestDecision\(|ensure\w*Schema\(/, "no call that may write");
  assert.match(view, /SELECT ms, detail FROM omega_events WHERE action = 'plan' ORDER BY id DESC LIMIT 1/);
  assert.match(read("src/omega-broker.mjs"), /await event\(db, now, "engine", "plan", detail\);/, "the planner record the view reads is the bridge sync's");
  // Any other method is refused; INTEL_VIEWS off answers its 404 before any read.
  for (const m of ["POST", "PUT", "DELETE"]) assert.equal((await call(env, m)).status, 405, m);
  const off = await call({ ...env, INTEL_VIEWS: "off" });
  assert.deepEqual([off.status, off.body], [404, OFF_BODY]);
  // The route sits with the Intelligence views (Nexus only, behind Access) and is answered before the strategy memo's read.
  const idx = read("src/index.ts");
  assert.match(idx, /const INTEL_VIEW_PATHS: readonly string\[\] = \[[^\]]*"\/api\/gating"\]/);
  assert.ok(idx.indexOf('if (url.pathname === "/api/gating") {') < idx.indexOf("const strategy = await readStrategyMemo(env);"));
  assert.match(idx, /if \(url\.pathname === "\/api\/gating" && request\.method !== "GET"\) return dashboardJson\(\{ status: "method_not_allowed" \}, 405\);/);
});

test("GT4 price-free and secret-free: every fixture and the masking rule (room's ATR form, else \"price hidden\")", () => {
  for (const [name] of Object.entries(FILES)) priceFree(fixture(name), name);
  // Room: the squeezed corridor's width in ATR (the decision's own squeeze.corridor_atr); the open form keeps its ATR.
  const sq = guardrailsFor(1, { cards: [], quorum: { long_share: 0.9, short_share: 0.1, score: 0.4 }, strategy: { price: 4000, atr_h1: 10, key_levels: { zones: TIGHT_ZONES.map((z) => ({ ...z })) } }, inputs: {}, env: {} }).checks.find((c) => c.id === "room").detail;
  assert.match(sq, /3990\.00–3997\.00/);
  assert.equal(maskDetail("room", sq, { squeeze: { corridor_atr: 0.7 } }), "price is squeezed: the key zones below and above price are 0.7 times the 1H average range apart, less than one 1H average range");
  assert.equal(maskDetail("room", sq), `price is squeezed: the key zones below and above price are ${PRICE_HIDDEN} apart, less than one 1H average range`);
  assert.equal(maskDetail("room", "the key zones below and above price are 32.00 apart (3.2 times the 1H average range; at least 1 needed)"), "the key zones below and above price are 3.2 times the 1H average range apart (at least 1 needed)");
  assert.equal(maskDetail("room", "a corridor 7.25 wide (0.7 ATR)"), `a corridor ${PRICE_HIDDEN} wide (0.7 ATR)`, "a room detail in no known form: its money figures hidden");
  // Any other check: any price-like number or range hidden; R, ATR, shares, dates and times kept.
  assert.equal(maskPrices("entry price holds at the 3990.00–3997.00 key zone (zone 3990), stop beyond 2,345.67"), `entry price holds at the ${PRICE_HIDDEN} key zone (zone ${PRICE_HIDDEN}), stop beyond ${PRICE_HIDDEN}`);
  assert.equal(maskPrices("Wed 2026-12-02 08:45 UTC: 2.1R, 0.4 ATR, 85% (more than 50% needed), bounds 0.5–1.5"), "Wed 2026-12-02 08:45 UTC: 2.1R, 0.4 ATR, 85% (more than 50% needed), bounds 0.5–1.5");
  const stored = JSON.stringify(decisionOf(OPEN_ZONES, "limit"));
  assert.match(stored, /32\.00 apart|3995\.00–3998\.00/, "the pass decision's details carry prices before masking");
  assert.doesNotMatch(read("src/gating-view.mjs"), /\.put\(|\.delete\(|INSERT |UPDATE |DELETE FROM|CREATE TABLE|ALTER TABLE/, "the view writes nothing itself");
});

test("GT5 a node for every check id guardrailsFor can emit, in its order (read from the code), and for every execution gate", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const code = read("src/decision-engine.mjs");
  const body = code.slice(code.indexOf("export function guardrailsFor("), code.indexOf("export function aimedAgentPlans("));
  const ids = [...new Set([...body.matchAll(/\badd\("([a-z_]+)"/g)].map((m) => m[1]))];
  assert.ok(ids.length >= 9, `found ${ids.length} check ids`);
  assert.deepEqual([...u.GUARD_IDS], ids, "the guardrail nodes are guardrailsFor's checks, in order: a new check needs a node");
  for (const id of [...ids, ...guardrailIds({ ZONE_PRIORITY: "on", KEY_LEVEL_ZONE_TYPES: "on" }).filter((x) => x !== "confidence")]) assert.ok(u.NODE_BY_ID[id], `a node for ${id}`);
  assert.ok(u.NODE_BY_ID.confidence, "and for the confidence floor");
  // The execution gates in eaSignal's order: entry trigger, GRID_ADAPT, range, cell, arm (kill, pause and blackout are flags).
  assert.deepEqual([...u.GATE_IDS], [...GATING_GATES]);
  assert.deepEqual([...GATING_GATES], ["entry_trigger", "grid_adapt", "range_mode", "cell_gate", "arm_gate"]);
  const sig = read("src/ea-signal.mjs");
  const order = ["entryTriggerFor(decision", "applyGridChoice(out", "applyRangeMode(adapted", "applyCellGate(ranged", "applyArmGate(gated"].map((t) => sig.indexOf(t));
  assert.ok(order.every((x) => x > 0) && order.every((x, i) => i === 0 || x > order[i - 1]), `eaSignal's order: ${order}`);
  for (const [gate, codes] of Object.entries(GATE_REASONS)) for (const c of codes) assert.match(read(gate === "arm_gate" ? "src/ea-signal.mjs" : "src/htf-cells.mjs"), new RegExp(`"${c}"`), `${c} is the code's`);
  assert.ok(u.NODE_BY_ID.flag_control && u.NODE_BY_ID.flag_blackout, "kill and pause, and the blackout, are the Omega node's side band");
  // A held signal: the gate that held it fails, the ones after are not reached.
  assert.deepEqual(gatesOf({ side: "NONE", awaiting_reason: "cell_below_bar", trade_agent: "range_fade" }, { stance: "BUY", config: { GRID_ADAPT_MODE: "live", RANGE_CELL_GATE: "on", STRATEGY_ARM_MODE: "live" }, tradingMode: "range" }).map((g) => g.state), ["pass", "pass", "pass", "fail", "unread"]);
});

test("GT6 a viewer gets no control: the same panels read only, \"Owner only\"; the owner gets each control", { skip: NO_UI_DEPS }, async () => {
  const CONTROL_NODES = ["zone_ahead", "levels", "room", "council", "stance", "smc_confirm", "range_mode", "cell_gate", "arm_gate", "omega", "flag_control", "flag_blackout"];
  for (const sel of CONTROL_NODES) {
    const viewer = await page(MIXED, { canControl: false, initial: { sel } });
    assert.match(viewer, /Owner only/, `${sel}: the viewer's note`);
    assert.doesNotMatch(viewer, /role="radio"|>Save<|Confirm change|aria-label="Raise|aria-label="Lower/, `${sel}: no control for a viewer`);
    const owner = await page(MIXED, { canControl: true, initial: { sel } });
    assert.doesNotMatch(owner, /Owner only/, `${sel}: the owner has the control`);
    assert.match(owner, sel === "omega" ? /aria-label="Raise be_commission_per_lot"/ : sel === "arm_gate" ? /Reading the arm state/ : sel === "flag_blackout" ? /aria-label="Raise BLACKOUT_BEFORE_MINUTES"/ : /role="radio"/, `${sel}: the owner's control`);
  }
  // A node behind a code constant has no control, for anyone, and says where it changes.
  for (const sel of ["market_open", "grid_adapt"]) {
    const h = await page(MIXED, { canControl: true, initial: { sel } });
    assert.doesNotMatch(h, /role="radio"|Confirm change|aria-label="Raise/, sel);
    assert.match(h, /config: changes via PR|FS1: changes on Master Switch|FS1: changes on Setup/, sel);
  }
  // GRID_ADAPT_MODE moved to this page's Setup tab (owner 2026-12-11): the node says so and links there.
  assert.match(await page(MIXED, { canControl: true, initial: { sel: "grid_adapt" } }), /FS1: changes on Setup[^]*href="\/#\/gating\/setup"/);
  // PR-G2.2: the three knob nodes carry the mode in force's council knob as an owner control (GT18), the modes table where each changes.
  for (const sel of ["reward", "quorum", "confidence"]) {
    const h = await page(MIXED, { canControl: true, initial: { sel } });
    assert.match(h, /council knob \(owner or proposal → shadow\)/, sel);
    assert.match(h, /aria-label="Raise decision\./, sel);
  }
  assert.match(await page(MIXED, { canControl: true, initial: { sel: "w_D1" } }), /auto-tuned \(phase 2\)/, "witness weights are auto-tuned (phase 2)");
  // The unread page (the read failed) has no control either, even for the owner.
  const u = await ui();
  const unread = u.render(() => u.GatingView({ d: null, canControl: true, unread: true, initial: { sel: "zone_ahead" } }), null);
  assert.doesNotMatch(unread, /role="radio"|Confirm change/);
  assert.match(unread, /viewer · read only/);
});

test("GT7 each control posts only to its existing route (URL and method), and the routes exist on the Omega Worker", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const changes = [
    [{ kind: "fs1", key: "ZONE_AHEAD_MODE", value: "all" }, "/omega/api/feature-switches", { key: "ZONE_AHEAD_MODE", value: "all" }],
    [{ kind: "omega", key: "be_commission_per_lot", value: 6 }, "/omega/api/settings", { be_commission_per_lot: 6 }],
    [{ kind: "omega", key: "be_slippage_points", value: 10 }, "/omega/api/settings", { be_slippage_points: 10 }],
    [{ kind: "control", mode: "paused", reason: "news" }, "/omega/api/control", { mode: "paused", reason: "news" }],
    [{ kind: "control", mode: "killed", reason: "stop", confirm: "KILL" }, "/omega/api/control", { mode: "killed", reason: "stop", confirm: "KILL" }],
    [{ kind: "trading_mode", mode: "swing" }, "/omega/api/trading-mode", { mode: "swing" }],
    [{ kind: "trading_mode", action: "auto" }, "/omega/api/trading-mode", { action: "auto" }],
    [{ kind: "strategy_arm", strategy_id: "range_fade", action: "arm", expected_version: 4, request_id: "r1" }, "/omega/api/strategy-arm", { strategy_id: "range_fade", action: "arm", request_id: "r1", expected_version: 4 }],
    [{ kind: "knob", knob: "decision.quorum_min.intraday", value: 0.55, from: 0.5 }, "/omega/api/council-knobs", { knob: "decision.quorum_min.intraday", value: 0.55, confirm: true, from: 0.5 }],
    [{ kind: "knob_reset", knob: "decision.quorum_min.intraday" }, "/omega/api/council-knobs", { knob: "decision.quorum_min.intraday", reset: true }],
    [{ kind: "room_pin", mode: "swing", value: 1.25, from: 1 }, "/omega/api/room-pin", { mode: "swing", value: 1.25, confirm: true, from: 1 }],
    [{ kind: "room_unpin", mode: "swing" }, "/omega/api/room-pin", { mode: "swing", reset: true }]
  ];
  for (const k of GATING_FS1_CONTROLS) { const v = k.startsWith("BLACKOUT_") ? "135" : k === "STRATEGY_VETOES_OFF" ? ["gmi", "swing_sentiment"] : "off"; changes.push([{ kind: "fs1", key: k, value: v }, "/omega/api/feature-switches", { key: k, value: v }]); }
  for (const [c, path, body] of changes) {
    const calls = [];
    const fake = async (url, init) => { calls.push({ url, method: init?.method, body: JSON.parse(init?.body ?? "null"), credentials: init?.credentials }); return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }); };
    const r = await u.sendChange(c, fake);
    assert.equal(r.ok, true, JSON.stringify(c));
    assert.deepEqual(calls, [{ url: path, method: "POST", body, credentials: "same-origin" }], `${c.kind}: one POST to ${path}`);
    assert.equal(u.CONTROL_ROUTES[c.kind === "knob_reset" ? "knob" : c.kind === "room_unpin" ? "room_pin" : c.kind].path, path);
  }
  assert.equal(u.CONTROL_ROUTES.fs1.path, u.FS_PATH, "FS1's own write path (lib/featureSwitches.ts postSwitch)");
  // A refused change reads the route's own error code.
  const refused = await u.sendChange(changes[1][0], async () => new Response(JSON.stringify({ error: "owner_only" }), { status: 403, headers: { "content-type": "application/json" } }));
  assert.deepEqual(refused, { ok: false, error: "owner_only" });
  assert.deepEqual(await u.sendChange(changes[1][0], async () => { throw new Error("down"); }), { ok: false, error: "network" });
  // Every route is an existing owner route of the Omega Worker (never a new one).
  const omega = read("workers/xauusd-omega/src/omega.mjs");
  for (const p of ["/api/feature-switches", "/api/settings", "/api/control", "/api/trading-mode", "/api/strategy-arm", "/api/council-knobs", "/api/room-pin", "/api/witness-weights", "/api/witness-weights/resume", "/api/witness-weights/replay"]) assert.match(omega, new RegExp(`route === "POST ${p.replace(/\//g, "\\/")}"`), p);
  // The page writes nothing else: no fetch of its own, no other POST, no other path.
  const pg = src("pages/Gating.tsx"), lib = src("lib/gating.ts");
  assert.doesNotMatch(pg, /\bfetch\(|method: "POST"/, "the page sends through lib/gating.ts only");
  assert.deepEqual([...lib.matchAll(/"(\/omega\/api\/[a-z/-]+)"/g)].map((m) => m[1]).sort(), ["/omega/api/control", "/omega/api/council-knobs", "/omega/api/room-pin", "/omega/api/settings", "/omega/api/strategy-arm", "/omega/api/strategy-arm", "/omega/api/trading-mode",
    "/omega/api/witness-weights", "/omega/api/witness-weights/replay"], "FS1's is FS_PATH; item 7's two are WEIGHTS_ROUTES (GT22; 2026-12-04: the page no longer calls /resume)");
  assert.match(lib, /fs1: \{ method: "POST", path: FS_PATH \}/);
});

test("GT8 reads: GET only, from GATING_READS (the view, FS1's viewer gate and the witness weights); the page's own states", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.allowedPaths(u.GATING_READS), ["/api/gating", "/omega/api/feature-switches", "/api/weighting/engine"], "the view, FS1's own GET (FS_PATH) and the witness weights (item 7, read only)");
  assert.deepEqual([u.GATING_READS.gating.everyMs, u.GATING_READS.viewer.everyMs, u.GATING_READS.weights.everyMs], [60_000, 60_000, 300_000]);
  const pg = src("pages/Gating.tsx");
  assert.deepEqual([...pg.matchAll(/usePoll\(\(\) => intelGet\(R, "(\w+)"\)/g)].map((m) => m[1]), ["gating", "viewer", "weights"]);
  assert.match(pg, /const canControl = obj\(viewer\.data\)\?\.viewer\?\.can_control === true;/, "the owner gate is FS1's viewer.can_control");
  assert.doesNotMatch(src("lib/intel.ts"), /#[0-9a-fA-F]{3,6}\b/, "no hex-like issue numbers in lib/intel.ts");
  // The states: loading, the unread error line (route and status, retry, last ok), a viewer, saved and failed.
  assert.match(u.render(() => u.GatingLoading(), null), /animate-pulse/);
  const poll = { data: null, error: "/api/gating 502 proxy_failed", loading: false, refresh: () => {}, lastOk: 1, lastFail: 2, failures: 1, stale: false, intervalMs: 60_000 };
  const unread = u.render(() => u.GatingView({ d: null, unread: true, poll }), null);
  for (const t of ["/api/gating 502 proxy_failed", "retry 60s", "last ok", "Retry now"]) assert.ok(unread.includes(t), t);
  const viewer = await page(MIXED, { canControl: false });
  assert.match(viewer, /viewer · read only/);
  const saved = await page(MIXED, { canControl: true, initial: { sel: "omega", status: { phase: "saved", at: Date.parse("2026-12-02T08:53:00Z") }, statusFor: { kind: "omega", key: "be_commission_per_lot", value: 6 } } });
  assert.match(saved, /saved 08:53 UTC · 15:53 GMT\+7/);
  const failed = await page(MIXED, { canControl: true, initial: { sel: "zone_ahead", status: { phase: "failed", error: "owner_only" }, statusFor: { kind: "fs1", key: "ZONE_AHEAD_MODE", value: "all" } } });
  assert.match(failed, /owner_only: viewer\.can_control is false\. Nothing changed\./);
});

test("GT9 the page as approved: tones (pass cyan, fail red, green only for bullish), freshness, the quorum's threshold and OR path; no mismatch chip since PR 802", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const html = await page(MIXED, { canControl: true });
  assert.match(html, /fresh · 7m/);
  assert.match(html, /08:45 UTC · 15:45 GMT\+7/);
  assert.match(html, /BUY held back: room/);
  // pass is the ok cyan and fail the fault red, never the bull green; ▲ and ▼ alone carry the direction colours.
  assert.match(html, /border-ok-fill\/30 bg-ok-fill\/10 text-ok[^"]*" title="pass"/);
  assert.match(html, /border-fault-fill\/30 bg-fault-fill\/10 text-fault[^"]*" title="fail"/);
  assert.doesNotMatch(html, /text-bull[^"]*" title="pass"|bg-bull-fill\/10[^"]*" title="pass"/);
  assert.doesNotMatch(src("pages/Gating.tsx") + src("lib/gating.ts"), /\b(?:emerald|rose|green|red)-\d|#[0-9a-f]{6}\b/i, "no palette colour or hex");
  // THE quorum threshold is the mode's quorum_min, with the OR path; share_needed_above only in the side panel.
  assert.match(html, /&gt; 50% or score ≥ 0\.15/);
  assert.doesNotMatch(html, /share_needed_above/);
  const panel = await page(MIXED, { initial: { sel: "quorum" } });
  assert.match(panel, /share_needed_above/);
  assert.match(panel, /scoreDir ≥ LEAN and share &gt; opposing/);
  // The known mismatch is gone: PR 802 merged (the council's evidence states the mode's quorum_min), so the chip is off.
  assert.equal(u.QUORUM_PROMPT_MISMATCH, false);
  assert.doesNotMatch(html + panel, /known mismatch/);
  assert.equal((src("lib/gating.ts").match(/export const QUORUM_PROMPT_MISMATCH = false;/g) ?? []).length, 1);
  // The ev warning stays on ZONE_AHEAD_MODE; the era warning on the two Omega settings.
  assert.match(await page(MIXED, { initial: { sel: "zone_ahead" } }), /Not an era switch\..*restarts the mode evidence/s);
  assert.match(await page(MIXED, { initial: { sel: "omega" } }), /Changing this starts a new parity era\./);
  // WAIT: the trigger's own sentence per side, as recorded.
  assert.match(await page(MIXED, { initial: { sel: "entry_trigger" } }), /the stance is WAIT · ▲ waiting for a verified 5m \(or 15m\) Prophet buy confirmation · ▼ waiting for a verified 5m \(or 15m\) Prophet sell confirmation/);
  // LIQUIDITY is council only, never counted; its edge goes to the council, not the quorum.
  assert.match(html, /Liquidity \(lens B\)/);
  assert.match(html, /council only/);
});

test("GT10 the render check registers a view per state; the page is in the token, review and poll-state lists; the docs", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const names = u.VIEWS.map((v) => v.name).filter((n) => n.startsWith("Gating"));
  for (const n of ["GatingMixed", "GatingPass", "GatingTrigger", "GatingEmpty", "GatingOff", "GatingUnread", "GatingLoading", "GatingPanelConstant", "GatingPanelOwnerConfirm", "GatingPanelViewer", "GatingPanelOmega", "GatingPanelOmegaSaved", "GatingPanelOmegaFailed"]) assert.ok(names.includes(n), n);
  assert.match(read("test/nexus-tokens.test.mjs"), /"pages\/Gating\.tsx"/);
  assert.match(read("test/nexus-tokens-review.test.mjs"), /"pages\/Gating\.tsx", "lib\/gating\.ts"/);
  assert.match(read("test/nexus-poll-states.test.mjs"), /"pages\/Gating\.tsx"/);
  assert.match(read("docs/CHANGELOG.md"), /Gating page/);
  const ssot = read("docs/SSOT.md");
  assert.match(ssot, /Gating \(`#\/gating`/);
  assert.match(ssot, /GET \/api\/gating/);
});

test("GT11 the execution section from stored state only: the planner record for this decision, else unread with the reason", () => {
  const d = (stance, extra = {}) => ({ decision_key: "K", stance, trading_mode: "intraday", trade: { agent: "zone_pullback", action: "ENTER_LIMIT" }, armed: { mode: "live", ids: [] }, ...extra });
  const cfg = { GRID_ADAPT_MODE: "live", RANGE_CELL_GATE: "on", STRATEGY_ARM_MODE: "live", EA_SIGNALS_ENABLED: "true" };
  const none = executionPart({ decision: d("BUY"), plan: null, config: cfg });
  assert.deepEqual([none.signal.side, none.unread_reason, none.gates.every((g) => g.state === "unread" && g.words === NO_PLAN_REASON)], [null, NO_PLAN_REASON, true]);
  const plan = planOf({ ms: 5, detail: JSON.stringify({ notes: "blackout", decision_key: "K" }) });
  const ok = executionPart({ decision: d("BUY"), plan, config: cfg, control: { mode: "active" } });
  assert.deepEqual([ok.signal.side, ok.blackout, ok.kill, ok.paused, ok.unread_reason], ["BUY", true, false, false, null]);
  const killed = executionPart({ decision: d("WAIT"), plan, config: { ...cfg, EA_SIGNALS_ENABLED: "false" }, control: { mode: "paused" } });
  assert.deepEqual([killed.kill, killed.kill_source, killed.paused, killed.blackout, killed.signal.side, killed.unread_reason], [true, "env", false, null, "NONE", null]);
  assert.deepEqual(killed.gates.map((g) => g.words), GATING_GATES.map(() => "the stance is WAIT"));
  const cell = executionPart({ decision: d("SELL", { trading_mode: "range", trade: { agent: "range_fade", action: "ENTER_LIMIT" } }), plan: planOf({ ms: 5, detail: { notes: "no_side", decision_key: "K", awaiting_reason: "cell_collecting", awaiting_side: "SELL" } }), config: cfg });
  assert.deepEqual(cell.gates.map((g) => g.state), ["skip", "pass", "pass", "fail", "unread"]);
  assert.equal(planOf({ ms: 1, detail: "not json" }), null);
});

test("GT12 the deploy smoke: \"Smoke test the Gating view\" as the Zones step, price-free; the bundle fetch waits 30 x 5 s", () => {
  const wf = read(".github/workflows/deploy-nexus-dashboard.yml");
  const at = wf.indexOf("- name: Smoke test the Gating view");
  assert.ok(at > wf.indexOf("- name: Smoke test the Zones view"), "after the Zones step");
  const step = wf.slice(at, wf.indexOf("\n      - name:", at + 10));
  assert.match(step, /import \{ accessToken, isAccessLogin \} from "\.\/scripts\/access-token\.mjs";/, "the CI token helper");
  assert.match(step, /const URL_ = "https:\/\/nexus\.cryptophys\.work\/api\/gating";/);
  assert.match(step, /const bare = await fetch\(URL_, \{ redirect: "manual", signal: AbortSignal\.timeout\(20000\) \}\);\n\s+if \(!isAccessLogin\(bare\)\)/, "without the token: the Access redirect");
  assert.match(step, /r = await fetch\(URL_, \{ redirect: "manual", headers: token\.headers, signal: AbortSignal\.timeout\(20000\) \}\);/, "with the token: no redirect followed");
  assert.match(step, /body\?\.reason === "intel_views_off"/, "404 intel_views_off is the off state, a pass");
  assert.match(step, /no-store/);
  assert.match(step, /body\?\.schema !== "cryptophys\.gating-view\.v1"/);
  assert.equal(MIXED.schema, "cryptophys.gating-view.v1");
  // The step's own price check, run on the fixtures (all pass) and on a body with a price (fails).
  const code = step.split("\n").map((l) => l.trim()).filter((l) => /^const (PRICE_LIKE|leaves|priced) =/.test(l)).join("\n");
  assert.equal(code.split("\n").length, 3, "the three lines of the price check");
  const pricedOf = new Function("body", `${code}\nreturn priced.map(([at]) => at);`);
  for (const [name] of Object.entries(FILES)) assert.deepEqual(pricedOf(fixture(name)), [], name);
  assert.deepEqual(pricedOf({ a: { detail: "between 3990.00 and 4004.00" } }), [".a.detail"]);
  assert.deepEqual(pricedOf({ x: [4000.5] }), [".x.0"]);
  assert.deepEqual(pricedOf({ s: "2,345 at 0.4 ATR", n: 0.1263, ms: 1796200200000 }), [".s"]);
  // The base smoke step: the bundle fetch alone waits about 2.5 min (an asset can lag the upload); get() elsewhere as before.
  assert.match(wf, /const get = async \(u, tries = 10, gapMs = 3000\) => \{ for \(let i = 0; i < tries; i\+\+\) \{ try \{ const r = await fetch\(u, \{ signal: AbortSignal\.timeout\(20000\) \}\); if \(r\.ok\) return r; \} catch \{\} await new Promise\(r => setTimeout\(r, gapMs\)\); \} return null; \};/);
  assert.match(wf, /\/\/ lag the upload itself \(#803's first deploy attempt\): the bundle fetch alone waits up to ~2\.5 min, 30 tries 5 s apart\.\n\s+if \(!script \|\| !\(await get\(ORIGIN \+ script\[1\], 30, 5000\)\)\)/);
  assert.equal((wf.match(/await get\([^)]*, \d+, \d+\)/g) ?? []).length, 1, "only the bundle fetch changes its cadence");
});

test("GT13 readOnlyEnv passes only plain config values beside the wrapped DB and SIGNAL_CACHE: no other binding reaches the route (PR 807 review)", async () => {
  const { readOnlyEnv, readGatingView } = await import("../src/gating-view.mjs");
  const touched = [];
  const trap = (name) => new Proxy({}, { get(_t, k) { touched.push(`${name}.${String(k)}`); throw new Error(`${name} touched`); } });
  const env = await freshEnv();
  await env.SIGNAL_CACHE.put(DECISION_LATEST_KEY, JSON.stringify(decisionOf(OPEN_ZONES)));
  const wide = { ...env, AI: trap("AI"), XAUUSD_EVENTS: trap("XAUUSD_EVENTS"), ROOM_TRANSCRIPTS: trap("ROOM_TRANSCRIPTS"), AGENTS: trap("AGENTS"), PUSH_HUB: trap("PUSH_HUB"), WEBHOOK_BUFFER: trap("WEBHOOK_BUFFER"), FLAG: "on", N: 3, B: true };
  const ro = readOnlyEnv(wide);
  assert.deepEqual(Object.keys(ro).filter((k) => ro[k] !== null && typeof ro[k] === "object").sort(), ["DB", "SIGNAL_CACHE"], "the only object bindings are the two wrapped ones");
  assert.equal(ro.FLAG, "on"); assert.equal(ro.N, 3); assert.equal(ro.B, true);
  for (const k of ["AI", "XAUUSD_EVENTS", "ROOM_TRANSCRIPTS", "AGENTS", "PUSH_HUB", "WEBHOOK_BUFFER"]) assert.ok(!(k in ro), k);
  const body = await readGatingView(wide);
  assert.equal(body.schema, "cryptophys.gating-view.v1");
  assert.deepEqual(touched, [], "no other binding was touched");
});

test("GT14 the Gating smoke waits for this commit's AI Worker deploy (the other workflow) by its check-run, read only and bounded; its retry stays", () => {
  const wf = readFileSync(new URL("../.github/workflows/deploy-nexus-dashboard.yml", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../.github/workflows/deploy-worker.yml", import.meta.url), "utf8");
  // The AI Worker workflow's deploy job: its key is the check-run's name.
  const jobKey = worker.match(/^jobs:\n  ([\w-]+):\n/m)[1];
  assert.equal(jobKey, "deploy");
  assert.match(wf, /^permissions:\n  contents: read\n  # [^\n]*\n  checks: read\n  actions: read\n/m, "checks: read and actions: read only, beside contents: read");
  const wait = wf.indexOf("- name: Wait for this commit's AI Worker deploy");
  const smoke = wf.indexOf("- name: Smoke test the Gating view");
  assert.ok(wait > 0 && smoke > wait, "the wait comes right before the Gating smoke");
  const step = wf.slice(wait, smoke);
  assert.match(step, /commits\/\$\{GITHUB_SHA\}\/check-runs\?per_page=100/, "the commit's check-runs (actions/runs?head_sha= lists none for a main commit)");
  assert.doesNotMatch(step.slice(step.indexOf("run: |")), /actions\/runs\?head_sha=/, "the script never lists runs by head_sha");
  assert.ok(step.includes(`select(.app.slug == "github-actions" and .name == "${jobKey}")`), "the deploy job's check, by its name");
  assert.ok(step.includes('select(.path == ".github/workflows/deploy-worker.yml")'), "its run is the AI Worker workflow's");
  // A commit that changes none of deploy-worker.yml's paths deploys no AI Worker: the wait's path rule equals that filter.
  const paths = [...worker.match(/^    paths:\n((?:      - .+\n)+)/m)[1].matchAll(/- "([^"]+)"/g)].map((m) => m[1]);
  const rule = new RegExp(step.match(/AI_PATHS='([^']+)'/)[1]);
  for (const p of paths) {
    const sample = p.endsWith("/**") ? `${p.slice(0, -3)}/x.mjs` : p;
    assert.ok(rule.test(sample), `${p} counts as an AI Worker path`);
  }
  for (const other of ["workers/xauusd-nexus-dashboard/ui/src/x.ts", "docs/CHANGELOG.md", ".github/workflows/deploy-nexus-dashboard.yml", "scripts/x.mjs"]) assert.ok(!rule.test(other), `${other} is not`);
  assert.match(step, /nothing to wait for"; exit 0/, "a Nexus-only change does not wait");
  assert.match(step, /grace=30; \[ -z "\$files" \] && grace=12/, "a check that never appears stops the wait (5 min, 2 when the paths are unknown)");
  assert.match(step, /seq 1 90/, "bounded: 90 x 10 s");
  assert.doesNotMatch(step, /exit 1/, "the wait never fails the deploy; the smoke decides");
  assert.match(wf.slice(smoke, smoke + 4000), /for \(let i = 0; i < 30; i\+\+\)/, "the Gating smoke keeps its retry");
});

test("GT15 PR-RFC2b: HARMONIC_PRZ_LEVEL_MODE read only beside the latest decision's harmonic PRZ record, price-free; a node in the council column", async () => {
  const PRZ = fixture("gating-prz.json");
  // The row: read only here (no control), the value the config's "record".
  const row = PRZ.switches.find((r) => r.key === "HARMONIC_PRZ_LEVEL_MODE");
  assert.deepEqual([row.value, row.source, row.write], ["record", "config", "feature-switch"]);
  assert.equal(GATING_FS1_CONTROLS.includes("HARMONIC_PRZ_LEVEL_MODE"), false, "never a Gating control");
  // The part: the decision's own record, only its price-free fields.
  assert.deepEqual(PRZ.harmonic_prz, {
    mode: "record", applied: false,
    counts: { scanned: 11, key_level: 0, waypoint: 1, held: 0, capped: 0, removed: 0, rejected: 10 },
    micro: { gmi_absorption: 0, lens_b_sweep: 0, smc_choch_plus: 0 }, cautions: [],
    effect: { zones_without: 19, zones_with: 19, zones_added: 0, zones_removed: 0, zones_with_prz: 0, candidates_added: 0, candidates_removed: 0 }
  });
  for (const f of ["gating.json", "gating-pass.json", "gating-trigger.json", "gating-noplan.json", "gating-empty.json"]) assert.equal(fixture(f).harmonic_prz, null, `${f}: no record, null`);
  assert.equal(harmonicPrzPart(null), null);
  assert.equal(harmonicPrzPart({ harmonic_prz: { mode: "off" } }), null);
  const leak = harmonicPrzPart({ harmonic_prz: { mode: "on", applied: true, cautions: [{ side: "long", text: "a PRZ at 4012.5" }], patterns: [{ prz_low: 4001 }] } });
  assert.equal(leak.applied, true);
  assert.equal(leak.cautions[0].text.includes("4012"), false, "a smuggled price is masked");
  assert.equal("patterns" in leak, false, "only the whitelisted fields are copied");
  // The page: the node in the council column after smc_confirm, read only (fs1_page), its result from the part.
  const lib = read("workers/xauusd-nexus-dashboard/ui/src/lib/gating.ts");
  assert.match(lib, /export const COUNCIL_IDS = \["allowed", "council", "confidence", "stance", "smc_confirm", "harmonic_prz", "harmonic_nav"\] as const;/);
  assert.match(lib, /\{ k: "HARMONIC_PRZ_LEVEL_MODE", v: swValue\(g, "HARMONIC_PRZ_LEVEL_MODE"\), where: "fs1_page" \}/);
  const page = read("workers/xauusd-nexus-dashboard/ui/src/pages/Gating.tsx");
  assert.match(page, /smc_confirm: "D", harmonic_prz: "D",/);
  assert.match(page, /cards\(\["allowed", "council", "confidence", "stance", "smc_confirm", "harmonic_prz", "harmonic_nav"\]\)/);
  // The route stays read only: readGatingView takes the part from the stored decision, through readOnlyEnv.
  assert.match(read("src/gating-view.mjs"), /harmonic_prz: harmonicPrzPart\(decision\)/);
});

// ---------------------------------------------------------------- PR-RFC2a: the AMD guard and corroboration on the page

import { readGatingView as readGatingViewAmd, readOnlyEnv as readOnlyEnvAmd } from "../src/gating-view.mjs";
import { amdGuardRecord, amdCorroborationRecord, AMD_GUARD_CHECK } from "../src/amd-guard.mjs";

/** The pass decision (a BUY at a limit) with the stamps the engine writes at record or on, and its RFC1-comparable outcome. */
function amdDecision({ mode = "record", held = false } = {}) {
  const d = decisionOf(OPEN_ZONES, "limit");
  const active = { state: "MANIPULATION", direction: -1, manipulation: { reclaimed: false } };
  const overruled = held ? { by: "guardrail", wanted: "BUY", failed: [{ check: AMD_GUARD_CHECK, detail: "the AMD phase reads MANIPULATION (a buy-side sweep above the accumulation, not reclaimed): no new entry until it reclaims or resolves" }] } : null;
  const stance = held ? "WAIT" : d.stance;
  return {
    ...d, stance, ...(held ? { overruled, trade: null } : {}),
    amd_guard: amdGuardRecord({ mode, analysis: active, stance, overruled }),
    amd_corroboration: amdCorroborationRecord({ mode, corroboration: { gmi_absorption: -1, lens_b_sweep: 0 }, footprintStatus: "SELL WALL LIMIT", stance: held ? "WAIT" : "BUY" }),
    ...(held ? {} : { amd_outcome: { rule: "rfc1_cell_c_own_net", status: "closed", net_r: -0.8, gross_r: -0.7 } })
  };
}
async function amdBody(decision, extraEnv = {}) {
  const env = { ...(await freshEnv()), ...extraEnv };
  await env.SIGNAL_CACHE.put(DECISION_LATEST_KEY, JSON.stringify(decision));
  return { status: "ok", ...(await readGatingViewAmd(env, { now: Date.parse(decision.bar_close) + 7 * 60_000 })) };
}

test("GT-AMD1 the route: the decision's AMD stamps and both switches pass through readOnlyEnv, price-masked; the switches are Gating FS1 controls", async () => {
  const body = await amdBody(amdDecision());
  priceFree(body, "amd body");
  assert.deepEqual(body.decision.amd_guard, { mode: "record", state: "MANIPULATION", direction: -1, reclaimed: false, active: true, analyzed: true, would_block: true, applied: false, side: "BUY", reason: AMD_GUARD_CHECK });
  assert.deepEqual([body.decision.amd_corroboration.side, body.decision.amd_corroboration.counter_absorption, body.decision.amd_corroboration.would_block, body.decision.amd_corroboration.footprint_status], ["BUY", true, true, "SELL WALL LIMIT"]);
  assert.deepEqual(body.decision.amd_outcome, { rule: "rfc1_cell_c_own_net", status: "closed", net_r: -0.8 });
  const rows = body.switches.filter((r) => /^AMD_(MANIPULATION_GUARD|CORROBORATION)_MODE$/.test(r.key));
  assert.deepEqual(rows.map((r) => [r.key, r.value]), [["AMD_MANIPULATION_GUARD_MODE", "record"], ["AMD_CORROBORATION_MODE", "record"]], "wrangler's record");
  assert.ok(rows.every((r) => "amd_metrics" in r), "each row carries its live record (null here: the seed's D1 has no engine_decisions table, read only)");
  // Read only: the route never writes, also with the AMD stamps (every statement but a SELECT refused).
  const env = await freshEnv();
  const ro = readOnlyEnvAmd(env);
  await assert.rejects(ro.DB.prepare("UPDATE engine_decisions SET decision_json = '{}'").run(), /gating_view_read_only/);
  await assert.rejects(ro.SIGNAL_CACHE.put("x", "y"), /gating_view_read_only/);
  // A decision without stamps (the switches off, or before PR-RFC2a): null parts.
  const plain = await amdBody(decisionOf(OPEN_ZONES, "limit"));
  assert.deepEqual([plain.decision.amd_guard, plain.decision.amd_corroboration, plain.decision.amd_outcome], [null, null, null]);
});

test("GT-AMD2 the nodes: AMD manipulation guard and AMD corroboration beside the guardrails, their results per mode, their FS1 controls; the held decision's confidence is not evaluated", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual([...u.AMD_IDS], ["amd_guard", "amd_corroboration"]);
  for (const id of u.AMD_IDS) { assert.equal(u.NODE_BY_ID[id].stage, "guardrails"); assert.ok(!u.GUARD_IDS.includes(id), "not a guardrailsFor check (GT5 stays exact)"); }
  assert.deepEqual(u.NODE_BY_ID.amd_guard.settings({ switches: [] })[0].control, { kind: "fs1", key: "AMD_MANIPULATION_GUARD_MODE" });
  assert.deepEqual(u.NODE_BY_ID.amd_corroboration.settings({ switches: [] })[0].control, { kind: "fs1", key: "AMD_CORROBORATION_MODE" });
  const rec = await amdBody(amdDecision());
  assert.deepEqual(u.resultOf(rec, "amd_guard"), { one: { state: "read", detail: "AMD MANIPULATION, not reclaimed: record, would have blocked the BUY; on its own it closed at -0.8R" }, label: "would block" });
  assert.deepEqual(u.resultOf(rec, "amd_corroboration"), { one: { state: "read", detail: "▲ counter-absorption · ▼ corroborated (gmi_absorption) · footprint SELL WALL LIMIT · the BUY was taken against counter-absorption (a caution; counterfactual block recorded)" }, label: "caution" });
  const held = await amdBody(amdDecision({ mode: "on", held: true }), { AMD_MANIPULATION_GUARD_MODE: "on" });
  assert.deepEqual(u.resultOf(held, "amd_guard"), { one: { state: "fail", detail: "AMD MANIPULATION, not reclaimed: held the BUY back (amd_manipulation_active)" }, label: "held" });
  assert.equal(u.resultOf(held, "confidence").one.detail, "not evaluated: the side failed a guardrail first");
  assert.match(u.resultOf(held, "stance").one.detail, /held back by guardrail: amd_manipulation_active/);
  const off = await amdBody(decisionOf(OPEN_ZONES, "limit"), { AMD_MANIPULATION_GUARD_MODE: "off", AMD_CORROBORATION_MODE: "off" });
  assert.deepEqual([u.resultOf(off, "amd_guard").one.state, u.resultOf(off, "amd_corroboration").one.state], ["skip", "skip"]);
  const unrecorded = await amdBody(decisionOf(OPEN_ZONES, "limit"));
  assert.deepEqual(u.resultOf(unrecorded, "amd_guard").one, { state: "unread", detail: "not recorded on this decision" });
  // Drawn beside the guardrails (column G2) and listed in the guardrails section on a phone.
  assert.deepEqual(u.graphIds([]).filter((x) => u.AMD_IDS.includes(x.id)).map((x) => x.col), ["G2", "G2"]);
  const html = u.render(({ d }) => u.GatingView({ d, canControl: true }), rec);
  for (const t of ["AMD manipulation guard", "AMD corroboration", "would block", "caution"]) assert.ok(html.includes(t), t);
  priceFree(rec, "rec");
});

test("GT-AMD3 2026-12-03: the AMD guard node shows the scope (an FS1 control), the on record's let-through and held sides, and the on, otherwise clean record of the scope in force", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const settings = u.NODE_BY_ID.amd_guard.settings({ switches: [] });
  assert.deepEqual(settings.map((x) => x.k), ["AMD_MANIPULATION_GUARD_MODE", "live record", "AMD_GUARD_SCOPE", "on, otherwise clean"]);
  assert.deepEqual(settings[2].control, { kind: "fs1", key: "AMD_GUARD_SCOPE" });
  assert.equal(settings[3].v, "none yet");
  const active = { state: "MANIPULATION", direction: -1, manipulation: { reclaimed: false } };
  const d = decisionOf(OPEN_ZONES, "limit");
  const on = { ...d, stance: "WAIT", trade: null, amd_guard: amdGuardRecord({ mode: "on", analysis: active, stance: "WAIT", on: { scope: "trend", trend_lean: 0.18, exempt: ["long"], would_block_sides: ["short"], counterfactual: [{ side: "short", kind: "blocked", basis: "engine_plan", trade: true }] } }) };
  const body = await amdBody(on, { AMD_MANIPULATION_GUARD_MODE: "on", AMD_GUARD_SCOPE: "trend" });
  priceFree(body, "on body");
  assert.deepEqual([body.decision.amd_guard.scope, body.decision.amd_guard.rule_version, body.decision.amd_guard.exempt_sides, body.decision.amd_guard.would_block_sides], ["trend", "C+scope:trend", ["long"], ["short"]]);
  assert.deepEqual(u.resultOf(body, "amd_guard"), { one: { state: "fail", detail: "AMD MANIPULATION, not reclaimed · scope trend let the long through · held the short with every other check passing (counterfactual recorded)" }, label: "held" });
  const letThrough = await amdBody({ ...on, amd_guard: amdGuardRecord({ mode: "on", analysis: active, stance: "WAIT", on: { scope: "trend", trend_lean: 0.18, exempt: ["long"] } }) }, { AMD_MANIPULATION_GUARD_MODE: "on", AMD_GUARD_SCOPE: "trend" });
  assert.deepEqual(u.resultOf(letThrough, "amd_guard"), { one: { state: "pass", detail: "AMD MANIPULATION, not reclaimed · scope trend let the long through" }, label: "let through" });
  // The record of the scope in force only (the versions are never pooled).
  const metrics = { days: 30, outcome: "rfc1_cell_c_own_net", decisions: 3, active: 3, would_block: 0, applied: 0, scored: 0, unscored: 0, saved_r: 0, missed_r: 0, net_r: 0, per_trade_r: null, last_at: null,
    on_clean: { label: "on, otherwise clean (counterfactual)", versions: {
      C: { blocked: { sides: 2, no_trade: 0, scored: 2, unscored: 0, saved_r: 1.04, missed_r: 0.46, net_r: 0.58, per_trade_r: -0.29,
        by_basis: { council: { sides: 1, no_trade: 0, scored: 1, unscored: 0, saved_r: 0, missed_r: 0.46, net_r: -0.46, per_trade_r: 0.46 }, engine_plan: { sides: 1, no_trade: 0, scored: 1, unscored: 0, saved_r: 1.04, missed_r: 0, net_r: 1.04, per_trade_r: -1.04 } } },
        exempt: { sides: 0, no_trade: 0, scored: 0, unscored: 0, total_r: 0, per_trade_r: null, by_basis: {} } },
      "C+scope:trend": { blocked: { sides: 1, no_trade: 1, scored: 0, unscored: 0, saved_r: 0, missed_r: 0, net_r: 0, per_trade_r: null, by_basis: { engine_plan: { sides: 1, no_trade: 1, scored: 0, unscored: 0, saved_r: 0, missed_r: 0, net_r: 0, per_trade_r: null } } },
        exempt: { sides: 1, no_trade: 0, scored: 1, unscored: 0, total_r: 0.85, per_trade_r: 0.85, by_basis: { decision: { sides: 1, no_trade: 0, scored: 1, unscored: 0, total_r: 0.85, per_trade_r: 0.85 } } } } } } };
  const g = (scope) => ({ switches: [{ key: "AMD_MANIPULATION_GUARD_MODE", value: "on", amd_metrics: metrics }, { key: "AMD_GUARD_SCOPE", value: scope }] });
  assert.equal(u.NODE_BY_ID.amd_guard.settings(g("all"))[3].v, "on, otherwise clean (counterfactual) [C]: 2 held sides: saved 1.04R · missed 0.46R · net +0.58R (the council's answer 1: net -0.46R; the engine's plan 1: net +1.04R)");
  assert.equal(u.NODE_BY_ID.amd_guard.settings(g("trend"))[3].v, "on, otherwise clean (counterfactual) [C+scope:trend]: 1 held side: saved 0R · missed 0R · net 0R · 1 no trade (the engine's plan 1: net 0R) · 1 let through by the trend: +0.85R (the decision's trade 1: +0.85R)");
});

test("GT16 PR-G2.1: the squeeze guard, the council skip, the cell gate and the blackout minutes are FS1 controls on their nodes", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const rowOf = (k) => MIXED.switches.find((r) => r.key === k);
  // Each node names its FS1 key as an owner control (no longer "config: changes via PR"); each posts to FS1's route.
  const owned = { room: ["SQUEEZE_GUARD"], council: ["COUNCIL_SKIP_BLOCKED"], cell_gate: ["RANGE_CELL_GATE"], flag_blackout: ["BLACKOUT_BEFORE_MINUTES", "BLACKOUT_AFTER_MINUTES"] };
  for (const [node, keys] of Object.entries(owned)) {
    const settings = u.NODE_BY_ID[node].settings(MIXED);
    for (const k of keys) {
      const s = settings.find((x) => x.k === k);
      assert.deepEqual([s?.control, s?.where], [{ kind: "fs1", key: k }, undefined], `${node}: ${k} is an FS1 control`);
      assert.equal(s.v, rowOf(k).value, `${k}: the row's value`);
      assert.deepEqual(u.requestOf({ kind: "fs1", key: k, value: "x" }).path, "/omega/api/feature-switches");
    }
  }
  // The rows as the registry gives them: two emergency stops, SQUEEZE_GUARD restarts the mode evidence, two number rows.
  assert.deepEqual(["SQUEEZE_GUARD", "COUNCIL_SKIP_BLOCKED", "RANGE_CELL_GATE"].map((k) => [rowOf(k).emergency_stop, rowOf(k).restarts_mode_evidence]), [[true, true], [false, false], [true, false]]);
  assert.deepEqual([rowOf("BLACKOUT_BEFORE_MINUTES").number, rowOf("BLACKOUT_AFTER_MINUTES").number], [{ min: 30, max: 240, step: 15, unit: "minutes" }, { min: 0, max: 90, step: 15, unit: "minutes" }]);
  // The emergency stop's confirm asks for its key, typed (the Feature switches rule); the ev warning on SQUEEZE_GUARD.
  const cell = await page(MIXED, { canControl: true, initial: { sel: "cell_gate", pending: { kind: "fs1", key: "RANGE_CELL_GATE", value: "off" } } });
  for (const t of ["Set range cell gate to off?", "RANGE_CELL_GATE: on → off", "Type the key to confirm", "placeholder=\"RANGE_CELL_GATE\""]) assert.ok(cell.includes(t), t);
  const room = await page(MIXED, { canControl: true, initial: { sel: "room", pending: { kind: "fs1", key: "SQUEEZE_GUARD", value: "off" } } });
  for (const t of ["Turn squeeze guardrail off?", "Type the key to confirm", "Not an era switch.", "Restarts mode evidence."]) assert.ok(room.includes(t), t);
  const council = await page(MIXED, { canControl: true, initial: { sel: "council", pending: { kind: "fs1", key: "COUNCIL_SKIP_BLOCKED", value: "off" } } });
  assert.ok(council.includes("COUNCIL_SKIP_BLOCKED: on → off") && !council.includes("Type the key to confirm"), "not an emergency stop: no typed key");
  // The number control: a stepper inside the row's bounds and step; the confirm as any FS1 change.
  const n = u.numberOf(rowOf("BLACKOUT_BEFORE_MINUTES"));
  assert.deepEqual([u.stepNumber("120", 1, n), u.stepNumber("120", -1, n), u.stepNumber("240", 1, n), u.stepNumber("30", -1, n), u.stepNumber("x", 1, n)], ["135", "105", "240", "30", "45"]);
  const after = u.numberOf(rowOf("BLACKOUT_AFTER_MINUTES"));
  assert.deepEqual([u.stepNumber("0", -1, after), u.stepNumber("90", 1, after)], ["0", "90"]);
  assert.equal(u.numberText(n), "30–240 minutes, step 15");
  assert.equal(u.numberOf(rowOf("SQUEEZE_GUARD")), null);
  for (const v of ["105", "135"]) assert.ok(rowOf("BLACKOUT_BEFORE_MINUTES").values.includes(v), `${v} is one of the row's steps`);
  const bl = await page(MIXED, { canControl: true, initial: { sel: "flag_blackout", pending: { kind: "fs1", key: "BLACKOUT_BEFORE_MINUTES", value: "135" } } });
  for (const t of ["aria-label=\"Lower BLACKOUT_BEFORE_MINUTES\"", "aria-label=\"Raise BLACKOUT_AFTER_MINUTES\"", "30–240 minutes, step 15", "0–90 minutes, step 15", "BLACKOUT_BEFORE_MINUTES: 120 → 135", "Confirm change"]) assert.ok(bl.includes(t), t);
  assert.doesNotMatch(bl, /aria-label="Event blackout: minutes before \(BLACKOUT_BEFORE_MINUTES\)"[^>]*role="radiogroup"/, "no row of every step");
  // A viewer: the same four nodes, no control.
  for (const sel of Object.keys(owned)) {
    const v = await page(MIXED, { canControl: false, initial: { sel } });
    assert.doesNotMatch(v, /role="radio"|Confirm change|aria-label="Raise|aria-label="Lower/, sel);
    assert.match(v, /Owner only/, sel);
  }
});

test("GT17 the Gating smoke asserts, read only, the five PR-G2.1 FS1 rows: present, written through Feature switches, each holding a value its row allows", () => {
  const wf = readFileSync(new URL("../.github/workflows/deploy-nexus-dashboard.yml", import.meta.url), "utf8");
  const at = wf.indexOf("- name: Smoke test the Gating view");
  const step = wf.slice(at, wf.indexOf("\n      - name: ", at + 10));
  assert.ok(at > 0 && step.length > 0);
  const five = ["SQUEEZE_GUARD", "COUNCIL_SKIP_BLOCKED", "RANGE_CELL_GATE", "BLACKOUT_BEFORE_MINUTES", "BLACKOUT_AFTER_MINUTES"];
  assert.ok(step.includes(`const FIVE = ${JSON.stringify(five).replace(/,/g, ", ")};`), "the five keys");
  assert.match(step, /r\.write !== "feature-switch"/);
  assert.match(step, /!r\.values\.map\(String\)\.includes\(String\(r\.value\)\)/, "the value is one its row allows");
  assert.match(step, /FS1 rows missing or out of their values/);
  assert.match(step, /fs1: Object\.fromEntries\(FIVE\.map/, "the live values are logged (no price: on/off and minutes)");
  // Read only: the step never posts or sends a body.
  assert.doesNotMatch(step, /method:\s*["']POST["']|body:\s*JSON\.stringify/);
  // The same rule passes on every seeded Gating body (the production config).
  for (const f of ["gating.json", "gating-pass.json", "gating-noplan.json", "gating-trigger.json"]) {
    const body = JSON.parse(readFileSync(new URL(`./fixtures/nexus-gating/${f}`, import.meta.url), "utf8"));
    for (const k of five) {
      const r = body.switches.find((x) => x.key === k);
      assert.ok(r && r.write === "feature-switch" && r.values.map(String).includes(String(r.value)), `${f}: ${k}`);
    }
  }
});

test("GT18 PR-G2.2: the council knobs are owner controls (preview with the shadow evidence, then a confirm repeating from, a reset), read only for a viewer, through Nexus' same-origin /omega/api/* forward", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const { OWNER_KNOB_IDS, OWNER_KNOB_REVERT } = await import("../src/council-knob-owner.mjs");
  assert.deepEqual([...u.KNOB_IDS], [...OWNER_KNOB_IDS], "the page's knobs are the route's");
  assert.equal(u.CONTROL_ROUTES.knob.path, "/omega/api/council-knobs");
  // The knob rows as /api/gating gives them: the owner's bounds (min_confidence floored at 0.40), code default, who set it.
  const conf = u.knobOf(MIXED, "decision.min_confidence");
  assert.deepEqual([conf.min, conf.max, conf.step, conf.code, conf.value, conf.set_by, conf.ownerWrite], [0.4, 0.6, 0.05, 0.4, 0.4, null, true]);
  assert.deepEqual([u.stepKnob(0.4, -1, conf), u.stepKnob(0.4, 1, conf), u.stepKnob(0.6, 1, conf), u.stepKnob(0.45, 1, conf)], [0.4, 0.45, 0.6, 0.5]);
  const rrr = u.knobOf(MIXED, "decision.min_rrr.intraday");
  assert.deepEqual([u.knobText(1.5, rrr), u.knobText(0.5, conf), u.knobRangeText(rrr), u.stepKnob(1.5, -1, rrr), u.stepKnob(2.5, 1, rrr)], ["1.5R", "0.50", "1.0R–2.5R, step 0.1", 1.4, 2.5]);
  assert.equal(u.knobOf(MIXED, "decision.unknown"), null);
  // PR-G2.4 add-on: a tuner-set knob carries its own since (the row's top-level since; the owner's keeps owner.since).
  const tunerG = { thresholds: { knobs: [{ id: "decision.min_confidence", label: "x", code: 0.4, live: 0.45, min: 0.3, max: 0.6, step: 0.05, owner_min: 0.4, set_by: "tuner", since: "2026-01-02T03:04:05.000Z", owner: null }] } };
  assert.deepEqual([u.knobOf(tunerG, "decision.min_confidence").set_by, u.knobOf(tunerG, "decision.min_confidence").since, u.knobOf(tunerG, "decision.min_confidence").from], ["tuner", "2026-01-02T03:04:05.000Z", null]);
  // The nodes: the mode in force's knob is the control; range's quorum and scalp's reward stay config.
  const ctl = (node, g) => u.NODE_BY_ID[node].settings(g).find((s) => s.k.startsWith("decision."));
  assert.deepEqual(ctl("quorum", MIXED).control, { kind: "knob", id: "decision.quorum_min.intraday" });
  assert.deepEqual(ctl("reward", MIXED).control, { kind: "knob", id: "decision.min_rrr.intraday" });
  assert.deepEqual(ctl("confidence", MIXED).control, { kind: "knob", id: "decision.min_confidence" });
  const range = { ...MIXED, thresholds: { ...MIXED.thresholds, mode_in_force: "range" } }, scalp = { ...MIXED, thresholds: { ...MIXED.thresholds, mode_in_force: "scalp" } };
  assert.deepEqual([ctl("quorum", range).control, ctl("quorum", range).where], [undefined, "config"]);
  assert.deepEqual([ctl("reward", scalp).control, ctl("reward", scalp).where, ctl("quorum", scalp).control], [undefined, "config", { kind: "knob", id: "decision.quorum_min.scalp" }]);
  // An older /api/gating without owner_write: read only, as before.
  const old = { ...MIXED, thresholds: { ...MIXED.thresholds, knobs: MIXED.thresholds.knobs.map(({ owner_write, ...k }) => k) } };
  assert.deepEqual([ctl("confidence", old).control, ctl("confidence", old).where], [undefined, "knob"]);
  // The copy: no longer proposals only.
  assert.doesNotMatch(u.WHERE_HINT.knob, /only through a council proposal/);
  assert.match(u.WHERE_HINT.knob, /The owner sets it here/);
  assert.equal(u.WHERE_TEXT.knob, "council knob (owner or proposal → shadow)");
  // The preview posts { knob, value } only (no confirm: the route writes nothing); the confirm repeats from; a stale refusal brings the fresh preview.
  const calls = [];
  const answer = (body, status = 200) => async (url, init) => { calls.push({ url, body: JSON.parse(init.body), credentials: init.credentials, method: init.method }); return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); };
  const pv = await u.previewKnob("decision.min_confidence", 0.45, answer({ ok: true, confirm_required: true, preview: { from: 0.4, value: 0.45, evidence: { changed: 34, pass: true } } }));
  assert.deepEqual([pv.ok, pv.data.preview.from, calls.at(-1)], [true, 0.4, { url: "/omega/api/council-knobs", body: { knob: "decision.min_confidence", value: 0.45 }, credentials: "same-origin", method: "POST" }]);
  const stale = await u.sendChange({ kind: "knob", knob: "decision.min_confidence", value: 0.45, from: 0.4 }, answer({ ok: false, error: "stale", preview: { from: 0.45, value: 0.45 } }, 400));
  assert.deepEqual(stale, { ok: false, error: "stale", preview: { from: 0.45, value: 0.45 } });
  assert.deepEqual(calls.at(-1).body, { knob: "decision.min_confidence", value: 0.45, confirm: true, from: 0.4 });
  for (const code of ["stale", "below_floor", "unchanged", "invalid_value", "not_owner_held", "owner_only", "unavailable"]) assert.notEqual(u.knobErrorWords(code), "refused. Nothing changed.", code);
  // The evidence and the revert in words (OWNER_KNOB_REVERT's numbers).
  assert.deepEqual(u.knobEvidenceLines({ changed: 34, removed: 31, added: 0, switched: 3, mean_gain_r: 0.08, recent_gain_r: 0.05, bootstrap_low_r: 0.01, pass: true }), [
    "34 decisions over the last 60 days would have traded differently (31 fewer, 0 more, 3 switched side)",
    "mean gain +0.08R per changed decision · newest quarter +0.05R · bootstrap 2.5% bound +0.01R", "the tuner's own gate passes this value"]);
  assert.match(u.knobEvidenceLines({ changed: 2, pass: false, reason: "2 of 30 changed decisions measured" })[2], /does not pass it: 2 of 30/);
  assert.match(u.knobRevertText({ ...OWNER_KNOB_REVERT, mode: "swing" }), new RegExp(`once ${OWNER_KNOB_REVERT.losing_trades} closed Omega trades .*\\(swing mode\\) while their net is below ${OWNER_KNOB_REVERT.net_below_r}R`));
  // The council node lists all six; the owner gets a stepper and Preview, a viewer the values only.
  const owner = await page(MIXED, { canControl: true, initial: { sel: "council" } });
  for (const id of OWNER_KNOB_IDS) assert.ok(owner.includes(`aria-label="Raise ${id}"`), id);
  assert.match(owner, />Preview</);
  const viewer = await page(MIXED, { canControl: false, initial: { sel: "council" } });
  assert.match(viewer, /Council knobs/);
  assert.doesNotMatch(viewer, />Preview<|aria-label="Raise decision|>Reset<|Confirm change/);
  // Nexus reaches the route same-origin: /omega/api/* forwards unchanged to the Omega Worker (the person's Access identity), no proxy of its own.
  const worker = read("workers/xauusd-nexus-dashboard/src/index.ts");
  assert.match(worker, /if \(!isPage\) return env\.OMEGA_PAGE\.fetch\(request\);/);
  assert.doesNotMatch(worker, /council-knobs|CF_ACCESS_CLIENT|service.?token/i);
  const omega = read("workers/xauusd-omega/src/omega.mjs");
  const route = omega.slice(omega.indexOf('route === "POST /api/council-knobs"'), omega.indexOf("FS1 (owner 2026-11-25"));
  assert.match(route, /personJson\(request, url, identity, 1024\)/, "a person, same origin, JSON");
  assert.match(route, /identity\.sub !== ownerSub\) return json\(\{ error: "owner_only" \}, 403\)/);
});

test("GT19 PR-G2.3: the room pin per trading mode on the Room node (preview with the learner's replay, a confirm repeating from, unpin), frozen and viewer read only", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const { ROOM_PIN_STEP } = await import("../src/room-pin.mjs");
  const { ROOM_MODES, ROOM_MIN, ROOM_MAX } = await import("../src/room-tuning.mjs");
  assert.equal(u.CONTROL_ROUTES.room_pin.path, "/omega/api/room-pin");
  assert.deepEqual(Object.keys(MIXED.thresholds.room_atr_modes), [...ROOM_MODES], "a row per mode");
  // The rows as /api/gating gives them: the learner's bounds and the pin's step.
  const r = u.roomOf(MIXED, "intraday");
  assert.deepEqual([r.value, r.source, r.min, r.max, r.step, r.ownerWrite, r.frozen], [1, "default", ROOM_MIN, ROOM_MAX, ROOM_PIN_STEP, true, false]);
  assert.deepEqual([u.stepRoom(1, 1, r), u.stepRoom(1, -1, r), u.stepRoom(1.5, 1, r), u.stepRoom(0.5, -1, r), u.stepRoom(1.15, 1, r)], [1.05, 0.95, 1.5, 0.5, 1.2]);
  assert.deepEqual([u.roomText(1), u.roomText(1.25), u.roomText(null)], ["1× ATR", "1.25× ATR", "—"]);
  // The node: the mode in force's room is the pin control; without room_atr_modes (an older read) read only, as before.
  const setting = (g) => u.NODE_BY_ID.room.settings(g).find((s) => s.k.startsWith("room ATR"));
  assert.deepEqual(setting(MIXED).control, { kind: "room_pin", mode: "intraday" });
  const old = { ...MIXED, thresholds: { ...MIXED.thresholds, room_atr_modes: undefined } };
  assert.deepEqual([setting(old).control, setting(old).where], [undefined, "auto"]);
  const frozen = { ...MIXED, thresholds: { ...MIXED.thresholds, room_atr_modes: Object.fromEntries(ROOM_MODES.map((m) => [m, { value: 1, source: "frozen", learner: 1, since: null }])) } };
  assert.deepEqual([setting(frozen).control, setting(frozen).where, setting(frozen).v], [undefined, "config", "1× ATR · frozen"]);
  // Bodies: the preview { mode, value } only; the pin repeats from; the unpin is reset; a stale refusal brings the fresh preview.
  const calls = [];
  const answer = (body, status = 200) => async (url, init) => { calls.push({ url, body: JSON.parse(init.body), credentials: init.credentials, method: init.method }); return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); };
  const pv = await u.previewRoomPin("intraday", 1.25, answer({ ok: true, confirm_required: true, preview: { mode: "intraday", from: 1, value: 1.25, learner: 1 } }));
  assert.deepEqual([pv.ok, calls.at(-1)], [true, { url: "/omega/api/room-pin", body: { mode: "intraday", value: 1.25 }, credentials: "same-origin", method: "POST" }]);
  const stale = await u.sendChange({ kind: "room_pin", mode: "intraday", value: 1.25, from: 1 }, answer({ ok: false, error: "stale", preview: { from: 1.1, value: 1.25 } }, 400));
  assert.deepEqual([stale, calls.at(-1).body], [{ ok: false, error: "stale", preview: { from: 1.1, value: 1.25 } }, { mode: "intraday", value: 1.25, confirm: true, from: 1 }]);
  await u.sendChange({ kind: "room_unpin", mode: "swing" }, answer({ ok: true, changed: true }));
  assert.deepEqual(calls.at(-1).body, { mode: "swing", reset: true });
  for (const code of ["room_tuning_frozen", "stale", "unchanged", "invalid_value", "not_pinned", "owner_only", "unavailable"]) assert.notEqual(u.roomErrorWords(code), "refused. Nothing changed.", code);
  // The replay in words; an untested value says so.
  const ev = { active: 1, decisions: 412, scored: 388, accuracy: 0.44, entries_taken: 51, arm: { value: 1.25, verdict: "not_better", accuracy: 0.43, control_accuracy: 0.44, same_decisions: 380, differing_decisions: 22 } };
  assert.deepEqual(u.roomEvidenceLines(ev, 1.25), ["412 decisions over the learner's last 21 days, 388 scored; at the value in force (1× ATR) 44% right, 51 entries",
    "the learner's arm at 1.25× ATR: not better than the value in force · 43% right against 44% for the value in force, over 380 decisions (22 decided differently)"]);
  assert.match(u.roomEvidenceLines({ ...ev, arm: null }, 1.15)[1], /no arm at 1\.15× ATR .*untested/);
  // Pages: the owner gets a stepper per mode (the mode in force on the node, the others below); frozen and a viewer get none.
  const owner = await page(MIXED, { canControl: true, initial: { sel: "room" } });
  for (const m of ROOM_MODES) assert.ok(owner.includes(`aria-label="Raise the ${m} room"`), m);
  assert.match(owner, /Room in the other modes/);
  const fz = await page(frozen, { canControl: true, initial: { sel: "room" } });
  assert.doesNotMatch(fz, /aria-label="Raise the|>Preview<|room pin · owner/);
  const viewer = await page(MIXED, { canControl: false, initial: { sel: "room" } });
  assert.doesNotMatch(viewer, /aria-label="Raise the|>Preview<|>Unpin<|Confirm pin/);
  // The route: a person, same origin, the owner only, on the Omega Worker; Nexus forwards /omega/api/* unchanged.
  const omega = read("workers/xauusd-omega/src/omega.mjs");
  const route = omega.slice(omega.indexOf('route === "POST /api/room-pin"'), omega.indexOf('route === "POST /api/council-knobs"'));
  assert.match(route, /personJson\(request, url, identity, 512\)/);
  assert.match(route, /identity\.sub !== ownerSub\) return json\(\{ error: "owner_only" \}, 403\)/);
  assert.doesNotMatch(read("workers/xauusd-nexus-dashboard/src/index.ts"), /room-pin/);
});

test("GT20 PR-G2.6: STRATEGY_VETOES_OFF is a Gating control: one toggle per veto, the on-list sent whole through FS1's POST, the key typed and the mode-evidence warning; read only for a viewer", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  // The No veto node carries the row as an FS1 control (ev), no longer the Feature switches page's read-only line.
  const s = u.NODE_BY_ID.no_veto.settings(MIXED).find((x) => x.k.startsWith("STRATEGY_VETOES_OFF"));
  assert.deepEqual([s.control, s.ev, s.where, s.v], [{ kind: "fs1", key: "STRATEGY_VETOES_OFF" }, true, undefined, "prophet,gmi,swing_sentiment"]);
  // Pure helpers: a tap toggles one token in the row's order; the change in words.
  const T = ["prophet", "gmi", "swing_sentiment"];
  assert.deepEqual([u.tapToken(T, T, "prophet"), u.tapToken(T, ["gmi"], "prophet"), u.tapToken(T, [], "swing_sentiment")], [["gmi", "swing_sentiment"], ["prophet", "gmi"], ["swing_sentiment"]]);
  assert.deepEqual([u.sameTokens(["gmi", "prophet"], ["prophet", "gmi"]), u.sameTokens(["gmi"], ["gmi", "prophet"])], [true, false]);
  assert.equal(u.tokenChangeText(T, ["gmi", "swing_sentiment"], "veto"), "veto off: prophet");
  assert.equal(u.tokenChangeText(["gmi"], ["prophet", "gmi", "swing_sentiment"]), "back on: prophet, swing_sentiment");
  assert.equal(u.tokenChangeText(["gmi"], ["prophet"], "veto"), "veto off: gmi · veto back on: prophet");
  assert.equal(u.tokenChangeText(T, T), "no change");
  // The write: FS1's own POST, the on-list as the value (an empty list takes every veto off).
  for (const value of [["gmi", "swing_sentiment"], []]) {
    const calls = [];
    const r = await u.sendChange({ kind: "fs1", key: "STRATEGY_VETOES_OFF", value }, async (url, init) => { calls.push({ url, body: JSON.parse(init.body), credentials: init.credentials }); return new Response(JSON.stringify({ ok: true, changed: true }), { status: 200, headers: { "content-type": "application/json" } }); });
    assert.equal(r.ok, true);
    assert.deepEqual(calls, [{ url: "/omega/api/feature-switches", body: { key: "STRATEGY_VETOES_OFF", value }, credentials: "same-origin" }]);
  }
  // Pages: the owner gets the toggles; a pending change shows the confirm with the key typed (an emergency stop) and the evidence line.
  const owner = await page(MIXED, { canControl: true, initial: { sel: "no_veto" } });
  for (const t of T) assert.match(owner, new RegExp(`aria-pressed="true"[^>]*>${t}<`), t);
  assert.match(owner, /Not an era switch\./);
  assert.doesNotMatch(owner, /Type the key to confirm/);
  const pend = await page(MIXED, { canControl: true, initial: { sel: "no_veto", pending: { kind: "fs1", key: "STRATEGY_VETOES_OFF", value: ["gmi", "swing_sentiment"] } } });
  assert.match(pend, /STRATEGY_VETOES_OFF: prophet,gmi,swing_sentiment → gmi,swing_sentiment/);
  assert.match(pend, /veto off: prophet/);
  assert.match(pend, /Type the key to confirm/);
  assert.match(pend, /placeholder="STRATEGY_VETOES_OFF"/);
  assert.match(pend, /Restarts mode evidence\./);
  const viewer = await page(MIXED, { canControl: false, initial: { sel: "no_veto" } });
  assert.match(viewer, /Owner only/);
  assert.doesNotMatch(viewer, /the tokens on|Type the key to confirm/);
});

test("GT21 item 7: the Quorum node's witness weights from GET /api/weighting/engine: the active set against B-11, who set it, the tuner's replay and history; no control and no write", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  // The fixtures are the seed's bodies, and their shape is readWitnessTuning's (an empty env answers the same keys).
  const { seedWeights, WEIGHTS_FILES } = await import("./support/nexus-gating-weights-seed.mjs");
  const seed = seedWeights();
  for (const [name, key] of Object.entries(WEIGHTS_FILES)) assert.deepEqual(fixture(name), seed[key], `${name}: regenerate with \`node test/support/nexus-gating-weights-seed.mjs --write\``);
  const { readWitnessTuning } = await import("../src/witness-tuning.mjs");
  const empty = { status: "ok", ...(await readWitnessTuning({}, { useCache: false })) };
  assert.deepEqual(Object.keys(seed.auto).sort(), Object.keys(empty).sort(), "the body's keys are readWitnessTuning's");
  assert.deepEqual(Object.keys(seed.auto.active).sort(), Object.keys(empty.active).sort());
  // weightsOf: the rows in B-11's order, the active set summing to 1, the arms with a sample first (best accuracy first).
  const v = u.weightsOf(seed.auto);
  assert.equal(v.rows.length, 18); // SW2: MACRO and CALENDAR folded, MACRO_CALENDAR and the five TECH_ parts added
  assert.deepEqual(v.rows.map((r) => r.key), Object.keys(seed.auto.default_weights));
  assert.deepEqual([v.mode, v.source, v.sourceWord, v.sum, v.rows.find((r) => r.key === "SESSION").fixed], ["auto", "auto_tuned", "the tuner", 1, false]); // SW2: SESSION is tuned
  assert.deepEqual([u.weightPct(0.1895), u.weightDelta(0.1895, 0.1263), u.weightDelta(0.1263, 0.1263), u.weightDelta(0.117, 0.1263)], ["19.0%", "+6.3 pts", "", "−0.9 pts"]);
  // SW2: the seed's third arm reads under the SW2 keys and is still collecting.
  assert.deepEqual(v.arms.slice(0, 3).map((x) => x.verdict), ["holdout_failed", "not_better", "collecting"]);
  assert.equal(v.armsTested, 2);
  assert.equal(u.armAccuracyText(v.arms[0]), "56.1% right against 54.2% for the active set, 52 of 1540 decided differently");
  assert.deepEqual([v.history.length, v.history[0].word], [1, "activated by the tuner"]);
  assert.deepEqual([u.weightsOf(null), u.weightsOf({ status: "error" }), u.weightsOf({ status: "ok" })], [null, null, null]);
  const frozen = u.weightsOf(seed.frozen);
  assert.deepEqual([frozen.mode, frozen.modeWord, frozen.arms.length, frozen.reverse], ["default", u.TUNER_MODE_WORD.default, 0, null]);
  // The page: the section on the Quorum node only, for the owner and a viewer alike, with no control of its own.
  const owner = await page(MIXED, { canControl: true, initial: { sel: "quorum" }, weights: seed.auto });
  assert.match(owner, /Signal source weights/);
  assert.match(owner, /set by the tuner since 14:00 UTC · 21:00 GMT\+7/);
  // Until the owner opens the editor (GT22) the section has one button, "Set weights manually", and no input.
  // Gating polish (2026-12-10): the table's group rows fold with a disclosure button (aria-expanded), which writes nothing.
  const section = owner.slice(owner.indexOf(">Signal source weights"), owner.lastIndexOf("<button", owner.indexOf(">Set weights manually<")));
  assert.ok((section.match(/<button[^>]*aria-expanded=/g) || []).length >= 2, "the Rooms and the cards' groups fold");
  assert.doesNotMatch(section.replace(/<button[^>]*aria-expanded="(?:true|false)"[^>]*>/g, ""), /<button|<input/, "no control before the editor opens");
  const viewer = await page(MIXED, { canControl: false, initial: { sel: "quorum" }, weights: seed.auto });
  assert.match(viewer, /Signal source weights/);
  const council = await page(MIXED, { canControl: true, initial: { sel: "council" }, weights: seed.auto });
  assert.doesNotMatch(council, />Signal source weights/);
  assert.match(await page(MIXED, { initial: { sel: "quorum" } }), /Reading the signal source weights…/);
  assert.match(await page(MIXED, { initial: { sel: "quorum" }, weightsError: "HTTP 500" }), /could not be read \(HTTP 500\)/);
  // The node controls add no route for the weights (CONTROL_ROUTES unchanged; the owner's pin is WEIGHTS_ROUTES, GT22) and the AI Worker's read stays a GET.
  assert.equal(Object.values(u.CONTROL_ROUTES).some((r) => /weight/.test(r.path)), false);
  assert.match(read("src/index.ts"), /if \(url\.pathname === "\/api\/weighting\/engine"\) \{/);
});

test("GT22 item 7 (#837): the owner's pin of the witness weights on the Quorum node: a draft the server would accept, the impact preview, the confirm with WEIGHTS typed; no resume (2026-12-04: the tuner keeps running from the owner's set); a viewer and a frozen tuner get none", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const { seedWeights } = await import("./support/nexus-gating-weights-seed.mjs");
  const { OWNER_WITNESS_BOUNDS, ownerWeightsOf, ownerWeightsProblems, shiftWeights, readWitnessTuning } = await import("../src/witness-tuning.mjs");
  const seed = seedWeights();
  // The pinned read keeps readWitnessTuning's keys (active adds pinned_at under a pin, #837).
  const empty = { status: "ok", ...(await readWitnessTuning({}, { useCache: false })) };
  assert.deepEqual(Object.keys(seed.pinned).sort(), Object.keys(empty).sort());
  assert.deepEqual(Object.keys(seed.pinned.active).sort(), [...Object.keys(empty.active), "pinned_at"].sort());
  // owner_pin as the page reads it; the bounds are the server's OWNER_WITNESS_BOUNDS.
  const pa = u.ownerPinOf(seed.auto), pp = u.ownerPinOf(seed.pinned), pf = u.ownerPinOf(seed.frozen);
  assert.deepEqual([pa.pinned, pa.tuner, pa.canPin, pa.cooldownUntil], [false, "auto", true, "2026-12-06T14:00:00.000Z"]);
  assert.deepEqual([pp.pinned, pp.tuner, pp.canPin, pp.pinnedAt, pp.autoBefore.id], [true, "owner_pinned", true, "2026-12-02T08:15:00.000Z", seed.auto.active.id]);
  assert.deepEqual([pf.tuner, pf.canPin], ["frozen", false]);
  assert.deepEqual([pa.ownerSeed, pp.ownerSeed], [null, null]);
  // 2026-12-04: the tuner replaced the owner's set: the set in force is the tuner's (pinned false), the owner's seed is information.
  const ps = u.ownerPinOf(seed.seeded);
  assert.deepEqual([ps.pinned, ps.tuner, ps.canPin, ps.pinnedAt, ps.autoBefore, ps.cooldownUntil], [false, "auto", true, null, null, "2026-12-13T14:06:00.000Z"]);
  assert.deepEqual(ps.ownerSeed, { id: seed.pinned.active.id, pinnedAt: "2026-12-02T08:15:00.000Z", replacedAt: "2026-12-06T14:06:00.000Z" });
  assert.deepEqual([seed.seeded.mode, seed.seeded.active.source, u.weightsOf(seed.seeded).sourceWord], ["auto", "auto_tuned", "the tuner"]);
  assert.deepEqual(Object.keys(seed.seeded).sort(), Object.keys(empty).sort());
  assert.equal(seed.pinned.reverse.previous_id, seed.auto.active.id, "the reverse shadow runs on the owner's set, against the set before the pin");
  const b = pa.bounds;
  assert.deepEqual([b.keys, b.min, b.max, b.sumTolerance, b.decimals, b.fixed, b.outside], [[...OWNER_WITNESS_BOUNDS.keys], OWNER_WITNESS_BOUNDS.min, OWNER_WITNESS_BOUNDS.max, OWNER_WITNESS_BOUNDS.sum_tolerance, OWNER_WITNESS_BOUNDS.decimals, { ...OWNER_WITNESS_BOUNDS.fixed }, [...OWNER_WITNESS_BOUNDS.outside]]);
  assert.equal(u.ownerPinOf({ ...seed.auto, owner_pin: undefined }), null, "an older read: read only");
  // The page's checks are the server's (ownerWeightsProblems), code for code.
  const active = seed.auto.active.weights;
  const cases = [active, seed.pinned.active.weights, { ...active, D1: 0.31 }, { ...active, D1: 0.0095 }, { ...active, D1: 0.0195 }, { ...active, SESSION: 0.03 }, { ...active, D1: active.D1 + 0.01 }, (({ NEWS, ...rest }) => rest)(active), { ...active, MSS: 0.05 }, { ...active, SESSION: 0.03, D1: active.D1 - 0.01 }];
  for (const w of cases) assert.deepEqual(u.draftProblems(w, b), ownerWeightsProblems(ownerWeightsOf(w)), JSON.stringify(w));
  for (const c of ["out_of_bounds:D1", "missing:NEWS", "unknown_witness:MSS", "fixed:SESSION", "sum_not_1"]) assert.notEqual(u.draftProblemText(c, b), c, c);
  assert.equal(u.draftProblemText("out_of_bounds:D1", b), "Daily room outside 1.0%–28.0%", "WM1: the 1% card floor");
  // setDraftWeight: every move leaves a set the server accepts, the fixed and locked witnesses where they were.
  let next = 7;
  const rnd = () => { next = (next * 1103515245 + 12345) % 2147483648; return next / 2147483648; };
  // SW2: nothing is fixed (SESSION is a tuned Technical part); a composite card's part key has its own floor.
  const tuned = [...b.keys];
  const floorOf = (k) => (Object.values(b.groups ?? {}).flat().includes(k) ? b.partMin : b.min);
  let d = u.draftOf(active, b);
  for (let i = 0; i < 400; i += 1) {
    const locked = tuned.filter(() => rnd() < 0.2);
    const key = tuned[Math.floor(rnd() * tuned.length)];
    const value = 0.005 + rnd() * 0.32;
    const out = u.setDraftWeight(d, key, value, locked, b);
    assert.deepEqual(ownerWeightsProblems(ownerWeightsOf(out)), [], `move ${i}: ${key} → ${value}`);
    for (const k of locked) assert.equal(out[k], d[k], `move ${i}: ${k} held`);
    if (!locked.includes(key) && out !== d) assert.ok(out[key] >= floorOf(key) && out[key] <= b.max);
    d = out;
  }
  // Without locks a move is the tuner's own shiftWeights (to the rounding of 4 decimals).
  const shifted = shiftWeights(active, "H1", 1.4);
  const mine = u.setDraftWeight(u.draftOf(active, b), "H1", shifted.H1, [], b);
  for (const k of b.keys) assert.ok(Math.abs(mine[k] - shifted[k]) <= 0.0002, `${k}: ${mine[k]} vs ${shifted[k]}`);
  // SW2: the session is a tuned Technical part, so it moves like any key (SESSION is no longer fixed).
  assert.notEqual(u.setDraftWeight(d, "SESSION", 0.03, [], b), d, "Session moves");
  assert.equal(u.setDraftWeight(d, "D1", 0.2, ["D1"], b), d, "a locked witness does not move");
  assert.equal(u.setDraftWeight(d, "D1", 0.2, tuned.filter((k) => k !== "D1"), b), d, "nothing left to rescale");
  assert.deepEqual(u.draftChanges(seed.pinned.active.weights, active).map((c) => c.key).slice(0, 2), ["H1", "D1"]);
  // The requests: each the route's body, same origin, POST; a stale pin brings the fresh preview.
  const calls = [];
  const answer = (body, status = 200) => async (url, init) => { calls.push({ url, body: JSON.parse(init.body), method: init.method, credentials: init.credentials }); return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); };
  const owner = seed.pinPreview.preview.weights;
  await u.previewPin(owner, answer(seed.pinPreview));
  await u.previewImpact(owner, 14, answer(seed.impact));
  const stale = await u.pinWeights(owner, seed.auto.active.id, answer({ ok: false, error: "stale", preview: { ...seed.pinPreview.preview, from: "ww:00000000" } }, 409));
  assert.equal("previewResume" in u || "resumeWeights" in u || "resume" in u.WEIGHTS_ROUTES, false, "the page has no resume (2026-12-04)");
  assert.deepEqual(calls.map((c) => [c.url, c.method, c.credentials]), [
    ["/omega/api/witness-weights", "POST", "same-origin"], ["/omega/api/witness-weights/replay", "POST", "same-origin"], ["/omega/api/witness-weights", "POST", "same-origin"]
  ]);
  assert.deepEqual(calls.map((c) => c.body), [{ weights: owner }, { weights: owner, days: 14 }, { weights: owner, confirm: true, from: seed.auto.active.id }]);
  assert.deepEqual([stale.ok, stale.error, stale.preview.from], [false, "stale", "ww:00000000"]);
  // The routes are the Omega Worker's (#837), Nexus forwards /omega/api/* unchanged, no read path writes.
  const omega = read("workers/xauusd-omega/src/omega.mjs");
  for (const path of Object.values(u.WEIGHTS_ROUTES)) assert.ok(omega.includes(`route === "POST ${path.replace("/omega", "")}"`), path);
  assert.deepEqual(u.allowedPaths(u.GATING_READS), ["/api/gating", "/omega/api/feature-switches", "/api/weighting/engine"]);
  for (const code of ["stale", "invalid_weights", "tuning_frozen", "decision_unweighted", "owner_only", "same_origin_only", "witness_weights_unavailable", "witness_weights_failed", "unavailable", "network", "unchanged"]) assert.notEqual(u.weightsErrorWords(code), "refused. Nothing changed.", code);
  // The impact as the page reads it: witnessWeightsImpact's body (the seed's counts are the tuner's own witnessImpact).
  const iv = u.impactOf(seed.impact);
  assert.deepEqual(iv.modes.map((m) => m.mode), ["scalp", "intraday", "swing", "range"]);
  // SW1 (2026-12-06): the replay leaves the STRATEGY card out and gives its weight to the TF rooms, as the engine: 26 -> 36 differ.
  // SW1b (2026-12-06): one MACRO card (the room and the dollar and yields, each part at its own key's weight); the replay
  // splits it and weighs each part by the arm's key, so the seed's set reads as before where both parts count: 36 -> 42 differ.
  // SW2 (2026-12-06): the seed's sets fold the SW2 way (the room no longer votes, CALENDAR a 0.02 part of the Macro card,
  // SESSION tuned): 42 -> 28 differ, 25 arms.
  // With the Technical card (its parts the four of before and five new, scaled to keep its total): 13 differ, 35 arms.
  assert.deepEqual([iv.replayed, iv.differing, iv.tuner.scored, iv.tuner.meetsMinimum, iv.tuner.arms], [1612, 13, 1612, true, 35]);
  assert.equal(u.impactWorse(iv), false);
  assert.match(u.impactVerdict(iv), /^Your set reads level with the active set/, "SW2: replayed with the Macro and Technical cards' parts");
  assert.equal(u.impactOf({ ok: false, error: "owner_only" }), null);
  // Pages: the owner opens the editor (13 sliders, Session fixed), confirms with WEIGHTS typed; pinned, the tuner keeps running (no resume); a viewer and a frozen tuner get no control.
  const sel = { sel: "quorum" };
  const ownerPage = await page(MIXED, { canControl: true, initial: sel, weights: seed.auto });
  assert.match(ownerPage, />Set weights manually</);
  const editor = await page(MIXED, { canControl: true, initial: { ...sel, weights: { edit: true } }, weights: seed.auto });
  assert.equal((editor.match(/type="range"/g) || []).length, 18); // SW2: 18 tuned keys, none fixed
  assert.match(editor, /aria-label="Session weight"/, "SW2: the session is a tuned Technical part, with a slider");
  const confirm = await page(MIXED, { canControl: true, initial: { ...sel, weights: { edit: true, draft: owner, preview: seed.pinPreview.preview, impact: seed.impact, confirm: true } }, weights: seed.auto });
  assert.match(confirm, /Type WEIGHTS to confirm/);
  assert.match(confirm, /placeholder="WEIGHTS"/);
  const pinnedPage = await page(MIXED, { canControl: true, initial: sel, weights: seed.pinned });
  assert.doesNotMatch(pinnedPage, />Resume<|paused/);
  assert.match(pinnedPage, /The owner&#x27;s set, active since 2 Dec 08:15 UTC · 2 Dec 15:15 GMT\+7; the tuner keeps running from it/);
  const seededPage = await page(MIXED, { canControl: true, initial: sel, weights: seed.seeded });
  assert.match(seededPage, /seeded by the owner&#x27;s set <span class="mono">ww:867e8f11<\/span>/);
  assert.doesNotMatch(seededPage, />owner pin<|>Resume</);
  for (const [w, canControl, why] of [[seed.auto, false, /Owner only/], [seed.pinned, false, /Owner only/], [seed.frozen, true, /pin is refused while the tuner is frozen/]]) {
    const html = await page(MIXED, { canControl, initial: sel, weights: w });
    assert.match(html, why);
    assert.doesNotMatch(html, />Set weights manually<|>Resume<|type="range"/);
  }
});

test("GT-PCG the pre-council gates node: beside the guardrails, read only, its result per mode from decision.pre_gates", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual([...u.PRE_IDS], ["pre_council_gates"]);
  assert.equal(u.NODE_BY_ID.pre_council_gates.stage, "guardrails");
  assert.ok(!u.GUARD_IDS.includes("pre_council_gates"), "not a guardrailsFor check (GT5 stays exact)");
  assert.equal(u.NODE_BY_ID.pre_council_gates.settings({ switches: [] })[0].where, "fs1_page");
  // The seed's decisions: record, a blackout in force; the BUY it would have held, the council call on would remove.
  assert.deepEqual(u.resultOf(PASS, "pre_council_gates"), { one: { state: "read", detail: "record: blackout (BUY, SELL) · would have held the BUY (blackout) · on would not have asked the council" }, label: "would hold" });
  assert.deepEqual(u.resultOf(MIXED, "pre_council_gates"), { one: { state: "read", detail: "record: blackout (BUY, SELL) · on would not have asked the council" }, label: "holds a side" }, "a WAIT: nothing to hold");
  const sw = (v) => ({ ...MIXED, switches: MIXED.switches.map((r) => (r.key === "PRE_COUNCIL_GATES_MODE" ? { ...r, value: v } : r)) });
  assert.deepEqual(u.resultOf({ ...sw("off") }, "pre_council_gates").one, { state: "skip", detail: "off: reads nothing" });
  const applied = { ...sw("on"), decision: { ...MIXED.decision, stance: "WAIT", pre_gates: { ...MIXED.decision.pre_gates, mode: "on", applied: true, would_hold: null }, overruled: { by: "guardrail", wanted: "BUY", failed: [{ check: "pre_blackout", detail: "the event blackout is in force" }] } } };
  assert.deepEqual(u.resultOf(applied, "pre_council_gates"), { one: { state: "fail", detail: "held before the council: blackout (BUY, SELL)" }, label: "held" });
  assert.equal(u.resultOf(applied, "confidence").one.detail, "not evaluated: the side failed a guardrail first");
  const calm = { ...MIXED, decision: { ...MIXED.decision, pre_gates: { ...MIXED.decision.pre_gates, gates: { ...MIXED.decision.pre_gates.gates, blackout: { hold: false, sides: [], detail: "none" } }, held: { long: [], short: [] }, would_hold: null } } };
  assert.deepEqual(u.resultOf(calm, "pre_council_gates").one, { state: "pass", detail: "no gate holds a side" });
});

test("GT23 Gating polish (2026-12-10): the weight strip (the set as the quorum counts it, STRATEGY spread over the TF rooms as the engine does), the panel in tabs and the editor as a drawer", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const { seedWeights } = await import("./support/nexus-gating-weights-seed.mjs");
  const { withoutStrategyWitness, TF_WITNESS_KEYS } = await import("../src/strategy-witness.mjs");
  const { OWNER_WITNESS_BOUNDS } = await import("../src/witness-tuning.mjs");
  const seed = seedWeights();
  const b = u.ownerPinOf(seed.auto).bounds;
  assert.deepEqual([...u.TF_ROOM_KEYS], [...TF_WITNESS_KEYS]);
  // Parity with the engine's withoutStrategyWitness (src/strategy-witness.mjs), weight for weight, on the seed's sets and drafts.
  const engine = (w) => Object.fromEntries(withoutStrategyWitness(Object.entries(w).map(([key, weight]) => ({ key, weight }))).filter((c) => c.counts !== false).map((c) => [c.key, c.weight]));
  const sets = [seed.auto.active.weights, seed.pinned.active.weights, seed.auto.default_weights, seed.frozen.active.weights, seed.pinPreview.preview.weights, { ...seed.auto.active.weights, STRATEGY: 0 }, (({ STRATEGY, ...rest }) => rest)(seed.auto.active.weights)];
  let d = u.draftOf(seed.auto.active.weights, b);
  for (const [k, x] of [["STRATEGY", 0.2], ["D1", 0.03], ["M15", 0.25], ["STRATEGY", 0.011]]) { d = u.setDraftWeight(d, k, x, [], b); sets.push(d); }
  for (const w of sets) assert.deepEqual(u.effectiveWeightsOf(w).weights, engine(w), JSON.stringify(w));
  // The strip: the groups in the canvas's order (the card parts from the read's bounds.groups, the server's COMPOSITE_GROUPS).
  const active = seed.auto.active.weights;
  const s = u.weightStripOf(active, { groups: b.groups });
  assert.deepEqual(s.groups.map((g) => g.id), ["rooms", "agents", "strategy", "macro", "technical"]);
  assert.deepEqual(s.groups.find((g) => g.id === "technical").keys, [...OWNER_WITNESS_BOUNDS.groups.TECHNICAL].filter((k) => k in active));
  assert.equal(s.groups.flatMap((g) => g.keys).length, Object.keys(active).length, "the strip holds the whole set");
  // STRATEGY draws no width: not counted, its stored weight kept for the marker; the rooms carry it in proportion.
  const st = s.groups.find((g) => g.id === "strategy");
  assert.deepEqual([st.counted, st.share, st.stored], [false, 0, active.STRATEGY]);
  const eff = engine(active);
  for (const seg of s.groups[0].segs) assert.deepEqual([seg.share, seg.stored, seg.incl > 0], [eff[seg.key], active[seg.key], true], seg.key);
  const counted = s.groups.filter((g) => g.counted);
  assert.ok(Math.abs(counted.reduce((t, g) => t + g.share, 0) - 1) <= 0.001 && Math.abs(s.total - 1) <= 0.001, "the counted shares sum to the set's 1");
  assert.ok(Math.abs(s.groups[0].share - (s.groups[0].stored + active.STRATEGY)) <= 0.0005, "the rooms gain Strategy's weight");
  assert.deepEqual([s.tone, u.weightStripOf(seed.pinned.active.weights, { groups: b.groups, pinned: true }).tone, u.stripTone(true), u.stripTone(false)], ["ok", "shadow", "shadow", "ok"]);
  assert.equal(u.weightStripOf({}), null);
  assert.match(u.stripText(s), /^Signal source weights: Rooms \d+\.\d%, Strategy agents \d+\.\d%, Strategy not counted: redistributed to the TF rooms \(stored \d+\.\d%\), Macro /);
  assert.match(u.stripLegend(s), /^rooms \d+% · agents \d+% · strategy → rooms · macro \d+% · tech \d+%$/);
  assert.match(u.stripSegTitle(s.groups[0].segs[0], s.groups[0]), /^Daily room \d+\.\d% \(incl\. Strategy \d+\.\d%; stored \d+\.\d%\) · Rooms /);
  // The real bounds in words (no fixed witness since SW2; the stale "Session fixed at 2%" is gone).
  assert.equal(u.boundsText(b), "each signal source 1.0%–28.0% · each part of a group at least 0.5%");
  // The canvas: the Quorum card carries the strip; pinned, the badge and a dashed violet outline.
  const card = await page(MIXED, { canControl: true, initial: { view: "graph" }, weights: seed.auto });
  assert.ok(card.includes(`aria-label="${u.stripText(s).replace(/'/g, "&#x27;")}"`), "the card's strip");
  assert.doesNotMatch(card, /pinned by owner/);
  const pinnedCard = await page(MIXED, { canControl: true, initial: { view: "graph" }, weights: seed.pinned });
  assert.match(pinnedCard, /pinned by owner · since 2 Dec 08:15 UTC · 2 Dec 15:15 GMT\+7/);
  assert.match(pinnedCard, /border-dashed border-ghost-fill/);
  // The panel in tabs: a tablist of four, the Weights tab's table keeps the stored Strategy value with the note.
  const panel = await page(MIXED, { canControl: true, initial: { sel: "quorum", tab: "weights" }, weights: seed.auto });
  assert.equal((panel.match(/role="tab" id="qtab-/g) || []).length, 4);
  assert.match(panel, /aria-selected="true"[^>]*>Weights/);
  assert.ok(panel.includes(`>${u.weightPct(active.STRATEGY)}<`), "the stored Strategy value stays in the table");
  assert.match(panel, /not counted: redistributed to the TF rooms/);
  assert.match(panel, /counts \d+\.\d% incl\. Strategy/);
  assert.doesNotMatch(panel, /Session fixed at/);
  // The drawer: the sliders on the stored values, the strip on the effective shares.
  const draft = { ...u.draftOf(active, b) };
  const drawer = await page(MIXED, { canControl: true, initial: { sel: "quorum", weights: { edit: true, draft } }, weights: seed.auto });
  assert.match(drawer, /role="dialog" aria-modal="true"/);
  for (const k of ["D1", "STRATEGY"]) assert.match(drawer, new RegExp(`aria-label="${u.WITNESS_WORD[k]} weight"[^>]*value="${Math.round(draft[k] * 1000)}"`), `${k}: the slider holds the stored value`);
  const ds = u.weightStripOf(draft, { groups: b.groups });
  assert.ok(drawer.includes(`aria-label="${u.stripText(ds).replace(/'/g, "&#x27;")}"`), "the drawer's strip shows the effective shares");
  assert.ok(ds.groups[0].segs[0].share > draft.D1, "the strip's Daily room counts more than its stored slider value");
});
