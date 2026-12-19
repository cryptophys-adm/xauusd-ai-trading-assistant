// MR1, the Model router card on System status ("feat(nexus): the Model router card on System status (MR1)"): its one read
// (GET /api/model-router?days=1, CL1 PR2 #687, proxied by Nexus's generic /api/*), its fixtures (test/fixtures/nexus-mr1/*.json,
// test/support/nexus-mr1-seed.mjs over PR2's real readModelRouter), the null-safe adapter (lib/modelRouter.ts: the states
// no_data | error | off | ready, the tones and caps, Workers AI as the remainder, the rule from the answer) and the pure card
// over each state, no price, no email, BUY the only green, and the card's place on the page (between Workers and lanes and
// the Priority Queue). The chain is Beam → Workers AI since the paid step was removed (2026-12-14).
//
// The fixtures are the seed's answers over #687 at 1cdb4de (not merged when this was written). Until src/provider-router.mjs
// is on this branch, MR1-1 checks them against the seed only when MR1_ROUTER_SRC names a checkout's provider-router.mjs,
// and otherwise checks their shape; once #687 merges, MR1-1 re-seeds over this branch's own module, byte for byte
// (regenerate: node test/support/nexus-mr1-seed.mjs --write).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { DEFAULT_ROUTER, FILES, NOT_FOUND_BODY, PROXY_502_BODY, seedModelRouter } from "./support/nexus-mr1-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fixture = (f) => JSON.parse(read(`test/fixtures/nexus-mr1/${f}`));
const F = Object.fromEntries(Object.keys(FILES).map((f) => [f, fixture(f)]));

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export * from "./src/lib/modelRouter"; export { ModelRouterPanel } from "./src/components/ModelRouterCard"; export { ApiError } from "./src/lib/api"; export { render, mr1View, mr1ErrorView, mr1Poll, MR1_VIEWS } from "./scripts/render-entry";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
/** The card's markup over one answer (render-entry's views: a live poll). */
async function card(body, http = 200, opts = {}) {
  const u = await ui();
  return u.render(u.mr1View(http, opts), body);
}
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const clean = (html) => assert.doesNotMatch(html, /\bNaN\b|\bundefined\b|\[object Object\]/);
const READY = ["healthy.json", "rollback.json", "beam-near-cap.json", "beam-exhausted.json"];
const TOP = ["status", "version", "switches", "groups", "chain", "limits", "rollback_rule", "days", "by_role", "today", "rollbacks", "council"];

test("MR1-1 the fixtures are the seed's answers over CL1 PR2's readModelRouter (byte for byte where the module is reachable), in its shape", async (t) => {
  const routerPath = process.env.MR1_ROUTER_SRC || (existsSync(DEFAULT_ROUTER) ? DEFAULT_ROUTER : null);
  if (routerPath) {
    const seed = await seedModelRouter(routerPath);
    for (const [name, key] of Object.entries(FILES)) assert.deepEqual(F[name], seed[key], `${name}: regenerate with \`node test/support/nexus-mr1-seed.mjs --write\``);
  } else {
    t.diagnostic("src/provider-router.mjs is not on this branch yet (CL1 PR2 #687 unmerged): checking the fixtures' shape; set MR1_ROUTER_SRC to re-seed");
  }
  for (const f of [...READY, "router-off.json", "empty.json"]) {
    assert.deepEqual(Object.keys(F[f]), TOP, `${f}: readModelRouter's keys, in order, after the route's status`);
    assert.equal(F[f].version, "provider-router-v1");
    assert.deepEqual(F[f].chain, ["openrouter", "beam", "workers_ai"], "OpenRouter first since 2026-12-19; the card shows Beam and Workers AI until its follow-up");
    assert.deepEqual(F[f].groups, { decision: ["decision_council", "war_room_conclusion", "tf_room_conclusion", "macro_room_conclusion"], text: ["news_daily_tldr", "plain_decision"] }, "AU1: two text roles");
    assert.ok(F[f].by_role.every((r) => r.provider === "beam"), "Beam rows only: no Workers AI row");
    assert.ok(!("today" in F[f]) || Object.keys(F[f].today).every((k) => ["day", "resets_at", "openrouter", "beam"].includes(k)), "today: OpenRouter's spend and Beam's quota");
  }
  assert.deepEqual(Object.keys(F["payload-error.json"]), ["status", "version", "switches", "groups", "chain", "limits", "rollback_rule", "days", "error"]);
  assert.equal(F["payload-error.json"].error, "unavailable");
  assert.deepEqual(F["rollback.json"].rollbacks.map((r) => [r.role, r.provider, r.cleared]), [["decision_council", "beam", false], ["war_room_conclusion", "beam", false], ["tf_room_conclusion", "beam", true]]);
  assert.equal(F["beam-exhausted.json"].today.beam.exhausted_at, "2026-11-28T05:20:00.000Z");
  assert.doesNotMatch(JSON.stringify(F), /"prompt"|"messages"|@[a-z0-9-]+\.[a-z]/i, "no prompt and no email in any answer");
});

