// RFC #943 stage E "AL-ENTRY" (src/al-entry.mjs): Algo Labs' plan as Omega's entry, the council as a filter.
// AE-1..4 pure; AE-5..9 through the real bridgeSync over a sqlite D1 (as test/omega-broker.test.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash, generateKeyPairSync } from "node:crypto";
import { bridgeSync, writeSettings, resetOmegaBrokerSchemaForTests } from "../src/omega-broker.mjs";
import { DECISION_LATEST_KEY, MIN_CONFIDENCE } from "../src/decision-engine.mjs";
import { AL_INTEGRATION_ON_BUILT, AL_INTEGRATION_SURFACES, alIntegrationEffective, alIntegrationMode } from "../src/al-integration.mjs";
import {
  AL_ENTRY_PLAN_KEY, AL_ENTRY_SOURCE, AL_ENTRY_VERSION, COUNCIL_TRADE_KEYS,
  alEntryPlanFrom, alEntryPlanOf, alEntryPlanForm, algoEntrySignal, councilFilter, resetAlEntrySchemaForTests, suppressCouncilEntry, writeAlEntryPlan,
} from "../src/al-entry.mjs";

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
        async all() { return { results: db.prepare(sql).all(...params) }; },
      };
      return stmt;
    },
  };
}
const kv = (init = {}) => { const m = new Map(Object.entries(init)); return { map: m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };

const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
const SPKI = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const KID = createHash("sha256").update(Buffer.from(SPKI, "base64")).digest("hex").slice(0, 16);
const ISSUED = Date.parse("2026-11-09T11:00:00Z");
const NOW = ISSUED + 5 * 60_000;
const BAR = NOW - 60_000; // the Algo Labs plan's 5m bar close
// The council's signal (feed scale; no basis needed for a market entry, as test/omega-broker.test.mjs).
const COUNCIL = { signal_id: "XAUUSD:15:x", side: "BUY", action: "ENTER_MARKET", entry: 4100, stop: 4095, tp1: 4110, issued_ms: ISSUED, expires_ms: ISSUED + 3_600_000, decided_ms: ISSUED, blackout: false, kill: false, paused: false, trading_mode: "trend", trade_agent: "zone_pullback", agent_conf: "zone_pullback:0.7:0.2" };
const STATE = {
  connected: true, server: "AnyBroker-Demo", received_ms: NOW - 1000,
  account: { trade_mode: "demo", currency: "USD", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0, login: 5550123 },
  symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 4101, ask: 4101.2, spread_points: 20 },
  positions: [],
};
const evalOf = (side = "SELL", { orderType = "MARKET" } = {}) => ({
  action: side, candidate_pattern: "resistance_confluence", reason: "resistance_confluence:trend",
  plan: side === "SELL"
    ? { order_type: orderType, entry: 4101, stop: 4106, tp1: 4096, tp2: 4091, net_rrr: 1.0, session: "London", ttl_bars_5m: orderType === "LIMIT" ? 4 : 0 }
    : { order_type: orderType, entry: 4101, stop: 4096, tp1: 4106, tp2: 4111, net_rrr: 1.0, session: "London", ttl_bars_5m: 0 },
});
function envWith(mode, { plan = evalOf("SELL"), decision = null } = {}) {
  resetOmegaBrokerSchemaForTests();
  resetAlEntrySchemaForTests();
  const store = kv();
  if (plan) store.map.set(AL_ENTRY_PLAN_KEY, JSON.stringify(alEntryPlanFrom(plan, { barCloseMs: BAR, decidedMs: BAR + 8000, atr5m: 4 })));
  if (decision) store.map.set(DECISION_LATEST_KEY, JSON.stringify(decision));
  return { DB: d1(), SIGNAL_CACHE: store, OMEGA_ENGINE_ENABLED: "true", ...(mode ? { AL_INTEGRATION: `pm_shadow=record,entry=${mode}` } : {}) };
}
const sync = (e, { state = STATE, signal = COUNCIL, now = NOW } = {}) => bridgeSync(e, { state, results: [], publicKey: SPKI, kid: KID, bridgeVersion: "1.0.0" }, { now, signal });
const enable = (e) => writeSettings(e, { body: { enabled: true }, actor: "owner@example.com" }, { now: NOW });
const entries = (e) => e.DB.raw.prepare("SELECT id, kind, payload FROM omega_intents WHERE kind IN ('open', 'place_limit')").all().map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
const records = (e) => { try { return e.DB.raw.prepare("SELECT * FROM al_entry_record").all(); } catch { return []; } };
const PRICE_KEYS = /"(entry|stop|tp1|tp2|price|sl|tp|bid|ask)"\s*:/;

