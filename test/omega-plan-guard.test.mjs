import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash, generateKeyPairSync } from "node:crypto";
import { validateEntryPlanBoundary, entryDecisionKey, isReentryIntent, PLAN_GUARD_BLOCKED_ACTION } from "../src/omega-plan-guard.mjs";
import { bridgeSync, writeSettings, resetOmegaBrokerSchemaForTests } from "../src/omega-broker.mjs";
import { resetLimitCouncilSchemaForTests } from "../src/limit-council.mjs";
import { M15_MS } from "../src/decision-key.mjs";

function d1() {
  const db = new DatabaseSync(":memory:");
  return {
    raw: db,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...args) { params = args.map((v) => (v === undefined ? null : v)); return stmt; },
        async run() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { results: db.prepare(sql).all(...params) }; }
      };
      return stmt;
    }
  };
}
const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
const SPKI = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const KID = createHash("sha256").update(Buffer.from(SPKI, "base64")).digest("hex").slice(0, 16);

const BAR_OPEN = Date.parse("2026-11-30T14:00:00Z");
const ISSUED = BAR_OPEN + M15_MS;
const NOW = ISSUED + 60_000;
const DEC_KEY = `OANDA:XAUUSD:15:${BAR_OPEN}`;

const EXEC = {
  connected: true, server: "TestServer", received_ms: NOW - 1000,
  executor: { name: "OmegaExecutor", version: "1.22", auto_break_even: false, trailing_stop: false },
  account: { trade_mode: "demo", currency: "USD", margin_mode: "hedging", leverage: 500, margin_free: 10_000, balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
  symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 10, bid: 3614.8, ask: 3615.0, spread_points: 20, trade_mode: "full", margin_per_lot: 820, freeze_level_points: 0 },
  positions: [], orders: []
};

const BASE_SIGNAL = {
  signal_id: DEC_KEY, side: "BUY", action: "ENTER_MARKET",
  entry: 3615.0, stop: 3605.0, tp1: 3635.0,
  entry_zone_low: 3612.0, entry_zone_high: 3618.0,
  feed_basis: 0, feed_basis_known: true,
  issued_ms: ISSUED, decided_ms: NOW - 10_000, expires_ms: ISSUED + M15_MS,
  trade_agent: "zone_pullback"
};

const OPEN_INTENT = {
  id: `open:${ISSUED}:B`, kind: "open", side: "BUY", volume: 0.05,
  entry: 3615.0, sl: 3605.0, tp: 3635.0,
  signal_issued_ms: ISSUED, decision_key: DEC_KEY, strategy: "zone_pullback", reason: "signal"
};

const SETTINGS = { enabled: true, max_signal_age_ms: 600_000, max_daily_loss_pct: 5 };

test("PG1 non-entry intents pass through untouched; valid in-zone plan authorizes order with validation metadata", () => {
  const closePass = validateEntryPlanBoundary({ intent: { id: "c:1", kind: "close", ticket: 1 }, signal: null, executor: EXEC, settings: SETTINGS, now: NOW });
  assert.deepEqual(closePass, { ok: true, validation: null });

  const openPass = validateEntryPlanBoundary({ intent: OPEN_INTENT, signal: BASE_SIGNAL, executor: EXEC, settings: SETTINGS, now: NOW });
  assert.equal(openPass.ok, true);
  assert.deepEqual(openPass.validation, {
    v: 1,
    decision_key: DEC_KEY,
    strategy: "zone_pullback",
    price_vs_zone: "in_zone",
    rr: 2,
    risk_usd: 50,
    lot: 0.05
  });
});

