// RFC #943 AL_INTEGRATION surface `levels` (src/al-levels.mjs, src/al-levels-snapshot.mjs; owner 2026-12-11: "jangan tiru
// cara entry-nya tapi gunakan knowledge yang ada di algo labs"). Algo Labs' zones, structure levels and PDH/PDL join the
// Key Level Agent's raw levels under "on"; "record" stores them on the decision only; "off" is today's byte for byte.
// Closed bars only: the decision reads the newest snapshot at or before its close, at most two 5m bars old.
import { parseAlIntegration } from "../src/al-integration.mjs";
import { ruleVersionOf } from "../src/mode-shadow.mjs";
import { AL_LEVEL_5M_FACTOR } from "../src/al-levels.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as se from "../src/strategy-engine.mjs";
import * as de from "../src/decision-engine.mjs";
import * as ea from "../src/ea-signal.mjs";
import * as oe from "../src/omega-engine.mjs";
import * as al from "../src/al-levels.mjs";
import { alLevelsSnapshotFrom, alZonesOf, alStructureOf } from "../src/al-levels-snapshot.mjs";
import { AL_INTEGRATION_SURFACES, AL_INTEGRATION_ON_BUILT, alIntegrationEffective } from "../src/al-integration.mjs";
import { switchByKey } from "../src/feature-switches.mjs";
import { ENGINE_CODE_HASH, ENGINE_BEHAVIOUR_HASH, ENGINE_CODE } from "../src/ledger-omega4.mjs";
import { gunzipJson, slimInputs } from "../src/strategy-inputs.mjs";
import { buildKeyLevels } from "../src/key-level-agent.mjs";
import { CAPTURE_2026_11_20_22 } from "./fixtures/z2-capture-2026-11-20-22.mjs";
import { d1, kv } from "./fixtures/mode-shadow.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRICE_LIKE = /\d{3,}\.\d/;
const DAY = 86_400_000, M15 = 900_000, M5 = 300_000;
const RFC2C_OFF = { SL_LIQUIDITY_BUFFER_MODE: "off", LIMIT_FIRST_DISCIPLINE_MODE: "off", SCALP_HORIZON_WEIGHTS_MODE: "off", ORB_REGIME_ROUTER_MODE: "off" };

const alLevelsModeOfWrangler = (w) => parseAlIntegration(w.match(/^\s*"AL_INTEGRATION":\s*"([^"]*)"/m)?.[1]).levels;

