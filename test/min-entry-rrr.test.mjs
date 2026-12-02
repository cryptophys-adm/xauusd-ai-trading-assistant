// RRR-1 (owner 2026-12-02, relayed: "kedepannya entry hanya akan dilakukan omega, jika dan hanya jika RRR > 2.0"):
// a new Omega entry opens only when its reward to risk, net of the SL-D3 round-trip costs, is above the setting
// min_entry_rrr. Off (null, the default) is today's engine byte for byte.
import test from "node:test";
import assert from "node:assert/strict";
import { planIntents, settingsFrom, netEntryRrr, minEntryRrrBlock, OMEGA_DEFAULTS, openId } from "../src/omega-engine.mjs";
import { replayOmega4, eraSwitches, ERA_SWITCHES } from "../src/ledger-omega4.mjs";
import { positionCostPx } from "../src/profit-lock-gate.mjs";
import { handInputs, replayScenarios } from "./fixtures/omega-market-path.mjs";

const SYM = { point: 0.01, digits: 2, spread_points: 20, contract_size: 100 };
const OFF = { ...OMEGA_DEFAULTS, be_commission_per_lot: 0, be_slippage_points: 0 };
const r2 = (x) => Math.round(x * 100) / 100;

test("RRR-1 the net RRR: (reward - costs) / (risk + costs); the costs are SL-D3's; gross is the costs at 0", () => {
  // Defaults on a 0.20 spread: 0.20 + 0.07 + 0.16 = 0.43.
  assert.equal(r2(positionCostPx(SYM, OMEGA_DEFAULTS, null)), 0.43);
  assert.equal(netEntryRrr({ entry: 4100, sl: 4095, tp: 4110, costPx: 0 }), 2);
  assert.equal(r2(netEntryRrr({ entry: 4100, sl: 4095, tp: 4110, costPx: 0.43 })), 1.76, "(10 - 0.43) / (5 + 0.43)");
  // SELL is symmetric.
  assert.equal(r2(netEntryRrr({ entry: 4100, sl: 4105, tp: 4090, costPx: 0.43 })), 1.76);
  assert.equal(netEntryRrr({ entry: 4100, sl: 4095, tp: null, costPx: 0 }), null);
});

test("RRR-2 the boundary is strict: net 2.00 against 2 is blocked, 2.01 opens; net, not gross", () => {
  const S = { ...OMEGA_DEFAULTS, min_entry_rrr: 2 };
  // No spread and costs 0/0: the net RRR is the gross one.
  const SYM0 = { ...SYM, spread_points: 0 };
  assert.deepEqual(minEntryRrrBlock({ ...OFF, min_entry_rrr: 2 }, SYM0, { entry: 4100, sl: 4095, tp: 4110 }), { code: "rrr_below_min", detail: "net RRR 2.00, more than 2.00 needed" });
  assert.equal(minEntryRrrBlock({ ...OFF, min_entry_rrr: 2 }, SYM0, { entry: 4100, sl: 4095, tp: 4110.05 }), null, "2.01");
  // Costs 0/0 with a live spread (Codex P2 on #804, orchestrator (b)): the spread is never optional, the gate keeps it.
  // (10 - 0.2) / (5 + 0.2) = 1.88; exactly 2.00 needs a reward of 10.6; 10.66 is 2.01.
  assert.equal(minEntryRrrBlock({ ...OFF, min_entry_rrr: 2 }, SYM, { entry: 4100, sl: 4095, tp: 4110 })?.detail, "net RRR 1.88, more than 2.00 needed");
  assert.equal(minEntryRrrBlock({ ...OFF, min_entry_rrr: 2 }, SYM, { entry: 4100, sl: 4095, tp: 4110.6 })?.detail, "net RRR 2.00, more than 2.00 needed");
  assert.equal(minEntryRrrBlock({ ...OFF, min_entry_rrr: 2 }, SYM, { entry: 4100, sl: 4095, tp: 4110.66 }), null, "2.01 with the spread");
  // The costs above the spread still count when they are larger: the default 0.43 wins over the 0.20 spread.
  assert.equal(r2(Math.max(positionCostPx(SYM, OMEGA_DEFAULTS, null), 0.2)), 0.43);
  // With the default costs (0.43): exactly 2.00 net needs a reward of 10 + 3 x 0.43 = 11.29.
  assert.equal(minEntryRrrBlock(S, SYM, { entry: 4100, sl: 4095, tp: 4111.29 })?.code, "rrr_below_min");
  assert.equal(minEntryRrrBlock(S, SYM, { entry: 4100, sl: 4095, tp: 4111.34 }), null, "(11.34 - 0.43) / 5.43 = 2.009");
  // Gross 2.2 is net 1.95 with the costs: blocked.
  assert.equal(minEntryRrrBlock(S, SYM, { entry: 4100, sl: 4095, tp: 4111 })?.detail, "net RRR 1.95, more than 2.00 needed");
  // Off: never a block, whatever the RRR.
  assert.equal(minEntryRrrBlock(OMEGA_DEFAULTS, SYM, { entry: 4100, sl: 4095, tp: 4100.5 }), null);
  // Unmeasurable while on: blocked (fail closed), the detail says so.
  assert.equal(minEntryRrrBlock(S, SYM, { entry: 4100, sl: 4095, tp: null })?.detail, "net RRR unknown, 2.00 needed");
});

