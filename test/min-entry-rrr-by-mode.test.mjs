// RRR-2 (RFC2c item 3, continues #804): the Omega setting min_entry_rrr_by_mode, the minimum net RRR per trading mode.
// Null (the default) is today's engine byte for byte; the effective minimum of an entry is its mode's value when set,
// else the global min_entry_rrr (effectiveMinEntryRrr). The gate, the costs and the resting-limit check are #804's.
import test from "node:test";
import assert from "node:assert/strict";
import { planIntents, settingsFrom, minEntryRrrBlock, effectiveMinEntryRrr, minEntryRrrOn, rrrFailingPending, OMEGA_DEFAULTS, MIN_ENTRY_RRR_PRESET, MIN_ENTRY_RRR_MODES, openId } from "../src/omega-engine.mjs";
import { replayOmega4, eraSwitches, ERA_SWITCHES } from "../src/ledger-omega4.mjs";
import { handInputs, replayScenarios } from "./fixtures/omega-market-path.mjs";

const SYM = { point: 0.01, digits: 2, spread_points: 20, contract_size: 100 };

test("RRR2-1 the effective minimum: the mode's value when set, else the global one, else off", () => {
  assert.equal(effectiveMinEntryRrr(OMEGA_DEFAULTS, "scalp"), null);
  assert.equal(effectiveMinEntryRrr({ min_entry_rrr: 2 }, "scalp"), 2, "global only");
  assert.equal(effectiveMinEntryRrr({ min_entry_rrr: 2, min_entry_rrr_by_mode: { scalp: 1.5 } }, "scalp"), 1.5, "the mode's value replaces the global, below it too");
  assert.equal(effectiveMinEntryRrr({ min_entry_rrr: 2, min_entry_rrr_by_mode: { swing: 2.5 } }, "swing"), 2.5, "above it");
  assert.equal(effectiveMinEntryRrr({ min_entry_rrr: 2, min_entry_rrr_by_mode: { scalp: 1.5 } }, "intraday"), 2, "a mode without its own value keeps the global");
  assert.equal(effectiveMinEntryRrr({ min_entry_rrr: null, min_entry_rrr_by_mode: { scalp: 1.5 } }, "intraday"), null, "no global: that mode is off");
  assert.equal(effectiveMinEntryRrr({ min_entry_rrr: null, min_entry_rrr_by_mode: { scalp: 1.5 } }, null), null, "an unknown mode reads the global");
  assert.equal(minEntryRrrOn(OMEGA_DEFAULTS), false);
  assert.equal(minEntryRrrOn({ min_entry_rrr_by_mode: { range: 2 } }), true);
  assert.deepEqual(MIN_ENTRY_RRR_PRESET, { scalp: 1.5, intraday: 2, range: 2, swing: 2.5 });
  assert.deepEqual([...MIN_ENTRY_RRR_MODES], ["scalp", "intraday", "swing", "range"]);
  // The block reads the mode: net 1.76 (#804's arithmetic) opens under scalp's 1.5, not under the global 2.
  const S = { ...OMEGA_DEFAULTS, min_entry_rrr: 2, min_entry_rrr_by_mode: { scalp: 1.5 } };
  assert.equal(minEntryRrrBlock(S, SYM, { entry: 4100, sl: 4095, tp: 4110, mode: "scalp" }), null);
  assert.equal(minEntryRrrBlock(S, SYM, { entry: 4100, sl: 4095, tp: 4110, mode: "intraday" })?.detail, "net RRR 1.76, more than 2.00 needed");
  assert.equal(minEntryRrrBlock(S, SYM, { entry: 4100, sl: 4095, tp: 4110 })?.detail, "net RRR 1.76, more than 2.00 needed", "no mode: the global");
});