test("ALL-1 the surface: levels in AL_INTEGRATION, code default off, on-path built, wrangler record; no engine module, both hashes as pinned", () => {
  // MS2's rule version: on adds "+al_levels@1"; off and record add nothing. The 5m factor is the named judgement call.
  assert.equal(ruleVersionOf({ AL_INTEGRATION: "levels=record" }), ruleVersionOf({}));
  assert.match(ruleVersionOf({ AL_INTEGRATION: "levels=on" }), /\+al_levels@1/);
  assert.doesNotMatch(ruleVersionOf({}), /al_levels/);
  assert.equal(AL_LEVEL_5M_FACTOR, 0.75);
  // The full list is pinned in ALI0-1 and ALS-2; here only this surface's place in it.
  assert.ok(AL_INTEGRATION_SURFACES.includes("levels"));
  assert.ok(AL_INTEGRATION_ON_BUILT.includes("levels"));
  assert.deepEqual([al.alLevelsMode({}), al.alLevelsMode({ AL_INTEGRATION: "levels=record" }), al.alLevelsMode({ AL_INTEGRATION: "pm_shadow=record, levels=ON" }), al.alLevelsMode({ AL_INTEGRATION: "levels=bogus" })], ["off", "record", "on", "off"]);
  assert.deepEqual([alIntegrationEffective("levels=on").levels.effective, alIntegrationEffective("signal_stamp=on").signal_stamp.effective], ["on", "record"]);
  const row = switchByKey("AL_INTEGRATION");
  assert.equal(row.default_value, "off");
  assert.equal(parseAlIntegration(row.config_value).levels, "record", "wrangler records the levels; on is the owner's flip");
  assert.equal(parseAlIntegration(row.config_value).pm_shadow, "record");
  assert.ok(row.accepts("levels=on") && row.accepts("pm_shadow=record,levels=record"));
  assert.match(row.description, /levels adds Algo Labs' order blocks/);
  const wrangler = readFileSync(join(ROOT, "wrangler.jsonc"), "utf8");
  assert.equal(alLevelsModeOfWrangler(wrangler), "record", "the wrangler value parses to levels=record");
  assert.equal(Object.keys(ENGINE_CODE).some((m) => /al-levels|algo-labs|decision-engine|strategy-engine|key-level|zone-types/.test(m)), false, "nothing touched is in ENGINE_CODE");
  assert.deepEqual([ENGINE_CODE_HASH.slice(0, 8), ENGINE_BEHAVIOUR_HASH.slice(0, 8)], ["7f9523d8", "88a589e8"]);
});

// A synthetic 5m frame as buildMarketStructureFrame returns it (the fields the snapshot reads).
const P = 100;
const frame = (extra = {}) => ({
  available: true, price: P, atr: 1,
  primary_zones: [
    { kind: "order_block", side: "demand", tier: "swing", low: 98, high: 99, sd_confirmed: false },
    { kind: "breaker", side: "supply_breaker", tier: "internal", low: 102, high: 103, sd_confirmed: false },
    { kind: "fvg", side: "bullish_fvg", tier: "internal", low: 96, high: 97, sd_confirmed: false },
    { kind: "fvg", side: "bearish_fvg", tier: "internal", low: 104, high: 105, sd_confirmed: true },
    { kind: "order_block", side: "supply", tier: "internal", low: 101, high: 101.5, sd_confirmed: true },
    ...Array.from({ length: 6 }, (_, i) => ({ kind: "order_block", side: "demand", tier: "internal", low: 90 - i, high: 90.5 - i, sd_confirmed: false })),
  ],
  dealing_range: { high: 110, low: 90, eq: 100 },
  trend: { swing_dir: 1, internal_dir: 1, last_event: { kind: "CHoCH+", direction: 1, price: 106 } },
  ...extra,
});

test("ALL-2 the snapshot builder: OBs, breakers and S&D-confirmed zones (an FVG only when confirmed), the nearest four a side; structure per frame; PDH/PDL", () => {
  const at = Date.UTC(2026, 11, 11, 10, 15);
  const snap = alLevelsSnapshotFrom({ frame5m: frame(), frame15m: frame({ trend: { last_event: { kind: "BOS", price: 107 } } }), frame1h: { available: false }, pdh: 112, pdl: 88, barCloseMs: at, now: at + 8_000 });
  // v2 (KEY_LEVEL_SET algo_labs, 2026-12-12): the snapshot adds `targets`; the record stamp keeps AL_LEVELS_SCHEMA.
  assert.equal(snap.schema, al.AL_LEVELS_SNAPSHOT_SCHEMA);
  assert.deepEqual([snap.bar_close_ms, snap.at_ms], [at, at + 8_000]);
  const z = snap.zones;
  assert.equal(z.filter((x) => x.side === "demand").length, al.AL_LEVELS_ZONES_PER_SIDE, "the nearest four demand zones");
  assert.ok(z.some((x) => x.kind === "order_block" && x.side === "demand" && x.low === 98 && x.tier === "swing"));
  assert.ok(z.some((x) => x.kind === "breaker" && x.side === "supply"));
  assert.ok(z.some((x) => x.kind === "fvg" && x.side === "supply" && x.sd === true), "a confirmed FVG joins");
  assert.equal(z.some((x) => x.kind === "fvg" && x.side === "demand"), false, "an unconfirmed FVG does not");
  assert.equal(z.some((x) => x.low === 85), false, "the far demand boxes beyond four drop");
  assert.ok(z.every((x) => x.tf === "5m"));
  assert.deepEqual(snap.structure, [
    { kind: "swing_high", tf: "5m", price: 110 }, { kind: "swing_low", tf: "5m", price: 90 }, { kind: "choch", tf: "5m", price: 106 },
    { kind: "swing_high", tf: "15m", price: 110 }, { kind: "swing_low", tf: "15m", price: 90 }, { kind: "bos", tf: "15m", price: 107 },
  ]);
  assert.deepEqual(snap.prev_day, { pdh: 112, pdl: 88 });
  // No frame, no bar close.
  assert.deepEqual(alZonesOf({ available: false }), []);
  assert.deepEqual(alStructureOf(null, "1H"), []);
  assert.equal(alLevelsSnapshotFrom({ frame5m: frame() }), null);
  assert.ok(JSON.stringify(snap).length < 2_000, "small");
});

test("ALL-3 closed bars only: the newest snapshot at or before the close, at most two 5m bars old; the ring keeps four", () => {
  const close = Date.UTC(2026, 11, 11, 10, 15);
  const snap = (ms) => ({ schema: al.AL_LEVELS_SCHEMA, bar_close_ms: ms, at_ms: ms + 8_000, zones: [], structure: [], prev_day: { pdh: null, pdl: null } });
  let ring = [];
  for (let i = -5; i <= 1; i++) ring = al.alLevelsRingWith(ring, snap(close + i * M5));
  assert.equal(ring.length, al.AL_LEVELS_RING);
  assert.deepEqual(ring.map((s) => (s.bar_close_ms - close) / M5), [-2, -1, 0, 1]);
  assert.equal(al.alLevelsSnapshotAt(ring, close).bar_close_ms, close, "the bar after the close is never read");
  assert.equal(al.alLevelsRingWith(ring, snap(close)).filter((s) => s.bar_close_ms === close).length, 1);
  assert.equal(al.alLevelsSnapshotAt([snap(close - 3 * M5)], close), null, "stale");
  assert.equal(al.alLevelsSnapshotAt([snap(close - 2 * M5)], close).bar_close_ms, close - 2 * M5);
  assert.equal(al.alLevelsSnapshotAt([snap(close + M5)], close), null, "lookahead");
  assert.equal(al.alLevelsSnapshotAt([], close), null);
  assert.equal(al.alLevelsSnapshotAt(ring, NaN), null);
  assert.equal(al.closeAtOrBefore(close + 5_000), close);
  // The inputs' form: unavailable keeps the mode, empty lists; off gives nothing.
  assert.deepEqual(al.alLevelsInputsOf(null, { mode: "on" }), { mode: "on", available: false, bar_close_ms: null, age_ms: null, zones: [], structure: [], prev_day: { pdh: null, pdl: null } });
  assert.equal(al.alLevelsInputsOf(snap(close), { mode: "off" }), null);
  assert.equal(al.alLevelsInputsOf(snap(close - M5), { mode: "record", closeMs: close }).age_ms, M5);
});

test("ALL-4 the store: off reads and writes nothing; record and on keep the ring; an unreadable store is unavailable, never a throw", async () => {
  const close = Date.UTC(2026, 11, 11, 10, 15);
  const snap = alLevelsSnapshotFrom({ frame5m: frame(), pdh: 112, pdl: 88, barCloseMs: close });
  let puts = 0, gets = 0;
  const store = new Map();
  const kvSpy = { get: async (k) => { gets += 1; return store.get(k) ?? null; }, put: async (k, v) => { puts += 1; store.set(k, v); } };
  assert.equal(await al.writeAlLevelsSnapshot({ SIGNAL_CACHE: kvSpy }, snap), "off");
  assert.equal(await al.readAlLevels({ SIGNAL_CACHE: kvSpy }, { closeMs: close }), null);
  assert.deepEqual([puts, gets], [0, 0]);
  const env = { SIGNAL_CACHE: kvSpy, AL_INTEGRATION: "levels=record" };
  assert.equal(await al.writeAlLevelsSnapshot(env, snap), "written");
  assert.equal(JSON.parse(store.get(al.AL_LEVELS_SNAPSHOT_KEY)).length, 1);
  const r = await al.readAlLevels(env, { closeMs: close + 2 * 60_000 });
  assert.deepEqual([r.mode, r.available, r.zones.length > 0, r.prev_day], ["record", true, true, { pdh: 112, pdl: 88 }]);
  assert.equal((await al.readAlLevels(env, { closeMs: close - M5 })).available, false, "before the snapshot's bar: unavailable");
  const broken = { AL_INTEGRATION: "levels=on", SIGNAL_CACHE: { get: async () => { throw new Error("kv down"); }, put: async () => { throw new Error("kv down"); } } };
  assert.equal((await al.readAlLevels(broken, { closeMs: close })).available, false);
  assert.equal(await al.writeAlLevelsSnapshot(broken, snap), "failed");
});

test("ALL-5 raw levels: on only; each tagged source algo_labs in its kind's family; a zone counts its Algo Labs members", () => {
  const snap = alLevelsSnapshotFrom({ frame5m: frame(), frame1h: frame(), pdh: 112, pdl: 88, barCloseMs: 1 });
  for (const mode of ["record", "off"]) assert.deepEqual(al.alRawLevels({ ...al.alLevelsInputsOf(snap, { mode: "record" }), mode }), []);
  assert.deepEqual(al.alRawLevels(al.alLevelsInputsOf(null, { mode: "on" })), [], "unavailable: none");
  const raw = al.alRawLevels(al.alLevelsInputsOf(snap, { mode: "on" }));
  assert.ok(raw.length > 0 && raw.every((l) => l.source === "algo_labs" && /Algo Labs/.test(l.label)));
  assert.deepEqual([...new Set(raw.map((l) => l.kind))].sort(), ["fvg", "order block", "previous", "swing"]);
  assert.deepEqual([...new Set(raw.map((l) => l.tf))].sort(), ["5", "60", "D"]);
  const ob = raw.find((l) => l.label === "5m Algo Labs demand order block bottom" && l.price === 98);
  assert.equal(ob.weight, 0.52, "0.7 x the 5m factor 0.75");
  assert.equal(raw.find((l) => l.label === "5m Algo Labs supply order block (S&D confirmed) top").weight, 0.64);
  assert.equal(raw.find((l) => l.label === "1H Algo Labs swing high").weight, 0.9, "the agent's TF_WEIGHT scales it");
  // In the Key Level Agent: members carry the source, zones count them; without them the reading is as before.
  const base = buildKeyLevels({ price: P, atrH1: 4, patterns: "off" });
  const withAl = buildKeyLevels({ price: P, atrH1: 4, patterns: "off", alLevels: raw });
  assert.deepEqual(buildKeyLevels({ price: P, atrH1: 4, patterns: "off", alLevels: [] }), base);
  assert.equal(withAl.raw_count, base.raw_count + raw.length);
  const tagged = withAl.zones.filter((z) => z.al_levels);
  assert.ok(tagged.length > 0);
  for (const z of tagged) assert.equal(z.al_levels, z.members.filter((m) => m.source === "algo_labs").length);
  assert.equal(base.zones.some((z) => "al_levels" in z || z.members.some((m) => "source" in m)), false);
});

test("ALL-6 the record: price-free counts per kind and levels in ATR from price; joined counts the key levels an Algo Labs level is part of (on)", () => {
  const snap = alLevelsSnapshotFrom({ frame5m: frame(), frame15m: frame(), pdh: 112, pdl: 88, barCloseMs: Date.UTC(2026, 11, 11, 10, 10) });
  const inputs = al.alLevelsInputsOf(snap, { mode: "record", closeMs: Date.UTC(2026, 11, 11, 10, 15) });
  const st = al.alLevelsStamp(inputs, { price: P, atrH1: 4, keyLevels: [{ low: 1, high: 2, al_levels: 2 }] });
  assert.deepEqual(st.counts, { order_block: 5, breaker: 1, fvg: 1, sd_confirmed: 2, swing: 4, bos: 0, choch: 2, prev_day: 2 });
  assert.deepEqual([st.mode, st.available, st.age_s, st.joined, st.applied, st.snapshot_bar_close], ["record", true, 300, null, false, "2026-12-11T10:10:00.000Z"]);
  assert.ok(st.levels.length <= al.AL_LEVELS_RECORD_MAX);
  assert.deepEqual(st.levels.slice(0, 2), [
    { kind: "order_block", tf: "5m", side: "demand", dist_atr: -0.25, width_atr: 0.25 },
    { kind: "order_block", tf: "5m", side: "supply", sd: true, dist_atr: 0.25, width_atr: 0.13 },
  ], "nearest first; below price negative");
  assert.doesNotMatch(JSON.stringify(st), PRICE_LIKE);
  const on = al.alLevelsStamp({ ...inputs, mode: "on" }, { price: P, atrH1: 4, keyLevels: [{ low: 1, high: 2, al_levels: 2 }, { low: 3, high: 4 }] });
  assert.deepEqual([on.joined, on.applied], [1, true]);
  const un = al.alLevelsStamp(al.alLevelsInputsOf(null, { mode: "on" }), { price: P, atrH1: 4, keyLevels: [] });
  assert.deepEqual([un.available, un.applied, un.joined, un.levels], [false, false, 0, []]);
  assert.equal(al.alLevelsStamp(null), null);
  assert.equal(al.alLevelsStamp({ mode: "off" }), null);
});

// The frozen production capture of 2026-11-20 through runDecisionEngine (as PCG-5), with the strategy built from the
// inputs each run carries (the levels ride in the inputs, as loadStrategyInputs gives them).
async function captureRun() {
  const slim = await gunzipJson(CAPTURE_2026_11_20_22);
  const base = se.buildStrategy(slim);
  const now = slim.now - DAY, closeMs = Math.floor(now / M15) * M15, close = new Date(closeMs).toISOString();
  const row = (key, lean, action = "WAIT") => ({ key, label: key, role: key, available: true, lean, action, confidence: 0.6, summary: `${key} reads the chart.`, at: close, stale: false });
  const loaded = (inputs) => ({ inputs, strategy: se.buildStrategy(inputs), global: { timeframes: [row("D1", -0.5), row("H4", -0.45), row("H1", -0.4), row("M15", -0.35, "SELL"), row("NEWS", -0.2), row("MACRO", -0.1)] }, correlations: null, regime: "normal-trending" });
  const answer = (stance, entry) => ({ stance, bias: stance === "BUY" ? "BULLISH" : "BEARISH", confidence: 0.7, entry_type: entry, target: "tp1", summary: `Decision ${stance}, the witnesses lean that way.`, reasons: ["The witnesses lean that way."], risks: [], weighed: ["D1"] });
  const executor = (t) => ({
    connected: true, received_ms: t - 2_000, account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
    symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: base.price, ask: base.price + 0.2, spread_points: 20 },
    positions: [], orders: []
  });
  const run = async ({ mode = "intraday", ans, sw, alLevels = null }) => {
    de.resetDecisionSchemaCacheForTests();
    let calls = 0;
    const env = { DB: d1(), SIGNAL_CACHE: kv(), AI: { run: async () => { calls += 1; return { response: JSON.stringify(ans) }; } }, MODEL_RATE_LIMIT_RETRY_MS: "0", GLOBAL_DECISION_WEIGHTED: "true", STRATEGY_EXECUTION: "off", SQUEEZE_GUARD: "off", MODE_SHADOW_EVIDENCE: "off", COUNCIL_SKIP_BLOCKED: "on", ...RFC2C_OFF, ...(sw ? { AL_INTEGRATION: `levels=${sw}` } : {}) };
    await env.SIGNAL_CACHE.put(de.TRADING_MODE_KEY, mode);
    const data = loaded(alLevels ? { ...slim, alLevels } : slim);
    const warn = console.warn; console.warn = () => {};
    const sent = [];
    try { await de.runDecisionEngine(env, { barClose: close, now, clock: () => now + 5_000, loaded: data, send: async (m) => { sent.push(m); } }); } finally { console.warn = warn; }
    const stored = JSON.parse(env.DB.raw.prepare("SELECT decision_json FROM engine_decisions").get().decision_json);
    const signal = ea.eaSignalFromDecision({ decision: stored, now: now + 6_000 });
    const intents = oe.planIntents({ signal, control: { mode: "active" }, settings: { ...oe.OMEGA_DEFAULTS, enabled: true, tp_ladder: false }, executor: executor(now + 60_000), now: now + 60_000, engineEnabled: true });
    return { stored, signal, intents, calls, sent, strategy: data.strategy };
  };
  // A snapshot whose levels sit near the capture's price: an S&D-confirmed 5m demand OB, a 1H swing low and the PDL, below
  // price between two of today's key zones (so they add the order-block and previous-day families to the zone they meet).
  const p = base.price, a = base.atr_h1;
  const snapAt = (ms) => ({ schema: al.AL_LEVELS_SCHEMA, bar_close_ms: ms, at_ms: ms + 8_000, zones: [{ kind: "order_block", side: "demand", tf: "5m", tier: "internal", low: p - 0.85 * a, high: p - 0.8 * a, sd: true }], structure: [{ kind: "swing_low", tf: "1H", price: p - 0.82 * a }], prev_day: { pdh: null, pdl: p - 0.84 * a } });
  const inputsFor = (mode, ring) => al.alLevelsInputsOf(al.alLevelsSnapshotAt(ring, closeMs), { mode, closeMs });
  return { run, answer, snapAt, inputsFor, closeMs, slim, base };
}

