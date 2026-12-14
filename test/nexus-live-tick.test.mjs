// Live tick on every Nexus chart but Omega (owner 2026-12-13 via the Orchestrator: "update tick live untuk semua chart
// di nexus kecuali omega sudah streaming"). UI only: the push hub's algo-tick topic rides the page's one /api/stream
// socket (lib/warroom.tsx) while a chart wants it and the tab is visible; a feed tick (never a bridge one) moves only
// the provisional bars after the last closed bar, on that bar's own grid (H4/D1 need not start at 00:00Z); a stale
// tick, one more than an interval past the bar it would form, or a chart whose candle read failed or is stale draws
// none. No read, no overlay, no fit is touched by a tick.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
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
    stdin: { contents: 'export * from "./src/lib/liveTick";', resolveDir: UI, loader: "ts" },
    define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

const T0 = Date.parse("2026-12-14T10:00:00Z") / 1000; // a 15m bar's open
const bar = (time, close = 2650) => ({ time, open: close - 1, high: close + 1, low: close - 2, close });

test("LT1 feed ticks only: a bridge tick (broker scale) or a malformed one draws nothing, on every chart and on Algo Labs", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const at = T0 * 1000 + 900_000 + 5_000;
  assert.deepEqual(u.feedTick({ symbol: "XAUUSD", bid: 2650.1, ask: 2650.3, mid: 2650.2, spread: 0.2, at_ms: at, source: "feed" }), { mid: 2650.2, at_ms: at });
  for (const t of [
    { mid: 2650.2, at_ms: at, source: "bridge" }, { mid: 2650.2, at_ms: at }, { mid: 2650.2, at_ms: at, source: "FEED" },
    { mid: "2650", at_ms: at, source: "feed" }, { mid: 0, at_ms: at, source: "feed" }, { mid: NaN, at_ms: at, source: "feed" },
    { mid: 2650, at_ms: null, source: "feed" }, null, undefined, "tick", 7
  ]) assert.equal(u.feedTick(t), null, JSON.stringify(t));
  // Algo Labs: the page's tick (age chip, live R, chart) is the feed tick only (it took bridge ticks before).
  const al = src("pages/AlgoLabs.tsx");
  assert.match(al, /const tick = useFeedTickData<AlgoTick>\(\);/);
  assert.doesNotMatch(code(al), /usePush|liveTick=/);
  assert.match(src("lib/liveTick.ts"), /return s && feedTick\(s\.data\) \? \(s\.data as T\) : null;/);
});

test("LT2 stale ticks: older than 60 s (on the server clock when the page has one) draw nothing; a replay of unknown age neither", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.TICK_MAX_AGE_MS, 60_000);
  const at = 1_000_000;
  // With the server-to-local offset (local - server = 5 s): the age is now - (at + offset).
  assert.equal(u.tickAgeMs({ local: 0, replay: false }, at, at + 5_000 + 30_000, 5_000), 30_000);
  assert.equal(u.tickFresh(u.tickAgeMs({ local: 0, replay: false }, at, at + 5_000 + 60_000, 5_000)), true, "60 s: still fresh");
  assert.equal(u.tickFresh(u.tickAgeMs({ local: 0, replay: false }, at, at + 5_000 + 60_001, 5_000)), false, "older: none");
  // Without an offset: a live publish is as old as its arrival; a replay is not believed.
  assert.equal(u.tickAgeMs({ local: 500, replay: false }, at, 20_500, null), 20_000);
  assert.equal(u.tickAgeMs({ local: 500, replay: true }, at, 20_500, null), null);
  assert.equal(u.tickFresh(null), false);
  assert.equal(u.tickFresh(-60_001), false, "far in the future: the clocks disagree, not believed");
  // The store: a bridge snapshot never overwrites a fresh feed tick, and clearing leaves bridge snapshots unused.
  u.tickStore.set({ data: { mid: 2650, at_ms: at, source: "feed" }, seq: 1, local: 1_000, at: null, replay: false });
  assert.deepEqual(u.currentTick(1_000 + 59_000, null), { mid: 2650, at_ms: at });
  assert.equal(u.currentTick(1_000 + 61_000, null), null);
  u.tickStore.set({ data: { mid: 2650, at_ms: at, source: "bridge" }, seq: 2, local: 1_000, at: null, replay: false });
  assert.deepEqual(u.currentTick(1_000, null), { mid: 2650, at_ms: at }, "bridge snapshot cannot clobber existing feed tick");
  u.tickStore.set(null);
  u.tickStore.set({ data: { mid: 2650, at_ms: at, source: "bridge" }, seq: 3, local: 1_000, at: null, replay: false });
  assert.equal(u.currentTick(1_000, null), null);
  u.tickStore.set(null);
  assert.equal(u.currentTick(1_000, null), null);
  // The read gate: a chart whose candle read failed, is stale or unread draws no forming bar.
  assert.equal(u.pollReadOk({ data: {}, error: null, stale: false }), true);
  for (const p of [{ data: {}, error: "HTTP 502", stale: true }, { data: {}, error: null, stale: true }, { data: null, error: null, stale: false }, null, undefined]) assert.equal(u.pollReadOk(p), false, JSON.stringify(p));
});

