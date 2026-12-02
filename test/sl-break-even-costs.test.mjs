// SL-D3 (owner 2026-12-02, xauusd#756/#734: "setuju era baru SL-D3"): every break-even stop clears the round-trip costs
// (spread + commission + slippage), never the raw entry; both cost settings at 0 is the owner's rollback to the engine
// before it, byte for byte. SL-D4: the defaults that are off stay off (Omega's and the EA's). Synthetic prices only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { roundTripCostPx, positionCostPx, ceilToPoint, gateBreakEven, BE_COMMISSION_PER_LOT, BE_SLIPPAGE_POINTS, BE_COMMISSION_LOT_OZ } from "../src/profit-lock-gate.mjs";
import { manageIntents, settingsFrom, OMEGA_DEFAULTS } from "../src/omega-engine.mjs";
import { positionFacts, positionAction } from "../src/position-manager.mjs";
import { fastProtect } from "../src/pm-fast.mjs";
import { toUsd, executorFrom } from "../src/omega-broker.mjs";
import { engineBehaviourSource } from "./fixtures/engine-behaviour.mjs";
import { OMEGA4_SIM } from "../src/ledger-omega4.mjs";
import { fastCases, fastReplayScenarios } from "./fixtures/pm-fast.mjs";
import { replayOmega4, eraSwitches, nextEra } from "../src/ledger-omega4.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const r2 = (v) => Math.round(v * 100) / 100;
const sym = (bid, extra = {}) => ({ bid, ask: r2(bid + 0.2), point: 0.01, digits: 2, spread_points: 20, stops_level_points: 0, tick_size: 0.01, tick_value: 1, contract_size: 100, atr_value: 6.5, ...extra });
const pos = (over = {}) => ({ ticket: 7, side: "BUY", open_price: 4000, sl: 3990, tp: 4030, volume: 0.1, intent_id: "open:1:B", magic: 920200, source: "omega", ...over });
const ZERO = { be_commission_per_lot: 0, be_slippage_points: 0 };
const SLIP100 = { be_slippage_points: 100 };
const stops = (out) => out.filter((i) => /^modify_sl/.test(i.kind)).map((i) => [i.reason, i.sl]);

test("SLD3-1 the round-trip costs: spread + commission (USD per 100-oz lot ÷ 100) + 2 x slippage per side x point; the position's own commission when reported", () => {
  assert.equal(BE_COMMISSION_PER_LOT, 7);
  assert.equal(BE_SLIPPAGE_POINTS, 8);
  assert.equal(BE_COMMISSION_LOT_OZ, 100);
  // 0.20 spread + 7 / 100 = 0.07 + 8 x 0.01 per side x 2 sides = 0.16 (the cost model's xauusd_realistic_v1 slippage is per side).
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 100 })), 0.43);
  // The setting is per standard 100-oz lot whatever the symbol's lot: a 1-oz contract pays the same 0.07 in price.
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 1 })), 0.43);
  // The position's own commission (one side, USD) x 2 ÷ its lots ÷ its contract: -3.5 on 1 lot of 100 oz = 0.07.
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 100, positionCommission: -3.5, lots: 1 })), 0.43);
  // -0.6 on 0.1 lot of 100 oz: 1.2 / 0.1 / 100 = 0.12, whatever the setting says: 0.20 + 0.12 + 0.16.
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 100, commissionPerLot: 0, positionCommission: -0.6, lots: 0.1 })), 0.48);
  // A zero or missing commission on the position falls back to the setting (the bridge sends none today).
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 100, positionCommission: 0, lots: 1 })), 0.43);
  // Invalid settings take the defaults; the slippage scales with the symbol's point.
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, commissionPerLot: -1, slippagePoints: Number.NaN })), 0.43);
  assert.equal(r2(roundTripCostPx({ spread: 0.02, point: 0.001, contractSize: 100, commissionPerLot: 7, slippagePoints: 8 })), r2(0.02 + 0.07 + 2 * 0.008));
});

