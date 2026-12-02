import test from "node:test";
import assert from "node:assert/strict";
import { applySmcConfirmGate, eaSignal, EA_SERIES_KEY } from "../src/ea-signal.mjs";
import { smcConfirmStamp, SMC_CONFIRM_VERSION } from "../src/smc-confirm.mjs";
import { smcConfirmStep } from "../src/smc-confirm-step.mjs";
import { confirmOf } from "../src/smc-structure-view.mjs";
import { FEATURE_SWITCH_OVERRIDE_KEY } from "../src/feature-switches.mjs";
import { nextEra, eraStep, withSmcConfirmEra, readSmcConfirmEra, SMC_CONFIRM_ERA_TOKEN, ENGINE_BEHAVIOUR_HASH, ENGINE_CODE_HASH, OMEGA4_ERA_KEY } from "../src/ledger-omega4.mjs";

const M5 = 300_000;
const T0 = Date.parse("2026-12-01T00:00:00.000Z");
/** The same seeded zigzag as test/smc-confirm.test.mjs: 120 closed 5m bars, then the given closes. */
function series(count = 120, tail = []) {
  const bars = [];
  let price = 100;
  for (let i = 0; i < count + tail.length; i += 1) {
    const open = price;
    const close = i < count ? 100 + 2 * Math.sin((i * Math.PI) / 6) : tail[i - count];
    bars.push({ open_time: new Date(T0 + i * M5).toISOString(), close_time: new Date(T0 + (i + 1) * M5).toISOString(), open, high: Math.max(open, close) + 0.1, low: Math.min(open, close) - 0.1, close });
    price = close;
  }
  return bars;
}
const CLOSE = T0 + 120 * M5; // the decision's 15m close: bar 119's close
const KEY = `OANDA:XAUUSD:15:${CLOSE - 900_000}`;
const DECISION = { decision_key: KEY, stance: "BUY", confidence: 0.6, trade: { side: "BUY", action: "ENTER_LIMIT", entry: 100.5, stop: 99, target: "tp2", tp: 104, rrr: 2.3 } };

const kv = (entries = []) => {
  const store = new Map(entries);
  return { store, get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); } };
};

// --- the era (option b): only "on" is part of the switch signature --------------------------------------------------

const SINCE = Date.parse("2026-12-01T00:00:00Z");
const ERA = { behaviour_hash: ENGINE_BEHAVIOUR_HASH, code_hash: ENGINE_CODE_HASH, switches: [], since_ms: SINCE, commit: null, seeded: false, reason: "seed", previous: [], carried: [] };
const OMEGA = { switches: [], updated_ms: SINCE - 1000 };
const step = (stored, smc, now, deployedMs = null) => {
  const { switches, switchesMs } = withSmcConfirmEra(OMEGA, smc, stored.switches, deployedMs);
  return nextEra(stored, { switches, switchesMs, now, deployedMs });
};

test("SCL-1 era: off -> record keeps the era; record -> on starts one at the override's time; on -> off starts one", () => {
  const A = SINCE + 3_600_000, B = A + 3_600_000;
  const rec = step(ERA, { token: null, at_ms: A - 60_000 }, A);
  assert.equal(rec.changed, false, "record changes no behaviour: the era is kept");
  const on = step(ERA, { token: SMC_CONFIRM_ERA_TOKEN, at_ms: A }, A + 300_000);
  assert.equal(on.changed, true);
  assert.deepEqual(on.era.switches, [SMC_CONFIRM_ERA_TOKEN]);
  assert.equal(on.era.since_ms, A, "from the owner's override time");
  assert.equal(on.era.reason, "switch on: smc_confirm=on");
  const off = step(on.era, { token: null, at_ms: B }, B + 300_000);
  assert.equal(off.changed, true);
  assert.deepEqual(off.era.switches, []);
  assert.equal(off.era.since_ms, B);
  assert.equal(off.era.reason, "switch off: smc_confirm=on");
  assert.equal(off.era.previous[0].until_ms, B);
});