test("MR1-2 the 404 is the AI Worker's unrouted answer today and the 502 the Nexus proxy's own; Nexus proxies every GET /api/*", () => {
  assert.deepEqual([F["http-404-today.json"], F["http-502.json"]], [NOT_FOUND_BODY, PROXY_502_BODY]);
  assert.match(read("src/index.ts"), /\n  return dashboardJson\(\{ error: "Not found" \}, 404\);\n\}/, "the AI Worker's unrouted /api/* answer");
  const nexus = read("workers/xauusd-nexus-dashboard/src/index.ts");
  assert.match(nexus, /if \(url\.pathname\.startsWith\("\/api\/"\)\) \{\n\s+\/\/ Read-only: only GET and HEAD reach the AI Worker from Nexus\./, "a generic proxy, no allow-list to extend");
  assert.match(nexus, /return json\(\{ error: "proxy_failed" \}, 502\);/);
  assert.doesNotMatch(nexus, /model-router/, "nothing route-specific in the Nexus Worker");
});

test("MR1-3 the read: GET /api/model-router?days=1 once a minute; a 404 is an answer (no data yet), any other failure the poll's error", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.MODEL_ROUTER_PATH, "/api/model-router?days=1");
  assert.equal(u.MODEL_ROUTER_EVERY_MS, 60_000);
  const card = src("components/ModelRouterCard.tsx");
  assert.match(card, /readDated\(MODEL_ROUTER_PATH\)/);
  assert.doesNotMatch(card, /\bfetch\(|method: "POST"|\/omega\/api/, "GET only, no write");
  assert.deepEqual(u.answerOfError(new u.ApiError("/api/model-router?days=1", 404, "Not found")), { http: 404, body: null }, "the 404 today");
  for (const e of [new u.ApiError("/api/model-router?days=1", 502, "proxy_failed"), new u.ApiError("/api/model-router?days=1", 0, null), new u.ApiError("/api/model-router?days=1", 200, "not_json"), new Error("x")]) {
    assert.equal(u.answerOfError(e), null, `${e.message}: stays the poll's error`);
  }
});

test("MR1-4 states: each answer to no_data | error | off | ready, never a throw", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const st = (body, http = 200) => u.routerStateOf({ answer: { http, body }, error: null });
  for (const f of READY) assert.equal(st(F[f]).kind, "ready", f);
  assert.equal(st(F["router-off.json"]).kind, "off");
  assert.deepEqual(st(F["http-404-today.json"], 404), { kind: "no_data", reason: "not_served" }, "the 404 the proxy gives today");
  assert.deepEqual(st({ status: "not_found" }), { kind: "no_data", reason: "not_served" });
  assert.deepEqual(st(F["empty.json"]), { kind: "no_data", reason: "empty" }, "a 200 with no routed call");
  for (const b of [null, {}, [], "x", 7, { status: "ok" }, { error: "Not found" }]) assert.equal(st(b).kind, "no_data", JSON.stringify(b));
  const pe = st(F["payload-error.json"]);
  assert.equal(pe.kind, "error");
  assert.equal(pe.error, "/api/model-router unavailable");
  assert.deepEqual(pe.view.switches.map((s) => [s.key, s.chip.text]), [["ROUTER_DECISION", "on"], ["ROUTER_TEXT", "on"]], "what the payload still holds");
  assert.deepEqual(u.routerStateOf({ answer: null, error: "/api/model-router 502 proxy_failed" }), { kind: "error", error: "/api/model-router 502 proxy_failed", view: null }, "a 5xx with nothing on screen");
  assert.equal(u.routerStateOf({ answer: { http: 200, body: F["healthy.json"] }, error: "/api/model-router net" }).kind, "ready", "old data under a failed read stays (the stale tag says so)");
});