test("SLD3-2 positionCostPx from the symbol and the settings; both settings at 0 is 0 (the rollback); the settings' bounds", () => {
  assert.equal(r2(positionCostPx(sym(4000), OMEGA_DEFAULTS, pos())), 0.43);
  assert.equal(positionCostPx(sym(4000), ZERO, pos()), 0, "both at 0: no costs, not even the spread (the engine before SL-D3)");
  // One at 0 only: the other still counts, with the spread.
  assert.equal(r2(positionCostPx(sym(4000), { be_commission_per_lot: 0, be_slippage_points: 8 }, pos())), r2(0.2 + 2 * 0.08));
  assert.equal(r2(positionCostPx(sym(4000), { be_commission_per_lot: 7, be_slippage_points: 0 }, pos())), r2(0.2 + 0.07));
  assert.equal(r2(positionCostPx(sym(4000), { ...OMEGA_DEFAULTS, ...SLIP100 }, pos())), r2(0.2 + 0.07 + 2 * 1));
  // The Omega settings: 0..50 USD per lot, 0..200 points; anything else is refused.
  assert.deepEqual([settingsFrom({ be_commission_per_lot: 0 }).settings.be_commission_per_lot, settingsFrom({ be_commission_per_lot: 50 }).settings.be_commission_per_lot], [0, 50]);
  assert.match(settingsFrom({ be_commission_per_lot: 51 }).error, /be_commission_per_lot must be a number from 0 to 50/);
  assert.match(settingsFrom({ be_commission_per_lot: "7" }).error, /be_commission_per_lot/);
  assert.deepEqual([settingsFrom({ be_slippage_points: 0 }).settings.be_slippage_points, settingsFrom({ be_slippage_points: 200 }).settings.be_slippage_points], [0, 200]);
  assert.match(settingsFrom({ be_slippage_points: -1 }).error, /be_slippage_points must be a number from 0 to 200/);
  // Kept when another setting is written.
  assert.equal(settingsFrom({ risk_pct: 1 }, { ...OMEGA_DEFAULTS, be_commission_per_lot: 3.5 }).settings.be_commission_per_lot, 3.5);
});

test("SLD3-3 a cent account: the position's own commission in cents is converted to dollars once (toUsd), so the costs are the USD account's", () => {
  const executor = (currency, commission) => ({
    account: { currency, balance: 5450, equity: 5450, day_start_balance: 5450, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, tick_size: 0.01, tick_value: 1, point: 0.01, digits: 2, spread_points: 20, bid: 4000, ask: 4000.2 },
    positions: [{ ...pos({ volume: 1 }), profit: 0, commission }],
    deals: []
  });
  const cent = toUsd(executor("ZZC", -350), { ownerUnitsPerUsd: 100 });
  assert.equal(cent.account.cent, true);
  assert.equal(cent.positions[0].commission, -3.5, "350 cents = 3.50 dollars, one side");
  const usd = toUsd(executor("USD", -3.5));
  const S = { ...OMEGA_DEFAULTS, be_commission_per_lot: 0 };
  // 0.20 spread + 3.5 x 2 / 1 lot / 100 oz = 0.07 + 2 x 0.08 slippage = 0.43, on either account.
  assert.equal(r2(positionCostPx(cent.symbol, S, cent.positions[0])), 0.43);
  assert.equal(positionCostPx(cent.symbol, S, cent.positions[0]), positionCostPx(usd.symbol, S, usd.positions[0]));
  // A position without a commission gets no commission field.
  const bare = executor("ZZC", 0);
  delete bare.positions[0].commission;
  assert.equal("commission" in toUsd(bare, { ownerUnitsPerUsd: 100 }).positions[0], false);
});

