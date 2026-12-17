// N1b (owner "ya", 2026-12-05): the AI Worker's own check of the Cloudflare Access JWT, for the few HTTP reads that are
// owner-only (account, positions, deals and execution state). The verifier is the Omega Worker's (workers/xauusd-omega/
// src/omega.mjs verifyAccessJwt), kept as a copy rather than an import: the Omega Worker deploys only when its own folder
// changes, so a shared file could drift between the two deploys. test/owner-reads.test.mjs pins the two function texts
// equal. Fail closed: a missing or invalid JWT, unreachable signing keys, a wrong audience or issuer is never an owner.

const CLOCK_SKEW_SECONDS = 60;
const JWKS_TTL_MS = 10 * 60 * 1000;
const TEAM_DOMAIN = /^[a-z0-9-]+\.cloudflareaccess\.com$/;

let jwksCache = null;
export function resetKeyCacheForTests() { jwksCache = null; }

function b64urlBytes(input) {
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(input.length / 4) * 4, "=");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function b64urlJson(input) {
  try { return JSON.parse(new TextDecoder().decode(b64urlBytes(input))); } catch { return null; }
}

async function signingKeys(domain, forceRefresh, fetchImpl) {
  if (!forceRefresh && jwksCache && jwksCache.domain === domain && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) return jwksCache.keys;
  const res = await fetchImpl(`https://${domain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`access certs HTTP ${res.status}`);
  const body = await res.json();
  const keys = (body.keys ?? []).filter((k) => k.kty === "RSA");
  jwksCache = { domain, keys, fetchedAt: Date.now() };
  return keys;
}

/** Verifies a Cloudflare Access JWT. Never throws. */
export async function verifyAccessJwt(token, env, { now = Math.floor(Date.now() / 1000), fetchImpl = fetch } = {}) {
  const domain = env.ACCESS_TEAM_DOMAIN;
  if (!domain || !TEAM_DOMAIN.test(domain)) return { ok: false, reason: "access_not_configured" };
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed_token" };
  const header = b64urlJson(parts[0]), claims = b64urlJson(parts[1]);
  if (!header || !claims) return { ok: false, reason: "malformed_token" };
  if (header.alg !== "RS256" || typeof header.kid !== "string") return { ok: false, reason: "unsupported_algorithm" };
  let keys;
  try {
    keys = await signingKeys(domain, false, fetchImpl);
    if (!keys.some((k) => k.kid === header.kid)) keys = await signingKeys(domain, true, fetchImpl);
  } catch { return { ok: false, reason: "signing_keys_unavailable" }; }
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return { ok: false, reason: "unknown_signing_key" };
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!valid) return { ok: false, reason: "invalid_signature" };
  } catch { return { ok: false, reason: "invalid_signature" }; }
  if (env.ACCESS_AUD) {
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(env.ACCESS_AUD)) return { ok: false, reason: "wrong_audience" };
  }
  if (claims.iss !== `https://${domain}`) return { ok: false, reason: "wrong_issuer" };
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS < now) return { ok: false, reason: "expired" };
  if (typeof claims.nbf === "number" && claims.nbf - CLOCK_SKEW_SECONDS > now) return { ok: false, reason: "not_yet_valid" };
  if (typeof claims.email === "string" && claims.email) return { ok: true, identity: { subject: claims.email.toLowerCase(), type: "user", sub: typeof claims.sub === "string" && claims.sub ? claims.sub : null } };
  if (typeof claims.common_name === "string" && claims.common_name) return { ok: true, identity: { subject: claims.common_name, type: "service_token" } };
  return { ok: false, reason: "no_identity" };
}

/** The AI Worker's HTTP reads only the owner or an Access service token may make (403 owner_only otherwise). */
// Athena (Nexus Local, RFC #1064): the owner's three pages are owner-only (the owner, 2026-12-17).
export const OWNER_READ_PATHS = Object.freeze(["/api/omega/position-manager", "/api/deals", "/api/athena/reading", "/api/athena/ledger", "/api/athena/compare"]);

/** The header the Access edge adds to every request it admits (a person or a service token). */
export const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";

/**
 * Who may read an owner-only route (D1, orchestrator-approved): the owner (an Access person whose sub equals
 * OWNER_ACCESS_SUB) or any Access service token (the machines the Access policy names: CI, the EA, the bridges).
 * A person who is not the owner, an unset OWNER_ACCESS_SUB (for people), and every verification failure: not a reader.
 */
export function ownerReaderOf(env, identity) {
  if (identity?.type === "service_token") return true;
  const ownerSub = String(env?.OWNER_ACCESS_SUB ?? "").trim();
  return identity?.type === "user" && Boolean(ownerSub) && identity.sub === ownerSub;
}

/** The request's verified reader: { reader: boolean, reason }. Never throws; fails closed. */
export async function ownerReader(request, env, options = {}) {
  const token = request?.headers?.get?.(ACCESS_JWT_HEADER);
  if (!token) return { reader: false, reason: "no_access_jwt" };
  const auth = await verifyAccessJwt(token, env, options);
  if (!auth.ok) return { reader: false, reason: auth.reason };
  return ownerReaderOf(env, auth.identity) ? { reader: true, reason: auth.identity.type } : { reader: false, reason: "not_owner" };
}
