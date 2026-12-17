// N1b (owner "ya", 2026-12-05): account, positions, deals and execution state are readable on the server only by the
// owner or an Access service token (CI, the EA, the bridges); a viewer gets an allow-listed subset or 403 owner_only.
// The AI Worker verifies the Access JWT itself (src/access-jwt.mjs), the Nexus proxy passes it on those paths only,
// and Nexus serves its SPA with a Content-Security-Policy. No network: the signing keys are a local stub.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import * as aj from "../src/access-jwt.mjs";
import * as om from "../workers/xauusd-omega/src/omega.mjs";
import { seedEnv } from "./support/cfc-fixtures.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH } from "../src/ledger-omega4.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(join(root, p), "utf8");
async function bundle(entry) {
  const out = await build({ entryPoints: [join(root, entry)], bundle: true, format: "esm", platform: "browser", conditions: ["workerd", "worker", "browser"], write: false, logLevel: "silent", alias: { "cloudflare:workers": join(root, "test/support/cloudflare-workers-stub.mjs") } });
  const dir = await mkdtemp(join(tmpdir(), "n1b-"));
  const file = join(dir, "worker.mjs");
  await writeFile(file, out.outputFiles[0].text);
  const mod = await import(pathToFileURL(file).href);
  await rm(dir, { recursive: true, force: true });
  return mod.default;
}

// A local Access team: an RSA key pair, its JWKS behind a stubbed fetch, and signed tokens.
const TEAM = "example-team.cloudflareaccess.com";
const AUD = "a".repeat(64);
const OWNER_SUB = "owner-sub-0001";
const b64url = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = (obj) => b64url(new TextEncoder().encode(JSON.stringify(obj)));
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const other = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
const NOW = Math.floor(Date.now() / 1000);
async function jwt(claims, { key = pair.privateKey } = {}) {
  const head = enc({ alg: "RS256", kid: "k1" });
  const body = enc({ iss: `https://${TEAM}`, aud: [AUD], exp: NOW + 600, ...claims });
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}
let certsDown = false;
const certsFetch = async (url) => (certsDown ? new Response("down", { status: 503 }) : String(url).endsWith("/cdn-cgi/access/certs") ? new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }) : new Response("no", { status: 404 }));
const ACCESS = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_ACCESS_SUB: OWNER_SUB };
const tokens = {
  owner: await jwt({ email: "owner@example.com", sub: OWNER_SUB }),
  viewer: await jwt({ email: "viewer@example.com", sub: "viewer-sub-0002" }),
  service: await jwt({ common_name: "ci-token.access" }),
  forged: await jwt({ email: "owner@example.com", sub: OWNER_SUB }, { key: other.privateKey }),
  wrongAud: await jwt({ email: "owner@example.com", sub: OWNER_SUB, aud: ["b".repeat(64)] })
};