test("MR1-5 tones: the cap thresholds (0.79 ok, 0.80 late, 1.00 fault), from the answer's caps", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual([0.79, 0.8, 0.999, 1, 1.2].map((x) => u.capTone(x, 1)), ["ok", "late", "late", "fault", "fault"]);
  assert.deepEqual([u.capTone(4_740_000, 6_000_000), u.capTone(4_800_000, 6_000_000), u.capTone(null, 1), u.capTone(1, 0)], ["ok", "late", "plain", "plain"]);
  const view = (f) => u.routerStateOf({ answer: { http: 200, body: F[f] }, error: null }).view;
  const healthy = view("healthy.json");
  assert.deepEqual([healthy.spend.beamIn.tone, healthy.spend.beamOut.tone, healthy.badge.text], ["ok", "ok", "routing · 2 of 2 groups"]);
  // The cap is the answer's: a 3M input cap puts today's 2.41M at 80% (amber), a 2M cap over it (red).
  const capped = (limitIn) => { const b = JSON.parse(JSON.stringify(F["healthy.json"])); b.today.beam.limit_in = limitIn; return u.routerStateOf({ answer: { http: 200, body: b }, error: null }).view.spend.beamIn; };
  assert.deepEqual([healthy.spend.beamIn.cap, capped(3_000_000).cap, capped(3_000_000).tone, capped(2_000_000).tone], ["6.00M", "3.00M", "late", "fault"]);
  const near = view("beam-near-cap.json");
  assert.deepEqual([near.spend.beamIn.tone, near.spend.beamOut.tone, near.badge.text, near.badge.tone, near.chain[0].state.text], ["late", "ok", "Beam near quota", "late", "near quota"]);
  const beam = view("beam-exhausted.json");
  assert.deepEqual([beam.spend.beamIn.tone, beam.spend.beamOut.tone, beam.badge.tone, beam.chain[0].state.text], ["fault", "late", "late", "used up at 05:20"]);
});

test("MR1-6 Workers AI is the remainder of the routed calls; the shares add up; the rule comes from the answer", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const v = u.routerStateOf({ answer: { http: 200, body: F["rollback.json"] }, error: null }).view;
  const dc = v.roles.find((r) => r.role === "decision_council");
  const rows = Object.fromEntries(F["rollback.json"].by_role.filter((r) => r.role === "decision_council").map((r) => [r.provider, r]));
  assert.equal(dc.stats.calls, rows.beam.attempts, "one Beam row per routed call");
  assert.deepEqual(dc.providers.map((p) => p.key), ["beam", "workers_ai"], "the chain: Beam, then Workers AI");
  assert.equal(dc.providers[1].calls, rows.beam.attempts - rows.beam.ok, "Workers AI = routed - Beam's answers");
  assert.ok(dc.providers[1].derived);
  // A row or rollback of another provider (an older answer's) is skipped, never counted.
  const old = JSON.parse(JSON.stringify(F["rollback.json"]));
  old.by_role.push({ ...rows.beam, provider: "paid" });
  old.rollbacks.push({ ...old.rollbacks[0], provider: "paid" });
  const ov = u.routerStateOf({ answer: { http: 200, body: old }, error: null }).view;
  assert.deepEqual([ov.roles.find((r) => r.role === "decision_council").providers[1].calls, ov.badge.text], [dc.providers[1].calls, v.badge.text]);
  for (const g of v.groups) assert.equal(g.shares.reduce((a, s) => a + s.pct, 0), 100, g.key);
  assert.deepEqual(v.groups.map((g) => g.roles.length), [4, 2]);
  assert.deepEqual(v.rule, { windowHours: 24, minCalls: 20, minValidity: 0.95, maxTimeoutShare: 0.02 });
  const strict = JSON.parse(JSON.stringify(F["rollback.json"]));
  strict.rollback_rule = { ...strict.rollback_rule, min_validity: 0.9, window_ms: 2 * 86_400_000 };
  const s2 = u.routerStateOf({ answer: { http: 200, body: strict }, error: null }).view;
  assert.equal(u.ruleWords(s2.rule), "validity under 90% or timeouts over 2%, over 2 days (at least 20 calls)");
  assert.equal(s2.roles[0].rollbacks[0].conditions[0].fired, false, "93.1% is not under 90%");
});

test("MR1-7 the 404 and empty states say \"no data yet\" with no number", { skip: NO_UI_DEPS }, async () => {
  for (const [body, http, title] of [[F["http-404-today.json"], 404, "No router data yet"], [F["empty.json"], 200, "No routed calls yet"]]) {
    const html = await card(body, http);
    clean(html);
    assert.ok(html.includes("no data yet") && html.includes(title), title);
    assert.doesNotMatch(text(html), /\d/, `${title}: no number anywhere`);
    assert.doesNotMatch(html, /Beam|USD|rolled back|role="alert"/);
  }
});