test("RRR-3 the setting: off by default, null turns it off, 1..10 otherwise; an era switch only when set", () => {
  assert.equal(OMEGA_DEFAULTS.min_entry_rrr, null);
  assert.equal(settingsFrom({ min_entry_rrr: 2 }).settings.min_entry_rrr, 2);
  assert.equal(settingsFrom({ min_entry_rrr: null }, { ...OMEGA_DEFAULTS, min_entry_rrr: 2 }).settings.min_entry_rrr, null);
  assert.equal(settingsFrom({}, { ...OMEGA_DEFAULTS, min_entry_rrr: 2.5 }).settings.min_entry_rrr, 2.5, "kept when not sent");
  for (const bad of [0.5, 11, "2", -1]) assert.match(settingsFrom({ min_entry_rrr: bad }).error, /min_entry_rrr must be null \(off\) or a number from 1 to 10/);
  assert.ok(ERA_SWITCHES.includes("min_entry_rrr"));
  assert.deepEqual(eraSwitches(OMEGA_DEFAULTS), []);
  assert.deepEqual(eraSwitches({ ...OMEGA_DEFAULTS, min_entry_rrr: 2 }), ["min_entry_rrr=2"]);
});

test("RRR-4 planIntents: off is byte for byte today's plan over every hand input; on blocks with rrr_below_min, in every mode", () => {
  for (const [name, input] of handInputs()) {
    assert.deepEqual(planIntents({ ...input, settings: { ...input.settings, min_entry_rrr: null } }), planIntents(input), name);
  }
  const open = new Map(handInputs()).get("open");
  // The fixture's BUY: entry 4101.2, stop 4096.2, TP1 4111.2 (gross 2.00, net 1.76 with the default costs).
  const kinds = (r) => r.intents.map((i) => i.kind);
  assert.ok(kinds(planIntents({ ...open, settings: { ...open.settings, min_entry_rrr: 1.5 } })).includes("open"), "1.76 > 1.5 opens");
  for (const mode of ["scalp", "intraday", "swing", "range"]) {
    const r = planIntents({ ...open, signal: { ...open.signal, trading_mode: mode }, settings: { ...open.settings, min_entry_rrr: 2 } });
    assert.equal(kinds(r).includes("open"), false, mode);
    assert.deepEqual(r.notes.find((n) => n.code === "rrr_below_min"), { code: "rrr_below_min", detail: "net RRR 1.76, more than 2.00 needed" }, mode);
  }
  // Costs 0/0: the spread still counts (the fixture's 0.20): (10 - 0.2) / (5 + 0.2) = 1.88, so 1.99 blocks and 1.85 opens.
  assert.equal(kinds(planIntents({ ...open, settings: { ...open.settings, ...OFF, enabled: true, min_entry_rrr: 2 } })).includes("open"), false);
  const zero = planIntents({ ...open, settings: { ...open.settings, be_commission_per_lot: 0, be_slippage_points: 0, min_entry_rrr: 1.99 } });
  assert.equal(kinds(zero).includes("open"), false);
  assert.equal(zero.notes.find((n) => n.code === "rrr_below_min")?.detail, "net RRR 1.88, more than 1.99 needed");
  assert.ok(kinds(planIntents({ ...open, settings: { ...open.settings, be_commission_per_lot: 0, be_slippage_points: 0, min_entry_rrr: 1.85 } })).includes("open"));
});