test("LT3 the forming bar sits on the last closed bar's own grid: 15m as the epoch's, H4 and D1 offset from 00:00Z", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  // 15m: the same as the epoch floor.
  const last15 = bar(T0);
  const t15 = { mid: 2651, at_ms: (T0 + 900 + 61) * 1000 };
  assert.deepEqual(u.tickBars([], last15, t15, 900).map((b) => b.time), [T0 + 900]);
  assert.equal(T0 + 900, Math.floor(t15.at_ms / 900_000) * 900);
  // D1 bars that open at 22:00Z (the feed's day roll): the forming bar opens at 22:00Z the next day, not at 00:00Z.
  const d1 = Date.parse("2026-12-10T22:00:00Z") / 1000;
  const tickD1 = { mid: 2660, at_ms: Date.parse("2026-12-12T03:00:00Z") };
  const formed = u.tickBars([], bar(d1), tickD1, 86_400);
  assert.deepEqual(formed.map((b) => new Date(b.time * 1000).toISOString()), ["2026-12-11T22:00:00.000Z"]);
  assert.notEqual(formed[0].time, Math.floor(tickD1.at_ms / 86_400_000) * 86_400, "never the epoch's 00:00Z");
  // A D1 tick at 23:00Z on the 11th belongs to the bar that opened at 22:00Z, the one right after the last closed one.
  assert.equal(u.tickBars([], bar(d1), { mid: 2660, at_ms: Date.parse("2026-12-11T23:00:00Z") }, 86_400)[0].time, d1 + 86_400);
  // H4 bars at 01:00, 05:00, 09:00Z …
  const h4 = Date.parse("2026-12-14T05:00:00Z") / 1000;
  const f4 = u.tickBars([], bar(h4), { mid: 2655, at_ms: Date.parse("2026-12-14T10:30:00Z") }, 14_400);
  assert.deepEqual(f4.map((b) => new Date(b.time * 1000).toISOString()), ["2026-12-14T09:00:00.000Z"]);
  // The forming bar opens at the last close and carries the tick.
  assert.deepEqual(formed[0], { time: d1 + 86_400, open: 2650, high: 2660, low: 2650, close: 2660 });
  // Every chart passes its own interval: the War Room's five timeframes and each IntelChart's intervalS.
  assert.match(src("components/PriceChart.tsx"), /const TF_INTERVAL_S: Record<string, number> = \{ M5: 300, M15: 900, H1: 3_600, H4: 14_400, D1: 86_400 \};/);
});