test("SCL-2 era: the parity restarts as a display only; the behaviour and code hashes are the build's", () => {
  const A = SINCE + 3_600_000;
  const on = step(ERA, { token: SMC_CONFIRM_ERA_TOKEN, at_ms: A }, A + 1);
  assert.equal(on.era.behaviour_hash, ENGINE_BEHAVIOUR_HASH, "no behaviour change recorded: the gate is a switch, not a new fingerprint");
  assert.equal(on.era.code_hash, ENGINE_CODE_HASH);
  assert.equal(on.era.previous[0].behaviour_hash, ENGINE_BEHAVIOUR_HASH);
  // The store unreadable keeps the stored token; the settings unreadable keep the Omega part.
  assert.deepEqual(withSmcConfirmEra(OMEGA, null, on.era.switches).switches, [SMC_CONFIRM_ERA_TOKEN]);
  assert.deepEqual(withSmcConfirmEra(null, null, on.era.switches), { switches: null, switchesMs: null });
  assert.deepEqual(withSmcConfirmEra(null, { token: null, at_ms: A }, ["entry_order=council", SMC_CONFIRM_ERA_TOKEN]).switches, ["entry_order=council"]);
  // An env-set "on" (no override time) starts at the deploy; an Omega switch and the token at once: the later time.
  assert.equal(withSmcConfirmEra(OMEGA, { token: SMC_CONFIRM_ERA_TOKEN, at_ms: null }, [], A - 5).switchesMs, A - 5);
  const both = withSmcConfirmEra({ switches: ["entry_order=council"], updated_ms: A + 10 }, { token: SMC_CONFIRM_ERA_TOKEN, at_ms: A }, []);
  assert.deepEqual(both, { switches: ["entry_order=council", SMC_CONFIRM_ERA_TOKEN], switchesMs: A + 10 });
});

test("SCL-3 eraStep reads the owner's override (KV) and its time; the env value counts when there is none", async () => {
  const A = SINCE + 7_200_000;
  const cache = kv([[OMEGA4_ERA_KEY, JSON.stringify(ERA)], [FEATURE_SWITCH_OVERRIDE_KEY, JSON.stringify({ SMC_CONFIRM_MODE: { value: "on", actor: "owner", at: new Date(A).toISOString() } })]]);
  const DB = { prepare: () => ({ first: async () => ({ settings: "{}", updated_ms: SINCE - 1000 }) }) };
  const r = await eraStep({ SIGNAL_CACHE: cache, DB }, { now: A + 60_000 });
  assert.deepEqual(r.era.switches, [SMC_CONFIRM_ERA_TOKEN]);
  assert.equal(r.era.since_ms, A);
  assert.deepEqual(await readSmcConfirmEra({ SIGNAL_CACHE: kv(), SMC_CONFIRM_MODE: "on" }), { token: SMC_CONFIRM_ERA_TOKEN, at_ms: null });
  assert.deepEqual(await readSmcConfirmEra({ SIGNAL_CACHE: kv(), SMC_CONFIRM_MODE: "record" }), { token: null, at_ms: null });
  assert.equal(await readSmcConfirmEra({ SIGNAL_CACHE: { get: async () => { throw new Error("kv down"); } } }), null);
});

// --- the gate --------------------------------------------------------------------------------------------------------

test("SCL-4 the gate: confirmed passes with smc_confirm; waiting, missing, unread and the other side's confirmation have no side", () => {
  const sig = { signal_id: KEY, side: "BUY", action: "ENTER_LIMIT", entry: 100.5, stop: 99, tp1: 104 };
  assert.deepEqual(applySmcConfirmGate(sig, { side: "BUY", status: "confirmed" }), { ...sig, smc_confirm: "confirmed" });
  for (const [c, reason] of [[{ side: "BUY", status: "waiting" }, "waiting"], [{ side: "BUY", status: "missing" }, "missing"], [{ side: "BUY", status: "unread" }, "unread"], [{ side: "SELL", status: "confirmed" }, "unread"], [null, "unread"]]) {
    const g = applySmcConfirmGate(sig, c);
    assert.deepEqual([g.side, g.signal_id, g.entry, g.awaiting_side, g.awaiting_signal_id, g.awaiting_reason, g.smc_confirm], ["NONE", "", 0, "BUY", KEY, `smc_confirm_5m_${reason}`, reason]);
  }
  const none = { signal_id: "", side: "NONE" };
  assert.equal(applySmcConfirmGate(none, null), none, "no entry: untouched");
});