test("SLD3-4 Omega's trailing break-even (trailing_stop_r) is the entry plus the costs, never the raw entry; costs at 0 = the raw entry as before", () => {
  // A BUY from 4000 (stop 3990, 1R = 10) at 4012 = 1.2R with trailing_stop_r 1, no ladder.
  const be = (extra) => stops(manageIntents({ positions: [pos()], sym: sym(4012), settings: { ...OMEGA_DEFAULTS, trailing_stop_r: 1, tp_ladder: false, ...extra }, now: 1000 }));
  assert.deepEqual(be({}), [["break_even", 4000.43]], "4000 + 0.20 + 0.07 + 2 x 0.08");
  assert.deepEqual(be(SLIP100), [["break_even", 4002.27]], "4000 + 0.20 + 0.07 + 2 x 100 x 0.01");
  assert.deepEqual(be(ZERO), [["break_even", 4000]], "rollback: the raw entry, as before SL-D3");
  // No room yet for the stop after the costs (the bid not past it): no move this run.
  assert.deepEqual(stops(manageIntents({ positions: [pos({ sl: 3999.5 })], sym: sym(4001), settings: { ...OMEGA_DEFAULTS, trailing_stop_r: 0.1, tp_ladder: false, ...SLIP100 }, now: 1000 })), []);
});

test("SLD3-5 the key-level SL+ floor and the ladder's TP0 never sit nearer the entry than the costs", () => {
  const KL = { feed_basis: 0, feed_basis_known: true, key_levels: "4005:4006", power: 0.6, power_ms: 1_000 };
  const kl = (extra) => stops(manageIntents({ positions: [pos()], sym: sym(4009), settings: { ...OMEGA_DEFAULTS, tp_ladder: false, ...extra }, signal: KL, now: 1000 }));
  // The floor is max(2 spreads 0.40, the buffer, the costs): the costs 0.43 by default; 0.40 with them at 0.
  assert.deepEqual(kl({}), [["sl_key_level_strong", 4000.43]]);
  assert.deepEqual(kl(ZERO), [["sl_key_level_strong", 4000.4]]);
  assert.deepEqual(kl(SLIP100), [["sl_key_level_strong", 4002.27]], "4000 + 0.20 + 0.07 + 2 x 1.00");
  const lad = (extra) => stops(manageIntents({ positions: [pos({ sl: 3999 })], sym: sym(4004), settings: { ...OMEGA_DEFAULTS, tp_ladder: true, ladder_lock_pips: 30, ...extra }, signal: { feed_basis: 0, feed_basis_known: true, key_levels: "", power: 0.6, power_ms: 1_000 }, positionMeta: { "open:1:B": { mode: "scalp", r_dist: 10 } }, now: 1000 }));
  // TP0 = max(the buffer 0.40, the costs 0.43).
  assert.deepEqual(lad({}), [["ladder_lock_tp0", 4000.43]]);
  assert.deepEqual(lad(ZERO), [["ladder_lock_tp0", 4000.4]]);
  assert.deepEqual(lad(SLIP100), [["ladder_lock_tp0", 4002.27]]);
});

test("SLD3-6 the profit-lock gate's first lock: break-even after max(costs, spread) plus 0.1 x ATR(M5)", () => {
  assert.equal(gateBreakEven({ open: 4000, dir: 1, spread: 0.2, atrM5: 2 }), 4000.4, "no costs given: the spread, as before");
  assert.equal(gateBreakEven({ open: 4000, dir: 1, spread: 0.2, atrM5: 2, costs: 0.35 }), 4000.55, "4000 + 0.35 + 0.20");
  assert.equal(gateBreakEven({ open: 4000, dir: -1, spread: 0.2, atrM5: 2, costs: 0.35 }), 3999.45);
  assert.equal(gateBreakEven({ open: 4000, dir: 1, spread: 0.5, atrM5: 0, costs: 0.35 }), 4000.5, "never under the spread");
  assert.equal(gateBreakEven({ open: 4000, dir: 1, spread: 0.2, atrM5: 2, costs: 0 }), 4000.4, "costs 0: the spread");
});