test("MR1-8 the rollback: per role and provider, the condition that fired in words, the re-arm hint with its Model Lab Setup link, a cleared one re-armed", { skip: NO_UI_DEPS }, async () => {
  const html = await card(F["rollback.json"]);
  clean(html);
  const t = text(html);
  assert.ok(t.includes("Beam rolled back for decision_council: validity 93.1% over 24 h, under 95%"), "validity fired");
  assert.ok(t.includes("Beam rolled back for war_room_conclusion: timeouts 2.6% over 24 h, over 2%"), "timeouts fired for Beam");
  assert.ok(t.includes("Beam re-armed after its rollback at 27 Nov 21:40 UTC · 04:40 GMT+7"), "cleared: armed, not red");
  assert.ok(t.includes("Re-arms when the owner turns ROUTER_DECISION off and on again."));
  assert.match(html, /Re-arms when the owner turns ROUTER_DECISION off and on again\.<\/span><a href="\/#\/model\/setup"/);
  assert.ok(t.includes("2 rollbacks") && t.includes("off for 2 roles") && t.includes("taking Beam's calls"), "the badge and the chain");
  assert.doesNotMatch(html, /breaker|Claude|Haiku|\bUSD\b/i, "no paid step, no breaker and no spend left in the card");
  const detail = text(await card(F["rollback.json"], 200, { open: "decision_council" }));
  assert.ok(detail.includes("Validity under 95% 93.1% · fired") && detail.includes("Timeouts over 2% 0% · not fired"), "which condition fired");
  assert.ok(detail.includes("rolled back 07:52 UTC · 14:52 GMT+7 · 29 calls"));
  assert.ok(detail.includes("Workers AI the remainder 35 36%"));
  assert.doesNotMatch(detail, /Shadow comparison/, "no shadow page in Nexus: the link is not drawn");
});

test("MR1-9 colours: off is grey with no green; BUY is the only green; SELL red, WAIT amber", { skip: NO_UI_DEPS }, async () => {
  const off = await card(F["router-off.json"]);
  clean(off);
  assert.doesNotMatch(off, /bull|green|emerald/, "off: no green at all");
  assert.doesNotMatch(off, /border-ok-fill\/30|text-ok\b/, "off: no cyan chip or state");
  assert.match(off, />router off</);
  for (const f of READY) {
    const html = await card(F[f]);
    const bull = [...html.matchAll(/<[^>]*class="[^"]*\b(?:text-bull|fill-bull-fill|bg-bull-fill)\b[^"]*"[^>]*>([^<]*)/g)];
    assert.ok(bull.length >= 4, `${f}: the BUY glyphs and bars are drawn`);
    for (const m of bull) assert.ok(m[1] === "▲" || /^<rect/.test(m[0]) && html.slice(m.index, m.index + 200).includes("<title>BUY "), `${f}: green only for BUY: ${m[0].slice(0, 80)}`);
    assert.match(html, /<span class="text-bear">▼<\/span> SELL/);
    assert.match(html, /<span class="text-neutral">·<\/span> WAIT/);
    assert.doesNotMatch(html, /emerald|rose-|green-\d/);
  }
});

test("MR1-10 no price, no email and no \"mock\" in any render; the shipped source carries no \"mock data\"", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const mr1 = u.MR1_VIEWS;
  assert.ok(mr1.length >= 12);
  for (const e of mr1) {
    const html = u.render(e.View, e.fixture);
    clean(html);
    assert.doesNotMatch(html, /mock/i, `${e.name}: no "mock"`);
    assert.doesNotMatch(html, /\S+@\S+\.[a-z]{2,}/i, `${e.name}: no email`);
    assert.doesNotMatch(text(html), /\b\d{4}\.\d{1,2}\b|\bXAU|\bprice\b/i, `${e.name}: no price`);
  }
  const shipped = (function walk(dir) {
    return readdirSync(new URL(dir, `file://${UI}src/`), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(`${dir}${d.name}/`) : [`${dir}${d.name}`]));
  })("");
  assert.ok(shipped.length > 40);
  for (const f of shipped) assert.doesNotMatch(src(f), /mock data/i, f);
  for (const f of ["lib/modelRouter.ts", "components/ModelRouterCard.tsx"]) assert.doesNotMatch(src(f), /\bmock\b|mock data|assumed/i, `${f}: no mock value and no assumed shape left ("mockup" is the approved design)`);
});

