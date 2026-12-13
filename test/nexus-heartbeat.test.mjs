// The data-flow heartbeat on the cockpit pages (owner 2026-12-12: "tambahkan animasi data flow sebagai heartbeat"):
// the pure state machine (lib/heartbeat.ts: fresh, same, stale, error, off, wait; one beat per returned read; the age
// of the last new data), the strip (components/Heartbeat.tsx) on the Activity Clock cockpit, and the pin that it
// sends no request of its own: it listens to the page's existing polls.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const RECORD = JSON.parse(read("test/fixtures/nexus-tau-clock/tau-clock.json"));
const INTEL_OFF = JSON.parse(read("test/fixtures/nexus-tau-clock/tau-clock-intel-off.json"));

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
        'export * from "./src/lib/heartbeat";',
        'export { Heartbeat } from "./src/components/Heartbeat";',
        'export { TauClockView } from "./src/pages/TauClock";',
        'export { renderToStaticMarkup } from "react-dom/server";',
        'export { createElement } from "react";'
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

/** A poll as usePoll returns it, at rest. */
const poll = (o = {}) => ({ data: null, error: null, lastOk: null, lastFail: null, failures: 0, stale: false, intervalMs: 60_000, ...o });

test("HB1 the key: the page's own key, else the body's as-of stamp, else a content hash; none without data", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.asOfOf({ as_of: "2026-12-11T14:00:00Z", generated_at: "x" }), "as_of:2026-12-11T14:00:00Z");
  assert.equal(u.asOfOf({ generated_at: "2026-12-11T14:00:03Z" }), "generated_at:2026-12-11T14:00:03Z");
  assert.equal(u.asOfOf([1, 2]), null);
  assert.equal(u.asOfOf({ rows: [] }), null);
  assert.equal(u.keyOf({ data: null }), null);
  assert.equal(u.keyOf({ data: { rows: [1] } }), u.keyOf({ data: { rows: [1] } }), "the same body hashes the same");
  assert.notEqual(u.keyOf({ data: { rows: [1] } }), u.keyOf({ data: { rows: [2] } }));
  assert.equal(u.keyOf({ data: { a: 1 }, key: () => "bar:14:00" }), "bar:14:00");
  assert.match(u.fnv("abc"), /^[0-9a-f]{8}$/);
});

test("HB2 beatStep: one beat per returned read; fresh on the first read and when the key moves, same when it does not", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  let s = u.BEAT0;
  assert.equal(u.beatStep(s, [poll()]), s, "no read yet: the same state object");
  s = u.beatStep(s, [poll({ data: { as_of: "a" }, lastOk: 1_000 })]);
  assert.deepEqual([s.last, s.beats, s.lastFresh], ["fresh", 1, 1_000]);
  assert.equal(u.beatStep(s, [poll({ data: { as_of: "a" }, lastOk: 1_000 })]), s, "the same read again is no beat");
  s = u.beatStep(s, [poll({ data: { as_of: "a" }, lastOk: 61_000 })]);
  assert.deepEqual([s.last, s.beats, s.lastFresh], ["same", 2, 1_000], "a new read with the same as-of: same, and the age keeps running");
  s = u.beatStep(s, [poll({ data: { as_of: "b" }, lastOk: 121_000 })]);
  assert.deepEqual([s.last, s.beats, s.lastFresh], ["fresh", 3, 121_000]);
  // A failed read moves lastFail only: no beat.
  assert.equal(u.beatStep(s, [poll({ data: { as_of: "b" }, lastOk: 121_000, lastFail: 181_000, error: "HTTP 502" })]), s);
});

test("HB3 beatStep over several polls: reads returning together make one beat, fresh if any brought new data", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  let s = u.beatStep(u.BEAT0, [poll({ data: { as_of: "a" }, lastOk: 1 }), poll({ data: { rows: [1] }, lastOk: 2 })]);
  assert.deepEqual([s.last, s.beats, s.lastFresh], ["fresh", 1, 2]);
  s = u.beatStep(s, [poll({ data: { as_of: "a" }, lastOk: 10 }), poll({ data: { rows: [1] }, lastOk: 2 })]);
  assert.deepEqual([s.last, s.beats], ["same", 2]);
  s = u.beatStep(s, [poll({ data: { as_of: "a" }, lastOk: 20 }), poll({ data: { rows: [9] }, lastOk: 21 })]);
  assert.deepEqual([s.last, s.beats, s.lastFresh], ["fresh", 3, 21]);
});

