// War Room › Cockpit and Records (owner 2026-12-11: "ok bangun, key levels cukup di chart saja", on the approved
// mockup). The cockpit is the default tab (`#/`, `#/war-room`), Records is `#/war-room/records`; the rail, the chart
// unchanged, then the instruments; no price outside the chart; the KeyLevels card and the right assistant column are
// gone from the page (key levels on the chart only); one trading-mode hook shared by the Decision card and the cockpit;
// the plan switches (ENTRY_ZONE_MODE, LIMIT_SIGNAL_MODE, and the Orchestrator's LIMIT_RR_MODE, LIMIT_TP_MAX_R,
// TREND_CONTINUATION_MODE) locked when missing, read only, unread, the viewer cannot control or the role is not the
// owner's, live otherwise, written only through postSwitch (FS_PATH); null-safe throughout.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fixture = (f) => JSON.parse(read(`test/fixtures/${f}`));
const WAIT = fixture("nexus-wr2/conclusion-after-sw1.json"), BUY = fixture("nexus-warroom-cockpit/conclusion-buy.json");
const FS = fixture("nexus-warroom-cockpit/feature-switches.json");
const KEYS = ["ENTRY_ZONE_MODE", "LIMIT_SIGNAL_MODE", "LIMIT_RR_MODE", "LIMIT_TP_MAX_R", "TREND_CONTINUATION_MODE"];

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
      contents: 'export * from "./src/lib/warRoomCockpit"; export * from "./src/lib/tradingMode"; export { FS_PATH, postSwitch, postBody, switchesOf } from "./src/lib/featureSwitches"; export { LOCK_OWNER, LOCK_READ_ONLY, LOCK_MISSING, LOCK_UNREAD } from "./src/lib/algoCockpit"; export { warTabOfHash, WarRoomView, RECORDS_HASH, WAR_TABS } from "./src/pages/WarRoom"; export { WARROOM_COCKPIT_VIEWS, VIEWS, render } from "./scripts/render-entry"; export { renderToStaticMarkup } from "react-dom/server"; export { createElement } from "react";',
      resolveDir: UI, loader: "tsx"
    },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}
const view = async (name) => { const u = await ui(); const v = u.WARROOM_COCKPIT_VIEWS.find((x) => x.name === name); assert.ok(v, name); return u.render(v.View, v.fixture); };
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/\s+/g, " ");
const PRICE_LIKE = /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d{3,}\.\d+\b|\b\d{4}\b(?![-:])/;

test("WC1 tabs and routes: #/ and #/war-room open the cockpit, #/war-room/records the records; no page key collides; the tablist", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  for (const [h, t] of [["", "cockpit"], ["#/", "cockpit"], ["#/war-room", "cockpit"], ["#/war-room/records", "records"], ["#/war-room/other", "cockpit"], ["#/algo-labs/records", "cockpit"], ["#/records", "cockpit"]]) assert.equal(u.warTabOfHash(h), t, h);
  assert.equal(u.RECORDS_HASH, "#/war-room/records");
  assert.deepEqual(u.WAR_TABS.map((t) => t.id), ["cockpit", "records"]);
  // The app reads the first segment; "war-room" is no page key, so the War Room renders and its nav item (current "") stays lit.
  const app = src("App.tsx");
  assert.match(app, /const current = route in PAGES \? route : "";/);
  assert.match(app, /const Page = PAGES\[current\] \?\? WarRoom;/);
  assert.doesNotMatch(app, /"war-room"|records:/, "no page key named war-room or records");
  const page = src("pages/WarRoom.tsx");
  assert.match(page, /window\.history\.replaceState\(null, "", t === "records" \? RECORDS_HASH : "#\/"\);/);
  assert.match(page, /window\.addEventListener\("hashchange", on\);/);
  assert.match(page, /ArrowRight[^]*ArrowLeft[^]*Home[^]*End/, "arrow keys, Home and End move the tab");
  const cockpit = await view("WrTabsCockpit"), records = await view("WrTabsRecords");
  assert.match(cockpit, /role="tablist" aria-label="War Room view"/);
  assert.match(cockpit, /role="tab" id="wr-tab-cockpit" aria-selected="true"/);
  assert.match(records, /role="tab" id="wr-tab-records" aria-selected="true"/);
  assert.ok(cockpit.includes("data-cockpit-slot") && !cockpit.includes("data-records-slot"), "the cockpit by default, alone");
  assert.ok(records.includes("data-records-slot") && !records.includes("data-cockpit-slot"), "initialTab records");
});