test("LT4 rollover, lag and order: a new provisional bar at the next bucket, none past it; the read's closed bars replace them", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const I = 900, last = bar(T0, 2650);
  const at = (s) => (T0 + s) * 1000;
  let p = u.tickBars([], last, { mid: 2651, at_ms: at(I + 10) }, I);
  p = u.tickBars(p, last, { mid: 2649, at_ms: at(I + 20) }, I);
  p = u.tickBars(p, last, { mid: 2652, at_ms: at(I + 30) }, I);
  assert.deepEqual(p, [{ time: T0 + I, open: 2650, high: 2652, low: 2649, close: 2652 }], "the forming bar: close, high, low");
  // Rollover: the next bucket opens at the forming bar's close; the forming bar stays as the provisional close.
  const r = u.tickBars(p, last, { mid: 2653, at_ms: at(2 * I + 5) }, I);
  assert.deepEqual(r, [p[0], { time: T0 + 2 * I, open: 2652, high: 2653, low: 2652, close: 2653 }]);
  // The read brings the closed bar T0+I: only the newer provisional bar stays, on top of it.
  const closed = bar(T0 + I, 2652.5);
  assert.deepEqual(u.keepAhead(r, closed, I), [r[1]]);
  assert.deepEqual(u.keepAhead(r, bar(T0 + 2 * I), I), [], "the read caught up: none left");
  assert.deepEqual(u.keepAhead(r, null, I), []);
  // More than one interval ahead: none (the read lags); two intervals ahead with no forming bar to roll from: none.
  assert.deepEqual(u.tickBars(p, last, { mid: 2660, at_ms: at(3 * I) }, I), []);
  assert.deepEqual(u.tickBars([], last, { mid: 2660, at_ms: at(2 * I + 1) }, I), []);
  // A late tick (inside the last closed bar) or an out-of-order one: ignored, what is drawn stays.
  assert.equal(u.tickBars(p, last, { mid: 2600, at_ms: at(I - 1) }, I), null);
  assert.equal(u.tickBars(r, last, { mid: 2600, at_ms: at(I + 40) }, I), null);
  // No closed bar or no interval: none.
  assert.deepEqual(u.tickBars([], null, { mid: 2650, at_ms: at(I) }, I), []);
  assert.deepEqual(u.tickBars([], last, { mid: 2650, at_ms: at(I) }, 0), []);
});