test("MR1-11 every raw field is read in lib/modelRouter.ts only; the card has no inline style string and no HTML string (the CSP)", () => {
  const card = src("components/ModelRouterCard.tsx"), lib = src("lib/modelRouter.ts");
  for (const k of ["by_role", "rollback_rule", "switch_on_at", "before_switch_7d", "exhausted_at", "validity_rate", "p50_latency_ms", "output_per_call", "telegram_sent_at", "timeout_share", "limit_in"]) {
    assert.ok(lib.includes(k), `lib reads ${k}`);
    assert.ok(!card.includes(k), `the card never reads ${k}`);
  }
  for (const s of [card, lib]) assert.doesNotMatch(s, /style=|dangerouslySetInnerHTML|innerHTML/);
  for (const s of [card, lib]) assert.doesNotMatch(s, /claude|haiku|breaker|\busd\b/i, "Beam → Workers AI only: no paid step, its breaker, caps or spend");
  assert.match(lib, /\/\/ The raw fields read \(CL1 PR2 at 1cdb4de/, "the header lists the fields it reads");
});

test("MR1-12 System status mounts the card between Workers and lanes and the Priority Queue; the doc comment says so", () => {
  const st = src("pages/Status.tsx");
  assert.match(st, /import ModelRouterCard from "\.\.\/components\/ModelRouterCard";/);
  assert.match(st, /      <Overview \/>\n      <ModelRouterCard \/>\n      <PriorityQueue \/>\n/);
  assert.match(st, /the Model router \(MR1, owner 2026-11-28: GET\n \* \/api\/model-router from CL1 PR2/);
});

test("MR1-13 the error states: the 5xx box and the payload's own error, each role=\"alert\", never zeros", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const five = u.render(u.mr1ErrorView, F["http-502.json"]);
  clean(five);
  assert.match(five, /role="alert"/);
  assert.ok(five.includes("/api/model-router 502 proxy_failed") && five.includes("Retry now"));
  assert.doesNotMatch(five, /no data yet|>0<|USD/);
  const pe = await card(F["payload-error.json"]);
  clean(pe);
  assert.match(pe, /<div role="alert">/);
  assert.ok(pe.includes("/api/model-router unavailable") && pe.includes(">read failed<") && pe.includes("ROUTER_DECISION"));
  assert.doesNotMatch(pe, />standby<|>first<|USD/, "no chain states and no spend without the rows");
});

test("MR1-14 the deploy smoke step: /api/model-router under the CI token, provider-router-v1, both switches on|off, no email, no price", () => {
  const wf = read(".github/workflows/deploy-nexus-dashboard.yml");
  const at = wf.indexOf("- name: Smoke test the Model router card's route");
  assert.ok(at > wf.indexOf("- name: Smoke test the Call for Councils archive"), "after the other smoke steps");
  const step = wf.slice(at, wf.indexOf("NODE\n", wf.indexOf("node --input-type=module", at)) + 5);
  assert.match(step, /https:\/\/nexus\.cryptophys\.work\/api\/model-router\?days=1/);
  assert.match(step, /isAccessLogin\(bare\)/, "the Access redirect without the token");
  assert.match(step, /headers: token\.headers/, "under the CI token");
  assert.match(step, /r\.status !== 200/);
  assert.match(step, /\\bjson\\b/);
  assert.match(step, /no-store/);
  assert.match(step, /body\?\.version !== "provider-router-v1"/);
  assert.match(step, /if \(body\?\.error\)/, "a read error fails the smoke");
  assert.match(step, /for \(const name of \["ROUTER_DECISION", "ROUTER_TEXT"\]\)/);
  assert.match(step, /sw\[name\] !== "on" && sw\[name\] !== "off"/, "logged, not pinned: the owner flips them");
  assert.match(step, /Array\.isArray\(body\?\.by_role\)/);
  // The smoke's own patterns never trip on what the real readModelRouter answers (the seeded fixtures).
  const EMAIL = new RegExp(step.match(/const EMAIL = \/(.+)\/;/)[1]);
  const PRICE = new RegExp(step.match(/const PRICE = \/(.+)\/;/)[1]);
  const dir = new URL("./fixtures/nexus-mr1/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.ok(files.length >= 5);
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), "utf8");
    assert.doesNotMatch(text, EMAIL, f);
    assert.doesNotMatch(text, PRICE, f);
  }
});