test("RRR2-2 the setting: null by default; an object of modes, each null or 1..10; empty is null; an era switch only when set", () => {
  assert.equal(OMEGA_DEFAULTS.min_entry_rrr_by_mode, null);
  assert.deepEqual(settingsFrom({ min_entry_rrr_by_mode: { scalp: 1.5, swing: 2.5 } }).settings.min_entry_rrr_by_mode, { scalp: 1.5, swing: 2.5 });
  assert.equal(settingsFrom({ min_entry_rrr_by_mode: { scalp: null } }).settings.min_entry_rrr_by_mode, null, "no mode set is off");
  assert.equal(settingsFrom({ min_entry_rrr_by_mode: null }, { ...OMEGA_DEFAULTS, min_entry_rrr_by_mode: { scalp: 1.5 } }).settings.min_entry_rrr_by_mode, null);
  assert.deepEqual(settingsFrom({}, { ...OMEGA_DEFAULTS, min_entry_rrr_by_mode: { range: 2 } }).settings.min_entry_rrr_by_mode, { range: 2 }, "kept when not sent");
  for (const bad of [{ scalp: 0.5 }, { swing: 11 }, { intraday: "2" }, { day: 2 }, [2], 2, "x"]) {
    assert.match(settingsFrom({ min_entry_rrr_by_mode: bad }).error, /min_entry_rrr_by_mode must be null \(off\)/, JSON.stringify(bad));
  }
  // The global setting is kept beside it, unchanged.
  assert.equal(settingsFrom({ min_entry_rrr: 2, min_entry_rrr_by_mode: { scalp: 1.5 } }).settings.min_entry_rrr, 2);
  assert.ok(ERA_SWITCHES.includes("min_entry_rrr_by_mode"));
  assert.deepEqual(eraSwitches(OMEGA_DEFAULTS), [], "the default adds nothing: no new era at the merge");
  assert.deepEqual(eraSwitches({ ...OMEGA_DEFAULTS, min_entry_rrr_by_mode: { scalp: 1.5 } }), ['min_entry_rrr_by_mode={"scalp":1.5}']);
});

test("RRR2-3 planIntents: null is byte for byte today's plan over every hand input; set, the signal's mode decides", () => {
  for (const [name, input] of handInputs()) {
    assert.deepEqual(planIntents({ ...input, settings: { ...input.settings, min_entry_rrr_by_mode: null } }), planIntents(input), name);
    // A mode value equal to the global one is the global gate (the same plan).
    const g = { ...input.settings, min_entry_rrr: 1.5 };
    const mode = input.signal?.trading_mode;
    if (mode) assert.deepEqual(planIntents({ ...input, settings: { ...g, min_entry_rrr_by_mode: { [mode]: 1.5 } } }), planIntents({ ...input, settings: g }), `${name} same value`);
  }
  const open = new Map(handInputs()).get("open");
  const kinds = (r) => r.intents.map((i) => i.kind);
  // The fixture's BUY nets 1.76: under the global 2 it is blocked; scalp's 1.5 lets it open in scalp only.
  const S = { ...open.settings, min_entry_rrr: 2, min_entry_rrr_by_mode: { scalp: 1.5 } };
  assert.ok(kinds(planIntents({ ...open, signal: { ...open.signal, trading_mode: "scalp" }, settings: S })).includes("open"), "scalp 1.5 opens");
  for (const mode of ["intraday", "swing", "range"]) {
    const r = planIntents({ ...open, signal: { ...open.signal, trading_mode: mode }, settings: S });
    assert.equal(kinds(r).includes("open"), false, mode);
    assert.equal(r.notes.find((n) => n.code === "rrr_below_min")?.detail, "net RRR 1.76, more than 2.00 needed", mode);
  }
  // A mode value alone (no global) gates only that mode.
  const only = { ...open.settings, min_entry_rrr: null, min_entry_rrr_by_mode: { swing: 2.5 } };
  assert.equal(planIntents({ ...open, signal: { ...open.signal, trading_mode: "swing" }, settings: only }).notes.find((n) => n.code === "rrr_below_min")?.detail, "net RRR 1.76, more than 2.50 needed");
  assert.ok(kinds(planIntents({ ...open, signal: { ...open.signal, trading_mode: "intraday" }, settings: only })).includes("open"));
});