test("ALL-7 the real capture: off is today's byte for byte; record is off's but for its own al_levels (stance, trade, EA signal, Omega)", async () => {
  const { run, answer, snapAt, inputsFor, closeMs } = await captureRun();
  const ring = [snapAt(closeMs - M5)];
  for (const mode of ["scalp", "intraday"]) {
    for (const ans of [answer("SELL", "market"), answer("SELL", "limit"), answer("BUY", "market")]) {
      const tag = `${mode} ${ans.stance} ${ans.entry_type}`;
      const base = await run({ mode, ans }), off = await run({ mode, ans, sw: "off" });
      const rec = await run({ mode, ans, sw: "record", alLevels: inputsFor("record", ring) });
      assert.equal("al_levels" in base.stored, false, `${tag}: unset adds nothing`);
      assert.equal("al_levels" in off.stored, false, `${tag}: off adds nothing`);
      assert.deepEqual([off.stored, off.signal, off.intents, off.calls, off.sent], [base.stored, base.signal, base.intents, base.calls, base.sent], `${tag}: off is today's`);
      const { al_levels: p, ...recRest } = rec.stored;
      assert.deepEqual([recRest, rec.signal, rec.intents, rec.calls, rec.sent], [off.stored, off.signal, off.intents, off.calls, off.sent], `${tag}: record changes nothing`);
      assert.deepEqual(rec.strategy, off.strategy, `${tag}: record's strategy is off's`);
      assert.deepEqual([p.mode, p.available, p.applied, p.joined, p.age_s], ["record", true, false, null, 300], tag);
      assert.deepEqual(p.counts, { order_block: 1, breaker: 0, fvg: 0, sd_confirmed: 1, swing: 1, bos: 0, choch: 0, prev_day: 1 });
      assert.doesNotMatch(JSON.stringify(p), PRICE_LIKE, `${tag}: price-free`);
      assert.doesNotMatch(de.decisionMessage(rec.stored), /Algo Labs/, `${tag}: the message says nothing`);
    }
  }
  // record with no snapshot in the inputs: unavailable, still off's decision.
  const ans = answer("SELL", "market");
  const off = await run({ ans, sw: "off" }), none = await run({ ans, sw: "record" });
  const { al_levels: p, ...rest } = none.stored;
  assert.deepEqual([rest, p.available], [off.stored, false]);
});

