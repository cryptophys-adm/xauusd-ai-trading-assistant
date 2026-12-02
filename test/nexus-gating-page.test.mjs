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
  GATING_FS1_CONTROLS, GATING_GATES, GATING_OMEGA_BOUNDS, GATING_OMEGA_CONTROLS, GATE_REASONS, PRICE_HIDDEN, gatesOf, maskDetail, maskPrices
} from "../src/gating-view.mjs";
import { ERROR_BODY, FILES, OFF_BODY, OPEN_ZONES, TIGHT_ZONES, decisionOf, freshEnv, seedGating } from "./support/nexus-gating-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-gating/${f}`));
const MIXED = fixture("gating.json"), PASS = fixture("gating-pass.json"), TRIGGER = fixture("gating-trigger.json"), EMPTY = fixture("gating-empty.json");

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
    stdin: { contents: 'export * from "./src/lib/gating"; export { GATING_READS, allowedPaths } from "./src/lib/intel"; export { FS_PATH } from "./src/lib/featureSwitches"; export { GatingView, GatingLoading } from "./src/pages/Gating"; export { render, VIEWS } from "./scripts/render-entry";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const page = async (d, props = {}) => { const u = await ui(); return u.render(() => u.GatingView({ d, ...props }), d); };

test("GT1 NAV and PAGES: Execution › Gating at /#/gating, key gating, icon Network, directly after Omega", () => {
  const shell = src("components/AppShell.tsx");
  const nav = shell.slice(shell.indexOf("export const NAV_GROUPS"), shell.indexOf("export const NAV ="));
  assert.deepEqual([...nav.matchAll(/\{ title: "([^"]+)"/g)].map((m) => m[1]), ["Live", "Execution", "Councils", "Analytics", "Market", "Intelligence", "Settings"]);
  const exec = nav.slice(nav.indexOf('{ title: "Execution"'), nav.indexOf('{ title: "Councils"'));
  assert.deepEqual([...exec.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]), ["Omega", "Gating"]);
  assert.match(exec, /\{ label: "Gating", href: "\/#\/gating", key: "gating", icon: Network \}/);
  assert.match(shell, /import \{[^}]*\bNetwork\b[^}]*\} from "lucide-react";/);
  const app = src("App.tsx");
  assert.match(app, /import Gating from "\.\/pages\/Gating";/);
  assert.match(app, /omega: Omega, gating: Gating, model: Model,/);
});