test("N1B-1 the AI Worker's verifier is the Omega Worker's, text for text; the read rule: the owner or a service token, fail closed", async () => {
  // A copy, not an import (the Omega Worker deploys only when its own folder changes): the two must not drift.
  assert.equal(aj.verifyAccessJwt.toString(), om.verifyAccessJwt.toString());
  const block = (src) => src.slice(src.indexOf("let jwksCache = null;"), src.indexOf("/** Verifies a Cloudflare Access JWT."));
  assert.equal(block(read("src/access-jwt.mjs")), block(read("workers/xauusd-omega/src/omega.mjs")), "the key cache and the base64url helpers too");
  for (const c of ["CLOCK_SKEW_SECONDS = 60", "JWKS_TTL_MS = 10 * 60 * 1000", "TEAM_DOMAIN = /^[a-z0-9-]+\\.cloudflareaccess\\.com$/"]) assert.ok(read("src/access-jwt.mjs").includes(`const ${c};`) && read("workers/xauusd-omega/src/omega.mjs").includes(`const ${c};`), c);
  // The rule, the same in both Workers.
  for (const [env, id, want] of [
    [ACCESS, { type: "user", sub: OWNER_SUB }, true],
    [ACCESS, { type: "user", sub: "viewer-sub-0002" }, false],
    [ACCESS, { type: "user", sub: null }, false],
    [ACCESS, { type: "service_token", subject: "x.access" }, true],
    [{}, { type: "user", sub: OWNER_SUB }, false],
    [{}, { type: "service_token", subject: "x.access" }, true],
    [ACCESS, null, false]
  ]) {
    assert.equal(aj.ownerReaderOf(env, id), want, JSON.stringify(id));
    assert.equal(om.canReadOwnerData(env, id), want, JSON.stringify(id));
  }
  const reqWith = (token) => new Request("https://x.test/api/deals", { headers: token ? { "cf-access-jwt-assertion": token } : {} });
  const reader = async (token, env = ACCESS) => { aj.resetKeyCacheForTests(); return aj.ownerReader(reqWith(token), env, { fetchImpl: certsFetch, now: NOW }); };
  assert.deepEqual(await reader(tokens.owner), { reader: true, reason: "user" });
  assert.deepEqual(await reader(tokens.service), { reader: true, reason: "service_token" });
  assert.deepEqual(await reader(tokens.viewer), { reader: false, reason: "not_owner" });
  assert.deepEqual(await reader(null), { reader: false, reason: "no_access_jwt" });
  assert.deepEqual(await reader(tokens.forged), { reader: false, reason: "invalid_signature" });
  assert.deepEqual(await reader(tokens.wrongAud), { reader: false, reason: "wrong_audience" });
  assert.deepEqual(await reader(tokens.owner, { OWNER_ACCESS_SUB: OWNER_SUB }), { reader: false, reason: "access_not_configured" });
  certsDown = true;
  assert.deepEqual(await reader(tokens.owner), { reader: false, reason: "signing_keys_unavailable" });
  certsDown = false;
  assert.deepEqual([...aj.OWNER_READ_PATHS], ["/api/omega/position-manager", "/api/deals", "/api/athena/reading", "/api/athena/ledger", "/api/athena/compare"]);
});

test("N1B-2 the AI Worker: position-manager and deals 403 owner_only for a viewer and on any JWT failure; the owner and a service token read", async () => {
  const worker = await bundle("src/index.ts");
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => (String(url?.url ?? url).includes("/cdn-cgi/access/certs") ? certsFetch(String(url?.url ?? url)) : prevFetch(url, init));
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  try {
    const env = { ...(await seedEnv()), ...ACCESS };
    const get = async (path, token, e = env) => {
      const r = await worker.fetch(new Request("https://worker.test" + path, { headers: token ? { "cf-access-jwt-assertion": token } : {} }), e, ctx);
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    for (const path of ["/api/omega/position-manager?limit=1", "/api/deals?limit=5"]) {
      for (const who of [null, tokens.viewer, tokens.forged, tokens.wrongAud]) {
        const r = await get(path, who);
        assert.deepEqual([r.status, r.body?.error], [403, "owner_only"], `${path} ${who ? "bad or viewer token" : "no token"}`);
      }
      assert.deepEqual([(await get(path, tokens.owner, { ...env, ACCESS_TEAM_DOMAIN: undefined })).status], [403], "not configured: refused");
      for (const who of [tokens.owner, tokens.service]) assert.equal((await get(path, who)).status, 200, `${path}: the owner and a service token`);
    }
    // CI's smoke: the Position Manager lines under the service token.
    assert.ok(Array.isArray((await get("/api/omega/position-manager?limit=1", tokens.service)).body?.lines));
    // /api/ledger: open to all; its broker part only for the owner or a service token.
    const ledger = async (who) => (await get("/api/ledger?days=7", who)).body;
    for (const who of [null, tokens.viewer, tokens.forged]) { const b = await ledger(who); assert.deepEqual([b?.status, b?.omega], ["ok", null]); }
    const owned = await ledger(tokens.owner);
    assert.equal(owned?.status, "ok");
    assert.ok("ledger" in owned && "omega" in owned);
    // Every other read is unchanged: the same answer with or without a token, no identity needed.
    for (const path of ["/api/trading-mode", "/api/feature-switches", "/api/strategy-agents"]) {
      const bare = await get(path, null), viewer = await get(path, tokens.viewer);
      assert.notEqual(bare.status, 403, path);
      assert.equal(JSON.stringify(viewer.body).replace(/"(at|now|computed_at|generated_at|read_at)":"[^"]*"/g, ""), JSON.stringify(bare.body).replace(/"(at|now|computed_at|generated_at|read_at)":"[^"]*"/g, ""), path);
    }
    // D3: the EA's routes are untouched (the executor path): no owner_only on /api/ea/*.
    for (const path of ["/api/ea/signal", "/api/ea/status"]) assert.notEqual((await get(path, null)).body?.error, "owner_only", path);
  } finally {
    globalThis.fetch = prevFetch;
    aj.resetKeyCacheForTests();
  }
});

test("N1B-3 Nexus passes the Access JWT to the AI Worker on the identity paths only; its list matches the AI Worker's", async () => {
  const nexus = await bundle("workers/xauusd-nexus-dashboard/src/index.ts");
  const seen = [];
  const AI_WORKER = { async fetch(req) { seen.push([new URL(req.url).pathname, req.headers.get("cf-access-jwt-assertion"), req.headers.get("accept")]); return new Response("{}", { headers: { "content-type": "application/json" } }); } };
  const ask = (path) => nexus.fetch(new Request("https://nexus.test" + path, { headers: { "cf-access-jwt-assertion": "token-1", cookie: "CF_Authorization=x" } }), { AI_WORKER });
  for (const p of ["/api/omega/position-manager", "/api/deals", "/api/ledger", "/api/gating", "/api/engine/decision", "/api/trading-mode"]) await ask(p);
  assert.deepEqual(seen, [
    ["/api/omega/position-manager", "token-1", "application/json"], ["/api/deals", "token-1", "application/json"], ["/api/ledger", "token-1", "application/json"],
    ["/api/gating", null, "application/json"], ["/api/engine/decision", null, "application/json"], ["/api/trading-mode", null, "application/json"]
  ]);
  const src = read("workers/xauusd-nexus-dashboard/src/index.ts");
  const list = JSON.parse(src.match(/const IDENTITY_READ_PATHS: readonly string\[\] = (\[[^\]]*\])/)[1]);
  assert.deepEqual(list, [...aj.OWNER_READ_PATHS, "/api/ledger"]);
});