test("WC2 the cockpit: the rail, the chart unchanged and full width, then the ten instruments in the approved order and the Algo Labs card", { skip: NO_UI_DEPS }, async () => {
  const h = await view("WrCockpitWait");
  const rail = h.indexOf("data-wr-rail"), chart = h.indexOf("data-chart-slot"), grid = h.indexOf("data-wr-instruments");
  assert.ok(rail > 0 && rail < chart && chart < grid, "rail, chart, instruments");
  assert.deepEqual([...h.matchAll(/data-inst="([a-z-]+)"/g)].map((m) => m[1]), ["decision", "quorum", "guardrails", "event", "witnesses", "rooms", "plan", "controls", "session", "sentiment", "algo-labs"]);
  assert.deepEqual([...h.slice(rail, chart).matchAll(/data-lamp="([a-z]+)"/g)].map((m) => m[1]), ["engine", "bar", "mode", "market", "session", "event"]);
  const t = text(h);
  for (const s of ["15m close 14:00 UTC · 21:00 GMT+7", "Mode intraday · auto", "Market open", "Session London + New York", "Event risk clear · in 1h 27m", "◆ WAIT"]) assert.ok(t.includes(s), s);
  // The page passes PriceChart unchanged; the right column, the strip and the mobile Decision card are gone.
  const page = src("pages/WarRoom.tsx");
  assert.match(page, /chart=\{<PriceChart \/>\}/);
  for (const gone of ["<AssistantPanel", "<GlobalDecision", "w-[360px]", "data-war-room-strip", "<NextEventCard", "<SentimentCard", "lg:hidden"]) assert.ok(!page.includes(gone), gone);
  assert.match(src("components/WarRoomCockpit.tsx"), /<div className="min-w-0" data-inst="session"><SessionClock compact \/><\/div>/, "the session clock reused");
  assert.match(src("components/WarRoomCockpit.tsx"), /import \{ countdown, nextEventOf \} from "\.\/NextEventCard";/, "the next-event maths reused");
  assert.match(page, /usePoll\(\(\) => get\("\/api\/calendar"\), 300_000\)/, "the Next event card's own read");
  assert.match(page, /const \{ levels \} = useLevels\(\);/, "the radar's read is AssistantPanel's /api/hud/levels");
  assert.match(src("components/WarRoomCockpit.tsx"), /<RegimeRadar axes=\{axes\}/);
  // The instruments reuse the witnesses' maths (lib/witnesses.ts), never their own.
  const lib = src("lib/warRoomCockpit.ts");
  assert.match(lib, /import \{ DEFAULT_LEAN_BAND, biasSplit, witnessBoard, type WitnessRow \} from "\.\/witnesses";/);
  assert.doesNotMatch(lib, /weight \* w\.lean|reduce\(\(t, w\) => t \+ w\.weight/, "no copy of biasSplit");
});

test("WC3 no price outside the chart: cockpit and records, every view; no price formatter in the new files", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  for (const v of u.WARROOM_COCKPIT_VIEWS) {
    const h = u.render(v.View, v.fixture);
    const t = text(h.replace(/<div data-chart-slot=""><\/div>/, ""));
    assert.doesNotMatch(t.replace(/\b(?:2026|UTC|GMT\+7)\b/g, ""), PRICE_LIKE, `${v.name}: a price-like number: ${PRICE_LIKE.exec(t)?.[0]}`);
  }
  for (const f of ["components/WarRoomCockpit.tsx", "lib/warRoomCockpit.ts"]) assert.doesNotMatch(src(f), /fmtPrice|toLocaleString|priceRange\(|\.entry\.toFixed|\.stop\.toFixed|px\(/, f);
  // The BUY plan is in R only: entry 0, stop −1R, targets, zone and now in R of the entry-to-stop risk.
  const plan = u.planROf(BUY.engine, BUY.global.strategy);
  assert.deepEqual(plan, { side: "BUY", source: "engine", zone: { lo: -0.16, hi: 0.16 }, sl: -1, tp1: 1.49, tp2: 2.76, now: 0.27, minR: 1.5 });
  const sell = u.planROf({ trade: { side: "SELL", entry: 100, stop: 102, tp1: 97, tp2: 95, entry_low: 99.5, entry_high: 100.5 } }, null);
  assert.deepEqual([sell.tp1, sell.tp2, sell.zone], [1.5, 2.5, { lo: -0.25, hi: 0.25 }], "a short's profit is positive R too");
  assert.equal(u.planROf(WAIT.engine, WAIT.global.strategy), null, "WAIT: no plan");
  assert.equal(u.planROf({ trade: { side: "BUY", entry: 1, stop: 1 } }, null), null, "no risk, no plan");
  const h = text(await view("WrCockpitBuy"));
  for (const s of ["▲ BUY", "Entry zone −0.16R … +0.16R", "SL −1.00R", "TP1 +1.49R", "TP2 +2.76R", "Now +0.27R"]) assert.ok(h.includes(s), s);
  const none = await view("WrCockpitWait");
  assert.match(none, /data-lamp="plan-none"/);
  assert.ok(text(none).includes("Long setup forming at the 4H demand."), "the strategy headline with no plan");
});

test("WC4 key levels on the chart only: no KeyLevels card on the War Room; the file stays for Omega; what PriceChart draws", () => {
  for (const f of ["pages/WarRoom.tsx", "components/WarRoomCockpit.tsx", "lib/warRoomCockpit.ts"]) {
    assert.doesNotMatch(src(f), /KeyLevels|import AssistantPanel|<AssistantPanel/, f);
  }
  assert.ok(existsSync(`${UI}src/components/KeyLevels.tsx`), "the file stays");
  assert.match(src("pages/Omega.tsx"), /KeyLevels/, "Omega still uses it");
  // PriceChart is unchanged and draws the Key Level Agent's zones and the HUD plane's levels; it does not draw the
  // Camarilla set or the CPR pivots the KeyLevels card listed (reported; no server code added).
  const chart = src("components/PriceChart.tsx");
  assert.match(chart, /key_levels\?\.candidates/);
  assert.match(chart, /attachPrimitive\(zonesRef\.current\)/);
  assert.doesNotMatch(chart, /camarilla|daily_cpr|\.cpr\b/i);
});

test("WC5 one trading-mode hook: the Decision card and the cockpit share lib/tradingMode.ts; the same read, POST, errors and confirms", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const lib = src("lib/tradingMode.ts"), gd = src("components/GlobalDecision.tsx"), wc = src("components/WarRoomCockpit.tsx"), page = src("pages/WarRoom.tsx");
  assert.equal((lib.match(/\bfetch\(/g) ?? []).length, 2, "one read and one write");
  assert.match(lib, /fetch\(MODE_READ_PATH, \{ credentials: "include" \}\)/);
  assert.match(lib, /fetch\(MODE_POST_PATH, \{ method: "POST", credentials: "same-origin", headers: \{ "content-type": "application\/json", accept: "application\/json" \}, body: JSON\.stringify\(body\) \}\)/);
  assert.equal(u.MODE_READ_PATH, "/api/trading-mode");
  assert.equal(u.MODE_POST_PATH, "/omega/api/trading-mode");
  assert.match(lib, /if \(d\.mode\) setMode\(d\.mode\);\n {6}await reload\(\);/, "re-read after a change");
  assert.match(gd, /useTradingMode\(\);/);
  assert.match(page, /const tm = useTradingMode\(\);/);
  for (const f of [gd, wc, page]) assert.doesNotMatch(f, /\/omega\/api\/trading-mode|"\/api\/trading-mode"|fetch\(/, "no mode request outside the hook");
  // Identical behaviour: the same confirms, the same Auto and Veto bodies, the same mode pick body.
  assert.match(gd, /window\.confirm\(AUTO_CONFIRM\)\) void postMode\(\{ action: "auto" \}\)/);
  assert.match(wc, /window\.confirm\(AUTO_CONFIRM\)\) void tm\.postMode\(\{ action: "auto" \}\)/);
  assert.match(gd, /window\.confirm\(vetoConfirm\(lastAuto\)\)\) void postMode\(\{ action: "veto" \}\)/);
  assert.match(wc, /window\.confirm\(vetoConfirm\(tm\.lastAuto\)\)\) void tm\.postMode\(\{ action: "veto" \}\)/);
  assert.match(gd, /void changeMode\(ev\.target\.value\)/);
  assert.match(wc, /void tm\.changeMode\(v\)/);
  assert.equal(u.AUTO_CONFIRM, "Hand the trading mode to the selector and its council (Auto)?");
  assert.equal(u.vetoConfirm({ from: "swing", to: "intraday" }), "Veto the switch swing → intraday and pin swing?");
  assert.equal(u.modeErrorOf({ error: "pinned_by_server" }, 409), "the server pins the mode");
  assert.equal(u.modeErrorOf({ error: "owner_only" }, 403), "owner only");
  assert.equal(u.modeErrorOf({}, 500), "HTTP 500");
  const now = Date.parse("2026-12-04T14:03:00Z");
  const sw = { from: "swing", to: "intraday", actor: "selector", at_ms: now - 3_600_000 };
  assert.deepEqual(u.lastAutoOf({ last_switch: sw }, "intraday", now), sw);
  assert.equal(u.lastAutoOf({ last_switch: { ...sw, actor: "owner" } }, "intraday", now), null, "an owner switch is no veto target");
  assert.equal(u.lastAutoOf({ last_switch: sw }, "swing", now), null, "only the mode in force");
  assert.equal(u.lastAutoOf({ last_switch: { ...sw, at_ms: now - 86_400_001 } }, "intraday", now), null, "within a day");
  assert.equal(u.lastAutoOf(null, null, now), null);
  assert.deepEqual([...u.TRADING_MODES], ["scalp", "intraday", "swing", "range"]);
});

