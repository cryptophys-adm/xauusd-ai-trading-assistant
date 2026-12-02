// SL-D3 (owner 2026-12-02, xauusd#756/#734: "setuju era baru SL-D3"): every break-even stop clears the round-trip costs
// (spread + commission + slippage), never the raw entry; both cost settings at 0 is the owner's rollback to the engine
// before it, byte for byte. SL-D4: the defaults that are off stay off (Omega's and the EA's). Synthetic prices only.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { roundTripCostPx, positionCostPx, gateBreakEven, BE_COMMISSION_PER_LOT, BE_SLIPPAGE_POINTS, BE_COMMISSION_LOT_OZ } from "../src/profit-lock-gate.mjs";
import { manageIntents, settingsFrom, OMEGA_DEFAULTS } from "../src/omega-engine.mjs";
import { positionFacts, positionAction } from "../src/position-manager.mjs";
import { fastProtect } from "../src/pm-fast.mjs";
import { toUsd } from "../src/omega-broker.mjs";
import { engineBehaviourSource } from "./fixtures/engine-behaviour.mjs";
import { fastCases } from "./fixtures/pm-fast.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const r2 = (v) => Math.round(v * 100) / 100;
const sym = (bid, extra = {}) => ({ bid, ask: r2(bid + 0.2), point: 0.01, digits: 2, spread_points: 20, stops_level_points: 0, tick_size: 0.01, tick_value: 1, contract_size: 100, atr_value: 6.5, ...extra });
const pos = (over = {}) => ({ ticket: 7, side: "BUY", open_price: 4000, sl: 3990, tp: 4030, volume: 0.1, intent_id: "open:1:B", magic: 920200, source: "omega", ...over });
const ZERO = { be_commission_per_lot: 0, be_slippage_points: 0 };
const SLIP100 = { be_slippage_points: 100 };
const stops = (out) => out.filter((i) => /^modify_sl/.test(i.kind)).map((i) => [i.reason, i.sl]);

test("SLD3-1 the round-trip costs: spread + commission (USD per 100-oz lot ÷ 100) + slippage x point; the position's own commission when reported", () => {
  assert.equal(BE_COMMISSION_PER_LOT, 7);
  assert.equal(BE_SLIPPAGE_POINTS, 8);
  assert.equal(BE_COMMISSION_LOT_OZ, 100);
  // 0.20 spread + 7 / 100 = 0.07 + 8 x 0.01 = 0.08.
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 100 })), 0.35);
  // The setting is per standard 100-oz lot whatever the symbol's lot: a 1-oz contract pays the same 0.07 in price.
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 1 })), 0.35);
  // The position's own commission (one side, USD) x 2 ÷ its lots ÷ its contract: -3.5 on 1 lot of 100 oz = 0.07.
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 100, positionCommission: -3.5, lots: 1 })), 0.35);
  // -0.6 on 0.1 lot of 100 oz: 1.2 / 0.1 / 100 = 0.12, whatever the setting says.
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 100, commissionPerLot: 0, positionCommission: -0.6, lots: 0.1 })), 0.4);
  // A zero or missing commission on the position falls back to the setting (the bridge sends none today).
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, contractSize: 100, positionCommission: 0, lots: 1 })), 0.35);
  // Invalid settings take the defaults; the slippage scales with the symbol's point.
  assert.equal(r2(roundTripCostPx({ spread: 0.2, point: 0.01, commissionPerLot: -1, slippagePoints: Number.NaN })), 0.35);
  assert.equal(r2(roundTripCostPx({ spread: 0.02, point: 0.001, contractSize: 100, commissionPerLot: 7, slippagePoints: 8 })), r2(0.02 + 0.07 + 0.008));
});

test("SLD3-2 positionCostPx from the symbol and the settings; both settings at 0 is 0 (the rollback); the settings' bounds", () => {
  assert.equal(r2(positionCostPx(sym(4000), OMEGA_DEFAULTS, pos())), 0.35);
  assert.equal(positionCostPx(sym(4000), ZERO, pos()), 0, "both at 0: no costs, not even the spread (the engine before SL-D3)");
  // One at 0 only: the other still counts, with the spread.
  assert.equal(r2(positionCostPx(sym(4000), { be_commission_per_lot: 0, be_slippage_points: 8 }, pos())), r2(0.2 + 0.08));
  assert.equal(r2(positionCostPx(sym(4000), { be_commission_per_lot: 7, be_slippage_points: 0 }, pos())), r2(0.2 + 0.07));
  assert.equal(r2(positionCostPx(sym(4000), { ...OMEGA_DEFAULTS, ...SLIP100 }, pos())), r2(0.2 + 0.07 + 1));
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
  // 0.20 spread + 3.5 x 2 / 1 lot / 100 oz = 0.07 + 0.08 slippage = 0.35, on either account.
  assert.equal(r2(positionCostPx(cent.symbol, S, cent.positions[0])), 0.35);
  assert.equal(positionCostPx(cent.symbol, S, cent.positions[0]), positionCostPx(usd.symbol, S, usd.positions[0]));
  // A position without a commission gets no commission field.
  const bare = executor("ZZC", 0);
  delete bare.positions[0].commission;
  assert.equal("commission" in toUsd(bare, { ownerUnitsPerUsd: 100 }).positions[0], false);
});

