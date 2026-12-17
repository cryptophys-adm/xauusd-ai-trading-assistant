/**
 * xauusd-nexus-dashboard (nexus.cryptophys.work)
 *
 * Serves the Nexus UI, a React SPA in the Cerebrum Console obsidian design (ui/, built into
 * ui/dist and served as Workers Static Assets), plus read-only data routes:
 *   GET /api/stream      the push hub's WebSocket (ADR-0015 phase 1): topic snapshots as they change
 *   GET /api/ohlcv       closed TradingView bars via the MarketDataReader RPC (no secret, no MCP call)
 *   GET /api/local-lane  read-only diagnostics of the pull adapter
 *   GET /api/aether/overview  Aether's read-only overview, via its AetherReader RPC (the Aether page)
 *   GET /aether          the SPA's Aether page (owner 2026-11-09: nexus.cryptophys.work/aether, behind
 *                        the same Cloudflare Access sign-in as the rest of Nexus)
 *   GET /api/*           everything else is proxied to the AI Worker's read-only dashboard API, over the
 *                        AI_WORKER Service Binding (never the public internet, so the AI Worker's /api
 *                        can sit behind Cloudflare Access without breaking Nexus)
 * /api/* never changes state (GET and HEAD only). The changes a person makes (Omega's controls, the trading
 * mode) go to /omega/api/*, where the Omega Worker checks the Access identity and the same origin.
 *
 * Hardening (owner's audit, 2026-12-15): Nexus is same-origin behind Access, so it sends no CORS header (a cross-origin
 * preflight gets 403, the AI Worker's own CORS headers are dropped from proxied reads); every response but a WebSocket
 * upgrade and Omega's forwarded /omega/api/* and /omega/health carries SECURITY_HEADERS; /api/stream refuses another
 * Origin (CSWSH); /api/ohlcv takes only OHLCV_TIMEFRAMES and a clamped limit; a request whose host is not a hostname
 * is refused before the CSP is built from it.
 */

import { DurableObject } from "cloudflare:workers";
// @ts-ignore: plain ES module, typed by its JSDoc
import { PushHubCore, PUSH_HUB_NAME, nexusStreamRequest } from "./push-hub.mjs";
import { ACCOUNT_SWITCH_PATH, accountSwitchResponse } from "./account-switch.mjs";

/**
 * The push hub (ADR-0015 "Organs as cells", phase 1; owner 2026-11-14: "C. mulai kerjakan"; src/push-hub.mjs):
 * the open Nexus pages' WebSockets, hibernating between messages, and the latest snapshot of each topic. The
 * AI Worker publishes into it (cross-script binding); the pages connect at GET /api/stream?topics=war-room.
 */
export class PushHub extends DurableObject {
  core: any;
  constructor(ctx: any, env: unknown) {
    super(ctx, env as never);
    this.core = new PushHubCore(ctx);
    // The page's keep-alive is answered without waking the hub.
    ctx.setWebSocketAutoResponse(new (globalThis as any).WebSocketRequestResponsePair("ping", "pong"));
  }
  async fetch(request: Request): Promise<Response> { return this.core.connect(request); }
  async publish(topic: string, data: unknown): Promise<{ status: string; sent: number }> { return this.core.publish(topic, data); }
  async connections(): Promise<Record<string, number>> { return this.core.connections(); }
  async subscribers(topic: string): Promise<number> { return this.core.subscribers(topic); }
  async webSocketMessage(): Promise<void> { /* pages only listen */ }
  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> { try { ws.close(code, reason); } catch { /* closed */ } }
}

/** Host of the proxied requests; the AI_WORKER binding delivers them without leaving Cloudflare. */
const AI_WORKER_BASE = "https://ai.cryptophys.work";

/**
 * N1b (owner "ya", 2026-12-05): the AI Worker's reads that check the caller (owner-only: the Position Manager's actions,
 * the deals; /api/ledger's broker part). For these alone the proxy passes the Access JWT the edge added; Nexus adds no
 * trust of its own (the AI Worker verifies the signature, src/access-jwt.mjs). Every other read sends no identity.
 * test/owner-reads.test.mjs holds this list equal to the AI Worker's OWNER_READ_PATHS plus /api/ledger.
 */