test("PG2 signal without written Trade Plan or invalid/mismatched levels fails closed", () => {
  const noSig = validateEntryPlanBoundary({ intent: OPEN_INTENT, signal: { side: "NONE" }, executor: EXEC, settings: SETTINGS, now: NOW });
  assert.equal(noSig.ok, false);
  assert.equal(noSig.reason, "plan_missing");

  const sideMismatch = validateEntryPlanBoundary({ intent: OPEN_INTENT, signal: { ...BASE_SIGNAL, side: "SELL" }, executor: EXEC, settings: SETTINGS, now: NOW });
  assert.equal(sideMismatch.ok, false);
  assert.equal(sideMismatch.reason, "plan_side_mismatch");

  const missingSl = validateEntryPlanBoundary({ intent: { ...OPEN_INTENT, sl: 0 }, signal: BASE_SIGNAL, executor: EXEC, settings: SETTINGS, now: NOW });
  assert.equal(missingSl.ok, false);
  assert.equal(missingSl.reason, "plan_invalid_levels");

  const wrongSide = validateEntryPlanBoundary({ intent: { ...OPEN_INTENT, sl: 3620.0 }, signal: BASE_SIGNAL, executor: EXEC, settings: SETTINGS, now: NOW });
  assert.equal(wrongSide.ok, false);
  assert.equal(wrongSide.reason, "plan_wrong_side");
});

test("PG3 out-of-zone chasing and already-passed entries are rejected without chasing", () => {
  const chasingBuy = validateEntryPlanBoundary({
    intent: OPEN_INTENT,
    signal: BASE_SIGNAL,
    executor: { ...EXEC, symbol: { ...EXEC.symbol, bid: 3619.0, ask: 3619.2 } },
    settings: SETTINGS,
    now: NOW
  });
  assert.equal(chasingBuy.ok, false);
  assert.equal(chasingBuy.reason, "plan_price_chasing");
  assert.equal(chasingBuy.facts.price_vs_zone, "chasing");

  const passedSell = validateEntryPlanBoundary({
    intent: { ...OPEN_INTENT, side: "SELL", entry: 3615.0, sl: 3625.0, tp: 3595.0 },
    signal: { ...BASE_SIGNAL, side: "SELL", entry: 3615.0, stop: 3625.0, tp1: 3595.0 },
    executor: { ...EXEC, symbol: { ...EXEC.symbol, bid: 3620.0, ask: 3620.2 } },
    settings: SETTINGS,
    now: NOW
  });
  assert.equal(passedSell.ok, false);
  assert.equal(passedSell.reason, "plan_zone_passed");

  // Resting limit inside zone remains allowed.
  const limitInZone = validateEntryPlanBoundary({
    intent: { ...OPEN_INTENT, kind: "place_limit", volume: "0.05@3614.0", entry: 3614.0, sl: 3604.0, tp: 3634.0 },
    signal: { ...BASE_SIGNAL, action: "ENTER_LIMIT" },
    executor: { ...EXEC, symbol: { ...EXEC.symbol, bid: 3619.0, ask: 3619.2 } },
    settings: SETTINGS,
    now: NOW
  });
  assert.equal(limitInZone.ok, true);
  assert.equal(limitInZone.validation.price_vs_zone, "in_zone");
});

test("PG4 stale or expired plans, bad contract specs, invalid sizing boundaries, and daily budget overruns fail closed", () => {
  const expired = validateEntryPlanBoundary({ intent: OPEN_INTENT, signal: { ...BASE_SIGNAL, expires_ms: NOW }, executor: EXEC, settings: SETTINGS, now: NOW });
  assert.deepEqual([expired.ok, expired.reason], [false, "plan_expired"]);

  const stale = validateEntryPlanBoundary({ intent: OPEN_INTENT, signal: { ...BASE_SIGNAL, decided_ms: NOW - 700_000 }, executor: EXEC, settings: SETTINGS, now: NOW });
  assert.deepEqual([stale.ok, stale.reason], [false, "plan_stale"]);

  const badSym = validateEntryPlanBoundary({ intent: OPEN_INTENT, signal: BASE_SIGNAL, executor: { ...EXEC, symbol: { ...EXEC.symbol, currency_profit: "EUR" } }, settings: SETTINGS, now: NOW });
  assert.deepEqual([badSym.ok, badSym.reason], [false, "plan_symbol_unverified"]);

  const badStep = validateEntryPlanBoundary({ intent: { ...OPEN_INTENT, volume: 0.015 }, signal: BASE_SIGNAL, executor: EXEC, settings: SETTINGS, now: NOW });
  assert.deepEqual([badStep.ok, badStep.reason], [false, "plan_sizing_invalid"]);

  const missingTick = validateEntryPlanBoundary({ intent: OPEN_INTENT, signal: BASE_SIGNAL, executor: { ...EXEC, symbol: { ...EXEC.symbol, tick_value: 0 } }, settings: SETTINGS, now: NOW });
  assert.deepEqual([missingTick.ok, missingTick.reason], [false, "plan_risk_inputs_missing"]);

  // Exact rounding boundary (0.01 step) passes while over-budget fails closed.
  const exactBudget = validateEntryPlanBoundary({
    intent: { ...OPEN_INTENT, volume: 0.5 },
    signal: BASE_SIGNAL,
    executor: EXEC,
    settings: SETTINGS,
    now: NOW
  });
  assert.equal(exactBudget.ok, true);
  assert.equal(exactBudget.validation.risk_usd, 500);

  const overBudget = validateEntryPlanBoundary({
    intent: { ...OPEN_INTENT, volume: 0.51 },
    signal: BASE_SIGNAL,
    executor: EXEC,
    settings: SETTINGS,
    now: NOW
  });
  assert.deepEqual([overBudget.ok, overBudget.reason], [false, "plan_risk_budget_exceeded"]);
});