test("RRR-5 a limit entry is gated the same way (the council's place_limit included)", () => {
  const ISSUED = Date.parse("2026-11-20T11:00:00Z"), NOW = ISSUED + 5 * 60_000;
  const signal = {
    side: "BUY", action: "ENTER_LIMIT", entry: 4100, stop: 4095, tp1: 4110, issued_ms: ISSUED, decided_ms: ISSUED + 60_000, expires_ms: ISSUED + 15 * 60_000, blackout: false, kill: false, paused: false,
    feed_basis: 0.2, feed_basis_known: true, key_levels: "4099.8:4100.1,4100.3:4100.6", power: 0.4, power_ms: ISSUED,
    quorum_long_share: 0.7, quorum_short_share: 0.2, veto_long: false, veto_short: false, trading_mode: "intraday", trade_agent: "zone_pullback"
  };
  const executor = {
    connected: true, received_ms: NOW - 2_000, executor: { version: "1.21" },
    account: { trade_mode: "demo", currency: "USD", margin_mode: "hedging", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 4101, ask: 4101.2, spread_points: 20 },
    positions: [], orders: []
  };
  const entryCouncil = { id: openId(ISSUED, "BUY"), status: "answered", choice: "place_limit", rule: "test", reason: "the test's answer" };
  const plan = (min) => planIntents({ signal, control: { mode: "active" }, settings: { ...OMEGA_DEFAULTS, enabled: true, tp_ladder: false, entry_order: "limit", min_entry_rrr: min }, executor, now: NOW, engineEnabled: true, entryCouncil });
  assert.deepEqual(plan(null), plan(undefined), "off");
  assert.ok(plan(1.5).intents.some((i) => i.kind === "place_limit"));
  const r = plan(2);
  assert.equal(r.intents.some((i) => i.kind === "place_limit" || i.kind === "open"), false);
  assert.equal(r.notes.find((n) => n.code === "rrr_below_min")?.detail, "net RRR 1.76, more than 2.00 needed");
});

test("RRR-6 v4 replays the same gate: off is today's replay byte for byte; on, no entry that live would not make", () => {
  for (const s of replayScenarios()) {
    const base = replayOmega4(s.opts);
    assert.deepEqual(replayOmega4({ ...s.opts, settings: { ...s.opts.settings, min_entry_rrr: null } }), base, `${s.name} off`);
    const gated = replayOmega4({ ...s.opts, settings: { ...s.opts.settings, min_entry_rrr: 10 } });
    // Every scenario's plans have a gross RRR far under 10: nothing opens, every decision skipped by the gate.
    const rows = Object.values(gated.records);
    assert.equal(rows.filter((r) => r.omega4_status === "filled" || r.omega4_status === "closed" || r.omega4_status === "open").length, 0, s.name);
    // Under a threshold no plan misses (1, the minimum), the replay is unchanged: the gate only removes entries.
    assert.deepEqual(replayOmega4({ ...s.opts, settings: { ...s.opts.settings, min_entry_rrr: 1 } }).records, base.records, `${s.name} at 1`);
  }
});

