// N1-B Switch account, option (a) (owner 2026-12-05, "rekomendasi"): GET /account/switch on the Nexus host ends this
// app's Access session and the Access team session, so the next visit shows the identity providers again instead of
// silently signing the same person back in.
//
// - The app session: the Access cookie of this host (CF_Authorization) is expired in the response, what the app's own
//   /cdn-cgi/access/logout does for this host (/omega included: the same host).
// - The team session: a redirect to https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/logout. ACCESS_TEAM_DOMAIN is a Nexus
//   wrangler var copied from the Omega Worker's config; it must match TEAM_DOMAIN_RE.
// - Fail closed: without a valid ACCESS_TEAM_DOMAIN the route sends the person to the app's own sign-out
//   (/cdn-cgi/access/logout, same origin) instead. No query parameter is read: the target is never taken from the request,
//   so the route cannot redirect anywhere else.

export const TEAM_DOMAIN_RE = /^[a-z0-9-]+\.cloudflareaccess\.com$/;
export const ACCOUNT_SWITCH_PATH = "/account/switch";
export const APP_SIGN_OUT_PATH = "/cdn-cgi/access/logout";
/** Expires this host's Access app cookie (the app session), as the app's own logout does. */
export const CLEAR_APP_SESSION = "CF_Authorization=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax";

/** Pure: the team domain from the env, or null when missing or not a <team>.cloudflareaccess.com host. */
export function teamDomainOf(env) {
  const v = typeof env?.ACCESS_TEAM_DOMAIN === "string" ? env.ACCESS_TEAM_DOMAIN.trim() : "";
  return TEAM_DOMAIN_RE.test(v) ? v : null;
}

/**
 * Pure: the response of GET or HEAD /account/switch (anything else 405). A 302 to the team-domain logout with the app
 * cookie expired, or, without a valid team domain, a 302 to the app's own sign-out. Never cached.
 */
export function accountSwitchResponse(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ status: "error", error: "method_not_allowed" }), { status: 405, headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" } });
  }
  const team = teamDomainOf(env);
  const headers = new Headers({ "cache-control": "no-store", "referrer-policy": "no-referrer" });
  if (!team) {
    headers.set("location", APP_SIGN_OUT_PATH);
    return new Response(null, { status: 302, headers });
  }
  headers.set("location", `https://${team}/cdn-cgi/access/logout`);
  headers.append("set-cookie", CLEAR_APP_SESSION);
  return new Response(null, { status: 302, headers });
}