test("AE-1: the entry surface is AL_INTEGRATION's fourth, off by default, and its on-path is built", () => {
  assert.deepEqual([...AL_INTEGRATION_SURFACES], ["pm_shadow", "signal_stamp", "witness", "entry"]);
  assert.deepEqual([...AL_INTEGRATION_ON_BUILT], ["entry"]);
  assert.equal(alIntegrationMode({}, "entry"), "off");
  assert.equal(alIntegrationMode({ AL_INTEGRATION: "pm_shadow=record" }, "entry"), "off", "wrangler's value leaves it off");
  assert.equal(alIntegrationMode({ AL_INTEGRATION: "entry=on" }, "entry"), "on");
  assert.deepEqual(alIntegrationEffective("entry=on").entry, { requested: "on", effective: "on", on_path_built: true, note: null });
  assert.equal(alIntegrationEffective("pm_shadow=on").pm_shadow.effective, "record", "the other surfaces still run on as record");
});

test("AE-2: the plan Omega reads: a BUY or SELL with ordered levels, valid one bar (two for a limit), never stale", () => {
  const p = alEntryPlanFrom(evalOf("SELL"), { barCloseMs: BAR, decidedMs: BAR + 8000, atr5m: 4 });
  assert.equal(p.schema, AL_ENTRY_VERSION);
  assert.deepEqual([p.side, p.order_type, p.expires_ms - BAR], ["SELL", "MARKET", 300_000]);
  assert.equal(alEntryPlanFrom(evalOf("SELL", { orderType: "LIMIT" }), { barCloseMs: BAR }).expires_ms - BAR, 600_000);
  assert.equal(alEntryPlanFrom({ action: "WAIT", plan: null }, { barCloseMs: BAR }), null);
  assert.equal(alEntryPlanFrom({ action: "BUY", plan: { entry: 10, stop: 11, tp1: 12 } }, { barCloseMs: BAR }), null, "a stop above a BUY entry");
  assert.equal(alEntryPlanOf(JSON.stringify(p), { now: NOW })?.side, "SELL");
  assert.equal(alEntryPlanOf(JSON.stringify(p), { now: BAR + 16 * 60_000 }), null, "older than 15 minutes");
  assert.equal(alEntryPlanOf("{bad", { now: NOW }), null);
  assert.deepEqual(alEntryPlanForm(p), { side: "SELL", order_type: "MARKET", stop_atr: 1.25, tp1_r: 1, tp2_r: 2, net_rrr: 1, pattern: "resistance_confluence", session: "London" });
  assert.doesNotMatch(JSON.stringify(alEntryPlanForm(p)), PRICE_KEYS);
});

test("AE-3: the council's filter holds on kill, pause, blackout, an expired plan, or the council wanting the other side at its floor", () => {
  const p = alEntryPlanFrom(evalOf("SELL"), { barCloseMs: BAR, atr5m: 4 });
  const dec = (stance, confidence, over = {}) => ({ decision_key: `XAUUSD:15:${BAR - 15 * 60_000}`, stance, confidence, ...over });
  assert.deepEqual(councilFilter(p, { now: NOW }).hold, false, "no decision: the plan stands");
  assert.equal(councilFilter(p, { decision: dec("BUY", 0.7), minConfidence: 0.6, now: NOW }).reasons[0].gate, "council_opposite");
  assert.equal(councilFilter(p, { decision: dec("BUY", 0.5), minConfidence: 0.6, now: NOW }).hold, false, "below the floor");
  assert.equal(councilFilter(p, { decision: dec("SELL", 0.9), minConfidence: 0.6, now: NOW }).hold, false, "the same side");
  assert.equal(councilFilter(p, { decision: dec("WAIT", 0.8, { overruled: { by: "guardrail", wanted: "BUY" } }), minConfidence: 0.6, now: NOW }).reasons[0].gate, "council_opposite", "a BUY the guardrails overruled still counts");
  assert.equal(councilFilter(p, { decision: { decision_key: `XAUUSD:15:${BAR - 60 * 60_000}`, stance: "BUY", confidence: 0.9 }, minConfidence: 0.6, now: NOW }).hold, false, "an older decision does not count");
  for (const [sig, gate] of [[{ kill: true }, "kill"], [{ paused: true }, "paused"], [{ blackout: true, blackout_reason: "CPI" }, "blackout"]]) {
    assert.equal(councilFilter(p, { signal: sig, now: NOW }).reasons[0].gate, gate);
  }
  assert.equal(councilFilter(p, { now: p.expires_ms }).reasons[0].gate, "plan_expired");
  assert.equal(MIN_CONFIDENCE > 0, true);
});