test("SLD3-4 Omega's trailing break-even (trailing_stop_r) is the entry plus the costs, never the raw entry; costs at 0 = the raw entry as before", () => {
  // A BUY from 4000 (stop 3990, 1R = 10) at 4012 = 1.2R with trailing_stop_r 1, no ladder.
  const be = (extra) => stops(manageIntents({ positions: [pos()], sym: sym(4012), settings: { ...OMEGA_DEFAULTS, trailing_stop_r: 1, tp_ladder: false, ...extra }, now: 1000 }));
  assert.deepEqual(be({}), [["break_even", 4000.35]], "4000 + 0.20 + 0.07 + 0.08");
  assert.deepEqual(be(SLIP100), [["break_even", 4001.27]], "4000 + 0.20 + 0.07 + 100 x 0.01");
  assert.deepEqual(be(ZERO), [["break_even", 4000]], "rollback: the raw entry, as before SL-D3");
  // No room yet for the stop after the costs (the bid not past it): no move this run.
  assert.deepEqual(stops(manageIntents({ positions: [pos({ sl: 3999.5 })], sym: sym(4001), settings: { ...OMEGA_DEFAULTS, trailing_stop_r: 0.1, tp_ladder: false, ...SLIP100 }, now: 1000 })), []);
});

test("SLD3-5 the key-level SL+ floor and the ladder's TP0 never sit nearer the entry than the costs", () => {
  const KL = { feed_basis: 0, feed_basis_known: true, key_levels: "4005:4006", power: 0.6, power_ms: 1_000 };
  const kl = (extra) => stops(manageIntents({ positions: [pos()], sym: sym(4009), settings: { ...OMEGA_DEFAULTS, tp_ladder: false, ...extra }, signal: KL, now: 1000 }));
  // The floor is max(2 spreads 0.40, the buffer, the costs): 0.40 by default, the costs once they are larger.
  assert.deepEqual(kl({}), [["sl_key_level_strong", 4000.4]]);
  assert.deepEqual(kl(ZERO), [["sl_key_level_strong", 4000.4]]);
  assert.deepEqual(kl(SLIP100), [["sl_key_level_strong", 4001.27]], "4000 + 0.20 + 0.07 + 1.00");
  const lad = (extra) => stops(manageIntents({ positions: [pos({ sl: 3999 })], sym: sym(4004), settings: { ...OMEGA_DEFAULTS, tp_ladder: true, ladder_lock_pips: 30, ...extra }, signal: { feed_basis: 0, feed_basis_known: true, key_levels: "", power: 0.6, power_ms: 1_000 }, positionMeta: { "open:1:B": { mode: "scalp", r_dist: 10 } }, now: 1000 }));
  // TP0 = max(the buffer 0.40, the costs).
  assert.deepEqual(lad({}), [["ladder_lock_tp0", 4000.4]]);
  assert.deepEqual(lad(ZERO), [["ladder_lock_tp0", 4000.4]]);
  assert.deepEqual(lad(SLIP100), [["ladder_lock_tp0", 4001.27]]);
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
  assert.equal(r2(f(3874, OMEGA_DEFAULTS).be_cost), 0.35);
  assert.equal("be_cost" in f(3874, { ...OMEGA_DEFAULTS, ...ZERO }), false, "costs 0: the facts before SL-D3");
  const be = positionAction(f(3874, OMEGA_DEFAULTS), STRONG);
  assert.deepEqual(act(be), ["sl", "breakeven", 3879.65, null], "3880 - (0.20 + 0.07 + 0.08)");
  assert.match(be.why, /stop to break-even after the round-trip costs/);
  const be0 = positionAction(f(3874, { ...OMEGA_DEFAULTS, ...ZERO }), STRONG);
  assert.deepEqual(act(be0), ["sl", "breakeven", 3879.8, null], "rollback: 3880 - the 0.20 spread");
  assert.match(be0.why, /stop to break-even plus the spread/);
  assert.deepEqual(act(positionAction(f(3874, { ...OMEGA_DEFAULTS, be_commission_per_lot: 20 }), STRONG)), ["sl", "breakeven", 3879.52, null], "3880 - (0.20 + 20 / 100 + 0.08)");
  // TP2 with its break-even stop (the ladder holding TP1), one modification.
  assert.deepEqual(act(positionAction(f(3877, OMEGA_DEFAULTS, true), STRONG)), ["tp", "tp2_breakeven", 3879.65, 3862]);
  assert.deepEqual(act(positionAction(f(3877, { ...OMEGA_DEFAULTS, ...ZERO }, true), STRONG)), ["tp", "tp2_breakeven", 3879.8, 3862]);
  // No room for the stop after the costs (ask above 3879.65): it waits.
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