test("WC6 the switch rack: all five plan switches, live for the owner, locked when missing, read only, unread or not controllable", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual([...u.WR_SWITCH_KEYS], KEYS);
  const rack = (fs, role = "owner", e = WAIT.engine) => Object.fromEntries(u.warRoomRackOf(fs, e, role).rows.map((r) => [r.key, r]));
  const live = rack(FS.live);
  for (const k of KEYS) assert.deepEqual([live[k].live, live[k].lock], [true, null], k);
  assert.deepEqual(KEYS.map((k) => live[k].kind), ["segmented", "segmented", "segmented", "stepper", "segmented"]);
  assert.deepEqual(live.ENTRY_ZONE_MODE.options, ["edge", "on", "off"]);
  for (const k of ["LIMIT_SIGNAL_MODE", "LIMIT_RR_MODE", "TREND_CONTINUATION_MODE"]) assert.deepEqual(live[k].options, ["off", "record", "on"], k);
  assert.equal(live.LIMIT_TP_MAX_R.options[0], "2");
  assert.equal(live.LIMIT_TP_MAX_R.effective, "10");
  const viewerRole = rack(FS.live, "viewer");
  for (const k of KEYS) assert.deepEqual([viewerRole[k].live, viewerRole[k].lock], [false, u.LOCK_VIEWER], `viewer role: ${k}`);
  for (const k of KEYS) assert.equal(rack(FS.live, "checking")[k].live, false, `checking: ${k}`);
  const fsViewer = rack(FS.viewer);
  for (const k of KEYS) assert.deepEqual([fsViewer[k].live, fsViewer[k].lock], [false, u.LOCK_OWNER], `can_control false: ${k}`);
  const ro = rack(FS.readonly);
  assert.deepEqual(KEYS.map((k) => ro[k].live), [true, false, true, false, true]);
  assert.equal(ro.LIMIT_SIGNAL_MODE.lock, u.LOCK_READ_ONLY);
  assert.equal(ro.LIMIT_TP_MAX_R.lock, u.LOCK_READ_ONLY);
  const missing = rack(FS.missing);
  assert.deepEqual(KEYS.map((k) => missing[k].lock), [null, u.LOCK_MISSING, null, null, u.LOCK_MISSING]);
  const unread = rack(null);
  for (const k of KEYS) assert.deepEqual([unread[k].live, unread[k].lock], [false, u.LOCK_UNREAD], `unread: ${k}`);
  assert.equal(unread.ENTRY_ZONE_MODE.value, "limit", "the engine's own entry_zone_mode while unread");
  assert.equal(rack(null, "owner", null).ENTRY_ZONE_MODE.value, "—");
  // The effective value is what the switch shows; a differing request is a note.
  const drift = rack(FS.drift);
  assert.deepEqual([drift.LIMIT_SIGNAL_MODE.value, drift.LIMIT_SIGNAL_MODE.effective, drift.LIMIT_SIGNAL_MODE.note], ["on", "record", "requested on · effective record"]);
  // Rendered: presence and lock of each row, owner and viewer.
  const owner = await view("WrCockpitWait"), viewer = await view("WrCockpitViewer"), roH = await view("WrCockpitReadOnly"), missH = await view("WrCockpitMissing");
  for (const k of KEYS) {
    assert.match(owner, new RegExp(`data-switch="${k}" data-switch-live="yes"`), `owner: ${k}`);
    assert.match(viewer, new RegExp(`data-switch="${k}" data-switch-live="no"`), `viewer: ${k}`);
  }
  assert.match(roH, /data-switch="LIMIT_TP_MAX_R" data-switch-live="no"/);
  assert.match(missH, /data-switch="TREND_CONTINUATION_MODE" data-switch-live="no"/);
  assert.match(owner, /data-switch="TRADING_MODE" data-switch-live="yes"/);
  assert.match(viewer, /data-switch="TRADING_MODE" data-switch-live="no"/);
  assert.doesNotMatch(viewer, /data-mode-auto|data-mode-veto/, "a viewer has no Auto or Veto");
  assert.doesNotMatch(owner, /data-switches-link/, "the War Room rows left System › Master Switch: no link back to it");
  assert.match(owner, /aria-label="LIMIT_TP_MAX_R down"[^>]*>−<[^]*aria-label="LIMIT_TP_MAX_R up"/, "the number row steps");
});