test("N1B-4 the Omega Worker: a viewer's overview and status are exactly their allow-lists; stream, push, deals and the bridge key are the owner's", async () => {
  const OMEGA = {
    overview: async () => ({ signal: { side: "BUY" }, control: { mode: "active" }, broker: { feeds: [{ bridge_id: "f1", fresh: true }], bridge: { balance: 1000, equity: 1001, positions: [{ ticket: 1 }] }, engine: { enabled: true }, intents: [] }, deals: [{ ticket: 9 }], ea: { connected: true } }),
    status: async () => ({ connected: true, armed: true, control_mode: "active", live_armed: false, engine_enabled: true, limit_fault: null, account_mode: "demo", server: "Any-Demo", positions: 2, control_reason: "r", broker: "b" }),
    deals: async () => ({ deals: [] }),
    bridgeKey: async () => ({ kid: "k", public_key: "p", synced_age_ms: 1 })
  };
  const PUSH_HUB = { getByName: () => ({ fetch: async () => new Response("ws", { status: 200 }) }) };
  const env = { ...ACCESS, OMEGA, PUSH_HUB };
  const opts = { fetchImpl: certsFetch, now: NOW };
  const call = async (path, token, headers = {}) => { om.resetKeyCacheForTests(); return om.handle(new Request("https://omega.test" + path, { headers: { "cf-access-jwt-assertion": token, ...headers } }), env, opts); };
  // The viewer: exactly the allow-listed keys, built from the lists (a field added later stays owner-only).
  const ov = await (await call("/omega/api/overview", tokens.viewer)).json();
  assert.deepEqual(Object.keys(ov), ["broker", "viewer"]);
  assert.deepEqual(Object.keys(ov.broker), [...om.VIEWER_OVERVIEW_BROKER_KEYS]);
  assert.deepEqual(ov.broker.feeds, [{ bridge_id: "f1", fresh: true }]);
  assert.equal(ov.viewer.can_control, false);
  const st = await (await call("/omega/api/status", tokens.viewer)).json();
  assert.deepEqual(Object.keys(st), [...om.VIEWER_STATUS_KEYS]);
  assert.deepEqual([...om.VIEWER_STATUS_KEYS], ["connected", "armed", "control_mode", "live_armed", "engine_enabled", "limit_fault"]);
  // The owner and a service token: the whole body.
  for (const who of [tokens.owner, tokens.service]) {
    const full = await (await call("/omega/api/overview", who)).json();
    assert.deepEqual([full.signal.side, full.control.mode, full.broker.bridge.positions.length], ["BUY", "active", 1]);
    assert.equal((await (await call("/omega/api/status", who)).json()).positions, 2);
  }
  // Stream, push, deals and the bridge key: 403 owner_only for a viewer; the owner and a service token pass.
  for (const [path, headers] of [["/omega/api/stream?max_ticks=1", {}], ["/omega/api/push", { upgrade: "websocket" }], ["/omega/api/deals", {}], ["/omega/api/bridge/key", {}]]) {
    const r = await call(path, tokens.viewer, headers);
    assert.deepEqual([r.status, (await r.json()).error], [403, "owner_only"], path);
    for (const who of [tokens.owner, tokens.service]) assert.equal((await call(path, who, headers)).status, 200, path);
  }
  // Fail closed: no token, a forged token or unreachable keys are refused before any read.
  assert.equal((await call("/omega/api/status", tokens.forged)).status, 403);
  certsDown = true;
  assert.equal((await call("/omega/api/overview", tokens.owner)).status, 403);
  certsDown = false;
  // Unchanged reads stay open to a viewer (whoami, and the content-checked ones).
  const who = await (await call("/omega/api/whoami", tokens.viewer)).json();
  assert.deepEqual([who.can_control, who.is_owner], [false, false]);
});