test("SLD3-7 the Position Manager's break-even and TP2 with break-even after the costs; costs at 0 = break-even plus the spread as before", () => {
  const SELL = { ticket: 101, side: "SELL", open_price: 3880, sl: 3890, tp: 3870, volume: 0.01, intent_id: "open:1:S", magic: 920200, source: "omega" };
  const INTENT = { tp: 3870, sl: 3890, entry: 3880, strategy: "zone_pullback", mode: "intraday", r_dist: 10 };
  const DEC = { stance: "SELL", quorum: { long_share: 0.05, short_share: 0.9 }, quorum_prev: { long_share: 0.05, short_share: 0.9 }, agent_confidence: { zone_pullback: { long: 0.3, short: 0.8 } }, agent_confidence_prev: { zone_pullback: { long: 0.3, short: 0.8 } }, trading_mode: "intraday" };
  const STRONG = { momentum: "strengthening", thesis: "intact", reason: "r" };
  const f = (bid, settings, ladder = false) => positionFacts({ position: SELL, sym: sym(bid, { atr_value: 4 }), openIntent: INTENT, levels: [{ low: 3850, high: 3852 }, { low: 3860, high: 3862 }], decision: DEC, ladder, signal: { m5_atr: 2 }, settings });
  const act = (a) => [a.action, a.rule, a.sl ?? null, a.tp ?? null];
  assert.equal(r2(f(3874, OMEGA_DEFAULTS).be_cost), 0.43);
  assert.equal("be_cost" in f(3874, { ...OMEGA_DEFAULTS, ...ZERO }), false, "costs 0: the facts before SL-D3");
  const be = positionAction(f(3874, OMEGA_DEFAULTS), STRONG);
  assert.deepEqual(act(be), ["sl", "breakeven", 3879.57, null], "3880 - (0.20 + 0.07 + 2 x 0.08)");
  assert.match(be.why, /stop to break-even after the round-trip costs/);
  const be0 = positionAction(f(3874, { ...OMEGA_DEFAULTS, ...ZERO }), STRONG);
  assert.deepEqual(act(be0), ["sl", "breakeven", 3879.8, null], "rollback: 3880 - the 0.20 spread");
  assert.match(be0.why, /stop to break-even plus the spread/);
  assert.deepEqual(act(positionAction(f(3874, { ...OMEGA_DEFAULTS, be_commission_per_lot: 20 }), STRONG)), ["sl", "breakeven", 3879.44, null], "3880 - (0.20 + 20 / 100 + 2 x 0.08)");
  // TP2 with its break-even stop (the ladder holding TP1), one modification.
  assert.deepEqual(act(positionAction(f(3877, OMEGA_DEFAULTS, true), STRONG)), ["tp", "tp2_breakeven", 3879.57, 3862]);
  assert.deepEqual(act(positionAction(f(3877, { ...OMEGA_DEFAULTS, ...ZERO }, true), STRONG)), ["tp", "tp2_breakeven", 3879.8, 3862]);
  // No room for the stop after the costs (ask above 3879.57): it waits.
  assert.deepEqual(act(positionAction(f(3879.5, OMEGA_DEFAULTS, true), STRONG)), ["hold", "tp2_waits_ladder", null, null]);
});

test("SLD3-8 the 1m fast layer's TP lock must clear the costs, not the spread alone", () => {
  const tp = fastCases().find(([n]) => n === "tp/legacy_lock")[1];
  const lock = fastProtect(tp);
  assert.deepEqual([lock.action, lock.rule, lock.sl], ["sl", "pm_fast_tp", 2006.6], "the lock 6.6 past the entry");
  assert.deepEqual([fastProtect({ ...tp, costPx: 6.5 }).action, fastProtect({ ...tp, costPx: 6.5 }).sl], ["sl", 2006.6], "6.6 clears costs of 6.5");
  const short = fastProtect({ ...tp, costPx: 6.7 });
  assert.notEqual(short.sl, 2006.6, "costs of 6.7: no lock at 6.6 past the entry");
  assert.deepEqual(fastProtect({ ...tp, costPx: 0 }), lock, "costs 0: as before");
});

test("SLD3-9 the rollback is byte for byte: both costs at 0 give the behaviour fingerprint before SL-D3", () => {
  assert.equal(sha(engineBehaviourSource({ beCosts: "off" })), "d0c07f020f44f9694b794aafa73684488aaf55848fdabdf0fa9a67804b916e65");
  assert.notEqual(sha(engineBehaviourSource()), "d0c07f020f44f9694b794aafa73684488aaf55848fdabdf0fa9a67804b916e65");
});