test("WC7 one write path for the switches: SwitchRack's postSwitch to FS_PATH, after the shared confirm; the cockpit file never fetches", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const wc = src("components/WarRoomCockpit.tsx"), lib = src("lib/warRoomCockpit.ts");
  assert.doesNotMatch(wc + lib, /\bfetch\(|method:|"POST"|postSwitch|FS_PATH|feature-switches/, "the cockpit reaches the switches only through SwitchRack");
  assert.match(wc, /<SwitchRack data=\{e\} fs=\{fs\} id="controls" title="Controls" rackOf=\{\(p\) => warRoomRackOf\(p, e, role\)\}/);
  const ac = src("components/AlgoCockpit.tsx");
  assert.equal((ac.match(/postSwitch\(/g) ?? []).length, 1, "still one call site");
  assert.match(ac, /if \(!canChange\(r, switchesOf\(payload\)\.canControl\)\) return;\n {4}const t = rackConfirmText\(r, c\);\n {4}const ok = await confirm\(/);
  assert.match(ac, /await poll\.refresh\(\);/, "a fresh read after a change");
  // Every key's change is one POST to FS_PATH, same origin, with the row's key and the new value.
  assert.equal(u.FS_PATH, "/omega/api/feature-switches");
  const rows = u.switchesOf(FS.live).rows;
  for (const k of KEYS) {
    const calls = [];
    const fake = async (url, init) => { calls.push({ url, method: init?.method, credentials: init?.credentials, body: JSON.parse(init?.body ?? "null") }); return new Response(JSON.stringify({ ok: true, switch: null, changed: true }), { status: 200, headers: { "content-type": "application/json" } }); };
    const r = rows.find((x) => x.key === k);
    const v = k === "LIMIT_TP_MAX_R" ? "10.5" : r.values.find((x) => x !== r.value);
    const res = await u.postSwitch(u.postBody(r, { value: v }), fake);
    assert.equal(res.ok, true, k);
    assert.deepEqual(calls, [{ url: "/omega/api/feature-switches", method: "POST", credentials: "same-origin", body: { key: k, value: v } }], k);
  }
});

test("WC8 owner and viewer: the knob, Auto and Veto; a server pin locks the knob; a decision's mode beside a different next mode", { skip: NO_UI_DEPS }, async () => {
  const owner = await view("WrCockpitWait"), pin = await view("WrCockpitServerPin"), ownerPin = await view("WrCockpitOwnerPin");
  assert.match(owner, /data-mode-veto/);
  assert.ok(text(owner).includes("Veto · swing"));
  assert.match(pin, /data-switch="TRADING_MODE" data-switch-live="no"/);
  assert.ok(text(pin).includes("server pin") && text(pin).includes("current intraday"));
  assert.doesNotMatch(pin, /data-mode-auto/);
  assert.match(ownerPin, /data-mode-auto/);
  assert.doesNotMatch(ownerPin, /data-mode-veto/);
  // The knob's pick asks first (the Decision card's select has no confirm; the cockpit adds one against a stray click).
  assert.match(src("components/WarRoomCockpit.tsx"), /if \(window\.confirm\(`Pin the trading mode \$\{tm\.mode\} → \$\{v\} for the next 15m decision\?`\)\) void tm\.changeMode\(v\);/);
  assert.match(src("components/WarRoomCockpit.tsx"), /const locked = !owner \|\| tm\.pinned \|\| tm\.mode == null;/);
});

test("WC9 null safety: every helper over null, empty and partial reads; the unread cockpit and the empty records render", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  for (const e of [null, undefined, {}, { quorum: null, witnesses: null, guardrails: null, context: null, rules: null }]) {
    assert.ok(u.decisionOf(e, null).word);
    assert.equal(u.quorumOf(e).score, null);
    assert.deepEqual(u.guardLampsOf(e).lamps, []);
    assert.deepEqual(u.witnessBarsOf(e).rows, []);
    assert.equal(u.roomsOf(e).length, 4);
    assert.equal(u.planROf(e, null), null);
    assert.equal(u.sentimentOf(e, null).mix, null);
    assert.equal(u.railOf({ e, s: null, cal: null, next: null, cd: null, mode: null, now: 0 }).length, 6);
    assert.equal(u.warRoomRackOf(undefined, e, "owner").rows.length, 5);
  }
  const unread = await view("WrCockpitUnread");
  for (const s of ["switches not read", "calendar unread", "regime unread", "no signal sources"]) assert.ok(unread.includes(s), s);
  assert.doesNotMatch(unread, /\bNaN\b|\bundefined\b|\[object Object\]/);
  const empty = text(await view("WrRecordsEmpty"));
  for (const s of ["No decision yet.", "No guardrails on this decision.", "No signal source notes.", "No market context."]) assert.ok(empty.includes(s), s);
  // The views sit inside WR2_VIEWS, so the render check (null and [] variants of every path) runs over them.
  assert.ok(u.VIEWS.some((v) => v.name === "WrCockpitBuy") && u.VIEWS.some((v) => v.name === "WrRecords"));
  assert.match(read("workers/xauusd-nexus-dashboard/ui/scripts/render-entry.tsx"), /\.\.\.WARROOM_COCKPIT_VIEWS\n\];\n/);
});

