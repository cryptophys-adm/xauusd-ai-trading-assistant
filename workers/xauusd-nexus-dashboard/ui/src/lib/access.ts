// N1-B (owner 2026-12-05, relayed: "tambahkan tombol switch account dan sign out di halaman nexus juga. Execution agar di
// hide dari user view only"): the viewer's role and the account menu's links.
//
// The role is the Omega Worker's owner check, GET /omega/api/whoami `is_owner` (OWNER_ACCESS_SUB against the Access JWT's
// sub, fail closed there too), read once per page load and shared by every caller. Fail closed here: the role is "owner"
// only when that read answered is_owner === true; while it is in flight it is "checking", and any failure, any other
// answer or no answer is "viewer". The role only hides views: the routes behind them keep their own server checks.
import { useSyncExternalStore } from "react";

export type Role = "owner" | "viewer" | "checking";

export const WHOAMI_PATH = "/omega/api/whoami";
/** The Access logout of this app (same origin: the Nexus host, /omega included): Access then asks for a sign-in. */
export const SIGN_OUT_PATH = "/cdn-cgi/access/logout";
/**
 * Switch account (option a, owner 2026-12-05): the Nexus Worker's /account/switch ends this app's session and the Access
 * team session, so the sign-in offers the identity providers again (workers/xauusd-nexus-dashboard/src/account-switch.mjs).
 */
export const SWITCH_ACCOUNT_PATH = "/account/switch";

/** Pure: the role from a whoami answer; anything but is_owner === true is a viewer. */
export const roleOf = (body: unknown): Exclude<Role, "checking"> =>
  body && typeof body === "object" && (body as { is_owner?: unknown }).is_owner === true ? "owner" : "viewer";

/** The word the account menu shows: the role only, never an email or an Access subject. */
export const roleWord = (role: Role): string => (role === "owner" ? "Owner" : role === "viewer" ? "Viewer" : "Checking");

/** Is the owner-only part (Execution: Omega, Risk Gates) shown? Only for a confirmed owner. */
export const ownerView = (role: Role): boolean => role === "owner";

// One read per page load, shared (a module store for useSyncExternalStore).
let role: Role = "checking";
let started = false;
const listeners = new Set<() => void>();
const set = (r: Role) => { role = r; listeners.forEach((l) => l()); };

export async function readRole(fetcher: typeof fetch = fetch): Promise<Exclude<Role, "checking">> {
  try {
    const res = await fetcher(WHOAMI_PATH, { credentials: "same-origin", headers: { accept: "application/json" } });
    if (!res.ok) return "viewer";
    return roleOf(await res.json());
  } catch {
    return "viewer";
  }
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  void readRole().then(set);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  start();
  return () => { listeners.delete(fn); };
}

/** The viewer's role ("checking" until the one whoami read settles; "viewer" on any failure). Server render: "checking". */
export function useRole(): Role {
  return useSyncExternalStore(subscribe, () => role, () => "checking");
}

/** Tests and render-check: set the shared role without a read. */
export function setRoleForTests(r: Role) { started = true; set(r); }