test("ALL-8 on: the Algo Labs levels join the key levels tagged algo_labs and change the plan; none, stale or after the close change nothing", async () => {
  const { run, answer, snapAt, inputsFor, closeMs } = await captureRun();
  const ans = answer("SELL", "market");
  const off = await run({ ans, sw: "off" });
  const on = await run({ ans, sw: "on", alLevels: inputsFor("on", [snapAt(closeMs - M5)]) });
  // The strategy's key levels: a zone holding the Algo Labs levels, each member tagged.
  const zones = on.strategy.key_levels.zones.filter((z) => z.al_levels > 0);
  assert.ok(zones.length >= 1, "an Algo Labs level is in a key zone");
  for (const z of zones) assert.ok(z.members.some((m) => m.source === "algo_labs" && /Algo Labs/.test(m.label)));
  // The recorded key levels carry the count; the record says the levels joined.
  assert.ok(on.stored.key_levels.some((k) => k.al_levels > 0), "a recorded key level holds an Algo Labs level");
  assert.deepEqual([on.stored.al_levels.mode, on.stored.al_levels.available, on.stored.al_levels.applied], ["on", true, true]);
  assert.ok(on.stored.al_levels.joined >= 1);
  assert.doesNotMatch(JSON.stringify(on.stored.al_levels), PRICE_LIKE);
  // The plan changes: the zone they meet becomes a candidate, so the short's first target is that zone (labelled by them).
  assert.notEqual(on.strategy.plan.tp1, off.strategy.plan.tp1, "the strategy's TP1 moved");
  assert.match(on.strategy.plan.tp1_note, /Algo Labs/);
  assert.notDeepEqual(on.stored.key_levels, off.stored.key_levels);
  // Every source of today's reading is still there (nothing removed): each member of each zone off had is in on's zones.
  const memberKeys = (s) => new Set(s.key_levels.zones.flatMap((z) => z.members.filter((m) => m.source !== "algo_labs").map((m) => `${m.kind}|${m.label}|${m.price}`)));
  const onKeys = memberKeys(on.strategy);
  for (const k of memberKeys(off.strategy)) assert.ok(onKeys.has(k), `still present: ${k}`);
  assert.deepEqual(Object.keys(on.strategy.key_levels.readers), Object.keys(off.strategy.key_levels.readers));
  assert.equal(on.strategy.key_levels.raw_count, off.strategy.key_levels.raw_count + al.alRawLevels(inputsFor("on", [snapAt(closeMs - M5)])).length);
  // Nothing new in the message.
  assert.doesNotMatch(de.decisionMessage(on.stored), /Algo Labs/);
  // None, stale (over ten minutes) or after the close: the decision, the signal and Omega are off's.
  for (const [label, ring] of [["none", []], ["stale", [snapAt(closeMs - 3 * M5)]], ["lookahead", [snapAt(closeMs + M5)]]]) {
    const r = await run({ ans, sw: "on", alLevels: inputsFor("on", ring) });
    const { al_levels: p, ...rest } = r.stored;
    assert.deepEqual([rest, r.signal, r.intents, r.calls], [off.stored, off.signal, off.intents, off.calls], label);
    assert.deepEqual([p.available, p.applied, p.joined], [false, false, 0], label);
    assert.deepEqual(r.strategy, off.strategy, label);
  }
});

