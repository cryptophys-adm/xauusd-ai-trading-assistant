// No broker or venue name on any Nexus page (owner rule). The rendered labels of every render-check view (text and the
// title, aria-label, alt and placeholder attributes) carry no venue: symbols, series ids, signal ids and evidence refs
// are shown through noVenue (lib/format.ts), which drops the "<VENUE>:" prefix a symbol is keyed by. The one exception
// is the Data feeds page's own login data: the feed bridge's id and its MT5 server, as the owner set them.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const SRC = "workers/xauusd-nexus-dashboard/ui/src/";

const NO_UI_DEPS = ["esbuild", "react", "react-dom"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let bundled = null;
async function ui() {
  if (bundled) return bundled;
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export { render, VIEWS } from "./scripts/render-entry"; export { noVenue } from "./src/lib/format";', resolveDir: UI, loader: "tsx" },
    alias: { "lightweight-charts": "./scripts/lw-stub.mjs" }, loader: { ".css": "empty", ".json": "json" }, define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  bundled = m.exports;
  return bundled;
}

/** Broker, venue and quote-namespace names a label must not carry. */
const VENUE = /OANDA|FX_IDC|FXCM|PEPPERSTONE|IC ?MARKETS|EXNESS|FOREX\.COM|TVC:|CRYPTOCAP:|COMEX|CAPITALCOM|SAXO|FXOPEN|BLACKBULL|EIGHTCAP/i;
/** The rendered labels of one view: its text nodes and its title, aria-label, alt and placeholder attributes. */
const labelsOf = (h) => [
  ...[...h.replace(/<script[\s\S]*?<\/script>/g, "").matchAll(/>([^<]+)</g)].map((x) => x[1]),
  ...[...h.matchAll(/\s(?:title|aria-label|alt|placeholder)="([^"]*)"/g)].map((x) => x[1])
];
/** The Data feeds page's own login data (test/fixtures/nexus-f4): the feed bridge id and its MT5 server, as the owner set them. */
const FEED_LOGIN_VIEWS = /^(?:F4|OS1Feeds)/;
const FEED_LOGIN_DATA = /\boanda\b|OANDA-Demo-1/g;

test("NV1 noVenue drops only a venue prefix before a symbol", { skip: NO_UI_DEPS }, async () => {
  const { noVenue } = await ui();
  assert.equal(noVenue("OANDA:XAUUSD"), "XAUUSD");
  assert.equal(noVenue("TVC:DXY|4h"), "DXY|4h");
  assert.equal(noVenue("built from TVC:USOIL|5m"), "built from USOIL|5m");
  assert.equal(noVenue("CRYPTOCAP:USDT|4h"), "USDT|4h");
  assert.equal(noVenue("OANDA:XAUUSD:15:1795096800000"), "XAUUSD:15:1795096800000");
  assert.equal(noVenue("ev:xauusd/engine_decisions/OANDA:XAUUSD:15:1795096800000"), "ev:xauusd/engine_decisions/XAUUSD:15:1795096800000");
  assert.equal(noVenue("no stored signal state for this decision: Omega's last plan is for OANDA:XAUUSD:15:1"), "no stored signal state for this decision: Omega's last plan is for XAUUSD:15:1");
  for (const keep of ["XAUUSD", "XAUUSD:15:1795096800000", "US10Y|1D", "agent:council", "seat:cfc:moderator", "TP1: 4212.4", "14:00 UTC", "ev:xauusd/x"]) assert.equal(noVenue(keep), keep);
  assert.equal(noVenue(null), "");
  assert.equal(noVenue(undefined), "");
});

test("NV2 no render-check view renders a venue name in its labels (the Data feeds page's own login data aside)", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.ok(u.VIEWS.length > 600, "every render-check view");
  const hits = [];
  for (const v of u.VIEWS) {
    for (const label of labelsOf(u.render(v.View, v.fixture))) {
      const l = FEED_LOGIN_VIEWS.test(v.name) ? label.replace(FEED_LOGIN_DATA, "") : label;
      if (VENUE.test(l)) hits.push(`${v.name}: ${label.trim().slice(0, 120)}`);
    }
  }
  assert.deepEqual(hits, []);
  // The exception is the feed login data only: a Data feeds view with it still renders it (the guard above is not vacuous).
  const f4 = u.VIEWS.find((v) => v.name === "F4Fresh");
  assert.ok(f4 && labelsOf(u.render(f4.View, f4.fixture)).some((l) => VENUE.test(l)), "F4Fresh shows its feed login data");
});

test("NV3 the badges, the Algo Labs caption, the health tile and the Omega tooltip name no venue", () => {
  for (const [f, sym] of [["pages/Amd.tsx", 'const scaleSym = noVenue(str(d?.scale?.symbol) ?? "XAUUSD");'], ["pages/Structure.tsx", 'const sym = noVenue(str(d?.symbol) ?? "XAUUSD");'], ["pages/Harmonics.tsx", 'const sym = noVenue(str(d?.symbol) ?? "XAUUSD");']]) {
    const c = read(SRC + f);
    assert.ok(c.includes(sym), `${f}: the badge's symbol through noVenue`);
    assert.match(c, /import \{ noVenue \} from "\.\.\/lib\/format";/);
  }
  const al = read(SRC + "pages/AlgoLabs.tsx");
  assert.ok(al.includes('caption="feed scale · XAUUSD · 5m"'));
  assert.doesNotMatch(al, /caption="[^"]*OANDA/);
  assert.ok(read(SRC + "lib/health.ts").includes('label: "XAUUSD bars"'));
  assert.doesNotMatch(read(SRC + "pages/Omega.tsx"), /\(OANDA\)/);
  assert.ok(read(SRC + "pages/Status.tsx").includes("<td className=\"mono\">{noVenue(s?.series)}</td>"));
  assert.ok(read(SRC + "pages/Correlations.tsx").includes("{noVenue(a?.symbol)}"));
  assert.ok(read(SRC + "components/OmegaZone.tsx").includes("noVenue(sig.signal_id)"));
  assert.ok(read(SRC + "components/Correction.tsx").includes("{noVenue(target.ref)}"));
});