test("GT2 the fixtures are the seed's answers, byte for byte: the real engine's decisions through the real readGatingView", async () => {
  const seed = await seedGating();
  for (const [name, key] of Object.entries(FILES)) assert.deepEqual(fixture(name), seed[key], `${name}: regenerate with \`node test/support/nexus-gating-seed.mjs --write\``);
  assert.deepEqual(Object.keys(MIXED), ["status", "schema", "generated_at", "server_ms", "decision", "witnesses", "quorum", "guardrails", "thresholds", "switches", "config", "omega", "execution"]);
  assert.equal(MIXED.schema, "cryptophys.gating-view.v1");
  // Mixed: the BUY held back by room; the long side fails room alone, the short quorum and room; every gate unread.
  assert.deepEqual([MIXED.decision.stance, MIXED.decision.overruled.wanted, MIXED.decision.overruled.failed.map((f) => f.check)], ["WAIT", "BUY", ["room"]]);
  assert.deepEqual(MIXED.guardrails.long.checks.filter((c) => !c.pass).map((c) => c.id), ["room"]);
  assert.deepEqual(MIXED.guardrails.short.checks.filter((c) => !c.pass).map((c) => c.id), ["quorum", "room"]);
  assert.deepEqual(MIXED.execution.gates.map((g) => g.state), ["unread", "unread", "unread", "unread", "unread"]);
  assert.equal(MIXED.execution.signal.awaiting_reason, null, "a WAIT has no awaiting_reason");
  // Pass: BUY at a limit, the EA receives BUY; trigger: a market BUY held at the entry trigger, the rest not reached.
  assert.equal(PASS.execution.signal.side, "BUY");
  assert.deepEqual(PASS.execution.gates.map((g) => g.state), ["skip", "pass", "skip", "skip", "pass"]);
  assert.deepEqual([TRIGGER.execution.signal.side, TRIGGER.execution.signal.awaiting_reason], ["NONE", "waiting for a verified 5m (or 15m) Prophet buy confirmation"]);
  assert.deepEqual(TRIGGER.execution.gates.map((g) => g.state), ["fail", "unread", "unread", "unread", "unread"]);
  // Empty: no decision; the code's thresholds, the switches, the config and Omega still answer.
  assert.deepEqual([EMPTY.decision, EMPTY.guardrails, EMPTY.quorum], [null, null, null]);
  assert.deepEqual(EMPTY.thresholds.modes.intraday, { quorum_min: 0.5, min_rrr: 1.5, lean: 0.15, target: "rrr" });
  // The FS1 rows: the seven controls, then the three shown read only; the two Omega controls with settingsFrom's bounds.
  assert.deepEqual(MIXED.switches.map((r) => r.key), [...GATING_FS1_CONTROLS, "GRID_ADAPT_MODE", "profit_lock_gate", "limit_first"]);
  assert.deepEqual(GATING_FS1_CONTROLS, ["ZONE_PRIORITY", "ZONE_AHEAD_MODE", "TP1_KEY_ZONE_MODE", "ROOM_BREAKOUT_WAIVE", "AGENT_VETO_RULE", "COUNCIL_CONF_RETRY", "SMC_CONFIRM_MODE"]);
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
  const raw = JSON.stringify(decisionOf(TIGHT_ZONES, "limit"));
  assert.match(raw, /3990\.00–3997\.00/, "the stored decision's room and levels details print the zones' prices");
  await env.SIGNAL_CACHE.put(DECISION_LATEST_KEY, raw);
  const r = await call(env);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /json/);
  assert.match(r.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(Object.keys(r.body), Object.keys(MIXED));
  assert.equal(r.body.decision.decision_key, MIXED.decision.decision_key);
  assert.deepEqual(r.body.guardrails, MIXED.guardrails, "the masked checks, the triggers and the vetoes");
  assert.deepEqual([r.body.witnesses, r.body.quorum, r.body.switches, r.body.omega, r.body.config], [MIXED.witnesses, MIXED.quorum, MIXED.switches, MIXED.omega, MIXED.config]);
  priceFree(r.body, "the route's body");
  // Read only: a second call (the reads' schemas made by the first) changes no D1 table, no row and no KV key.
  const db = env.DB.raw;
  const snapshot = () => ({ kv: JSON.stringify([...env.SIGNAL_CACHE.m.entries()].sort()), schema: db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all(), rows: db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => [t.name, db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get().n]) });
  const before = snapshot();
  assert.equal((await call(env)).status, 200);
  assert.deepEqual(snapshot(), before, "no write, no DDL");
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
  const CONTROL_NODES = ["zone_ahead", "levels", "room", "council", "stance", "smc_confirm", "range_mode", "arm_gate", "omega", "flag_control"];
  for (const sel of CONTROL_NODES) {
    const viewer = await page(MIXED, { canControl: false, initial: { sel } });
    assert.match(viewer, /Owner only/, `${sel}: the viewer's note`);
    assert.doesNotMatch(viewer, /role="radio"|>Save<|Confirm change|aria-label="Raise|aria-label="Lower/, `${sel}: no control for a viewer`);
    const owner = await page(MIXED, { canControl: true, initial: { sel } });
    assert.doesNotMatch(owner, /Owner only/, `${sel}: the owner has the control`);
    assert.match(owner, sel === "omega" ? /aria-label="Raise be_commission_per_lot"/ : sel === "arm_gate" ? /Reading the arm state/ : /role="radio"/, `${sel}: the owner's control`);
  }
  // A node behind a code constant or a council knob has no control, for anyone, and says where it changes.
  for (const sel of ["reward", "quorum", "confidence", "market_open", "cell_gate", "grid_adapt"]) {
    const h = await page(MIXED, { canControl: true, initial: { sel } });
    assert.doesNotMatch(h, /role="radio"|Confirm change/, sel);
    assert.match(h, /config: changes via PR|council knob \(proposal → shadow\)|FS1: changes on Feature switches/, sel);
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
    [{ kind: "strategy_arm", strategy_id: "range_fade", action: "arm", expected_version: 4, request_id: "r1" }, "/omega/api/strategy-arm", { strategy_id: "range_fade", action: "arm", request_id: "r1", expected_version: 4 }]
  ];
  for (const k of GATING_FS1_CONTROLS) changes.push([{ kind: "fs1", key: k, value: "off" }, "/omega/api/feature-switches", { key: k, value: "off" }]);
  for (const [c, path, body] of changes) {
    const calls = [];
    const fake = async (url, init) => { calls.push({ url, method: init?.method, body: JSON.parse(init?.body ?? "null"), credentials: init?.credentials }); return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }); };
    const r = await u.sendChange(c, fake);
    assert.equal(r.ok, true, JSON.stringify(c));
    assert.deepEqual(calls, [{ url: path, method: "POST", body, credentials: "same-origin" }], `${c.kind}: one POST to ${path}`);
    assert.equal(u.CONTROL_ROUTES[c.kind].path, path);
  }
  assert.equal(u.CONTROL_ROUTES.fs1.path, u.FS_PATH, "FS1's own write path (lib/featureSwitches.ts postSwitch)");
  // A refused change reads the route's own error code.
  const refused = await u.sendChange(changes[1][0], async () => new Response(JSON.stringify({ error: "owner_only" }), { status: 403, headers: { "content-type": "application/json" } }));
  assert.deepEqual(refused, { ok: false, error: "owner_only" });
  assert.deepEqual(await u.sendChange(changes[1][0], async () => { throw new Error("down"); }), { ok: false, error: "network" });
  // Every route is an existing owner route of the Omega Worker (never a new one).
  const omega = read("workers/xauusd-omega/src/omega.mjs");
  for (const p of ["/api/feature-switches", "/api/settings", "/api/control", "/api/trading-mode", "/api/strategy-arm"]) assert.match(omega, new RegExp(`route === "POST ${p.replace(/\//g, "\\/")}"`), p);
  // The page writes nothing else: no fetch of its own, no other POST, no other path.
  const pg = src("pages/Gating.tsx"), lib = src("lib/gating.ts");
  assert.doesNotMatch(pg, /\bfetch\(|method: "POST"/, "the page sends through lib/gating.ts only");
  assert.deepEqual([...lib.matchAll(/"(\/omega\/api\/[a-z-]+)"/g)].map((m) => m[1]).sort(), ["/omega/api/control", "/omega/api/settings", "/omega/api/strategy-arm", "/omega/api/strategy-arm", "/omega/api/trading-mode"], "FS1's is FS_PATH");
  assert.match(lib, /fs1: \{ method: "POST", path: FS_PATH \}/);
});

