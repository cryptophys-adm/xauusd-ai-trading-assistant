// Nexus routing (lib/route.ts): a hash route (#/...) names the page; any other hash is a link inside a page, so the
// path names it. The profile agent's Telegram link https://nexus.cryptophys.work/omega#setup/profile
// (src/profile-agent.mjs NEXUS_RISK_PROFILE_URL) used to land on the War Room, because any hash won.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const UI = fileURLToPath(new URL("../workers/xauusd-nexus-dashboard/ui/", import.meta.url));
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const NO_UI_DEPS = !existsSync(`${UI}node_modules/esbuild/package.json`) && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";

async function lib() {
  const req = createRequire(`${UI}package.json`);
  const { build } = req("esbuild");
  const out = await build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], write: false, logLevel: "silent",
    stdin: { contents: 'export { routeOf } from "./src/lib/route";', resolveDir: UI, loader: "ts" }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  return m.exports;
}

test("RT1 an in-page hash on /omega (the Telegram Risk profile link) names Omega; a #/ hash still names the page", { skip: NO_UI_DEPS }, async () => {
  const { routeOf } = await lib();
  const url = new URL(/NEXUS_RISK_PROFILE_URL = "([^"]+)"/.exec(read("src/profile-agent.mjs"))[1]);
  assert.equal(url.hash, "#setup/profile");
  assert.equal(routeOf(url.hash, url.pathname), "omega", "the Telegram link opens Omega");
  for (const h of ["#setup", "#setup/engine", "#setup/connection", "#setup/switches"]) assert.equal(routeOf(h, "/omega/"), "omega", h);
  // A #/ hash names the page whatever the path.
  assert.equal(routeOf("#/shadow", "/omega"), "shadow");
  assert.equal(routeOf("#/omega/setup/switches", "/"), "omega");
  assert.equal(routeOf("#/war-room/records", "/"), "war-room");
  assert.equal(routeOf("#/algo-labs/pm-shadow", "/"), "algo-labs", "OPL5: the PM shadow link");
  assert.equal(routeOf("#/", "/omega"), "", "#/ is the War Room");
  // No hash, or an empty one: the path names the page.
  assert.equal(routeOf("", "/aether"), "aether");
  assert.equal(routeOf("", "/"), "");
  assert.equal(routeOf("#", "/omega"), "omega");
});

test("RT2 App reads its route through routeOf, Omega maps to the Omega page, and Omega opens Setup › Risk profile from #setup/profile", () => {
  const app = read("workers/xauusd-nexus-dashboard/ui/src/App.tsx");
  assert.match(app, /import \{ routeOf \} from "\.\/lib\/route";/);
  assert.match(app, /const parse = \(hash: string\) => routeOf\(hash, window\.location\.pathname\);/);
  assert.match(app, /\bomega: Omega\b/);
  const omega = read("workers/xauusd-nexus-dashboard/ui/src/pages/Omega.tsx");
  const re = /window\.location\.hash\.match\((\/\^#[^\n]*?\$\/)\)/.exec(omega);
  assert.ok(re, "Omega reads its Setup tab from the hash");
  const tab = new Function(`return ${re[1]};`)();
  assert.equal(tab.exec("#setup/profile")?.[1], "profile");
  assert.equal(tab.exec("#/omega/setup/switches")?.[1], "switches");
});