test("LT5 one socket per page: algo-tick rides the page's /api/stream socket while a chart wants it and the tab is visible; Omega untouched", () => {
  const ui = "workers/xauusd-nexus-dashboard/ui/src";
  const files = (d) => readdirSync(new URL(`../${ui}/${d}/`, import.meta.url)).filter((f) => /\.tsx?$/.test(f)).map((f) => `${d}/${f}`);
  const all = [...files("pages"), ...files("components"), ...files("lib"), "main.tsx"];
  // The sockets the pages open are the ones they opened before: the app's (lib/warroom.tsx, every page), the War Room
  // page's rooms (lib/market.tsx) and Omega's own (its push path); no new one, and Algo Labs no longer opens its own.
  const sockets = all.filter((f) => /\busePush(?:Many)?(?:<[^>]*>)?\(/.test(code(src(f))) && f !== "lib/push.ts");
  assert.deepEqual(sockets.sort(), ["lib/market.tsx", "lib/warroom.tsx", "pages/Omega.tsx"]);
  assert.match(src("pages/Omega.tsx"), /usePushMany\(\["omega-overview"\], "\/omega\/api\/push"\)/, "Omega as it was");
  assert.doesNotMatch(code(src("pages/Omega.tsx")), /liveTick|useLiveTick|algo-tick/, "no live tick on Omega");
  assert.match(src("lib/market.tsx"), /const push = usePushMany\(\["threads", "decision"\]\);/, "the War Room's rooms as they were");
  const w = code(src("lib/warroom.tsx"));
  assert.match(w, /const tickWanted = useTickWanted\(\);\n\s+const visible = usePageVisible\(\);\n\s+const tickOn = tickWanted && visible;/);
  assert.match(w, /usePushMany\(tickOn \? \["war-room", "algo-tick"\] : \["war-room"\], "\/api\/stream", \{ liveTopics: \["war-room"\], sink: tickSink \}\);/);
  assert.match(w, /if \(topic !== "algo-tick"\) return false;\n\s+tickStore\.set\(s\);\n\s+return true;/, "the ticks go to the store, not to the provider's state");
  // The socket's `live` waits for the room only (a quiet tick topic never holds the reads on the fast cadence).
  const p = code(src("lib/push.ts"));
  assert.match(p, /const liveWanted = liveKey\.split\(","\)\.filter\(\(t\) => t && wanted\.includes\(t\)\);/);
  assert.match(p, /if \(liveWanted\.every\(\(t\) => seen\.has\(t\)\)\) setLive\(true\);/);
  // The hub allows the topic on Nexus' stream already (no Worker change).
  assert.match(read("workers/xauusd-nexus-dashboard/src/push-hub.mjs"), /NEXUS_STREAM_TOPICS = Object\.freeze\(\["war-room", "threads", "decision", "algo-tick"\]\)/);
});

test("LT6 a tick moves only the forming bar: no read, no overlay, no fit; every Nexus chart gates it on its own candle read", () => {
  const ic = code(src("components/IntelChart.tsx")), pc = code(src("components/PriceChart.tsx"));
  const body = (s) => s.slice(s.indexOf("const live = useLiveTick("), s.indexOf("\n  });", s.indexOf("const live = useLiveTick(")));
  for (const [name, s] of [["IntelChart", ic], ["PriceChart", pc]]) {
    const b = body(s);
    assert.ok(b.length > 200, name);
    assert.match(b, /tickBars\(provRef\.current, last, t, ivRef\.current\)/, `${name}: the shared helper`);
    assert.match(b, /s\.update\(\{ time: f\.time as UTCTimestamp/, `${name}: series.update of the newest provisional bar`);
    assert.doesNotMatch(b, /\bget\b|fetch|setBars|setZones|setLines|setBoxes|setMarkers|priceScale\(|setHead|autoscale|applyPreset|usePoll/, `${name}: no read, no overlay, no fit`);
    assert.doesNotMatch(b, /setVisibleLogicalRange\(anchored|anchoredRange/, `${name}: the view is never re-fitted`);
  }
  // The War Room chart: reads unchanged (the candles and the chart plane, plus the Structure view's poll).
  assert.equal((pc.match(/\bget</g) ?? []).length, 2);
  assert.match(pc, /const ok = readOkAt\.current != null && localNow\(\) - readOkAt\.current <= CANDLE_READ_STALE_MS;/);
  assert.match(pc, /\} catch \(e\) \{ readOkAt\.current = null;/, "a failed candle read: no forming bar");
  assert.match(pc, /\{!head\.error && live \? " \+ live" : null\}/, "the footer says + live while a forming bar is drawn");
  // IntelChart: the read gate is the page's (readOk) or its poll's; the caption says "+ live".
  assert.match(ic, /okRef\.current = readOk \?\? pollReadOk\(poll\);/);
  assert.match(ic, /\.\.\.\(live \? \["\+ live"\] : \[\]\)/);
  assert.doesNotMatch(ic, /\bget\(|fetch\(/);
  // Every IntelChart on a page passes its candle read: poll= or readOk=.
  const pages = readdirSync(new URL("../workers/xauusd-nexus-dashboard/ui/src/pages/", import.meta.url)).filter((f) => f.endsWith(".tsx"));
  let charts = 0;
  for (const f of pages) {
    const s = src(`pages/${f}`);
    for (const m of s.matchAll(/<IntelChart\b([\s\S]*?)\/>/g)) {
      charts++;
      assert.match(m[1], /\bpoll=\{|\breadOk=\{/, `${f}: an IntelChart without its read gate`);
    }
  }
  assert.ok(charts >= 9, `every IntelChart (${charts})`);
  assert.match(src("pages/Amd.tsx"), /readOk=\{pollReadOk\(poll\) && \(str\(d\?\.scale\?\.prices\) \?\? "feed"\) === "feed"\}/, "AMD: feed scale only");
  // No feed or venue name added by the label.
  assert.doesNotMatch(ic + pc, /\+ live[^"]*(?:OANDA|MT5|bridge)/);
});

test("LT7 the tick store: charts want ticks while mounted; the last one out clears the tick", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  u.tickStore.set(null);
  let changes = 0;
  const off = u.tickStore.listenWants(() => changes++);
  assert.equal(u.tickStore.wanted(), false);
  const a = u.tickStore.want(), b = u.tickStore.want();
  assert.equal(u.tickStore.wanted(), true);
  u.tickStore.set({ data: { mid: 1, at_ms: 1, source: "feed" }, seq: 1, local: 1, at: null, replay: false });
  a(); a();
  assert.equal(u.tickStore.wanted(), true, "one chart still wants it (an unwant runs once)");
  assert.notEqual(u.tickStore.get(), null);
  b();
  assert.equal(u.tickStore.wanted(), false);
  assert.equal(u.tickStore.get(), null, "no chart: no tick kept");
  assert.equal(changes, 4);
  off();
});