test("SLD3-10 the v4 replay's 1m fast lock clears the same costs as live: one rule (positionCostPx of the position and the settings), one threshold", () => {
  // The call sites: live (runFastProtect) and v4 (replayOmega4) both pass positionCostPx of the symbol, the settings and the position.
  const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  assert.match(read("pm-fast.mjs"), /costPx: positionCostPx\(executor\.symbol \?\? \{\}, settings \?\? \{\}, p\)/);
  assert.match(read("ledger-omega4.mjs"), /fastProtect\(\{ costPx: positionCostPx\(sym, S, execPos\(p\)\)/);
  // v4: the anticipation scenario locks 6.25 past the entry (1993.75 on a SELL from 2000) with the default costs (0.43).
  const [, tp] = fastReplayScenarios();
  const lockOf = (settings) => {
    const trace = [];
    replayOmega4({ ...tp.opts, settings: { ...tp.opts.settings, ...settings }, trace });
    return trace.flatMap((st) => st.output.intents.filter((it) => String(it.id).startsWith("pm1:") && it.reason === "pm_fast_tp")).map((it) => it.sl)[0] ?? null;
  };
  assert.equal(lockOf({}), 1993.75);
  // Costs past the lock's 6.25: 0.20 spread + 700 / 100 commission + 2 x 8 x 0.01 = 7.36, so no lock, in v4 as live.
  assert.equal(lockOf({ be_commission_per_lot: 700 }), null);
  // Live, the same rule on the live fixture (a BUY lock 6.6 past the entry): locks under 6.6 of costs, not over.
  const live = fastCases().find(([n]) => n === "tp/legacy_lock")[1];
  const liveLock = (settings) => fastProtect({ ...live, costPx: positionCostPx({ ...live.sym, contract_size: 100 }, { ...OMEGA_DEFAULTS, ...settings }, live.position) });
  assert.equal(liveLock({}).sl, 2006.6);
  assert.notEqual(liveLock({ be_commission_per_lot: 700 }).sl, 2006.6, "7.36 of costs: no lock at 6.6 past the entry");
  // Both costs at 0: the spread alone, as before SL-D3, in both.
  assert.equal(lockOf({ be_commission_per_lot: 0, be_slippage_points: 0 }), 1993.75);
  assert.deepEqual(liveLock({ be_commission_per_lot: 0, be_slippage_points: 0 }), fastProtect(live));
});

test("SLD3-11 the two cost settings are era switches: changing either (the 0/0 rollback included) starts a new parity era; the defaults are no switch", () => {
  assert.deepEqual(eraSwitches({ ...OMEGA_DEFAULTS }), []);
  assert.deepEqual(eraSwitches({ ...OMEGA_DEFAULTS, be_slippage_points: 12 }), ["be_slippage_points=12"]);
  assert.deepEqual(eraSwitches({ ...OMEGA_DEFAULTS, be_commission_per_lot: 0, be_slippage_points: 0 }), ["be_commission_per_lot=0", "be_slippage_points=0"]);
  const T = Date.UTC(2026, 11, 2, 8, 0, 0);
  const seed = nextEra(null, { behaviour: "b1", code: "c1", switches: [], now: T });
  const roll = nextEra(seed.era, { behaviour: "b1", code: "c1", switches: eraSwitches({ ...OMEGA_DEFAULTS, ...ZERO }), switchesMs: T + 60_000, now: T + 120_000 });
  assert.equal(roll.changed, true);
  assert.deepEqual([roll.era.since_ms, roll.era.reason, roll.era.behaviour_hash, roll.era.code_hash], [T + 60_000, "switch on: be_commission_per_lot=0; switch on: be_slippage_points=0", "b1", "c1"]);
  const back = nextEra(roll.era, { behaviour: "b1", code: "c1", switches: eraSwitches({ ...OMEGA_DEFAULTS }), switchesMs: T + 3600_000, now: T + 3700_000 });
  assert.deepEqual([back.changed, back.era.since_ms, back.era.switches], [true, T + 3600_000, []]);
  // The era is the parity display's only: the engine's plan reads no era (the same intents whatever the era holds).
  assert.doesNotMatch(readFileSync(new URL("../src/omega-engine.mjs", import.meta.url), "utf8"), /OMEGA4_ERA_KEY|nextEra|readEraSwitches/);
});

test("SLD3-12 the costs round UP to the symbol's tick, so a nearest-tick lock never sits inside them; costs on a tick are unchanged", () => {
  // 7.30 per lot: 0.20 spread + 7.30 / 100 = 0.073 + 2 x 8 x 0.01 = 0.16, 0.433 in all, rounds up to 0.44 (never 0.43).
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 100, commissionPerLot: 7.3 })), 0.43, "the raw sum, 0.433");
  assert.equal(positionCostPx(sym(4000), { ...OMEGA_DEFAULTS, be_commission_per_lot: 7.3 }, pos()), 0.44);
  // The position's own commission off the tick: -3.65 on 1 lot of 100 oz = 7.30 / 100 = 0.073, so 0.433 again, 0.44.
  assert.equal(positionCostPx(sym(4000), { ...OMEGA_DEFAULTS, be_commission_per_lot: 0 }, pos({ volume: 1, commission: -3.65 })), 0.44);
  // On a tick: unchanged, the defaults 0.20 + 0.07 + 0.16 = 0.43 exactly as before; both at 0 is still 0.
  assert.equal(positionCostPx(sym(4000), OMEGA_DEFAULTS, pos()), roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 100 }));
  assert.equal(r2(positionCostPx(sym(4000), OMEGA_DEFAULTS, pos())), 0.43);
  assert.equal(positionCostPx(sym(4000), ZERO, pos()), 0);
  // The helper: up to the next tick on 2 and 3 digits; a tick within float noise stays.
  assert.deepEqual([ceilToPoint(0.433, 0.01), ceilToPoint(0.4301, 0.01), ceilToPoint(0.43 + 1e-12, 0.01), ceilToPoint(0.0431, 0.001), ceilToPoint(0, 0.01)], [0.44, 0.44, 0.43 + 1e-12, 0.044, 0]);
  // The locks follow: the trailing break-even of a BUY from 4000 at 4000 + 0.44, the PM's of a SELL from 3880 at 3880 - 0.44.
  const be = stops(manageIntents({ positions: [pos()], sym: sym(4012), settings: { ...OMEGA_DEFAULTS, trailing_stop_r: 1, tp_ladder: false, be_commission_per_lot: 7.3 }, now: 1000 }));
  assert.deepEqual(be, [["break_even", 4000.44]], "4000 + ceil(0.433) = 4000.44, not 4000.43");
  assert.equal(gateBreakEven({ open: 4000, dir: 1, spread: 0.2, atrM5: 2, costs: positionCostPx(sym(4000), { ...OMEGA_DEFAULTS, be_commission_per_lot: 7.3 }, pos()) }), 4000.64, "4000 + 0.44 + 0.1 x 2");
});