test("ALL-9 KEY_LEVEL_SET: all and record read the levels in the reading; smc_ict leaves them out (rule (d) reads only the Z6 boxes)", async () => {
  const { slim, snapAt, inputsFor, closeMs } = await captureRun();
  const alOn = inputsFor("on", [snapAt(closeMs - M5)]);
  const build = (kls, alLevels = null) => se.buildStrategy({ ...slim, modes: { ...(slim.modes ?? {}), ...(kls === "all" ? {} : { keyLevelSet: kls }) }, ...(alLevels ? { alLevels } : {}) });
  for (const kls of ["all", "record"]) {
    const s = build(kls, alOn);
    assert.ok(s.key_levels.zones.some((z) => z.al_levels > 0), `${kls}: in the reading in force`);
  }
  const off = build("smc_ict"), on = build("smc_ict", alOn);
  assert.deepEqual([on.key_levels.zones, on.key_levels.sd_levels, on.key_levels.liquidity_targets, on.plan], [off.key_levels.zones, off.key_levels.sd_levels, off.key_levels.liquidity_targets, off.plan], "smc_ict: the set and its plan are as before");
  assert.equal(on.key_levels.zones.some((z) => z.al_levels > 0), false);
  // record's smc_ict shadow arm reads the same set (its filtered reading does not change).
  assert.deepEqual(build("record", alOn).key_level_set?.reading?.zones, build("record").key_level_set?.reading?.zones);
  // smc_ict_confluence: the Key Level Agent's candidates that meet the set; it builds either way.
  assert.ok(build("smc_ict_confluence", alOn).key_levels);
});