test("WC10 Records: the threads, the decision's words, both sides' guardrail detail, the witness notes, the market context; all text", { skip: NO_UI_DEPS }, async () => {
  const h = await view("WrRecords");
  const t = text(h);
  assert.ok(h.indexOf("data-threads-slot") < h.indexOf('data-record="decision"'), "the threads first");
  for (const s of [WAIT.engine.summary, ...WAIT.engine.reasons, ...WAIT.engine.risks, ...WAIT.engine.cautions, "no 5m confirmation yet", "short share 0.29", "4H room: pullback into a fresh order block.", "Macro 24h"]) assert.ok(t.includes(s), s);
  assert.match(src("pages/WarRoom.tsx"), /threads=\{<ThreadsPanel className="h-\[78vh\] min-h-\[420px\] max-lg:h-\[500px\]" \/>\}/, "ThreadsPanel unchanged");
  assert.match(src("components/WarRoomCockpit.tsx"), /\{e\?\.summary_plan_note\?\.text \? <p [^>]*aria-label="Plan traded">\{e\.summary_plan_note\.text\}<\/p> : null\}/);
});

test("WC11 colours: bull and bear only on a ▲ / ▼ direction; pass, on and positive R cyan; holds amber", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  for (const v of u.WARROOM_COCKPIT_VIEWS) {
    const h = u.render(v.View, v.fixture);
    for (const m of h.matchAll(/class="[^"]*\b(?:text-bull|text-bear)\b[^"]*"[^>]*>([^<]*)</g)) {
      assert.match(m[1], /▲|▼/, `${v.name}: a direction colour without ▲ / ▼: "${m[1]}"`);
      assert.doesNotMatch(m[1], /\d\s*R\b/, `${v.name}: an R in a direction colour`);
    }
  }
  const g = u.guardLampsOf(WAIT.engine);
  assert.equal(g.side, "BUY");
  assert.deepEqual(g.lamps.filter((l) => !l.pass).map((l) => [l.id, l.tone]), [["confirmation", "late"], ["confidence", "late"]]);
  assert.ok(g.lamps.filter((l) => l.pass).every((l) => l.tone === "ok"));
  assert.equal(g.lamps.find((l) => l.id === "quorum").title, "quorum: long share 0.71 of 0.60 needed", "the check's own detail");
  const buy = await view("WrCockpitBuy");
  assert.match(buy, /<span class="text-ok">\+1\.49R<\/span>/);
});