test("RRR2-4 resting limits: checked at the mode their place_limit recorded; the cost is recorded whenever a minimum applies", () => {
  const ISSUED = Date.parse("2026-11-20T11:00:00Z"), NOW = ISSUED + 5 * 60_000;
  const signal = {
    side: "BUY", action: "ENTER_LIMIT", entry: 4100, stop: 4095, tp1: 4110, issued_ms: ISSUED, decided_ms: ISSUED + 60_000, expires_ms: ISSUED + 15 * 60_000, blackout: false, kill: false, paused: false,
    feed_basis: 0.2, feed_basis_known: true, key_levels: "4099.8:4100.1,4100.3:4100.6", power: 0.4, power_ms: ISSUED,
    quorum_long_share: 0.7, quorum_short_share: 0.2, veto_long: false, veto_short: false, trading_mode: "scalp", trade_agent: "zone_pullback"
  };
  const executor = {
    connected: true, received_ms: NOW - 2_000, executor: { version: "1.21" },
    account: { trade_mode: "demo", currency: "USD", margin_mode: "hedging", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 4101, ask: 4101.2, spread_points: 20 },
    positions: [], orders: []
  };
  const entryCouncil = { id: openId(ISSUED, "BUY"), status: "answered", choice: "place_limit", rule: "test", reason: "the test's answer" };
  const place = (settings) => planIntents({ signal, control: { mode: "active" }, settings: { ...OMEGA_DEFAULTS, enabled: true, tp_ladder: false, entry_order: "limit", ...settings }, executor, now: NOW, engineEnabled: true, entryCouncil }).intents.find((i) => i.kind === "place_limit");
  // Scalp 1.5 alone (no global): placed, with its cost recorded; null: no cost, as #804.
  assert.equal(place({ min_entry_rrr_by_mode: { scalp: 1.5 } }).rrr_cost_px, 0.43);
  assert.equal("rrr_cost_px" in place({ min_entry_rrr_by_mode: null }), false);
  assert.equal("rrr_cost_px" in place({ min_entry_rrr_by_mode: { swing: 2.5 } }), false, "another mode's value does not apply to a scalp entry");
  // The resting check: an order recorded as scalp passes 1.5 while an intraday one fails the global 2.
  const o = { ticket: 7, type: "BUY_LIMIT", price_open: 4100, sl: 4095, tp: 4110, source: "omega" };
  const S = { ...OMEGA_DEFAULTS, min_entry_rrr: 2, min_entry_rrr_by_mode: { scalp: 1.5 } };
  assert.deepEqual(rrrFailingPending(S, SYM, [o], { 7: { mode: "scalp", rrr_cost_px: 0.43 } }), []);
  assert.equal(rrrFailingPending(S, SYM, [o], { 7: { mode: "intraday", rrr_cost_px: 0.43 } }).length, 1);
  assert.equal(rrrFailingPending(S, SYM, [o], {}).length, 1, "no recorded mode: the global");
  assert.deepEqual(rrrFailingPending(OMEGA_DEFAULTS, SYM, [o], {}), [], "off: nothing");
});

test("RRR2-5 v4 replays the same gate: null is today's replay byte for byte", () => {
  for (const s of replayScenarios()) {
    const base = replayOmega4(s.opts);
    assert.deepEqual(replayOmega4({ ...s.opts, settings: { ...s.opts.settings, min_entry_rrr_by_mode: null } }), base, `${s.name} off`);
    const all10 = Object.fromEntries(MIN_ENTRY_RRR_MODES.map((m) => [m, 10]));
    const gated = replayOmega4({ ...s.opts, settings: { ...s.opts.settings, min_entry_rrr_by_mode: all10 } });
    assert.equal(Object.values(gated.records).filter((r) => ["filled", "closed", "open"].includes(r.omega4_status)).length, 0, s.name);
  }
});