test("N1B-5 Nexus serves its SPA with the CSP: same-origin scripts, the TradingView widget frame, this host's sockets; /omega/api/* untouched", async () => {
  const nexus = await bundle("workers/xauusd-nexus-dashboard/src/index.ts");
  const ASSETS = { fetch: async () => new Response("<!doctype html><div id=root></div>", { headers: { "content-type": "text/html" } }) };
  const OMEGA_PAGE = { fetch: async () => new Response("{}", { headers: { "content-type": "application/json" } }) };
  for (const path of ["/", "/omega/", "/assets/index-abc.js"]) {
    const csp = (await nexus.fetch(new Request("https://nexus.test" + path), { ASSETS, OMEGA_PAGE })).headers.get("content-security-policy");
    assert.ok(csp, path);
    const d = Object.fromEntries(csp.split(";").map((x) => x.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
    assert.deepEqual(d["script-src"], ["'self'"]);
    assert.deepEqual(d["frame-src"], ["https://www.tradingview-widget.com"]);
    assert.deepEqual(d["connect-src"], ["'self'", "wss://nexus.test"]);
    assert.deepEqual([d["default-src"], d["frame-ancestors"], d["object-src"], d["base-uri"]], [["'self'"], ["'none'"], ["'none'"], ["'self'"]]);
    assert.ok(!csp.includes("unsafe-eval") && !/script-src[^;]*unsafe-inline/.test(csp));
  }
  assert.equal((await nexus.fetch(new Request("https://nexus.test/omega/api/whoami"), { ASSETS, OMEGA_PAGE })).headers.get("content-security-policy"), null, "Omega's own answers keep their own headers");
  // The shell has no inline script, so script-src 'self' cannot block it.
  assert.doesNotMatch(read("workers/xauusd-nexus-dashboard/ui/index.html"), /<script(?![^>]*\bsrc=)[^>]*>/);
});

test("N1B-6 no trading behaviour moves: the engine hashes are main's; no engine module reads the new check", () => {
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["c4460dcd", "88a589e8"]);
  for (const f of ["src/ea-signal.mjs", "src/omega-engine.mjs", "src/omega-broker.mjs", "src/decision-engine.mjs"]) assert.doesNotMatch(read(f), /access-jwt/, f);
});
