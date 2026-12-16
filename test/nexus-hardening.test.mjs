// Nexus hardening (owner's audit, 2026-12-15, checked point by point by the Orchestrator against main): no CORS, the
// security headers on every Nexus response (Omega's forwarded routes untouched), the stream's Origin check and socket cap,
// /api/ohlcv's parameters and the request host, the headline links' protocol, and the page-level error boundary.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { PushHubCore, MAX_SOCKETS } from "../workers/xauusd-nexus-dashboard/src/push-hub.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(join(root, p), "utf8");
const WORKER = "workers/xauusd-nexus-dashboard/src/index.ts";
const UI = join(root, "workers/xauusd-nexus-dashboard/ui/");

let workerMod = null;
async function worker() {
  if (workerMod) return workerMod;
  const out = await build({ entryPoints: [join(root, WORKER)], bundle: true, format: "esm", platform: "neutral", write: false, logLevel: "silent", alias: { "cloudflare:workers": join(root, "test/support/cloudflare-workers-stub.mjs") } });
  const dir = await mkdtemp(join(tmpdir(), "nexus-hardening-"));
  const file = join(dir, "worker.mjs");
  await writeFile(file, out.outputFiles[0].text);
  workerMod = await import(pathToFileURL(file).href);
  await rm(dir, { recursive: true, force: true });
  return workerMod;
}
const at = (path, init = {}) => new Request("https://nexus.test" + path, init);
const SEC = ["x-content-type-options", "referrer-policy", "strict-transport-security", "x-frame-options", "permissions-policy"];
const corsOf = (res) => [...res.headers.keys()].filter((k) => k.startsWith("access-control-"));
const ASSETS = { fetch: async () => new Response("<!doctype html><div id=root></div>", { headers: { "content-type": "text/html" } }) };
const OMEGA_HEADERS = { "content-type": "application/json", "x-omega": "1" };
const OMEGA_PAGE = { fetch: async () => new Response("{}", { headers: OMEGA_HEADERS }) };
const AI_WORKER = { seen: [], async fetch(req) { this.seen.push(new URL(req.url).pathname); return new Response("{}", { headers: { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-methods": "GET,OPTIONS", "cache-control": "public, max-age=60" } }); } };

test("NH1 no CORS: proxied reads drop the AI Worker's access-control headers; a cross-origin preflight is refused; no wildcard in the source", async () => {
  const w = (await worker()).default;
  const r = await w.fetch(at("/api/gating"), { AI_WORKER });
  assert.equal(r.status, 200);
  assert.deepEqual(corsOf(r), []);
  const pre = await w.fetch(at("/api/gating", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "GET" } }), { AI_WORKER });
  assert.equal(pre.status, 403);
  assert.deepEqual(corsOf(pre), []);
  const same = await w.fetch(at("/api/gating", { method: "OPTIONS", headers: { origin: "https://nexus.test" } }), { AI_WORKER });
  assert.equal(same.status, 204);
  assert.deepEqual(corsOf(same), []);
  assert.equal(same.headers.get("allow"), "GET, HEAD, OPTIONS");
  const src = read(WORKER);
  assert.doesNotMatch(src, /access-control-allow-(origin|headers)"?\s*[:,]\s*"\*"/, "no wildcard CORS header");
  assert.doesNotMatch(src, /headers\.set\("access-control-/, "Nexus sets no CORS header");
});

test("NH2 every Nexus response carries the security headers; /omega/api/* and /omega/health are forwarded unchanged", async () => {
  const { default: w, SECURITY_HEADERS } = await worker();
  assert.equal(SECURITY_HEADERS["strict-transport-security"], "max-age=31536000", "HSTS, no preload");
  assert.equal(SECURITY_HEADERS["x-frame-options"], "DENY");
  assert.equal(SECURITY_HEADERS["x-content-type-options"], "nosniff");
  for (const f of ["camera", "microphone", "geolocation", "payment", "usb"]) assert.match(SECURITY_HEADERS["permissions-policy"], new RegExp(`(^|, )${f}=\\(\\)`), f);
  const MARKET_DATA = { candles: async () => ({ status: 200, body: { candles: [] } }), diagnostics: async () => ({ status: 200, body: {} }) };
  const env = { ASSETS, OMEGA_PAGE, AI_WORKER, MARKET_DATA };
  const cases = [["/", env], ["/assets/index-abc.js", env], ["/omega/", env], ["/aether", env], ["/api/gating", env], ["/api/ohlcv", env], ["/api/local-lane", env],
    ["/shadow", env], ["/dashboard", env], ["/health", env], ["/account/switch", env], ["/api/status", {}], ["/api/stream?topics=war-room", {}], ["/nope", {}]];
  for (const [path, e] of cases) {
    const r = await w.fetch(at(path), e);
    for (const h of SEC) assert.ok(r.headers.get(h), `${path}: ${h}`);
  }
  // The account switch keeps its own no-referrer; the rest get strict-origin-when-cross-origin.
  assert.equal((await w.fetch(at("/account/switch"), {})).headers.get("referrer-policy"), "no-referrer");
  assert.equal((await w.fetch(at("/"), env)).headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  // Redirects keep their target.
  const red = await w.fetch(at("/shadow"), env);
  assert.deepEqual([red.status, red.headers.get("location")], [302, "https://nexus.test/#/shadow"]);
  // Omega's routes: exactly the Omega Worker's headers (N1B-5).
  for (const path of ["/omega/api/whoami", "/omega/health", "/omega/api/overview"]) {
    const r = await w.fetch(at(path), env);
    assert.deepEqual(Object.fromEntries(r.headers), OMEGA_HEADERS, path);
  }
  // Caching: /api/ohlcv is private; the owner-only reads are never stored; other reads keep the AI Worker's.
  assert.equal((await w.fetch(at("/api/ohlcv"), env)).headers.get("cache-control"), "private, max-age=30");
  for (const p of ["/api/omega/position-manager", "/api/deals", "/api/ledger"]) assert.equal((await w.fetch(at(p), env)).headers.get("cache-control"), "no-store", p);
  assert.equal((await w.fetch(at("/api/gating"), env)).headers.get("cache-control"), "public, max-age=60");
  // A WebSocket upgrade's 101 is returned as it is.
  const { secured } = await worker();
  const ws = { status: 101, headers: new Headers() };
  assert.equal(secured(ws), ws);
});

test("NH3 /api/stream refuses another Origin (CSWSH) before the hub; the hub holds at most MAX_SOCKETS sockets", async () => {
  const w = (await worker()).default;
  const calls = [];
  const PUSH_HUB = { getByName: (n) => ({ fetch: async (req) => { calls.push([n, new URL(req.url).searchParams.get("topics")]); return new Response(null, { status: 204 }); } }) };
  const ask = (headers) => w.fetch(at("/api/stream?topics=war-room", { headers: { upgrade: "websocket", ...headers } }), { PUSH_HUB });
  for (const h of [{ origin: "https://evil.example" }, { origin: "http://nexus.test" }, { origin: "null" }, {}]) {
    const r = await ask(h);
    assert.equal(r.status, 403, JSON.stringify(h));
    assert.equal((await r.json()).error, "cross_origin_refused");
  }
  assert.deepEqual(calls, [], "no refused request reached the hub");
  assert.equal((await ask({ origin: "https://nexus.test" })).status, 204);
  assert.deepEqual(calls, [["nexus", "war-room"]]);

  assert.equal(MAX_SOCKETS, 200);
  class FakeSocket { send() {} }
  class FakePair { constructor() { return { 0: new FakeSocket(), 1: new FakeSocket() }; } }
  const ctx = (n) => { const sockets = Array.from({ length: n }, () => ({ tags: ["war-room"] })); return { sockets, storage: { get: async () => undefined }, acceptWebSocket(ws, tags) { ws.tags = tags; sockets.push(ws); }, getWebSockets(tag) { return tag ? sockets.filter((s) => s.tags.includes(tag)) : sockets; } }; };
  const hub = (c) => new PushHubCore(c, { WebSocketPair: FakePair, upgraded: () => ({ status: 101 }) });
  const up = () => new Request("https://nexus.test/api/stream?topics=war-room", { headers: { upgrade: "websocket" } });
  const full = ctx(MAX_SOCKETS);
  const refused = await hub(full).connect(up());
  assert.equal(refused.status, 503);
  assert.equal(full.sockets.length, MAX_SOCKETS, "nothing accepted past the cap");
  const room = ctx(MAX_SOCKETS - 1);
  assert.equal((await hub(room).connect(up())).status, 101);
  assert.equal(room.sockets.length, MAX_SOCKETS);
  // The page falls back to polling when the socket fails (lib/push.ts): nothing else to change there.
});

test("NH4 /api/ohlcv: allow-listed timeframe (missing → H1, other → 400), limit clamped to 1..1000 (300 when not a number); a host that is not a hostname is refused", async () => {
  const { default: w, ohlcvParams, OHLCV_TIMEFRAMES, HOST_RE } = await worker();
  assert.deepEqual([...OHLCV_TIMEFRAMES], ["M1", "M5", "M15", "H1", "H4", "D1"]);
  const p = (q) => ohlcvParams(new URLSearchParams(q));
  assert.deepEqual(p(""), { timeframe: "H1", limit: 300 });
  assert.deepEqual(p("timeframe=m15&limit=200"), { timeframe: "M15", limit: 200 });
  assert.deepEqual(p("timeframe=D1&limit=5000"), { timeframe: "D1", limit: 1000 });
  assert.deepEqual(p("timeframe=H4&limit=0"), { timeframe: "H4", limit: 1 });
  assert.deepEqual(p("timeframe=H4&limit=-7"), { timeframe: "H4", limit: 1 });
  assert.deepEqual(p("timeframe=M5&limit=abc"), { timeframe: "M5", limit: 300 });
  assert.deepEqual(p("timeframe=M5&limit=12.9"), { timeframe: "M5", limit: 12 });
  for (const bad of ["W1", "M30", "H1;drop", "../x", " "]) assert.equal(p(`timeframe=${encodeURIComponent(bad)}`), null, bad);
  const asked = [];
  const MARKET_DATA = { candles: async (o) => { asked.push(o); return { status: 200, body: { candles: [] } }; } };
  const bad = await w.fetch(at("/api/ohlcv?timeframe=W1"), { MARKET_DATA });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: "unsupported_timeframe", allowed: ["M1", "M5", "M15", "H1", "H4", "D1"] });
  await w.fetch(at("/api/ohlcv?timeframe=M15&limit=99999"), { MARKET_DATA });
  await w.fetch(at("/api/ohlcv"), { MARKET_DATA });
  assert.deepEqual(asked, [{ timeframe: "M15", limit: 1000 }, { timeframe: "H1", limit: 300 }], "the refused read never reached the reader");

  for (const ok of ["nexus.cryptophys.work", "nexus.test", "localhost:8787", "a-b.c-d.example"]) assert.ok(HOST_RE.test(ok), ok);
  for (const no of ["bad_host.test", "a b", "x'y", "a;b", "a\"b", "-a.test", "a.test-", "[::1]", ""]) assert.ok(!HOST_RE.test(no), no);
  const r = await w.fetch(new Request("https://bad_host.test/"), { ASSETS });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get("content-security-policy"), null, "no CSP built from that host");
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  // The CSP is built from the checked host only.
  const src = read(WORKER);
  assert.ok(src.indexOf("if (!HOST_RE.test(url.host))") < src.indexOf("return secured(await route(request, env, url));"));
});

const NO_UI_DEPS = ["react", "react-dom", "lucide-react"].some((p) => !existsSync(`${UI}node_modules/${p}/package.json`))
  && "the Nexus UI packages are not installed (npm ci in workers/xauusd-nexus-dashboard/ui)";
let uiMod = null;
async function ui() {
  if (uiMod) return uiMod;
  const req = createRequire(`${UI}package.json`);
  const out = await req("esbuild").build({
    absWorkingDir: UI, bundle: true, platform: "node", format: "cjs", target: ["node20"], jsx: "automatic", write: false, logLevel: "silent",
    stdin: { contents: 'export { isHttpUrl } from "./src/lib/format"; export * from "./src/components/PageBoundary"; export { renderToStaticMarkup } from "react-dom/server"; export { createElement } from "react";', resolveDir: UI, loader: "tsx" },
    define: { "process.env.NODE_ENV": '"production"' }
  });
  const m = { exports: {} };
  new Function("module", "exports", "require", out.outputFiles[0].text)(m, m.exports, req);
  uiMod = m.exports;
  return uiMod;
}

test("NH5 a headline's url is a link only when it is http(s), as on the News page; anything else is plain text", { skip: NO_UI_DEPS }, async () => {
  const { isHttpUrl } = await ui();
  for (const ok of ["https://example.com/a", "http://example.com"]) assert.equal(isHttpUrl(ok), true, ok);
  for (const no of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", " javascript:x", "data:text/html,x", "vbscript:x", "//evil.example", "/#/news", "", null, undefined, 1, {}]) assert.equal(isHttpUrl(no), false, String(no));
  const panel = read("workers/xauusd-nexus-dashboard/ui/src/components/ThreadsPanel.tsx");
  assert.match(panel, /\{isHttpUrl\(i\.url\) \? <a href=\{i\.url\}/);
  assert.doesNotMatch(panel, /\{i\.url \? <a/);
  // Every data-driven href in the UI is guarded: the headline links here and on the News page.
  assert.match(read("workers/xauusd-nexus-dashboard/ui/src/pages/News.tsx"), /typeof i\.url === "string" && \/\^https\?:\\\/\\\/\/\.test\(i\.url\) \? <a href=\{i\.url\}/);
});

test("NH6 a page that throws shows a safe panel with Reload (no error text, no stack); the boundary resets when the path or hash changes", { skip: NO_UI_DEPS }, async () => {
  const u = await ui();
  assert.deepEqual(u.PageBoundary.getDerivedStateFromError(new Error("secret detail at x.js:1")), { failed: true });
  const html = u.renderToStaticMarkup(u.createElement(u.PageErrorPanel));
  assert.match(html, /role="alert"/);
  assert.ok(html.includes(u.PAGE_ERROR_TITLE) && html.includes(">Reload</button>"));
  assert.doesNotMatch(html, /secret detail|stack|at \w+ \(|Error:/);
  // The boundary renders its children until a page fails, then the panel; a new reset key clears it.
  const b = new u.PageBoundary({ resetKey: "/#/amd", children: "child" });
  assert.equal(b.render(), "child");
  let next = null;
  b.setState = (s) => { next = s; };
  b.state = { failed: true };
  assert.equal(u.renderToStaticMarkup(b.render()), html);
  b.props = { resetKey: "/#/amd", children: "child" };
  b.componentDidUpdate({ resetKey: "/#/amd" });
  assert.equal(next, null, "same page: stays on the panel");
  b.props = { resetKey: "/#/harmonics", children: "child" };
  b.componentDidUpdate({ resetKey: "/#/amd" });
  assert.deepEqual(next, { failed: false }, "another page or tab renders again");
  // App.tsx wraps every page (inside the shell, around Suspense) and keys the reset on the path and hash.
  const app = read("workers/xauusd-nexus-dashboard/ui/src/App.tsx");
  assert.match(app, /<PageBoundary resetKey=\{loc\}>\s*<Suspense /);
  assert.match(app, /setLoc\(window\.location\.pathname \+ window\.location\.hash\)/);
  assert.match(app, /window\.addEventListener\("hashchange", on\);\s*window\.addEventListener\("popstate", on\);/);
});

test("NH7 scope: the Nexus Worker and UI only; the engine is main's", () => {
  assert.equal(ENGINE_CODE_HASH.slice(0, 8), "c4460dcd");
  assert.equal(ENGINE_BEHAVIOUR_HASH.slice(0, 8), "88a589e8");
});