test("SLD3-13 the bridge's position commission reaches the break-even costs: executorFrom keeps it (in dollars on a cent account), stored or fresh; absent, the position is as before", () => {
  const state = (currency, positions) => ({
    connected: true, received_ms: 1_000,
    account: { currency, balance: 5450, equity: 5450, day_start_balance: 5450, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, tick_size: 0.01, tick_value: 1, point: 0.01, digits: 2, spread_points: 20, bid: 4000, ask: 4000.2 },
    positions, deals: []
  });
  const P = { ticket: 7, symbol: "XAUUSD", side: "BUY", volume: 1, open_price: 4000, sl: 3990, tp: 4030, profit: 0, magic: 920200, source: "omega" };
  // A cent account reports -365 cents (one side): 3.65 dollars, x 2 / 1 lot / 100 oz = 0.073, so 0.20 + 0.073 + 0.16 = 0.433 → 0.44.
  const cent = executorFrom(state("ZZC", [{ ...P, commission: -365 }]), { ownerUnitsPerUsd: 100 });
  assert.equal(cent.positions[0].commission, -3.65);
  assert.equal(positionCostPx(cent.symbol, { ...OMEGA_DEFAULTS, be_commission_per_lot: 0 }, cent.positions[0]), 0.44);
  // D1 keeps executorFrom's own output; read back with `stored`, the dollars are not divided again.
  const back = executorFrom(JSON.parse(JSON.stringify(cent)), { stored: true });
  assert.equal(back.positions[0].commission, -3.65);
  // A USD account: as reported.
  assert.equal(executorFrom(state("USD", [{ ...P, commission: -3.5 }])).positions[0].commission, -3.5);
  // No commission reported (the bridge today), or one that is not a number: no field, the position byte for byte as before,
  // and the costs from the setting.
  for (const c of [undefined, null, "7", Number.NaN]) {
    const ex = executorFrom(state("USD", [{ ...P, ...(c === undefined ? {} : { commission: c }) }]));
    assert.equal("commission" in ex.positions[0], false, String(c));
    assert.equal(r2(positionCostPx(ex.symbol, OMEGA_DEFAULTS, ex.positions[0])), 0.43);
  }
});

