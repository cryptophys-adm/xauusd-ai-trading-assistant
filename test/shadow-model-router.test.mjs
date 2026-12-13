// The Beam helpers in src/model-router.mjs that the live provider router (src/provider-router.mjs, CL1 PR2) uses: the
// endpoint config, the kernel's model_router.status read (60 s cache), the paid-sign rule and its org-wide report, and
// the 429 back-off. SB1, the shadow model router (the news comparison on Beam, FS1 SHADOW_MODEL_ROUTER), was terminated
// with every model-calling shadow (owner 2026-12-13: "yg diterminate semua shadow yang menggunakan Ai Worker"); its
// tests left with it. No test reaches the network.
import test from "node:test";
import assert from "node:assert/strict";
import * as router from "../src/model-router.mjs";
import {
  modelRouterConfig, routerKernelStatus, readKernelStatus, readModelRouterPaid, reportRouterPaidSign, resetModelRouterForTests,
  paidSignalOf, paidSignOf, rateLimitUntil, MODEL_ROUTER_DEFAULTS, MODEL_ROUTER_AGENT, MODEL_ROUTER_CAPABILITIES, MODEL_ROUTER_PAID_KEY,
  MODEL_ROUTER_STATUS_CACHE_MS
} from "../src/model-router.mjs";
import { switchByKey } from "../src/feature-switches.mjs";

const NIGHT = Date.parse("2026-11-25T21:10:00Z");

function kv() {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, v); } };
}
/** A model_router.status result as the kernel returns it (control-plane-shared/src/model-router.ts modelRouterStatus, 982971c). */
const statusResult = (state = "on", mode = "free_only") => ({
  schema: "model_router.status.v1", available: state !== null, system: "cryptophys", provider: "reflection", model: "Beam-1.0-501B-A23B", tasks: ["shadow"],
  configured: { var_on: false, key_present: false, base_url_valid: true },
  state: state === null ? null : { state, mode, paid_cap_usd: mode === "paid_capped" ? 5 : null, spent_usd: 0, updated_by: "agent:test", updated_at: "2026-11-25T20:00:00Z", reason: null },
  effective: "disabled", health: null, limits: {}, today: { day: "2026-11-25", requests: 0, in_tokens: 0, out_tokens: 0, this_minute: 0 }, ledger: [], fallbacks: {}, generated_at: "2026-11-25T21:10:00Z"
});
/** report_paid as the kernel checks it (syscall.ts reportModelRouterPaid): only { signal }, one of the five; anything else fails. */
function reportPaidAnswer(payload) {
  const extra = Object.keys(payload ?? {}).filter((k) => k !== "signal");
  if (extra.length || !["http_402", "billing_error", "cost_field", "plan_change", "reported"].includes(payload?.signal)) return { outcome: "failed", reason: "model_router_report_invalid" };
  return { outcome: "succeeded", capability: "model_router.report_paid", tier: 2, decision_id: "d1", result: { changed: true } };
}
function kernel(status = () => ({ outcome: "succeeded", result: statusResult() }), report = reportPaidAnswer) {
  const calls = [];
  return { calls, async syscall(agent, capability, payload) { calls.push({ agent, capability, payload }); return capability === MODEL_ROUTER_CAPABILITIES.status ? status() : report(payload); } };
}
async function quiet(fn) {
  const keep = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = keep; }
}

test("SB1 terminated 2026-12-13: the shadow router, its counters and its switch are gone; the live router's helpers stay", () => {
  for (const name of ["routeShadowCall", "shadowModelRouterMode", "routerCounters", "routerLimitReached", "readRouterEvents", "MODEL_ROUTER_LIMITS"]) {
    assert.equal(name in router, false, `${name} left with SB1`);
  }
  assert.equal(switchByKey("SHADOW_MODEL_ROUTER"), null);
});

test("MR-1 the config: Reflection's endpoint and Beam by default, https only, the key's presence and never its value", () => {
  assert.deepEqual(modelRouterConfig({}), { base: MODEL_ROUTER_DEFAULTS.base, model: MODEL_ROUTER_DEFAULTS.model, has_key: false });
  assert.deepEqual(modelRouterConfig({ MODEL_BASE_URL: "https://beam.example/v1///", MODEL_ID: "m", REFLECTION_API_KEY: "test-key-not-real" }), { base: "https://beam.example/v1", model: "m", has_key: true });
  assert.equal(modelRouterConfig({ MODEL_BASE_URL: "http://plain.example" }).base, MODEL_ROUTER_DEFAULTS.base);
  assert.equal(modelRouterConfig({ REFLECTION_API_KEY: "  " }).has_key, false);
});

test("MR-2 model_router.status: only state on with mode free_only routes; paid_capped, off_* and a null state never do; effective is not read", () => {
  assert.deepEqual(readKernelStatus(statusResult("on", "free_only")), { status: "on", detail: null });
  assert.equal(statusResult("on", "free_only").effective, "disabled", "the kernel's own var and key say disabled: ignored");
  assert.equal(readKernelStatus(statusResult("on", "paid_capped")).status, "paid_capped");
  for (const st of ["off", "off_paid", "off_owner", "off_retention"]) assert.equal(readKernelStatus(statusResult(st, "free_only")).status, "off", st);
  assert.deepEqual(readKernelStatus(statusResult(null)), { status: "unknown", detail: "no_state" });
  for (const bad of [null, undefined, {}, { status: "on" }, { schema: "model_router.status.v1", state: "on" }, { ...statusResult(), schema: "other" }, { ...statusResult(), state: { state: "on", mode: "free" } }])
    assert.equal(readKernelStatus(bad).status, "unknown", JSON.stringify(bad));
});

