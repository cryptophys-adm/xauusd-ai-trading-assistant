// LF-CONF (owner 2026-12-06: "pullback harusnya tidak limit first jika confidence tertentu"; src/limit-first.mjs): a
// limit-first pullback signal whose agent is confident on its side (>= limit_first_conf_min) and whose entry council
// answered enter_market may take the market entry. "record" (the default) stamps what "on" would do and changes no
// intent; "on" takes the council's market path; "off" is E1 as before. A skip stays a skip; a silent council stays
// limit-first. Hand-built fixtures only (limit-first.test.mjs's plan); no network.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { planIntents, settingsFrom, OMEGA_DEFAULTS, openId } from "../src/omega-engine.mjs";
import * as lf from "../src/limit-first.mjs";
import { ERA_SWITCHES, eraSwitches } from "../src/ledger-omega4.mjs";
import { switchByKey } from "../src/feature-switches.mjs";

const ISSUED = Date.parse("2026-11-20T11:00:00Z");
const NOW = ISSUED + 5 * 60_000;
// The fixture of test/limit-first.test.mjs: an at-level zone_pullback BUY that rests a limit-first limit.
const SIGNAL = {
  side: "BUY", action: "ENTER_LIMIT", entry: 4101, stop: 4095, tp1: 4111, issued_ms: ISSUED, decided_ms: ISSUED + 60_000, expires_ms: ISSUED + 15 * 60_000, blackout: false, kill: false, paused: false,
  feed_basis: 0.2, feed_basis_known: true, key_levels: "4098.5:4100.5,4110:4112", power: 0.4, power_ms: ISSUED,
  quorum_long_share: 0.7, quorum_short_share: 0.2, veto_long: false, veto_short: false, trading_mode: "intraday", trade_agent: "zone_pullback",
  signal_id: "OANDA:XAUUSD:15:1795600000000", lf_atr: 4, lf_type: "demand", lf_gate: "pass", lf_zone_low: 4098.5, lf_zone_high: 4100.5
};
const EXECUTOR = {
  connected: true, received_ms: NOW - 2_000, executor: { version: "1.21" },
  account: { trade_mode: "demo", currency: "USD", margin_mode: "hedging", balance: 10_000, equity: 10_000, day_start_balance: 10_000, day_realized_pl: 0 },
  symbol: { name: "XAUUSD", currency_profit: "USD", contract_size: 100, digits: 2, point: 0.01, tick_size: 0.01, tick_value: 1, volume_min: 0.01, volume_max: 50, volume_step: 0.01, stops_level_points: 0, bid: 4101, ask: 4101.2, spread_points: 20 },
  positions: [], orders: []
};
const COUNCIL = { ...OMEGA_DEFAULTS, enabled: true, tp_ladder: false, entry_order: "council" };
const ID = openId(ISSUED, "BUY");
const answered = (choice) => ({ id: ID, status: "answered", choice, rule: "test", reason: "the test's answer" });
const silent = { id: ID, status: "failed", rule: "model_error" };
const conf = (long, short = 0.2) => `zone_pullback:${long}:${short}`;
const plan = ({ mode, min, agentConf = conf(0.85), council = answered("enter_market"), signal = {} } = {}) => planIntents({
  signal: { ...SIGNAL, agent_conf: agentConf, ...signal }, control: { mode: "active" },
  settings: { ...COUNCIL, ...(mode ? { limit_first_conf: mode } : {}), ...(min != null ? { limit_first_conf_min: min } : {}) },
  executor: EXECUTOR, now: NOW, engineEnabled: true, entryCouncil: council
});
const kinds = (r) => r.intents.map((it) => it.kind);
const codes = (r) => r.notes.map((n) => n.code);
const stamp = (r) => lf.parseLimitFirstConfNote(r.notes.find((n) => n.code === "limit_first_conf")?.detail);