test("SLD3-16 a position's commission without a verified dollar value is dropped (the USD setting applies); converted when the value is known; a USD account's as reported", () => {
  const state = (currency, positions) => ({
    connected: true, received_ms: 1_000,
    account: { currency, balance: 5450, equity: 5450, day_start_balance: 5450, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, tick_size: 0.01, tick_value: 1, point: 0.01, digits: 2, spread_points: 20, bid: 4000, ask: 4000.2 },
    positions, deals: []
  });
  const P = { ticket: 7, symbol: "XAUUSD", side: "BUY", volume: 1, open_price: 4000, sl: 3990, tp: 4030, profit: 0, magic: 920200, source: "omega" };
  // A cent account with no measurement and no owner value: money_unverified, the -365 is not read as dollars.
  const unverified = executorFrom(state("ZZC", [{ ...P, commission: -365 }]));
  assert.equal(unverified.account.money.problem, "money_unverified");
  assert.equal("commission" in unverified.positions[0], false);
  assert.equal(r2(positionCostPx(unverified.symbol, OMEGA_DEFAULTS, unverified.positions[0])), 0.43, "the setting: 0.20 + 0.07 + 0.16");
  // The same account with its value known: converted (3.65 dollars → 0.073 → 0.44).
  const known = executorFrom(state("ZZC", [{ ...P, commission: -365 }]), { ownerUnitsPerUsd: 100 });
  assert.equal(known.positions[0].commission, -3.65);
  assert.equal(positionCostPx(known.symbol, { ...OMEGA_DEFAULTS, be_commission_per_lot: 0 }, known.positions[0]), 0.44);
  // A USD account: as reported.
  assert.equal(executorFrom(state("USD", [{ ...P, commission: -3.5 }])).positions[0].commission, -3.5);
});

