// Analytics cockpits, batch B (owner 2026-12-12: "Setuju semua", on two conditions: the data-flow heartbeat on every
// page, and no feed or venue name in a shown id): Performance, Signal Scorecards and Shadow Testing as cockpits. UI only:
// the same reads per page, the heartbeat over those reads, the fixtures the seeds' real readers give
// (test/support/nexus-cockpit-{scorecards,shadow,performance}-seed.mjs), and ids shown as their chart and time.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { FILES as SCORE_FILES, seedScorecards } from "./support/nexus-cockpit-scorecards-seed.mjs";
import { seedShadow } from "./support/nexus-cockpit-shadow-seed.mjs";
import { FILES as LEDGER_FILES, seedPerformance } from "./support/nexus-cockpit-performance-seed.mjs";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const src = (p) => read(`workers/xauusd-nexus-dashboard/ui/src/${p}`);
const fixture = (p) => read(`test/fixtures/nexus-cockpit/${p}`);
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const FEED = /OANDA|FX_IDC|PEPPERSTONE|ICMARKETS|EXNESS/i;

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export { idLabel } from "./src/lib/format";', resolveDir: UI, loader: "tsx" },
    define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

const pretty = (v) => `${JSON.stringify(v, null, 2)}\n`;

test("CB1 the fixtures are the seeds' answers from the real readers, byte for byte", async () => {
  const sc = await seedScorecards();
  for (const [name, key] of Object.entries(SCORE_FILES)) assert.equal(pretty(sc[key]), fixture(`scorecards/${name}`), `scorecards/${name}`);
  assert.equal(pretty((await seedShadow()).shadowVersions), fixture("shadow/shadow-versions.json"), "shadow/shadow-versions.json");
  const perf = await seedPerformance();
  for (const name of Object.keys(LEDGER_FILES)) assert.equal(pretty(perf[name]), fixture(`performance/${name}`), `performance/${name}`);
});

const PAGES = [
  { file: "pages/Performance.tsx", id: "performance", reads: 1, fetches: 1, beat: "[ledgerPoll]" },
  { file: "pages/Scorecards.tsx", id: "scorecards", reads: 2, fetches: 0, beat: "[poll, compliance]" },
  { file: "pages/Shadow.tsx", id: "shadow", reads: 2, fetches: 0, beat: "[poll]" },
];

test("CB2 each page is one cockpit with the heartbeat over its own polls: the same reads as before, none added", () => {
  for (const p of PAGES) {
    const s = code(src(p.file));
    assert.equal((s.match(/usePoll\(/g) ?? []).length, p.reads, `${p.file}: ${p.reads} polls, as before`);
    assert.equal((s.match(/<Cockpit /g) ?? []).length, 1, `${p.file}: one cockpit`);
    assert.ok(s.includes(`<Cockpit id="${p.id}" beat={${p.beat}}`), `${p.file}: the heartbeat takes the page's polls`);
    // Performance's one fetch is main's close-position POST in the Omega execution view (through its confirm modal), unchanged.
    assert.equal((s.match(/\bfetch\(/g) ?? []).length, p.fetches, `${p.file}: no new fetch`);
  }
  for (const f of ["components/PerfInstruments.tsx", "components/ScoreInstruments.tsx", "components/ShadowInstruments.tsx", "lib/perfCockpit.ts", "lib/scorecardCockpit.ts", "lib/shadowCockpit.ts"]) {
    assert.doesNotMatch(code(src(f)), /\bfetch\(|usePoll|readDated|getDated|postSwitch/, `${f}: draws, reads nothing`);
  }
});

test("CB3 idLabel: a decision or bar key is its chart and its bar's time; never the feed, the venue or the symbol", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.equal(u.idLabel("decision:OANDA:XAUUSD:15:1794411900000"), "15m · 11-11 15:45 UTC · 22:45 GMT+7");
  assert.equal(u.idLabel("OANDA:XAUUSD:60:1794411900000"), "1H · 11-11 15:45 UTC · 22:45 GMT+7");
  assert.equal(u.idLabel("FX_IDC:XAUUSD:240:1794411900000"), "4H · 11-11 15:45 UTC · 22:45 GMT+7");
  assert.equal(u.idLabel("open:1794411900000:B"), "open:1794411900000:B", "an intent id has no feed and stays as it is");
  assert.equal(u.idLabel("decision:OANDA:XAUUSD:agent_zone_pullback"), "agent_zone_pullback", "any other id loses its feed and symbol prefix");
  for (const v of [null, undefined, "", "decision:"]) assert.equal(u.idLabel(v), "—");
  // Every id the real ledger carries (the held rows' blocking ids included) shows without the feed or the symbol.
  for (const name of Object.keys(LEDGER_FILES)) {
    const ids = fixture(`performance/${name}`).match(/"(?:id|blocking_id)": "([^"]+)"/g).map((m) => m.split('": "')[1].slice(0, -1));
    assert.ok(ids.some((i) => FEED.test(i)), `${name}: the reader keys ids by the feed (the UI must not show it)`);
    for (const id of ids) assert.doesNotMatch(u.idLabel(id), /OANDA|XAUUSD/, id);
  }
});

test("CB4 no feed or venue name renders on the batch B pages: ids through idLabel, none in a label, a hint or a title", () => {
  const p = src("pages/Performance.tsx");
  assert.match(p, /import \{ idLabel \} from "\.\.\/lib\/format";/);
  assert.match(p, /<td className="mono text-\[10\.5px\] text-slate-500">\{idLabel\(h\.blocking_id\)\}<\/td>/, "Held: Blocked by is the decision's chart and time");
  assert.match(p, /\{idLabel\(it\.id \|\| it\.intent_id \|\| "intent"\)\.slice\(0, 18\)\}/, "Omega execution: the intent's id");
  assert.doesNotMatch(p, /\.replace\("decision:", ""\)/, "no more bare key with the feed in it");
  for (const f of ["pages/Performance.tsx", "pages/Scorecards.tsx", "pages/Shadow.tsx", "components/PerfInstruments.tsx", "components/ScoreInstruments.tsx",
    "components/ShadowInstruments.tsx", "lib/perfCockpit.ts", "lib/scorecardCockpit.ts", "lib/shadowCockpit.ts"]) {
    assert.doesNotMatch(code(src(f)), FEED, `${f}: no feed or venue name`);
  }
});