test("ALL-10 the inputs: loadStrategyInputs reads the snapshot at or before the close (off: no read); slimInputs keeps it only under on", async () => {
  const close = Date.UTC(2026, 11, 11, 10, 15);
  const snap = alLevelsSnapshotFrom({ frame5m: frame(), pdh: 112, pdl: 88, barCloseMs: close - M5 });
  let alReads = 0;
  const kvFor = () => ({ get: async (k) => { if (k === al.AL_LEVELS_SNAPSHOT_KEY) { alReads += 1; return JSON.stringify([snap]); } return null; }, put: async () => {} });
  const off = await se.loadStrategyInputs({ SIGNAL_CACHE: kvFor(), DB: null }, { now: close + 5_000 });
  assert.equal("alLevels" in off, false);
  assert.equal(alReads, 0, "off: nothing read");
  for (const mode of ["record", "on"]) {
    const inputs = await se.loadStrategyInputs({ SIGNAL_CACHE: kvFor(), DB: null, AL_INTEGRATION: `levels=${mode}` }, { now: close + 5_000 });
    assert.deepEqual([inputs.alLevels.mode, inputs.alLevels.available, inputs.alLevels.age_ms], [mode, true, M5]);
    assert.equal("alLevels" in slimInputs(inputs), mode === "on", `${mode}: stored for the replay only under on`);
    // The decision's own close, when given, decides (a snapshot after it is not read).
    const early = await se.loadStrategyInputs({ SIGNAL_CACHE: kvFor(), DB: null, AL_INTEGRATION: `levels=${mode}` }, { now: close + 5_000, closeMs: close - M15 });
    assert.equal(early.alLevels.available, false);
  }
  assert.ok(alReads >= 4);
});