test("PG5 bridgeSync records plan_validation on valid entries and blocks execution bypass with plan_guard_blocked", async () => {
  resetOmegaBrokerSchemaForTests(); resetLimitCouncilSchemaForTests();
  const db = d1(), store = kv();
  const env = { DB: db, SIGNAL_CACHE: store, OMEGA_ENGINE_ENABLED: "true" };
  await bridgeSync(env, { state: { ...EXEC, received_ms: NOW - 71_000 }, results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.7.1" }, { now: NOW - 70_000, signal: { side: "NONE" } });
  const ws = await writeSettings(env, { body: { enabled: true, entry_order: "market", risk_pct: 0.5, max_daily_loss_pct: 5 }, actor: "owner" }, { now: NOW - 65_000 });
  assert.equal(ws.ok, true);

  // Out-of-zone market signal (ask 3618.2 > zone.high 3618.0 with feed_basis=0) must be blocked at execution boundary.
  const blockedSync = await bridgeSync(env, {
    state: { ...EXEC, received_ms: NOW - 500, symbol: { ...EXEC.symbol, bid: 3618.0, ask: 3618.2 } },
    results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.7.1"
  }, {
    now: NOW,
    signal: { ...BASE_SIGNAL, entry: 3617.0, stop: 3607.0, tp1: 3637.0, blackout: false, kill: false, paused: false }
  });
  assert.equal(blockedSync.intents.some((x) => x.kind === "open"), false);
  const blockedEv = db.raw.prepare(`SELECT detail FROM omega_events WHERE action = '${PLAN_GUARD_BLOCKED_ACTION}' ORDER BY id DESC LIMIT 1`).get();
  assert.ok(blockedEv);
  const bDetail = JSON.parse(blockedEv.detail);
  assert.equal(bDetail.reason, "plan_price_chasing");
  assert.equal(bDetail.decision_key, DEC_KEY);

  // In-zone signal authorizes open intent with plan_validation stamp.
  const newIssued = ISSUED + M15_MS;
  const newDecKey = `OANDA:XAUUSD:15:${ISSUED}`;
  const validSync = await bridgeSync(env, {
    state: { ...EXEC, received_ms: NOW + M15_MS - 500 },
    results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.7.1"
  }, {
    now: NOW + M15_MS,
    signal: {
      ...BASE_SIGNAL,
      signal_id: newDecKey,
      issued_ms: newIssued,
      decided_ms: NOW + M15_MS - 10_000,
      expires_ms: newIssued + M15_MS,
      blackout: false, kill: false, paused: false
    }
  });
  const okIntent = validSync.intents.find((x) => x.kind === "open");
  assert.ok(okIntent);
  assert.equal(okIntent.plan_validation.decision_key, newDecKey);
  assert.equal(okIntent.plan_validation.price_vs_zone, "in_zone");
});

test("PG6 omega-hitl queue refuses direct entry intents (defense in depth)", async () => {
  const { readFileSync } = await import("node:fs");
  const hitlSrc = readFileSync(new URL("../src/omega-hitl.mjs", import.meta.url), "utf8");
  assert.match(hitlSrc, /intent\?\.kind === "open" \|\| intent\?\.kind === "place_limit"/);
});

test("PG7 (VAL1 B) an unknown feed basis skips the zone checks only: no feed-scale zone held against broker prices", () => {
  // The signal says basis unknown (src/ea-signal.mjs sends feed_basis 0 then). The broker trades 20 above the feed, so a
  // zone at basis 0 would read the ask as chasing; with the basis unknown the zone is not checked at all.
  const unknown = { ...BASE_SIGNAL, feed_basis: 0, feed_basis_known: false };
  const brokerAbove = { ...EXEC, symbol: { ...EXEC.symbol, bid: 3634.8, ask: 3635.0 } };
  const intent = { ...OPEN_INTENT, entry: 3635.0, sl: 3625.0, tp: 3655.0 };
  const r = validateEntryPlanBoundary({ intent, signal: unknown, executor: brokerAbove, settings: SETTINGS, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.validation.price_vs_zone, "basis_unknown");
  // A missing basis value with the flag still true is treated the same.
  const noValue = validateEntryPlanBoundary({ intent, signal: { ...BASE_SIGNAL, feed_basis: null }, executor: brokerAbove, settings: SETTINGS, now: NOW });
  assert.equal(noValue.validation.price_vs_zone, "basis_unknown");
  // The other checks still run: wrong-side levels and a budget overrun are still refused.
  assert.equal(validateEntryPlanBoundary({ intent: { ...intent, sl: 3640.0 }, signal: unknown, executor: brokerAbove, settings: SETTINGS, now: NOW }).reason, "plan_wrong_side");
  assert.equal(validateEntryPlanBoundary({ intent: { ...intent, volume: 50 }, signal: unknown, executor: brokerAbove, settings: SETTINGS, now: NOW }).reason, "plan_risk_budget_exceeded");
  // With the basis known, the same prices are chasing (the zone check is unchanged).
  assert.equal(validateEntryPlanBoundary({ intent, signal: BASE_SIGNAL, executor: brokerAbove, settings: SETTINGS, now: NOW }).reason, "plan_price_chasing");
});

test("PG8 (VAL1 D) a re-entry intent keeps the original trade's decision_key, never the newer signal's", () => {
  const ORIG_ISSUED = ISSUED - 4 * M15_MS; // the original trade's bar, an hour before the signal now in force
  const ORIG_KEY = `OANDA:XAUUSD:15:${ORIG_ISSUED - M15_MS}`;
  const re = { id: `re:${ORIG_ISSUED}:42`, kind: "open", side: "BUY", volume: 0.01, entry: 3615.0, sl: 3610.0, tp: 3635.0, signal_issued_ms: ORIG_ISSUED, reason: "pm_reentry", stop_source: "reentry_1m" };
  assert.equal(isReentryIntent(re), true);
  assert.equal(isReentryIntent({ ...re, id: "x", reason: "signal", stop_source: null }), false);
  assert.equal(isReentryIntent({ id: `re:${ORIG_ISSUED}:42` }), true, "the id alone marks it");
  assert.equal(entryDecisionKey(re, BASE_SIGNAL), ORIG_KEY, "the original trade's decision");
  assert.notEqual(entryDecisionKey(re, BASE_SIGNAL), BASE_SIGNAL.signal_id);
  // Any other entry: the signal in force, else its own signal_issued_ms.
  assert.equal(entryDecisionKey(OPEN_INTENT, BASE_SIGNAL), DEC_KEY);
  assert.equal(entryDecisionKey(OPEN_INTENT, null), DEC_KEY);
  // The guard's validation carries the same key for the re-entry.
  const g = validateEntryPlanBoundary({ intent: re, signal: BASE_SIGNAL, executor: EXEC, settings: SETTINGS, now: NOW });
  assert.equal(g.ok, true);
  assert.equal(g.validation.decision_key, ORIG_KEY);
});