test("AE-4: the Algo Labs signal keeps the council's management fields and replaces every field of its trade", () => {
  const p = alEntryPlanFrom(evalOf("SELL"), { barCloseMs: BAR, decidedMs: BAR + 8000, atr5m: 4 });
  const s = algoEntrySignal({ ...COUNCIL, feed_basis: 1.5, feed_basis_known: true, entry_zone_low: 1, lf_atr: 2, probation: true, risk_scale: 0.5 }, p);
  assert.deepEqual([s.side, s.action, s.entry, s.stop, s.tp1, s.issued_ms, s.expires_ms, s.decided_ms], ["SELL", "ENTER_MARKET", 4101, 4106, 4096, BAR, BAR + 300_000, BAR + 8000]);
  assert.equal(s.signal_id, `algo5m:${new Date(BAR).toISOString()}:SELL`);
  assert.deepEqual([s.trade_agent, s.entry_source, s.trade_pattern], ["algo_labs", "algo_labs", "resistance_confluence"]);
  assert.deepEqual([s.feed_basis, s.feed_basis_known, s.trading_mode, s.agent_conf, s.kill, s.blackout], [1.5, true, "trend", "zone_pullback:0.7:0.2", false, false]);
  for (const k of ["entry_zone_low", "lf_atr", "probation", "risk_scale"]) assert.equal(k in s, false, k);
  assert.ok(COUNCIL_TRADE_KEYS.includes("trade_agent"));
  const off = suppressCouncilEntry(COUNCIL);
  assert.deepEqual([off.side, off.signal_id, off.entry, off.awaiting_reason, off.trading_mode], ["NONE", "", 0, "al_entry_on", "trend"]);
  assert.equal(suppressCouncilEntry({ side: "NONE" }).side, "NONE");
});

test("AE-5 off: nothing is read; the council's entry is Omega's, exactly as before", async () => {
  const e = envWith(null);
  await enable(e);
  await sync(e);
  const opened = entries(e);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].id, `open:${ISSUED}:B`, "the council's BUY");
  assert.equal(opened[0].payload.entry_source, undefined);
  assert.deepEqual(records(e), [], "no record table, no row");
});

test("AE-6 record: the council still decides; once per plan, what Omega would do with it, price-free", async () => {
  const e = envWith("record");
  await enable(e);
  await sync(e);
  await sync(e, { now: NOW + 10_000 });
  const opened = entries(e);
  assert.deepEqual(opened.map((x) => x.id), [`open:${ISSUED}:B`], "only the council's entry is written");
  const rows = records(e);
  assert.equal(rows.length, 1, "one row per plan");
  const r = rows[0];
  assert.deepEqual([r.mode, r.side, r.filter_hold, r.would_enter], ["record", "SELL", 0, 1]);
  assert.equal(r.intent_id, `open:${BAR}:S`, "the dry run's would-be entry");
  assert.doesNotMatch(r.plan_json, PRICE_KEYS);
  assert.doesNotMatch(r.filter_json, PRICE_KEYS);
});

test("AE-7 on: Algo Labs is the only entry source: its plan enters, tagged, and the council's own entry never does", async () => {
  const e = envWith("on");
  await enable(e);
  await sync(e);
  await sync(e, { now: NOW + 10_000 });
  const opened = entries(e);
  assert.equal(opened.length, 1, "one entry, never two");
  const it = opened[0];
  assert.equal(it.id, `open:${BAR}:S`);
  assert.deepEqual([it.payload.side, it.payload.entry_source, it.payload.strategy, it.payload.al_bar_close_ms], ["SELL", AL_ENTRY_SOURCE, "algo_labs", BAR]);
  assert.equal(it.payload.decision_key, `algo5m:${new Date(BAR).toISOString()}:SELL`);
  assert.ok(!opened.some((x) => x.id === `open:${ISSUED}:B`), "the council's BUY is suppressed");
  assert.deepEqual(records(e).map((r) => [r.mode, r.would_enter, r.intent_id]), [["on", 1, `open:${BAR}:S`]]);
});

