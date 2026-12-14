// Beam (Reflection) helpers shared by the live provider router (src/provider-router.mjs, CL1 PR2): the endpoint config
// (MODEL_BASE_URL, default Reflection's https://api.reflection.ai/openai/v1; MODEL_ID, default Beam-1.0-501B-A23B; the
// key in the AI Worker secret REFLECTION_API_KEY), the kernel's model_router.status read (60 s cache per isolate), the
// paid-sign detection and its org-wide report (model_router.report_paid, held in KV model-router:paid:v1), and the 429
// back-off (KV model-router:rate-limited:v1). The kernel agent is xauusd-model-router (organism.json; platform AIR1:
// model_router.status's result is { schema: "model_router.status.v1", state: { state, mode, ... } }; routing needs
// state.state "on" AND state.mode "free_only"; model_router.report_paid takes only { signal }).
// SB1, the shadow model router (the news comparison on Beam, FS1 SHADOW_MODEL_ROUTER, D1 model_router_events), was
// removed on 2026-12-14 with the news shadow comparison (owner 2026-12-13: "yg diterminate semua shadow yang
// menggunakan Ai Worker"); model_router_events is left, orphaned.

/** The router's Worker secret, set by the owner through the platform. */
export const MODEL_ROUTER_SECRETS = Object.freeze(["REFLECTION_API_KEY"]);
export const MODEL_ROUTER_DEFAULTS = Object.freeze({ base: "https://api.reflection.ai/openai/v1", model: "Beam-1.0-501B-A23B" });
export const MODEL_ROUTER_STATUS_CACHE_MS = 60_000;
/** The kernel agent the router's two capabilities are called as (platform 982971c: XAUUSD_CEILING grants it model_router.status and model_router.report_paid). */
export const MODEL_ROUTER_AGENT = "xauusd-model-router";
export const MODEL_ROUTER_CAPABILITIES = Object.freeze({ status: "model_router.status", report_paid: "model_router.report_paid" });
/** KV (SIGNAL_CACHE): a paid sign seen here, { at, reason, reported }; routing stays off until the kernel reads "on" after it. */
export const MODEL_ROUTER_PAID_KEY = "model-router:paid:v1";
/** Every fallback reason code. */
export const MODEL_ROUTER_REASONS = Object.freeze([
  "not_allowed", "no_key", "breaker_open", "limit_tokens_in", "limit_tokens_out", "limit_requests_day", "limit_rpm",
  "kernel_off", "kernel_paid_capped", "kernel_unknown", "paid_hold", "timeout", "unreachable", "rate_limited", "rate_limit_hold", "paid_402", "paid_billing", "paid_cost",
  "http_5xx", "http_4xx", "retention_missing", "retention_contributor", "invalid_answer"
]);
const PAID = new Set(["paid_402", "paid_billing", "paid_cost"]);
/** The kernel's paid signal for each of this router's paid reasons (report_paid takes { signal } only). */
export const MODEL_ROUTER_PAID_SIGNAL = Object.freeze({ paid_402: "http_402", paid_billing: "billing_error", paid_cost: "cost_field", paid_plan: "plan_change" });
export const paidSignalOf = (reason) => MODEL_ROUTER_PAID_SIGNAL[reason] ?? "reported";
/** KV (SIGNAL_CACHE): a 429's back-off, { until } (ms). */
export const MODEL_ROUTER_RATE_KEY = "model-router:rate-limited:v1";
/**
 * Pure, the platform's order (AIR1 B1): a 402 is paid; a 429 never is (it is a rate limit, whatever the text); billing or
 * credit text counts only on another 4xx (never on a 429 or a 5xx); a cost above 0 counts only on a 2xx. Null otherwise.
 */
export function paidSignOf(status, said, billed) {
  if (status === 402) return "paid_402";
  if (status === 429 || status >= 500) return null;
  if (status >= 400 && status < 500) return BILLING.test(String(said ?? "")) ? "paid_billing" : null;
  if (status >= 200 && status < 300 && Number.isFinite(Number(billed)) && Number(billed) > 0) return "paid_cost";
  return null;
}
/** Pure: when a 429's back-off ends: the next 00:00 UTC for a daily quota (the text says day, daily or today), else Retry-After seconds, else 60 s. */
export function rateLimitUntil(now, said, retryAfter) {
  if (/\b(daily|day|today|per[ _-]?day|24 ?h)\b/i.test(String(said ?? ""))) return (Math.floor(now / 86_400_000) + 1) * 86_400_000;
  const ra = Number(retryAfter);
  return now + (Number.isFinite(ra) && ra > 0 ? Math.min(ra, 86_400) * 1000 : 60_000);
}
const BILLING = /billing|credit|payment|insufficient[_ ]?(funds|balance)|prepaid|paid[_ ]?plan|upgrade|subscription/i;
// platform-reports.mjs reaches this module through the rooms: the kernel call is imported when it is first used, so no
// import cycle forms.
const kernelSyscall = async (...a) => (await import("./platform-reports.mjs")).kernelSyscall(...a);
const int = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Math.round(Number(x)) : 0);
const word = (v, n = 40) => String(v ?? "").replace(/[^a-z0-9_.:-]/gi, "_").slice(0, n);