test("SLD3-14 the 5m trail short of the round-trip costs goes to beNet when the broker can take it; at the market it trails as before, marked; costs 0/0 byte for byte", () => {
  const sym = (bid) => ({ bid, ask: Math.round((bid + 0.2) * 100) / 100, point: 0.01, digits: 2, spread_points: 20, stops_level_points: 0 });
  const m5 = (low) => ({ m5_source: "broker", m5_close_ms: 1_700_000_100_000, m5_ready: false, m5_atr: 2, m5_swing_low: low, m5_swing_high: 4110 });
  const trail = (pos, s, signal, settings = OMEGA_DEFAULTS) => manageIntents({ positions: [pos], sym: s, settings: { ...settings, enabled: true, tp_ladder: false }, signal }).find((i) => i.reason === "trail_5m");
  const BUY = { ticket: 3, side: "BUY", volume: 0.01, open_price: 4095, sl: 4090, tp: 4120, source: "omega", magic: 920200, intent_id: "open:1:B" };
  // Codex's case: entry 4095, costs 0.43 (beNet 4095.43), swing low 4095.50 less the 0.40 buffer → a 4095.10 trail.
  const up = trail(BUY, sym(4101), m5(4095.5));
  assert.equal(up.sl, 4095.43);
  assert.equal(up.cost_floor, true);
  assert.equal("trail_below_costs" in up, false);
  // The at-market edge: protected at the entry, bid 4095.60; beNet 4095.43 is inside the 0.20 floor (4095.40), the trail is not.
  const edge = trail({ ...BUY, sl: 4095 }, sym(4095.6), m5(4095.5));
  assert.equal(edge.sl, 4095.1);
  assert.equal(edge.trail_below_costs, true);
  assert.equal("cost_floor" in edge, false);
  // A trail at or beyond beNet, or one still in loss, is unchanged and unmarked.
  for (const [low, want] of [[4098, 4097.6], [4094, 4093.6]]) {
    const t = trail(BUY, sym(4101), m5(low));
    assert.equal(t.sl, want);
    assert.equal("cost_floor" in t || "trail_below_costs" in t, false, String(low));
  }
  // SELL mirrors it: entry 4095, swing high 4094.50 plus 0.40 → 4094.90, short of beNet 4094.57.
  const SELL = { ...BUY, ticket: 4, side: "SELL", sl: 4100, tp: 4070, intent_id: "open:1:S" };
  const dn = trail(SELL, sym(4089), { ...m5(4080), m5_swing_high: 4094.5 });
  assert.equal(dn.sl, 4094.57);
  assert.equal(dn.cost_floor, true);
  // Costs 0/0: today's trail, and the intent object exactly as before.
  const off = { ...OMEGA_DEFAULTS, be_commission_per_lot: 0, be_slippage_points: 0 };
  assert.deepEqual(trail(BUY, sym(4101), m5(4095.5), off), { id: "ms:3:t5:28333335", kind: "modify_sl", ticket: 3, sl: 4095.1, tp: 4120, reason: "trail_5m" });
});

test("SLD3-15 the tick-grid assumption is pinned: stops are rounded to digits and costs to point, which is the trade tick only while point == tick_size", () => {
  // The live symbol read 2026-12-02 (D1 omega_bridge, read-only): digits 2, point 0.01, tick_size 0.01. v4 replays the same.
  // A symbol whose tick is coarser than its point needs the server + EA tick-grid hardening (backlog) before it trades.
  assert.equal(Math.round(-Math.log10(OMEGA4_SIM.point)), 2, "two digits");
  assert.equal(OMEGA4_SIM.point, OMEGA4_SIM.tick_size);
  const s = { point: OMEGA4_SIM.point, spread_points: 20, contract_size: OMEGA4_SIM.contract_size };
  const c = positionCostPx(s, { ...OMEGA_DEFAULTS, be_commission_per_lot: 7.3 }, null);
  assert.equal(c, 0.44);
  const ticks = c / OMEGA4_SIM.tick_size;
  assert.ok(Math.abs(ticks - Math.round(ticks)) < 1e-9, "the cost is on the trade tick");
});

test("SLD4-1 the defaults that are off stay off: Omega's loosening, zone management and trailing; the EA's own break-even and trail", () => {
  assert.equal(OMEGA_DEFAULTS.pm_loosen_enabled, false);
  assert.equal(OMEGA_DEFAULTS.zone_mgmt, "off");
  assert.equal(OMEGA_DEFAULTS.trailing_stop_r, 0);
  assert.equal(OMEGA_DEFAULTS.be_commission_per_lot, 7);
  assert.equal(OMEGA_DEFAULTS.be_slippage_points, 8);
  const ea = readFileSync(new URL("../ea/mt5/OmegaExecutor.mq5", import.meta.url), "utf8");
  assert.match(ea, /\ninput bool\s+AutoBreakEvenEnabled\s+= false;/);
  assert.match(ea, /\ninput bool\s+TrailingStopEnabled\s+= false;/);
});