test("GT8 reads: GET only, from GATING_READS (the view and FS1's viewer gate); the page's own states", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.allowedPaths(u.GATING_READS), ["/api/gating", "/omega/api/feature-switches"], "the view and FS1's own GET (FS_PATH)");
  assert.deepEqual([u.GATING_READS.gating.everyMs, u.GATING_READS.viewer.everyMs], [60_000, 60_000]);
  const pg = src("pages/Gating.tsx");
  assert.deepEqual([...pg.matchAll(/usePoll\(\(\) => intelGet\(R, "(\w+)"\)/g)].map((m) => m[1]), ["gating", "viewer"]);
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

test("GT9 the page as approved: tones (pass cyan, fail red, green only for bullish), freshness, the quorum's threshold, OR path and mismatch chip", { skip: NO_UI_DEPS }, async () => {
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
  assert.match(html, /&gt; 50% or lean ≥ 0\.15/);
  assert.doesNotMatch(html, /share_needed_above/);
  const panel = await page(MIXED, { initial: { sel: "quorum" } });
  assert.match(panel, /share_needed_above/);
  assert.match(panel, /scoreDir ≥ LEAN and share &gt; opposing/);
  // The known mismatch: one constant until PR 802 merges (the council's evidence still states QUORUM_MIN).
  assert.equal(u.QUORUM_PROMPT_MISMATCH, true);
  assert.match(read("src/decision-engine.mjs"), /share_needed_above: QUORUM_MIN, weighted_lean/, "PR 802 not merged yet: when it is, set QUORUM_PROMPT_MISMATCH to false and drop this line");
  assert.match(html, /known mismatch/);
  assert.equal((src("lib/gating.ts").match(/export const QUORUM_PROMPT_MISMATCH = true;/g) ?? []).length, 1);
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
