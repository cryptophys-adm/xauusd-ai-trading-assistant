// N1-B Switch account, option (a) (owner 2026-12-05, "rekomendasi"): GET /account/switch on the Nexus Worker expires this
// host's Access app cookie and redirects to the Access team-domain logout; without a valid ACCESS_TEAM_DOMAIN it falls back
// to the app's own sign-out. The team domain here is a placeholder, never the configured value.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACCOUNT_SWITCH_PATH, APP_SIGN_OUT_PATH, CLEAR_APP_SESSION, TEAM_DOMAIN_RE, accountSwitchResponse, teamDomainOf } from "../workers/xauusd-nexus-dashboard/src/account-switch.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const TEAM = "example-team.cloudflareaccess.com";
const req = (path = ACCOUNT_SWITCH_PATH, method = "GET") => new Request(`https://nexus.example${path}`, { method });

test("AS1 a valid team domain: 302 to its logout, the app cookie expired, never cached", () => {
  const r = accountSwitchResponse(req(), { ACCESS_TEAM_DOMAIN: TEAM });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), `https://${TEAM}/cdn-cgi/access/logout`);
  assert.equal(r.headers.get("set-cookie"), CLEAR_APP_SESSION);
  assert.match(CLEAR_APP_SESSION, /^CF_Authorization=; Path=\/; Max-Age=0; .*Secure; HttpOnly/);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  assert.equal(accountSwitchResponse(req(ACCOUNT_SWITCH_PATH, "HEAD"), { ACCESS_TEAM_DOMAIN: ` ${TEAM} ` }).headers.get("location"), `https://${TEAM}/cdn-cgi/access/logout`, "HEAD too; surrounding spaces trimmed");
});

test("AS2 fail closed: a missing or malformed team domain sends the person to the app's own sign-out (same origin)", () => {
  for (const env of [{}, null, undefined, { ACCESS_TEAM_DOMAIN: "" }, { ACCESS_TEAM_DOMAIN: 42 }, { ACCESS_TEAM_DOMAIN: "evil.example.com" },
    { ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com.evil.example" }, { ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com" },
    { ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com/path" }, { ACCESS_TEAM_DOMAIN: "Team.cloudflareaccess.com" }, { ACCESS_TEAM_DOMAIN: "a.b.cloudflareaccess.com" },
    { ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com@evil.example" }, { ACCESS_TEAM_DOMAIN: "evilcloudflareaccess.com" }]) {
    const r = accountSwitchResponse(req(), env);
    assert.equal(r.status, 302, JSON.stringify(env));
    assert.equal(r.headers.get("location"), APP_SIGN_OUT_PATH, JSON.stringify(env));
    assert.equal(r.headers.get("set-cookie"), null, "no cookie change on the fallback: the app's own logout does it");
    assert.equal(teamDomainOf(env), null);
  }
  assert.equal(TEAM_DOMAIN_RE.source, "^[a-z0-9-]+\\.cloudflareaccess\\.com$");
});

test("AS3 no open redirect: no query parameter, fragment or header changes the target; other methods 405", () => {
  for (const q of ["?next=https://evil.example", "?redirect_url=//evil.example", "?team=evil.cloudflareaccess.com", "?returnTo=%2F%2Fevil.example"]) {
    const ok = accountSwitchResponse(req(ACCOUNT_SWITCH_PATH + q), { ACCESS_TEAM_DOMAIN: TEAM });
    assert.equal(ok.headers.get("location"), `https://${TEAM}/cdn-cgi/access/logout`, q);
    const fallback = accountSwitchResponse(req(ACCOUNT_SWITCH_PATH + q), {});
    assert.equal(fallback.headers.get("location"), APP_SIGN_OUT_PATH, q);
  }
  const withHeaders = new Request(`https://nexus.example${ACCOUNT_SWITCH_PATH}`, { headers: { referer: "https://evil.example/", host: "evil.example" } });
  assert.equal(accountSwitchResponse(withHeaders, { ACCESS_TEAM_DOMAIN: TEAM }).headers.get("location"), `https://${TEAM}/cdn-cgi/access/logout`);
  for (const m of ["POST", "PUT", "DELETE"]) {
    const r = accountSwitchResponse(req(ACCOUNT_SWITCH_PATH, m), { ACCESS_TEAM_DOMAIN: TEAM });
    assert.equal(r.status, 405, m);
    assert.equal(r.headers.get("location"), null);
  }
  assert.doesNotMatch(read("workers/xauusd-nexus-dashboard/src/account-switch.mjs"), /searchParams|url\.search|request\.headers/, "the module never reads the request's query or headers");
});

test("AS4 wiring: the Nexus Worker routes /account/switch first; the config carries a valid team domain equal to Omega's; the menu links to it", () => {
  const nexus = read("workers/xauusd-nexus-dashboard/src/index.ts");
  const at = nexus.indexOf("if (url.pathname === ACCOUNT_SWITCH_PATH) return accountSwitchResponse(request, env);");
  assert.ok(at > 0 && at < nexus.indexOf('url.pathname === "/api/stream"'), "before every other route, so Access's app shell never answers it");
  const value = (f) => (read(f).match(/"ACCESS_TEAM_DOMAIN":\s*"([^"]+)"/) ?? [])[1];
  const nexusValue = value("workers/xauusd-nexus-dashboard/wrangler.jsonc");
  assert.ok(TEAM_DOMAIN_RE.test(nexusValue ?? ""), "a valid team domain in the Nexus vars");
  assert.equal(nexusValue, value("workers/xauusd-omega/wrangler.jsonc"), "the same value as the Omega Worker's");
  const access = read("workers/xauusd-nexus-dashboard/ui/src/lib/access.ts");
  assert.match(access, /export const SWITCH_ACCOUNT_PATH = "\/account\/switch";/);
  assert.match(access, /export const SIGN_OUT_PATH = "\/cdn-cgi\/access\/logout";/, "Sign out unchanged");
  // The value is read from the config only: no code that serves or links Switch account carries it (tests use a placeholder).
  for (const f of ["workers/xauusd-nexus-dashboard/src/account-switch.mjs", "workers/xauusd-nexus-dashboard/src/index.ts", "workers/xauusd-nexus-dashboard/ui/src/lib/access.ts", "workers/xauusd-nexus-dashboard/ui/src/components/AccountMenu.tsx"]) assert.ok(!read(f).includes(nexusValue), f);
});