/** The router's settings from the Worker's vars and secret (the key itself never leaves the call below). */
export function modelRouterConfig(env = {}) {
  const base = String(env?.MODEL_BASE_URL || MODEL_ROUTER_DEFAULTS.base).replace(/\/+$/, "");
  return {
    base: /^https:\/\//.test(base) ? base : MODEL_ROUTER_DEFAULTS.base,
    model: String(env?.MODEL_ID || MODEL_ROUTER_DEFAULTS.model).slice(0, 80),
    has_key: Boolean(String(env?.REFLECTION_API_KEY ?? "").trim())
  };
}

let statusMemo = null; // { at, status, detail }: one kernel read per isolate per MODEL_ROUTER_STATUS_CACHE_MS
export function resetModelRouterForTests() { statusMemo = null; }

/**
 * Pure: the router's reading of a model_router.status result. "on" only for state.state "on" with state.mode "free_only";
 * "paid_capped" for on under a paid cap (never routed here); "off" for any other known state (off, off_paid, off_owner,
 * off_retention); "unknown" when the result or its state is missing or unreadable.
 */
export function readKernelStatus(result) {
  const st = result && typeof result === "object" && result.schema === "model_router.status.v1" ? result.state : undefined;
  if (!st || typeof st !== "object") return { status: "unknown", detail: st === null ? "no_state" : "unreadable" };
  const state = String(st.state ?? ""), mode = String(st.mode ?? "");
  if (state === "on" && mode === "free_only") return { status: "on", detail: null };
  if (state === "on" && mode === "paid_capped") return { status: "paid_capped", detail: "paid_capped" };
  if (["off", "off_paid", "off_owner", "off_retention"].includes(state)) return { status: "off", detail: word(`${state}:${mode}`) };
  return { status: "unknown", detail: "unreadable" };
}

/** The kernel's router status: "on", "paid_capped", "off" or "unknown" (refused, failed, unreachable or unreadable). Never throws. */
export async function routerKernelStatus(env, { now = Date.now(), fresh = false } = {}) {
  if (!fresh && statusMemo && now >= statusMemo.at && now - statusMemo.at < MODEL_ROUTER_STATUS_CACHE_MS) return statusMemo;
  const r = await kernelSyscall(env, MODEL_ROUTER_AGENT, MODEL_ROUTER_CAPABILITIES.status, {});
  const ok = r?.outcome === "succeeded" || r?.outcome === "success";
  const read = ok ? readKernelStatus(r?.result) : { status: "unknown", detail: word(`${r?.outcome ?? "failed"}:${r?.reason ?? ""}`, 80) };
  statusMemo = { at: now, ...read };
  return statusMemo;
}

/** The paid sign held in KV ({ at, reason, reported }), or null. Never throws. Shared with the live router (CL1 PR2). */
export async function readModelRouterPaid(env) { return readPaid(env); }
async function readPaid(env) {
  try { const v = JSON.parse((await env?.SIGNAL_CACHE?.get?.(MODEL_ROUTER_PAID_KEY)) || "null"); return v && Number.isFinite(Number(v.at)) ? v : null; } catch { return null; }
}

/**
 * A paid sign seen on a Beam call: routing off org-wide through the kernel's report_paid, once, and held
 * off here (KV) until the kernel's status reads "on" again. Never throws.
 */
export async function reportRouterPaidSign(env, paidSign, clock = () => Date.now()) {
  const r = await kernelSyscall(env, MODEL_ROUTER_AGENT, MODEL_ROUTER_CAPABILITIES.report_paid, { signal: paidSignalOf(paidSign) });
  const reported = r?.outcome === "succeeded" || r?.outcome === "success";
  try { await env?.SIGNAL_CACHE?.put?.(MODEL_ROUTER_PAID_KEY, JSON.stringify({ at: clock(), reason: paidSign, reported })); } catch { /* the memo below still holds this isolate */ }
  statusMemo = { at: clock(), status: "off", detail: "paid" };
  console.log("model_router_paid", JSON.stringify({ reason: paidSign, reported }));
  return reported;
}