// Relative imports of one file (static and dynamic), as test HPM-4 reads them.
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;
function relImports(file) {
  const out = [];
  for (const m of readFileSync(file, "utf8").matchAll(IMPORT_RE)) {
    if (!m[1].startsWith(".")) continue;
    const p = normalize(resolve(dirname(file), m[1]));
    const hit = [p, `${p}.mjs`, `${p}.ts`, `${p}.js`].find((c) => existsSync(c) && statSync(c).isFile());
    if (hit) out.push(hit);
  }
  return out;
}

test("ALL-11 import isolation: the reader imports only al-integration; the decision and strategy never reach the snapshot builder or an Algo Labs engine", () => {
  const src = (f) => normalize(join(ROOT, "src", f));
  assert.deepEqual(relImports(src("al-levels.mjs")), [src("al-integration.mjs")]);
  const reach = (from) => {
    const seen = new Set(), queue = [...from];
    while (queue.length) {
      const f = queue.pop();
      if (seen.has(f)) continue;
      seen.add(f);
      for (const g of relImports(f)) if (!seen.has(g)) queue.push(g);
    }
    return seen;
  };
  const seen = reach([src("decision-engine.mjs"), src("strategy-engine.mjs")]);
  assert.ok(seen.has(src("al-levels.mjs")));
  for (const f of ["al-levels-snapshot.mjs", "algo-labs-engine.mjs", "algo-structure-frame.mjs", "algo-labs-view.mjs"]) assert.equal(seen.has(src(f)), false, `${f} is not reached`);
  // Only the Algo Labs view imports the snapshot builder.
  const view = readFileSync(src("algo-labs-view.mjs"), "utf8");
  assert.match(view, /from "\.\/al-levels-snapshot\.mjs"/);
});

test("ALL-12 the docs: the SSOT paragraph and the CHANGELOG entry name the surface and carry no price", () => {
  const ssot = readFileSync(join(ROOT, "docs/SSOT.md"), "utf8"), log = readFileSync(join(ROOT, "docs/CHANGELOG.md"), "utf8");
  const para = ssot.split("\n").find((l) => l.includes("AL_INTEGRATION` surface `levels`"));
  assert.ok(para, "SSOT paragraph");
  assert.match(para, /owner 2026-12-11/);
  assert.match(para, /al:levels:snapshot:v1/);
  assert.doesNotMatch(para, PRICE_LIKE);
  const entry = log.split("\n").find((l) => l.includes("AL_INTEGRATION `levels`"));
  assert.ok(entry, "CHANGELOG entry");
  assert.doesNotMatch(entry, PRICE_LIKE);
});