test("AE-8 on: the council's filter holds the plan, and then nothing enters at all", async () => {
  const decision = { decision_key: `XAUUSD:15:${BAR - 15 * 60_000}`, stance: "BUY", confidence: Math.max(MIN_CONFIDENCE, 0.8), trade: null };
  const e = envWith("on", { decision });
  await enable(e);
  await sync(e);
  assert.deepEqual(entries(e), [], "neither the held plan nor the council's own entry");
  const r = records(e)[0];
  assert.deepEqual([r.filter_hold, r.would_enter], [1, 0]);
  assert.equal(JSON.parse(r.filter_json).reasons[0].gate, "council_opposite");
  // No plan stored: on still suppresses the council's entry.
  const bare = envWith("on", { plan: null });
  await enable(bare);
  await sync(bare);
  assert.deepEqual(entries(bare), []);
});

test("AE-9 on: Omega's own guards stand: no second position on the side, a reversal closes first, the engine switch holds", async () => {
  const pos = (side) => ({ ticket: 7, source: "omega", side, volume: 0.1, intent_id: `open:${ISSUED - 3_600_000}:${side[0]}`, sl: side === "SELL" ? 4112 : 4090, tp: side === "SELL" ? 4080 : 4120, open_price: 4100 });
  // An Omega SELL already open: the SELL plan opens no second position (max positions).
  const e = envWith("on");
  await writeSettings(e, { body: { enabled: true, max_positions: 1 }, actor: "owner@example.com" }, { now: NOW });
  await sync(e, { state: { ...STATE, positions: [pos("SELL")] } });
  assert.deepEqual(entries(e), [], "no second position");
  const r = records(e)[0];
  assert.equal(r.would_enter, 0);
  assert.match(r.omega_notes, /max_positions/);
  // An Omega BUY open: Omega's own reversal (as for a council signal) closes it in the same plan as the SELL opens.
  const rev = envWith("on");
  await writeSettings(rev, { body: { enabled: true, max_positions: 1 }, actor: "owner@example.com" }, { now: NOW });
  const out = await sync(rev, { state: { ...STATE, positions: [pos("BUY")] } });
  assert.deepEqual(out.intents.map((i) => i.id), ["cl:7:opp", `open:${BAR}:S`], "close first, then the one entry");
  const off = envWith("on");
  off.OMEGA_ENGINE_ENABLED = "false";
  await enable(off);
  await sync(off);
  assert.deepEqual(entries(off), [], "OMEGA_ENGINE_ENABLED false");
});

test("AE-10: Algo Labs' run stores its plan only while entry is not off; a WAIT bar stores nothing", async () => {
  const store = kv();
  assert.equal((await writeAlEntryPlan({ SIGNAL_CACHE: store }, evalOf("SELL"), { barCloseMs: BAR })).status, "off");
  assert.equal(store.map.size, 0);
  assert.equal((await writeAlEntryPlan({ SIGNAL_CACHE: store, AL_INTEGRATION: "entry=record" }, { action: "WAIT" }, { barCloseMs: BAR })).status, "no_plan");
  assert.equal((await writeAlEntryPlan({ SIGNAL_CACHE: store, AL_INTEGRATION: "entry=record" }, evalOf("BUY"), { barCloseMs: BAR })).status, "written");
  assert.equal(JSON.parse(store.map.get(AL_ENTRY_PLAN_KEY)).side, "BUY");
  // The wiring: the bar-close run writes it, bridgeSync reads it before planIntents, and parity leaves these trades out.
  const view = readFileSync(new URL("../src/algo-labs-view.mjs", import.meta.url), "utf8");
  assert.match(view, /writeAlEntryPlan\(env, ctx\.evalRes/);
  const broker = readFileSync(new URL("../src/omega-broker.mjs", import.meta.url), "utf8");
  assert.ok(broker.indexOf("alEntryStep(env") < broker.indexOf("const plan = planIntents(planArgs)"));
  const ledger = readFileSync(new URL("../src/ledger-omega4.mjs", import.meta.url), "utf8");
  assert.match(ledger, /entry_source === "algo_labs"\) algoTickets\.add/);
});