test("SCL-5 eaSignal: off and record are byte-equal to no switch; on gates on the 5m series", async () => {
  const envOf = (extra = {}, bars = null) => ({
    SIGNAL_CACHE: kv([["decision-engine:latest", JSON.stringify(DECISION)], ...(bars ? [[EA_SERIES_KEY, JSON.stringify({ candles: bars })]] : [])]),
    DB: { prepare: () => ({ bind: () => ({ first: async () => null, all: async () => ({ results: [] }) }), first: async () => null, all: async () => ({ results: [] }) }) },
    ...extra
  });
  const rally = series(120, [103, 106, 108]);
  const now = Date.parse(rally.at(-1).close_time) + 1000;
  const plain = JSON.stringify(await eaSignal(envOf({}, rally), { now }));
  assert.equal(JSON.parse(plain).side, "BUY");
  assert.equal(JSON.stringify(await eaSignal(envOf({ SMC_CONFIRM_MODE: "off" }, rally), { now })), plain);
  assert.equal(JSON.stringify(await eaSignal(envOf({ SMC_CONFIRM_MODE: "record" }, rally), { now })), plain, "record changes nothing the EA reads");
  const on = await eaSignal(envOf({ SMC_CONFIRM_MODE: "on" }, rally), { now });
  assert.deepEqual([on.side, on.smc_confirm], ["BUY", "confirmed"]);
  assert.deepEqual({ ...on, smc_confirm: undefined }, { ...JSON.parse(plain), smc_confirm: undefined }, "confirmed: the same signal plus smc_confirm");
  const flat = series(120, [100.1, 100.2, 100.1]);
  const missing = await eaSignal(envOf({ SMC_CONFIRM_MODE: "on" }, flat), { now: Date.parse(flat.at(-1).close_time) + 1000 });
  assert.deepEqual([missing.side, missing.awaiting_reason], ["NONE", "smc_confirm_5m_missing"]);
  const unread = await eaSignal(envOf({ SMC_CONFIRM_MODE: "on" }), { now });
  assert.deepEqual([unread.side, unread.awaiting_reason], ["NONE", "smc_confirm_5m_unread"], "no 5m bars: fail closed");
});

// --- record: the stamp, the 5-minute step, the view's row -------------------------------------------------------------

test("SCL-6 the stamp: a pending, price-free confirmation on BUY or SELL decisions while the mode is record or on", () => {
  assert.equal(smcConfirmStamp(DECISION, {}), null);
  assert.equal(smcConfirmStamp({ ...DECISION, stance: "WAIT" }, { SMC_CONFIRM_MODE: "record" }), null);
  assert.deepEqual(smcConfirmStamp(DECISION, { SMC_CONFIRM_MODE: "record" }), { schema: SMC_CONFIRM_VERSION, status: "waiting", side: "BUY", n: 3, tier: "internal", bars_after: 0, kind: null, at_ms: null, mode: "record" });
});

test("SCL-7 the 5-minute step finishes open confirmations, writes only moves, updates the cached latest; off reads nothing", async () => {
  const rally = series(120, [103, 106, 108]);
  const now = Date.parse(rally.at(-1).close_time) + 1000;
  const calls = [];
  const DB = { prepare: (sql) => ({ bind: (...args) => ({ all: async () => { calls.push({ sql, args }); return { results: [{ decision_key: KEY, side: "BUY", st: "waiting" }, { decision_key: "OANDA:XAUUSD:15:1", side: "SELL", st: "confirmed" }] }; }, run: async () => { calls.push({ sql, args }); return { meta: { changes: 1 } }; } }) }) };
  const cache = kv([[EA_SERIES_KEY, JSON.stringify({ candles: rally })], ["decision-engine:latest", JSON.stringify(DECISION)]]);
  assert.deepEqual(await smcConfirmStep({ DB, SIGNAL_CACHE: cache }, { now }), { status: "off" });
  assert.equal(calls.length, 0);
  const r = await smcConfirmStep({ DB, SIGNAL_CACHE: cache, SMC_CONFIRM_MODE: "record" }, { now });
  assert.deepEqual(r, { status: "written", decisions: [{ decision_key: KEY, status: "confirmed" }] });
  const upd = calls.find((c) => c.sql.startsWith("UPDATE"));
  const written = JSON.parse(upd.args[0]);
  assert.deepEqual([written.status, written.side, written.mode, upd.args[1]], ["confirmed", "BUY", "record", KEY]);
  assert.ok(!/\b(open|high|low|close|price|entry|stop)\b/.test(Object.keys(written).join(" ")), "price-free");
  assert.equal(JSON.parse(cache.store.get("decision-engine:latest")).smc_confirm.status, "confirmed");
  assert.equal((await smcConfirmStep({ SIGNAL_CACHE: cache, SMC_CONFIRM_MODE: "on", DB: { prepare: () => { throw new Error("d1 down"); } } }, { now })).status, "failed");
});

test("SCL-8 the view's row: the mode and the latest decision's status, price-free", () => {
  assert.deepEqual(confirmOf("off", null), { mode: "off", side: null, status: null, kind: null, at_ms: null });
  assert.deepEqual(confirmOf("record", { ...DECISION, smc_confirm: { status: "confirmed", side: "BUY", kind: "BOS", at_ms: 5, entry: 1 } }), { mode: "record", side: "BUY", status: "confirmed", kind: "BOS", at_ms: 5 });
  assert.deepEqual(confirmOf("on", { stance: "WAIT" }), { mode: "on", side: null, status: null, kind: null, at_ms: null });
});