test("MR-3 the kernel read: called as xauusd-model-router; refused, failed, unreachable or no binding is unknown; one read per 60 s", async () => {
  for (const [want, status] of [
    ["off", () => ({ outcome: "succeeded", result: statusResult("off_paid") })],
    ["paid_capped", () => ({ outcome: "succeeded", result: statusResult("on", "paid_capped") })],
    ["unknown", () => ({ outcome: "denied", reason: "capability_not_granted" })],
    ["unknown", () => ({ outcome: "failed", reason: "unknown_capability" })],
    ["unknown", () => { throw new Error("rpc down"); }],
    ["unknown", () => ({ outcome: "succeeded" })]
  ]) {
    resetModelRouterForTests();
    assert.equal((await routerKernelStatus({ AGENTS: kernel(status) }, { now: NIGHT })).status, want);
  }
  resetModelRouterForTests();
  assert.equal((await routerKernelStatus({}, { now: NIGHT })).status, "unknown", "no AGENTS binding");
  assert.equal(MODEL_ROUTER_STATUS_CACHE_MS, 60_000);
  resetModelRouterForTests();
  let state = "off_paid";
  const AGENTS = kernel(() => ({ outcome: "succeeded", result: statusResult(state) }));
  const env = { AGENTS };
  assert.equal((await routerKernelStatus(env, { now: NIGHT })).status, "off");
  state = "on";
  assert.equal((await routerKernelStatus(env, { now: NIGHT + 59_000 })).status, "off", "inside the cache");
  assert.equal((await routerKernelStatus(env, { now: NIGHT + 60_000 })).status, "on");
  assert.equal((await routerKernelStatus(env, { now: NIGHT + 60_001, fresh: true })).status, "on");
  assert.deepEqual(AGENTS.calls.map((c) => [c.agent, c.capability]), Array(3).fill([MODEL_ROUTER_AGENT, MODEL_ROUTER_CAPABILITIES.status]));
});

test("MR-4 report_paid sends { signal } only, mapped from the paid reason; the KV hold says whether it landed; routing reads off after it", async () => {
  assert.deepEqual(["paid_402", "paid_billing", "paid_cost", "paid_plan", "anything"].map(paidSignalOf), ["http_402", "billing_error", "cost_field", "plan_change", "reported"]);
  resetModelRouterForTests();
  const env = { AGENTS: kernel(), SIGNAL_CACHE: kv() };
  assert.equal(await readModelRouterPaid(env), null);
  assert.equal(await quiet(() => reportRouterPaidSign(env, "paid_402", () => NIGHT)), true);
  const [sent] = env.AGENTS.calls;
  assert.deepEqual([sent.agent, sent.capability, sent.payload], [MODEL_ROUTER_AGENT, MODEL_ROUTER_CAPABILITIES.report_paid, { signal: "http_402" }]);
  assert.deepEqual(await readModelRouterPaid(env), { at: NIGHT, reason: "paid_402", reported: true });
  assert.deepEqual(JSON.parse(env.SIGNAL_CACHE.m.get(MODEL_ROUTER_PAID_KEY)), { at: NIGHT, reason: "paid_402", reported: true });
  assert.equal((await routerKernelStatus(env, { now: NIGHT + 1 })).status, "off", "held off in this isolate until the next kernel read");
  // A kernel that refuses the report: stored as not reported.
  resetModelRouterForTests();
  const refused = { AGENTS: kernel(undefined, () => ({ outcome: "failed", reason: "model_router_report_invalid" })), SIGNAL_CACHE: kv() };
  assert.equal(await quiet(() => reportRouterPaidSign(refused, "paid_billing", () => NIGHT)), false);
  assert.equal((await readModelRouterPaid(refused)).reported, false);
  // Unreadable KV: null, never a throw.
  assert.equal(await readModelRouterPaid({ SIGNAL_CACHE: { get: async () => "{not json" } }), null);
  assert.equal(await readModelRouterPaid({ SIGNAL_CACHE: { get: async () => { throw new Error("kv down"); } } }), null);
});

test("MR-5 a 429 is a rate limit whatever its text (never a paid sign); billing text counts only on another 4xx; the back-off", () => {
  // Pure order (the platform's AIR1 B1).
  assert.equal(paidSignOf(429, "insufficient_quota upgrade your plan for higher limits", 0), null);
  assert.equal(paidSignOf(429, "out of credits", 0.5), null);
  assert.equal(paidSignOf(403, "billing: your credit balance is too low", 0), "paid_billing");
  assert.equal(paidSignOf(403, "forbidden", 0), null);
  assert.equal(paidSignOf(503, "billing service unavailable", 0), null);
  assert.equal(paidSignOf(402, "", 0), "paid_402");
  assert.equal(paidSignOf(200, "", 0.001), "paid_cost");
  assert.equal(paidSignOf(200, "", 0), null);
  assert.equal(paidSignOf(500, "", 0.5), null, "a cost counts only on a 2xx");
  // Back-off: a daily quota to the next 00:00 UTC; else Retry-After; else 60 s.
  assert.equal(rateLimitUntil(NIGHT, "daily request limit reached, upgrade your plan", null), Date.parse("2026-11-26T00:00:00Z"));
  assert.equal(rateLimitUntil(NIGHT, "too many requests", "30"), NIGHT + 30_000);
  assert.equal(rateLimitUntil(NIGHT, "too many requests", null), NIGHT + 60_000);
});