test("HB4 beatView: off, then error, then stale, then the last beat (fresh or same), else wait; the age of the last new data", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const wait = u.beatView(u.BEAT0, [poll()], 5_000);
  assert.deepEqual([wait.kind, wait.tone, wait.code, wait.age], ["wait", "off", "WAIT", null]);
  const s = u.beatStep(u.BEAT0, [poll({ data: { as_of: "a" }, lastOk: 1_000 })]);
  const fresh = u.beatView(s, [poll({ data: { as_of: "a" }, lastOk: 1_000 })], 13_000);
  assert.deepEqual([fresh.kind, fresh.tone, fresh.code, fresh.age, fresh.ageMs], ["fresh", "ok", "FRESH", "12s", 12_000]);
  const same = u.beatView({ ...s, last: "same" }, [poll({ lastOk: 1_000 })], 1_000);
  assert.deepEqual([same.kind, same.tone], ["same", "ok"]);
  const stale = u.beatView(s, [poll({ lastOk: 1_000, stale: true })], 200_000);
  assert.deepEqual([stale.kind, stale.tone, stale.code, stale.age], ["stale", "late", "STALE", "3m"]);
  const err = u.beatView(s, [poll({ lastOk: 1_000, lastFail: 2_000, error: "HTTP 502", failures: 3 })], 3_000);
  assert.deepEqual([err.kind, err.tone, err.code], ["error", "fault", "ERR ×3"]);
  assert.match(err.why, /HTTP 502/);
  const one = u.beatView(u.BEAT0, [poll({ lastFail: 2_000, error: "HTTP 500", failures: 1 })], 3_000);
  assert.equal(one.code, "ERR");
  // A good read after the failure clears the error.
  assert.equal(u.beatView(s, [poll({ lastOk: 3_000, lastFail: 2_000, error: null })], 3_000).kind, "fresh");
  const off = u.beatView(s, [poll({ lastOk: 1_000, lastFail: 2_000, error: "x", off: "INTEL OFF" })], 3_000);
  assert.deepEqual([off.kind, off.tone, off.code], ["off", "off", "INTEL OFF"], "off outranks an error");
  assert.ok(u.PULSE.fresh.amp > u.PULSE.same.amp && u.PULSE.stale.travel > u.PULSE.fresh.travel, "fresh spikes higher; stale travels slower");
});

test("HB5 the strip renders its state, code and age; on the Activity Clock cockpit over the page's one poll", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  const html = u.renderToStaticMarkup(u.createElement(u.Heartbeat, { polls: [poll()] }));
  assert.match(html, /data-heartbeat="wait"/);
  assert.match(html, /data-heartbeat-beats="0"/);
  assert.match(html, />WAIT</);
  assert.match(html, /role="status"/);
  assert.match(html, /sends none/);
  const p = poll({ data: RECORD, lastOk: 1_000, intervalMs: 60_000 });
  const page = u.renderToStaticMarkup(u.createElement(u.TauClockView, { d: RECORD, tab: "visual", poll: p, switches: null, onPick: () => {} }));
  assert.match(page, /data-tau-cockpit[^>]*>\s*<div[^>]*data-heartbeat=/, "the heartbeat runs along the top of the cockpit");
  assert.match(page, /Activity Clock flow/);
  const off = u.renderToStaticMarkup(u.createElement(u.TauClockView, { d: INTEL_OFF, tab: "visual", poll: poll({ data: INTEL_OFF, lastOk: 1 }), switches: null, onPick: () => {} }));
  assert.doesNotMatch(off, /\bNaN\b|\bundefined\b|\[object Object\]/);
});

test("HB6 the heartbeat adds no request: no fetch, no read helper, no socket, no path in its files", () => {
  for (const f of ["lib/heartbeat.ts", "components/Heartbeat.tsx"]) {
    const s = src(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(s, /\bfetch\s*\(|XMLHttpRequest|EventSource|WebSocket|sendBeacon/, `${f} sends nothing`);
    assert.doesNotMatch(s, /\b(usePoll|readDated|getDated|getJson|intelGet|postSwitch)\b/, `${f} reads nothing`);
    assert.doesNotMatch(s, /["'`]\/(api|omega)\//, `${f} names no path`);
    assert.doesNotMatch(s, /from "\.\.?\/(lib\/)?(api|intel|usePoll)"/, `${f} imports no reader`);
  }
  // The Activity Clock still makes its one read; the heartbeat takes the poll the page already has.
  const page = src("pages/TauClock.tsx");
  assert.equal((page.match(/usePoll\(/g) ?? []).length, 1);
  assert.match(page, /<Heartbeat polls=\{\[beatOf\(poll\)\]\}/);
});