test("RRR-7 resting Omega limits: deleted (rrr_below_min) when they fail the gate, at the cost they were placed with; nothing while null; never a position or another source's order", () => {
  const ISSUED = Date.parse("2026-11-20T11:00:00Z"), NOW = ISSUED + 5 * 60_000;
  const signal = {
    side: "BUY", action: "ENTER_LIMIT", entry: 4100, stop: 4095, tp1: 4110, issued_ms: ISSUED, decided_ms: ISSUED + 60_000, expires_ms: ISSUED + 15 * 60_000, blackout: false, kill: false, paused: false,
    feed_basis: 0.2, feed_basis_known: true, key_levels: "4099.8:4100.1,4100.3:4100.6", power: 0.4, power_ms: ISSUED,
    quorum_long_share: 0.7, quorum_short_share: 0.2, veto_long: false, veto_short: false, trading_mode: "intraday", trade_agent: "zone_pullback"
  };
  // An Omega limit (net 1.76 at the default costs), a non-Omega limit with the same geometry, and an open position.
  const omegaOrder = { ticket: 777, symbol: "XAUUSD", type: "BUY_LIMIT", volume_initial: 0.1, volume_current: 0.1, price_open: 4100, sl: 4095, tp: 4110, magic: 920200, source: "omega" };
  const manualOrder = { ...omegaOrder, ticket: 888, magic: 0, source: "manual" };
  const position = { ticket: 999, symbol: "XAUUSD", side: "BUY", volume: 0.1, open_price: 4090, sl: 4085, tp: 4092, source: "omega", magic: 920200 };
  const executor = (orders, positions = []) => ({
    connected: true, received_ms: NOW - 2_000, executor: { version: "1.21" },
    account: { trade_mode: "demo", currency: "USD", margin_mode: "hedging", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 4101, ask: 4101.2, spread_points: 20 },
    positions, orders
  });
  const plan = (min, { orders = [omegaOrder, manualOrder], positions = [position], meta = {}, spread = 20 } = {}) => {
    const ex = executor(orders, positions); ex.symbol.spread_points = spread;
    return planIntents({ signal, control: { mode: "active" }, settings: { ...OMEGA_DEFAULTS, enabled: true, tp_ladder: false, entry_order: "limit", min_entry_rrr: min }, executor: ex, now: NOW, engineEnabled: true, pendingMeta: meta });
  };
  const deletes = (r) => r.intents.filter((i) => i.kind === "delete_order");
  // Null: no rrr delete for any Omega limit, byte for byte today's plan (no min_entry_rrr key at all).
  const off = plan(null);
  assert.equal(deletes(off).some((d) => d.reason === "rrr_below_min"), false);
  assert.deepEqual(off, planIntents({ signal, control: { mode: "active" }, settings: { ...OMEGA_DEFAULTS, enabled: true, tp_ladder: false, entry_order: "limit" }, executor: executor([omegaOrder, manualOrder], [position]), now: NOW, engineEnabled: true, pendingMeta: {} }));
  // On at 2: the Omega limit (1.76) is deleted with rrr_below_min; the manual order and the position are untouched.
  const on = plan(2);
  const d = deletes(on).filter((x) => x.reason === "rrr_below_min");
  assert.deepEqual(d.map((x) => x.ticket), [777]);
  assert.equal(on.intents.some((i) => i.ticket === 888), false, "never another source's order");
  // The position's own management (here its TP1 scale-out) is the same with the gate on as off: the gate never touches it.
  const of999 = (r) => r.intents.filter((i) => i.ticket === 999);
  assert.ok(of999(off).length > 0);
  assert.deepEqual(of999(on), of999(off), "never a position");
  assert.match(on.notes.find((n) => n.code === "pending_deleted")?.detail ?? "", /rrr_below_min: #777 net RRR 1\.76, more than 2\.00 needed/);
  // On at 1.5: it passes and stays.
  assert.equal(deletes(plan(1.5)).some((x) => x.reason === "rrr_below_min"), false);
  // Placed under the gate: an order that passed at its stored cost is not deleted on the next sync, even when the spread
  // has widened since (its stored rrr_cost_px is what it is checked at; no churn on spread jitter).
  const wide = { ...omegaOrder, tp: 4111.2 }; // (11.2 - 0.43) / 5.43 = 1.98 at the stored cost
  const rrrDel = (r) => deletes(r).filter((x) => x.reason === "rrr_below_min").map((x) => x.ticket);
  assert.deepEqual(rrrDel(plan(1.95, { orders: [wide], meta: { 777: { rrr_cost_px: 0.43 } } })), [], "passes at its stored cost");
  assert.deepEqual(rrrDel(plan(1.95, { orders: [wide], meta: { 777: { rrr_cost_px: 0.43 } }, spread: 120 })), [], "a wider live spread does not churn it");
  // Without a stored cost (placed while the gate was off) it is checked at today's: the 1.20 spread now costs too much.
  assert.deepEqual(rrrDel(plan(1.95, { orders: [wide], spread: 120 })), [777]);
});

test("RRR-8 a limit placed under the gate records the cost it passed at (rrr_cost_px); off records nothing", () => {
  const ISSUED = Date.parse("2026-11-20T11:00:00Z"), NOW = ISSUED + 5 * 60_000;
  const signal = {
    side: "BUY", action: "ENTER_LIMIT", entry: 4100, stop: 4095, tp1: 4110, issued_ms: ISSUED, decided_ms: ISSUED + 60_000, expires_ms: ISSUED + 15 * 60_000, blackout: false, kill: false, paused: false,
    feed_basis: 0.2, feed_basis_known: true, key_levels: "4099.8:4100.1,4100.3:4100.6", power: 0.4, power_ms: ISSUED,
    quorum_long_share: 0.7, quorum_short_share: 0.2, veto_long: false, veto_short: false, trading_mode: "intraday", trade_agent: "zone_pullback"
  };
  const executor = {
    connected: true, received_ms: NOW - 2_000, executor: { version: "1.21" },
    account: { trade_mode: "demo", currency: "USD", margin_mode: "hedging", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 4101, ask: 4101.2, spread_points: 20 },
    positions: [], orders: []
  };
  const entryCouncil = { id: openId(ISSUED, "BUY"), status: "answered", choice: "place_limit", rule: "test", reason: "the test's answer" };
  const place = (min) => planIntents({ signal, control: { mode: "active" }, settings: { ...OMEGA_DEFAULTS, enabled: true, tp_ladder: false, entry_order: "limit", min_entry_rrr: min }, executor, now: NOW, engineEnabled: true, entryCouncil }).intents.find((i) => i.kind === "place_limit");
  assert.equal(place(1.5).rrr_cost_px, 0.43);
  assert.equal("rrr_cost_px" in place(null), false);
});