const IDENTITY_READ_PATHS: readonly string[] = ["/api/omega/position-manager", "/api/deals", "/api/athena/reading", "/api/athena/ledger", "/api/athena/compare", "/api/ledger"];
const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";

/**
 * N1b (owner "ya", 2026-12-05): the Content-Security-Policy of the Nexus SPA and its assets. Scripts only from this
 * origin (the shell has no inline script); styles from this origin plus inline style attributes (React's style
 * props, the charts); reads and the push sockets only to this origin (wss on the request's own host); the one frame
 * is the TradingView quote widget (N1, #876). Nexus is never framed. The Omega Worker's own pages keep their CSP.
 */
const TRADINGVIEW_WIDGET_ORIGIN = "https://www.tradingview-widget.com";
function nexusCsp(host: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' wss://${host}`,
    `frame-src ${TRADINGVIEW_WIDGET_ORIGIN}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'"
  ].join("; ");
}

/**
 * Hardening (owner's audit, 2026-12-15): set on every Nexus response (pages, assets, /api/*, redirects, errors), never on
 * a WebSocket upgrade (101) or on what Omega's routes forward (the N1B-5 contract). HSTS without preload; Nexus is never
 * framed; no powerful browser feature is granted to the page or to its one frame. A response's own Referrer-Policy (the
 * account switch's no-referrer) is kept.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000",
  "x-frame-options": "DENY",
  "permissions-policy": "accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), usb=(), xr-spatial-tracking=()"
});
/** Pure: `res` with SECURITY_HEADERS (a copy, so a redirect's immutable headers can change); a 101 is returned as it is. */
export function secured(res: Response): Response {
  if (res.status === 101) return res;
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (k !== "referrer-policy" || !headers.has(k)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/** A request's host as a hostname (letters, digits, dots, hyphens) with an optional port; anything else is refused. */
export const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/i;

/**
 * /api/ohlcv (owner's audit, 2026-12-15): the timeframes Nexus asks the reader for. A missing timeframe is H1 (as before);
 * any other value is refused with 400 unsupported_timeframe, not sent on. The limit is a whole number in 1..1000, 300
 * when it is missing or not a number.
 */
export const OHLCV_TIMEFRAMES: readonly string[] = Object.freeze(["M1", "M5", "M15", "H1", "H4", "D1"]);
export const OHLCV_LIMIT_MAX = 1000;
export const OHLCV_LIMIT_DEFAULT = 300;
export function ohlcvParams(params: URLSearchParams): { timeframe: string; limit: number } | null {
  const timeframe = (params.get("timeframe") || "H1").toUpperCase();
  if (!OHLCV_TIMEFRAMES.includes(timeframe)) return null;
  const n = Math.floor(Number(params.get("limit") ?? OHLCV_LIMIT_DEFAULT));
  return { timeframe, limit: Number.isFinite(n) ? Math.min(OHLCV_LIMIT_MAX, Math.max(1, n)) : OHLCV_LIMIT_DEFAULT };
}

/** /omega and /omega/ with the assets binding: the Nexus SPA shell (every other /omega path forwards to the Omega Worker). */
function omegaShell(request: Request, url: URL, env: Env): boolean {
  return (url.pathname === "/omega" || url.pathname === "/omega/") && (request.method === "GET" || request.method === "HEAD") && Boolean(env.ASSETS);
}
/** What Omega's routes forward unchanged (the N1B-5 contract): every /omega path but the SPA shell. */
function omegaForward(request: Request, url: URL, env: Env): boolean {
  return (url.pathname === "/omega" || url.pathname.startsWith("/omega/")) && !omegaShell(request, url, env);
}

/** The headers of a proxied read: accept, and the Access JWT on IDENTITY_READ_PATHS only. */
function proxyHeaders(request: Request, pathname: string): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  const jwt = IDENTITY_READ_PATHS.includes(pathname) ? request.headers.get(ACCESS_JWT_HEADER) : null;
  if (jwt) headers[ACCESS_JWT_HEADER] = jwt;
  return headers;
}
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), { status, headers: JSON_HEADERS });
}

interface MarketDataReader {
  candles(options: { timeframe?: string; limit?: number }): Promise<{ status: number; body: unknown }>;
  diagnostics(): Promise<{ status: number; body: unknown }>;
}
interface AetherReader {
  overview(): Promise<unknown>;
}
interface Env {
  /** The deployed commit (40 hex) and time, injected by deploy-nexus-dashboard.yml (P5). */
  DEPLOY_COMMIT?: string;
  DEPLOYED_AT?: string;
  MARKET_DATA?: MarketDataReader;
  AETHER?: AetherReader;
  AI_WORKER?: { fetch(request: Request): Promise<Response> };
  OMEGA_PAGE?: { fetch(request: Request): Promise<Response> };
  ASSETS?: { fetch(request: Request): Promise<Response> };
  PUSH_HUB?: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
  /** The Access team domain (<team>.cloudflareaccess.com), copied from the Omega Worker's config: Switch account. */
  ACCESS_TEAM_DOMAIN?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    // Omega's routes answer with their own headers, unchanged.
    if (omegaForward(request, url, env)) return route(request, env, url);
    if (!HOST_RE.test(url.host)) return secured(json({ error: "invalid_host" }, 400));
    return secured(await route(request, env, url));
  }
};

/** Every route of the Nexus Worker; the default export adds SECURITY_HEADERS around it. */
async function route(request: Request, env: Env, url: URL): Promise<Response> {
  // N1-B Switch account (owner 2026-12-05, option a): end this app's Access session and the team session, then the
  // Access sign-in offers the identity providers again (src/account-switch.mjs; fail closed to the app's sign-out).
  if (url.pathname === ACCOUNT_SWITCH_PATH) return accountSwitchResponse(request, env);

  // The push hub's WebSocket (behind the same Access sign-in as every page): the snapshots of the topics the
  // page subscribes to, as they change. Without the binding the page keeps polling.
  if (request.method === "GET" && url.pathname === "/api/stream") {
    // CSWSH (owner's audit, 2026-12-15): the Access cookie rides any page's socket, so only this origin's pages connect.
    if (request.headers.get("origin") !== url.origin) return json({ status: "error", error: "cross_origin_refused" }, 403);
    if (!env.PUSH_HUB) return json({ status: "unavailable", error: "push_hub_not_configured" }, 503);
    // Only Nexus' own topics here: the Omega overview is subscribed through Omega's route, which checks the person.
    const limited = nexusStreamRequest(request);
    if (!limited) return json({ status: "error", error: "no_known_topic" }, 400);
    return env.PUSH_HUB.getByName(PUSH_HUB_NAME).fetch(limited);
  }

  if (request.method === "GET" && url.pathname === "/api/ohlcv") {
    if (typeof env.MARKET_DATA?.candles !== "function") return json({ error: "market_data_binding_missing" }, 503);
    const params = ohlcvParams(url.searchParams);
    if (!params) return json({ error: "unsupported_timeframe", allowed: OHLCV_TIMEFRAMES }, 400);
    try {
      const { status, body } = await env.MARKET_DATA.candles(params);
      // Private: the browser keeps it for 30 s (lib/api.ts CACHED_ROUTES), no shared cache does.
      return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, "cache-control": "private, max-age=30" } });
    } catch {
      return json({ error: "market_data_unavailable" }, 502);
    }
  }

  if (request.method === "GET" && url.pathname === "/api/local-lane") {
    if (typeof env.MARKET_DATA?.diagnostics !== "function") return json({ error: "market_data_binding_missing" }, 503);
    try {
      const { status, body } = await env.MARKET_DATA.diagnostics();
      return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, "cache-control": "no-store" } });
    } catch {
      return json({ error: "market_data_diagnostics_failed" }, 502);
    }
  }

  if (request.method === "GET" && url.pathname === "/api/aether/overview") {
    if (typeof env.AETHER?.overview !== "function") return json({ error: "aether_binding_missing" }, 503);
    try {
      return new Response(JSON.stringify(await env.AETHER.overview()), { status: 200, headers: { ...JSON_HEADERS, "cache-control": "no-store" } });
    } catch {
      return json({ error: "aether_unavailable" }, 502);
    }
  }

  if (url.pathname === "/omega" || url.pathname.startsWith("/omega/")) {
    if (typeof env.OMEGA_PAGE?.fetch !== "function") return json({ error: "omega_binding_missing" }, 503);
    // Owner 2026-11-09: /omega and /omega/ render the Nexus SPA shell with the left navigation panel,
    // while /omega/api/* and /omega/health forward unchanged to xauusd-omega.
    const isPage = omegaShell(request, url, env);
    if (!isPage) return env.OMEGA_PAGE.fetch(request);
  }

  if (request.method === "GET" && url.pathname === "/health") {
    // Version provenance (owner 2026-11-15, P5): injected by the deploy workflow, never read from git here.
    return json({ status: "ok", service: "xauusd-nexus-dashboard", commit: String(env.DEPLOY_COMMIT ?? "").slice(0, 12) || null, deployed_at: env.DEPLOYED_AT ?? null });
  }

  // No CORS (owner's audit, 2026-12-15): Nexus is same-origin behind Access. A preflight from another origin is refused;
  // a same-origin OPTIONS learns the methods, with no access-control-* header.
  if (request.method === "OPTIONS") {
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return json({ error: "cross_origin_refused" }, 403);
    return new Response(null, { status: 204, headers: { allow: "GET, HEAD, OPTIONS" } });
  }

  if (url.pathname.startsWith("/api/")) {
    // Read-only: only GET and HEAD reach the AI Worker from Nexus.
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method_not_allowed" }, 405);
    if (typeof env.AI_WORKER?.fetch !== "function") return json({ error: "ai_worker_binding_missing" }, 503);
    try {
      const r = await env.AI_WORKER.fetch(new Request(AI_WORKER_BASE + url.pathname + url.search, { method: request.method, headers: proxyHeaders(request, url.pathname) }));
      const headers = new Headers(r.headers);
      // The AI Worker's own CORS headers are not Nexus': same-origin only.
      const cors: string[] = [];
      headers.forEach((_, k) => { if (k.startsWith("access-control-")) cors.push(k); });
      for (const k of cors) headers.delete(k);
      // The owner-only reads are never cached, by the browser or anyone else.
      if (IDENTITY_READ_PATHS.includes(url.pathname)) headers.set("cache-control", "no-store");
      return new Response(r.body, { status: r.status, headers });
    } catch {
      return json({ error: "proxy_failed" }, 502);
    }
  }

  // Earlier page paths now live in the SPA.
  if (url.pathname === "/shadow") return Response.redirect(url.origin + "/#/shadow", 302);
  if (url.pathname === "/dashboard") return Response.redirect(url.origin + "/", 302);

  if (env.ASSETS && (request.method === "GET" || request.method === "HEAD")) {
    // Page paths of the SPA (no hash): the shell; the app reads the path.
    const shell = url.pathname === "/aether" || url.pathname === "/aether/" || url.pathname === "/omega" || url.pathname === "/omega/";
    const res = await env.ASSETS.fetch(shell ? new Request(url.origin + "/", { method: request.method, headers: request.headers }) : request);
    const headers = new Headers(res.headers);
    // Hashed bundles are immutable; the HTML shell is always revalidated.
    headers.set("cache-control", url.pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-store");
    headers.set("content-security-policy", nexusCsp(url.host));
    return new Response(res.body, { status: res.status, headers });
  }

  return json({ error: "Not found", endpoints: ["GET /", "GET /#/shadow", "GET /aether", "GET /api/ohlcv", "GET /api/local-lane", "GET /api/aether/overview", "GET /api/*"] }, 404);
}