test("WC12 Algo Labs (owner 2026-12-12): the four record stamps per bar, read only; a surface not stamped reads \u2014; no price", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const AL = fixture("nexus-warroom-cockpit/conclusion-buy-al.json").engine;
  // Null-safe: nothing stamped (every surface off, or an older decision) gives four "—" rows and no bar.
  for (const e of [null, undefined, {}, BUY.engine]) {
    const a = u.alStampsOf(e);
    assert.deepEqual(a.rows.map((r) => [r.key, r.mode, r.cells.map((c) => c.v)]), [["guard", null, ["—"]], ["levels", null, ["—"]], ["witness", null, ["—"]], ["filter", null, ["—"]]]);
    assert.equal(a.barMs, null); assert.equal(a.any, false);
  }
  // The record stamps (made by the server's own builders): the BUY is not on the guard's list (it holds SELL), counts only,
  // the witness available and not applied, the filter per side with its failing items in words.
  const a = u.alStampsOf(AL);
  const cells = (k) => Object.fromEntries(a.rows.find((r) => r.key === k).cells.map((c) => [c.k, [c.v, c.tone]]));
  assert.equal(a.any, true); assert.equal(a.barMs, Date.parse(AL.al_guard.snapshot_bar_close)); assert.equal(a.ageS, 240);
  assert.deepEqual(a.rows.map((r) => r.mode), ["record", "record", "record", "record"]);
  assert.deepEqual(cells("guard"), { "would hold": ["no", "ok"], "veto side": ["▼ SELL", "bear"] });
  assert.deepEqual(cells("levels"), { zones: ["4", "plain"], "S&D": ["1", "plain"], structure: ["3", "plain"] });
  assert.deepEqual(cells("witness"), { available: ["yes", "ok"], applied: ["no", "off"], direction: ["▲ bullish", "bull"], "would change": ["no", "ok"] });
  assert.deepEqual(cells("filter"), { "▲ BUY": ["fails zone, targets", "late"], "▼ SELL": ["fails MTF, veto and blocks, validators, macro", "late"] });
  // Since #994 an unread (null) item is skipped: only an item read false fails, nulls read "N unread, skipped", and
  // all_pass null (no item read) reads "—". The row's title says so.
  const allTrue = Object.fromEntries("abcdefghijkl".split("").map((x) => [x, true]));
  const nf = (over) => Object.fromEntries(u.alStampsOf({ al_filter: { ...AL.al_filter, ...over } }).rows.find((r) => r.key === "filter").cells.map((c) => [c.k, [c.v, c.tone, c.title]]));
  const skip = nf({ items: { BUY: { ...AL.al_filter.items.BUY, g: null, h: null }, SELL: { ...allTrue, h: null } }, all_pass: { BUY: false, SELL: true }, nulls: { BUY: 2, SELL: 1 } });
  assert.deepEqual(skip["▲ BUY"].slice(0, 2), ["fails zone, targets · 2 unread, skipped", "late"], "news and macro unread: skipped, not failing");
  assert.equal(skip["▲ BUY"][2], "The BUY checklist fails: zone, targets (2 unread, skipped).");
  assert.deepEqual(skip["▼ SELL"].slice(0, 2), ["all pass · 1 unread, skipped", "ok"]);
  assert.equal(skip["▼ SELL"][2], "Every SELL item read passes (1 unread, skipped).");
  const counted = nf({ items: { BUY: { ...allTrue, k: null }, SELL: { ...allTrue, a: false } }, all_pass: { BUY: true, SELL: false }, nulls: undefined });
  assert.deepEqual([counted["▲ BUY"][0], counted["▼ SELL"][0]], ["all pass · 1 unread, skipped", "fails MTF"], "no nulls stamped: counted from the items");
  const none = nf({ items: { BUY: Object.fromEntries("abcdefghijkl".split("").map((x) => [x, null])), SELL: allTrue }, all_pass: { BUY: null, SELL: true }, nulls: { BUY: 12, SELL: 0 } });
  assert.deepEqual([none.BUY[0], none["▼ SELL"][0]], ["—", "all pass"], "nothing read on a side: —");
  const ftitle = a.rows.find((r) => r.key === "filter").title;
  assert.match(ftitle, /a side with a failing item is held; unread items are skipped/);
  assert.doesNotMatch(ftitle, /not all-pass/);
  // Under on: the guard's would-hold, its applied cell, the levels joined; a snapshot not read says so.
  const on = u.alStampsOf({ stance: "SELL", al_guard: { ...AL.al_guard, mode: "on", would_hold: ["al_veto_side"], applied: true }, al_levels: { ...AL.al_levels, mode: "on", joined: 2 },
    al_filter: { ...AL.al_filter, available: false }, al_witness: { ...AL.al_witness, mode: "on", applied: true } });
  const onCells = (k) => Object.fromEntries(on.rows.find((r) => r.key === k).cells.map((c) => [c.k, c.v]));
  assert.deepEqual(onCells("guard"), { "would hold": "yes", "veto side": "▼ SELL", applied: "yes" });
  assert.equal(onCells("levels").joined, "2");
  assert.equal(onCells("witness").applied, "yes");
  assert.deepEqual(onCells("filter"), { snapshot: "not read" });
  assert.deepEqual(Object.keys(u.AL_FILTER_NAMES), "abcdefghijkl".split(""));
  // No price: the stamps carry none and the card draws none.
  assert.ok(!/"(low|high|price|pdh|pdl|entry|sl|tp1?)"\s*:/.test(JSON.stringify([AL.al_guard, AL.al_levels, AL.al_witness, AL.al_filter])), "no price in the fixture stamps");
  const h = await view("WrCockpitAlStamps");
  const card = h.slice(h.indexOf('data-inst="algo-labs"'), h.indexOf("</section>", h.indexOf('data-inst="algo-labs"')));
  assert.ok(card.length > 0);
  assert.ok(!/\d{3,}\.\d/.test(card.replace(/\d\d:\d\d UTC · \d\d:\d\d GMT\+7/, "")), "no price-like number in the card");
  // Read only: the card and its helper call no fetch and no write; they read the decision the page already has.
  const comp = src("components/WarRoomCockpit.tsx");
  const inst = comp.slice(comp.indexOf("function AlInst("), comp.indexOf("function SentimentInst("));
  const lib = src("lib/warRoomCockpit.ts"); const helper = lib.slice(lib.indexOf("// ── Algo Labs stamps"));
  for (const t of [inst, helper]) assert.ok(!/fetch\(|postSwitch|\bget\(|method:/.test(t), "no fetch or write");
  assert.match(comp, /<SentimentInst e=\{e\} news=\{news\} \/>\n        <AlInst e=\{e\} \/>\n      <\/div>/);
});

test("WC13 the Rooms card (owner 2026-12-16): the four room rings and the regime radar only; the 5m trigger stays on the Decision card's line", { skip: NO_UI_DEPS }, async () => {
  for (const name of ["WrCockpitWait", "WrCockpitBuy"]) {
    const h = await view(name);
    const at = h.indexOf('data-inst="rooms"');
    const card = h.slice(at, h.indexOf("</section>", at));
    assert.ok(at > 0 && card.length > 0, `${name}: the Rooms card`);
    assert.deepEqual([...card.matchAll(/data-room="([^"]+)"/g)].map((m) => m[1]), ["D1", "H4", "H1", "M15"], `${name}: the four room rings only`);
    assert.ok(card.includes("data-regime"), `${name}: the regime radar`);
    assert.ok(!card.includes('data-room="M5"'), `${name}: no 5m tile`);
    assert.ok(!card.includes("data-m5"), `${name}: no 5m trigger word in the Rooms card`);
    const dec = h.slice(h.indexOf('data-inst="decision"'), h.indexOf("</section>", h.indexOf('data-inst="decision"')));
    assert.match(dec, /5m trigger/, `${name}: the Decision card keeps the 5m trigger line`);
    assert.match(dec, /data-m5="[a-z]+"/, `${name}: the trigger's tone`);
  }
  const comp = src("components/WarRoomCockpit.tsx");
  const rooms = comp.slice(comp.indexOf("function RoomsInst("), comp.indexOf("function PlanInst("));
  assert.ok(rooms.length > 0);
  assert.ok(!/data-room="M5"|d\.m5|decisionOf\(/.test(rooms), "RoomsInst reads no decision and draws no 5m tile");
  assert.ok(!/fetch\(|postSwitch|\bget\(|method:/.test(rooms), "no fetch or write");
});