test("LFC-1 the settings: record and 0.80 by default; settingsFrom checks both; era switches off their defaults only; an FS1 row", () => {
  assert.deepEqual([OMEGA_DEFAULTS.limit_first_conf, OMEGA_DEFAULTS.limit_first_conf_min], ["record", 0.8]);
  assert.equal(settingsFrom({ limit_first_conf: "on" }).settings.limit_first_conf, "on");
  assert.match(settingsFrom({ limit_first_conf: "yes" }).error, /limit_first_conf must be 'off', 'record' or 'on'/);
  assert.equal(settingsFrom({ limit_first_conf_min: 0.5 }).settings.limit_first_conf_min, 0.5);
  for (const bad of [0.49, 1.01, "0.8", null]) assert.match(settingsFrom({ limit_first_conf_min: bad }).error, /limit_first_conf_min must be a number from 0.5 to 1/, String(bad));
  assert.ok(ERA_SWITCHES.includes("limit_first_conf") && ERA_SWITCHES.includes("limit_first_conf_min"));
  assert.deepEqual(eraSwitches({}), [], "the defaults start no era");
  assert.deepEqual(eraSwitches({ limit_first_conf: "on", limit_first_conf_min: 0.9 }), ["limit_first_conf=on", "limit_first_conf_min=0.9"]);
  const row = switchByKey("limit_first_conf");
  assert.deepEqual([row.group, row.write, row.default_value, [...row.values]], ["omega", "omega-settings", "record", ["on", "record", "off"]]);
  // An unknown stored value reads as record, a threshold out of bounds as 0.80.
  assert.deepEqual([lf.limitFirstConfMode({ limit_first_conf: "x" }), lf.limitFirstConfMin({ limit_first_conf_min: 3 })], ["record", 0.8]);
});

test("LFC-2 record (the default) changes no intent kind: the same intents as off for every council answer and confidence, plus the stamp", () => {
  for (const council of [answered("enter_market"), answered("place_limit"), answered("skip"), silent]) {
    for (const agentConf of [conf(0.95), conf(0.8), conf(0.5), null]) {
      const off = plan({ mode: "off", council, agentConf }), rec = plan({ council, agentConf });
      assert.deepEqual(rec.intents, off.intents, `${council.choice ?? "silent"} ${agentConf}`);
      assert.deepEqual(codes(rec).filter((c) => c !== "limit_first_conf"), codes(off));
      assert.equal(codes(off).includes("limit_first_conf"), false, "off: no stamp");
      if (council.choice !== "skip") assert.equal(stamp(rec).mode, "record");
    }
  }
  // The stamp: what on would do (no price).
  const s = stamp(plan({ agentConf: conf(0.85) }));
  assert.deepEqual(s, { conf: 0.85, min: 0.8, council: "enter_market", would_market: true, mode: "record", side: "BUY", agent: "zone_pullback" });
  assert.doesNotMatch(plan().notes.find((n) => n.code === "limit_first_conf").detail, /\d{4}/);
});

test("LFC-3 on: a confident agent with the council's enter_market enters at market; below the threshold, a skip, a silent council or place_limit stay as E1", () => {
  const market = plan({ mode: "on", agentConf: conf(0.85) });
  assert.equal(kinds(market).includes("place_limit"), false);
  assert.ok(market.intents.length >= 1 && market.intents.every((it) => it.limit_first !== true), "a market entry, not a limit-first limit");
  assert.ok(codes(market).includes("council_enter_market"));
  assert.deepEqual(kinds(plan({ mode: "on", agentConf: conf(0.79) })), ["place_limit"], "below the threshold: limit-first");
  assert.deepEqual(kinds(plan({ mode: "on", council: answered("place_limit") })), ["place_limit"]);
  assert.deepEqual(kinds(plan({ mode: "on", council: silent })), ["place_limit"], "a silent council stays limit-first");
  assert.deepEqual(kinds(plan({ mode: "on", council: answered("skip") })), [], "a skip stays a skip");
  assert.deepEqual(kinds(plan({ mode: "on", agentConf: null })), ["place_limit"], "no confidence: limit-first");
  // The SELL side reads the agent's short confidence.
  assert.equal(lf.limitFirstConfOf({ settings: { limit_first_conf: "on" }, signal: { agent_conf: "zone_pullback:0.2:0.9" }, agent: "zone_pullback", side: "SELL", council: answered("enter_market") }).would_market, true);
});