// --- v4: the replay gates as live does while the era says "on" --------------------------------------------------------

test("SCL-9 v4 applies the gate from the eras' history; its signal equals the live gate on the same 5m bars; off is byte for byte", async () => {
  const { replayOmega4, smcConfirmHistory } = await import("../src/ledger-omega4.mjs");
  const { smcConfirm5m } = await import("../src/smc-confirm.mjs");
  const { C, WARM, M1: m1, path, lerp, decision, sellTrade, dec, base, levels } = await import("./fixtures/omega-v4-replay.mjs");
  const history = smcConfirmHistory({ since_ms: C - WARM, switches: [SMC_CONFIRM_ERA_TOKEN], previous: [{ since_ms: 0, switches: [] }] });
  assert.deepEqual(history, [{ at_ms: 0, on: false }, { at_ms: C - WARM, on: true }]);
  // A 60-minute swing before the close (pivots on the 5m chart), then a drop through the last swing low after it
  // (confirmed), or a shallow drift that breaks nothing (missing: v4 trades nothing, as live sends nothing).
  for (const [low, expect] of [[1990, "confirmed"], [1999.7, "missing"]]) {
    const drop = lerp([[C, 2000], [C + 10 * m1, low], [C + 40 * m1, low]]);
    const price = (t) => (t < C ? Math.round((2000 + 2 * Math.sin((2 * Math.PI * t) / 3_600_000)) * 1000) / 1000 : drop(t));
    const bars = path(C - WARM, C + 40 * m1, price);
    const d0 = decision({ close: C, trade: sellTrade(2000, 2020, 1970), lv: levels([[1940, 1942]]) });
    const opts = { ...base(), bars, decisions: [dec(d0)], to: C + 40 * m1 };
    const run = (over = {}) => { const trace = []; const r = replayOmega4({ ...opts, ...over, trace }); return { r, trace }; };
    const off = run(), never = run({ smcConfirm: { history: [{ at_ms: 0, on: false }] } });
    assert.equal(JSON.stringify(never.r.records), JSON.stringify(off.r.records), "a history never on: no gate");
    assert.equal(JSON.stringify(never.trace.map((t) => t.input.signal)), JSON.stringify(off.trace.map((t) => t.input.signal)));
    const on = run({ smcConfirm: { history } });
    // The live path's 5m series: the same 1m bars rolled up independently of v4's aggregate.
    const c5 = [];
    for (const b of bars) {
      const t0 = Math.floor(Date.parse(b.open_time) / (5 * m1)) * 5 * m1, last = c5.at(-1);
      if (last && last.t0 === t0) { last.high = Math.max(last.high, b.high); last.low = Math.min(last.low, b.low); last.close = b.close; }
      else c5.push({ t0, open_time: new Date(t0).toISOString(), close_time: new Date(t0 + 5 * m1).toISOString(), open: b.open, high: b.high, low: b.low, close: b.close });
    }
    const offAt = new Map(off.trace.map((t) => [t.now, t.input.signal]));
    const seen = new Set();
    for (const t of on.trace) {
      const plain = offAt.get(t.now);
      if (!plain || (plain.side !== "SELL" && plain.side !== "BUY")) { assert.deepEqual(t.input.signal, plain, "no entry: untouched"); continue; }
      const live = applySmcConfirmGate(plain, smcConfirm5m(c5, { closeMs: C, side: plain.side, now: t.now }));
      assert.deepEqual(t.input.signal, live, `v4 equals the live gate at ${new Date(t.now).toISOString()}`);
      seen.add(live.smc_confirm);
    }
    const rec = Object.values(on.r.records)[0];
    if (expect === "confirmed") {
      assert.deepEqual([...seen], ["confirmed"]);
      assert.equal(rec.omega4_status, Object.values(off.r.records)[0].omega4_status, "confirmed: traded as without the gate");
    } else {
      // Never confirmed: the signal has no side at any minute, so planIntents is never asked (an empty trace) and the
      // decision's record is a skip on the gate, as live sends the EA nothing.
      assert.equal(on.trace.length, 0);
      assert.equal(Object.values(off.r.records)[0].omega4_status, "open", "without the gate it trades");
      assert.equal(rec.omega4_status, "skipped");
      assert.match(rec.omega4_gate ?? JSON.parse(rec.omega4_json).gate, /^smc_confirm_5m_/);
    }
  }
});