test("LFC-4 the threshold edge: conf equal to the minimum exempts, just below does not; the minimum is the owner's setting", () => {
  const at = (c, min) => lf.limitFirstConfOf({ settings: { limit_first_conf: "on", ...(min != null ? { limit_first_conf_min: min } : {}) }, signal: { agent_conf: conf(c) }, agent: "zone_pullback", side: "BUY", council: answered("enter_market") }).would_market;
  assert.deepEqual([at(0.8), at(0.799), at(0.9, 0.9), at(0.89, 0.9), at(0.5, 0.5)], [true, false, true, false, true]);
  assert.equal(lf.limitFirstConfOf({ settings: { limit_first_conf: "off" } }), null, "off: nothing");
});

test("LFC-5 the evidence per confidence bucket: n, would_market, and the would_market setups' actual R (missed 0R) against the e0 replay", async () => {
  const rows = [
    { conf: 0.65, would_market: false, r: 0, e0: 0.4 },
    { conf: 0.75, would_market: true, r: 0, e0: 1 },
    { conf: 0.8, would_market: true, r: 0, e0: 0.6 },
    { conf: 0.85, would_market: true, r: 1.2, e0: 1.0 },
    { conf: 0.92, would_market: true, r: 0, e0: -1 },
    { conf: 0.95, would_market: false, r: 0, e0: 0.5 }
  ];
  const ev = lf.limitFirstConfEvidence(rows);
  assert.deepEqual(ev.map((b) => [b.bucket, b.n, b.would_market, b.n_scored]), [["<0.7", 1, 0, 0], ["0.7-0.8", 1, 1, 1], ["0.8-0.9", 2, 2, 2], [">=0.9", 2, 1, 1]]);
  assert.deepEqual([ev[2].mean_actual_r, ev[2].mean_e0_r, ev[2].edge_r], [0.6, 0.8, 0.2]);
  assert.equal(ev[3].edge_r, -1);
  // From the stores: a stamped plan note joined to its limit-first order (never filled: 0R) and its plan setup's e0.
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE omega_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ms INTEGER, actor TEXT, action TEXT, detail TEXT); CREATE TABLE omega_intents (id TEXT, kind TEXT, payload TEXT, status TEXT, result TEXT, created_ms INTEGER); CREATE TABLE ea_deals (position_ticket INTEGER, volume REAL, exit_price REAL, closed_ms INTEGER); CREATE TABLE plan_setups (decision_key TEXT, side TEXT, agent TEXT, source TEXT, status TEXT, results_json TEXT)");
  const wrap = { prepare: (sql) => { const st = db.prepare(sql); let args = []; const o = { bind: (...a) => { args = a; return o; }, all: async () => ({ results: st.all(...args) }), first: async () => st.get(...args) ?? null }; return o; } };
  const note = lf.limitFirstConfNote(lf.limitFirstConfOf({ settings: {}, signal: { agent_conf: conf(0.84) }, agent: "zone_pullback", side: "BUY", council: answered("enter_market") }));
  db.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, 'engine', 'plan', ?)").run(NOW, JSON.stringify({ notes: "limit_first_conf,limit_first", details: { limit_first_conf: note }, decision_key: "k1" }));
  db.prepare("INSERT INTO omega_events (ms, actor, action, detail) VALUES (?, 'engine', 'plan', ?)").run(NOW + 1, JSON.stringify({ notes: "limit_first_conf,limit_first", details: { limit_first_conf: note }, decision_key: "k1" }));
  db.prepare("INSERT INTO omega_intents VALUES ('i1', 'place_limit', ?, 'done', '{}', ?)").run(JSON.stringify({ decision_key: "k1", side: "BUY", limit_first: true }), NOW);
  db.prepare("INSERT INTO plan_setups VALUES ('k1', 'BUY', 'zone_pullback', 'live', 'resolved', ?)").run(JSON.stringify({ "e0@s1": { r: 0.7, f: 1 } }));
  const got = await lf.limitFirstConfRows(wrap, { since: 0 });
  assert.deepEqual(got, [{ conf: 0.84, would_market: true, r: 0, e0: 0.7 }], "one row per decision and side; the unfilled limit is 0R");
});
