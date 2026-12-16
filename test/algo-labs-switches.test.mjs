// Algo Labs cockpit (owner-approved 2026-12-10): the switch rack's three server rows. ALGO_LABS_MODE and
// ALGO_LABS_SELF_DEFENSE_ENFORCE are new feature-switch rows (code default off); AL_INTEGRATION becomes writable, and
// "on" stays "record" in effect until a stage's on-path ships.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { FEATURE_SWITCHES, FEATURE_SWITCH_OVERRIDE_KEY, normalizeValue, switchByKey, switchRow } from "../src/feature-switches.mjs";
import { resetFeatureSwitchMemoForTests, withFeatureSwitches } from "../src/feature-switch-store.mjs";
import { algoLabsMode, algoLabsModeState } from "../src/algo-labs-engine.mjs";
import { AL_INTEGRATION_ON_BUILT, alIntegrationEffective, alIntegrationEffectiveOf, alIntegrationMode } from "../src/al-integration.mjs";
import {
  algoLabsPaperStep,
  algoSelfDefenseBlock,
  algoSelfDefenseEnforced,
  ensureAlgoPaperSchema,
  resetAlgoPaperSchemaForTests,
  summarizePaperTrades,
} from "../src/algo-labs-paper.mjs";

const OPEN_GATES = Object.freeze({ kill: false, kill_source: "", paused: false, blackout: false, blackout_reason: null });
const NOW = Date.parse("2026-12-08T13:05:00Z");

const memKv = (init = {}) => { const m = new Map(Object.entries(init)); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
function memDb() {
  resetAlgoPaperSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() { const r = raw.prepare(sql).run(...params); return { success: true, meta: { changes: r.changes } }; },
    async first() { return raw.prepare(sql).get(...params) ?? null; },
    async all() { return { results: raw.prepare(sql).all(...params) }; },
  });
  return { raw, DB: { prepare: (sql) => stmt(sql) } };
}
/** Closed paper trades (R only matters here): `n` of them at `r` in one cell and session. */
async function seedClosed(DB, raw, { n, r, cell, session }) {
  await ensureAlgoPaperSchema(DB);
  for (let i = 0; i < n; i++) {
    const ms = NOW - (n - i + 10) * 3_600_000;
    raw.prepare(
      `INSERT INTO algo_labs_paper_trades (trade_key, opened_at, bar_close_ms, side, order_type, pattern_cell, session, entry_price, stop_price, current_stop, tp1_price, tp2_price, status, realised_r, closed_at)
       VALUES (?, ?, ?, 'BUY', 'MARKET', ?, ?, 10, 9, 9, 11, 12, 'CLOSED', ?, ?)`,
    ).run(`seed:${cell}:${session}:${i}`, new Date(ms).toISOString(), ms, cell, session, r, new Date(ms + 1_800_000).toISOString());
  }
}
function buyBundle(now) {
  return {
    atr5m: 4,
    closed5m: [{ close_ms: now, high: 3762, low: 3758, close: 3760 }],
    evalRes: {
      action: "BUY",
      candidate_pattern: "support_confluence",
      risk_multiplier: 1,
      mtf: {},
      ea_guard: { spread_to_sl_ratio: 0.04 },
      plan: { order_type: "MARKET", ttl_bars_5m: 4, entry: 3760, stop: 3755, tp1: 3768, tp2: 3775, risk_pct: 0.5, max_hold_bars_5m: 36, session: "London" },
    },
  };
}

test("ALS-1: ALGO_LABS_MODE is a switch row (off | paper, code default off, wrangler's paper) and is resolved from the store", async () => {
  const e = switchByKey("ALGO_LABS_MODE");
  assert.deepEqual([...e.values], ["off", "paper"], "demo and live are never offered");
  assert.equal(e.default_value, "off");
  assert.equal(e.config_value, "paper");
  assert.equal(e.read_only, false);
  assert.deepEqual(normalizeValue(e, "live"), { error: "invalid_value" });
  assert.deepEqual(normalizeValue(e, "demo"), { error: "invalid_value" });
  assert.deepEqual(normalizeValue(e, " Paper "), { value: "paper" });
  // F7 still holds at read time: a demo or live value runs as paper with a warning.
  assert.equal(algoLabsModeState({ ALGO_LABS_MODE: "live" }).mode, "paper");
  assert.equal(algoLabsModeState({ ALGO_LABS_MODE: "live" }).refused, true);
  // The owner's override in the store reaches the engine through the run's resolved env.
  resetFeatureSwitchMemoForTests();
  const doc = { ALGO_LABS_MODE: { value: "off", actor: "owner", at: "2026-12-10T00:00:00.000Z" } };
  const env = { ALGO_LABS_MODE: "paper", SIGNAL_CACHE: memKv({ [FEATURE_SWITCH_OVERRIDE_KEY]: JSON.stringify(doc) }) };
  assert.equal(algoLabsMode(env), "paper", "env alone: wrangler's value");
  assert.equal(algoLabsMode(await withFeatureSwitches(env, { now: NOW })), "off", "resolved: the owner's override");
});

test("ALS-2: AL_INTEGRATION is writable, and on is record in effect until a stage's on-path ships (guard, levels, witness, public, filter)", async () => {
  const e = switchByKey("AL_INTEGRATION");
  assert.equal(e.read_only, false);
  assert.ok(e.accepts("pm_shadow=on"));
  assert.deepEqual(normalizeValue(e, "pm_shadow=on"), { value: "pm_shadow=on" });
  assert.match(e.description, /on behaves exactly like record/);
  assert.deepEqual(AL_INTEGRATION_ON_BUILT, ["guard", "levels", "witness", "public", "filter"], "the guard's, the levels', the witness card's, public's and the filter's on-paths have shipped");
  assert.deepEqual(alIntegrationEffective("filter=on").filter, { requested: "on", effective: "on", on_path_built: true, note: null });
  assert.deepEqual(alIntegrationEffective("public=on").public, { requested: "on", effective: "on", on_path_built: true, note: null });
  assert.deepEqual(alIntegrationEffective("witness=on").witness, { requested: "on", effective: "on", on_path_built: true, note: null });
  assert.deepEqual(alIntegrationEffective("levels=on").levels, { requested: "on", effective: "on", on_path_built: true, note: null });
  assert.deepEqual(alIntegrationEffective("guard=on").guard, { requested: "on", effective: "on", on_path_built: true, note: null });
  assert.deepEqual(alIntegrationEffective("filter=on").filter, { requested: "on", effective: "on", on_path_built: true, note: null });
  const eff = alIntegrationEffective("pm_shadow=on,witness=record");
  assert.deepEqual(eff.pm_shadow, { requested: "on", effective: "record", on_path_built: false, note: "record (on-path not built)" });
  assert.deepEqual(eff.witness, { requested: "record", effective: "record", on_path_built: true, note: null });
  assert.deepEqual(eff.signal_stamp, { requested: "off", effective: "off", on_path_built: false, note: null });
  assert.deepEqual(alIntegrationEffectiveOf({ AL_INTEGRATION: "pm_shadow=on" }), alIntegrationEffective("pm_shadow=on"));
  // The panel row states requested and effective side by side.
  // `effective` is the canonical value that runs (the cockpit's rack reads it as a string, as it reads `value`);
  // `effective_surfaces` gives the per-surface detail.
  const row = switchRow(e, { value: "pm_shadow=on,witness=record", source: "override" });
  assert.equal(row.value, "pm_shadow=on,witness=record");
  assert.equal(row.effective, "pm_shadow=record,witness=record");
  assert.equal(row.effective_surfaces.pm_shadow.note, "record (on-path not built)");
  const off = switchRow(e, { value: "off", source: "default" });
  assert.equal(off.effective, "off");
  assert.equal(off.effective_surfaces.pm_shadow.effective, "off");
  assert.equal(switchRow(e, { value: "pm_shadow=record", source: "config" }).effective, "pm_shadow=record", "no drift when nothing is on");
  // The other two rows carry no effective field: the rack falls back to their value.
  assert.equal("effective" in switchRow(switchByKey("ALGO_LABS_MODE"), { value: "paper", source: "config" }), false);
  // "on" behaves exactly like "record": every reader of a surface's mode only tells off from not-off.
  assert.equal(alIntegrationMode({ AL_INTEGRATION: "pm_shadow=on" }, "pm_shadow"), "on");
  const src = new URL("../src/", import.meta.url);
  const readers = readdirSync(src).filter((f) => /\.(mjs|ts)$/.test(f) && f !== "al-integration.mjs" && /alIntegrationMode\(/.test(readFileSync(new URL(f, src), "utf8")));
  assert.deepEqual(readers, ["al-filter.mjs", "al-guard.mjs", "al-levels.mjs", "al-pm-ledger-arm.mjs", "al-pm-paper-arm.mjs", "al-pm-shadow.mjs", "al-public.mjs", "al-witness.mjs", "al-zone-ladder.mjs"]);
  // the stage A paper arm (widening PR 3) reads pm_shadow's gate only to tell off from not-off: no branch on on
  assert.doesNotMatch(readFileSync(new URL("al-pm-ledger-arm.mjs", src), "utf8"), /mode\s*===\s*["']on["']|mode\s*!==\s*["']record["']|["']on["']\s*===\s*mode|=== "on"/, "pm ledger arm: no branch on on");
  assert.doesNotMatch(readFileSync(new URL("al-pm-paper-arm.mjs", src), "utf8"), /mode\s*===\s*["']on["']|mode\s*!==\s*["']record["']|["']on["']\s*===\s*mode|=== "on"/, "pm paper arm: no branch on on");
  // zone_ladder has no on-path by design (owner 2026-12-11): on is record, it is never in AL_INTEGRATION_ON_BUILT, and its
  // module never branches on "on".
  assert.equal(alIntegrationEffective("zone_ladder=on").zone_ladder.effective, "record");
  assert.ok(!AL_INTEGRATION_ON_BUILT.includes("zone_ladder"));
  assert.doesNotMatch(readFileSync(new URL("al-zone-ladder.mjs", src), "utf8"), /mode\s*===\s*["']on["']|mode\s*!==\s*["']record["']|["']on["']\s*===\s*mode/, "zone_ladder: no branch on on");
  const shadow = readFileSync(new URL("al-pm-shadow.mjs", src), "utf8");
  assert.doesNotMatch(shadow, /mode\s*===\s*["']on["']|mode\s*!==\s*["']record["']|["']on["']\s*===\s*mode/, "no branch on on");
});

test("ALS-3: ALGO_LABS_SELF_DEFENSE_ENFORCE is a switch row (on | off, code default off, not in wrangler)", () => {
  const e = switchByKey("ALGO_LABS_SELF_DEFENSE_ENFORCE");
  assert.deepEqual([...e.values], ["on", "off"]);
  assert.equal(e.default_value, "off");
  assert.equal(e.config_value, null, "not in wrangler.jsonc: no text binding added");
  assert.match(e.description, /Paper ledger only/);
  for (const [raw, on] of [[undefined, false], ["off", false], ["", false], ["true", false], ["on", true], [" ON ", true]]) {
    assert.equal(algoSelfDefenseEnforced(raw === undefined ? {} : { ALGO_LABS_SELF_DEFENSE_ENFORCE: raw }), on, JSON.stringify(raw));
  }
  // Exactly the three rows the switch rack keys off exist, once each.
  for (const k of ["ALGO_LABS_MODE", "AL_INTEGRATION", "ALGO_LABS_SELF_DEFENSE_ENFORCE"]) assert.equal(FEATURE_SWITCHES.filter((x) => x.key === k).length, 1, k);
});

test("ALS-4: self-defense off: nothing is blocked and the paper ledger is exactly as before", async () => {
  const sd = { enforced: false, global_demote_triggered: true, muted_cells: ["support_confluence"], muted_sessions: ["London"] };
  assert.equal(algoSelfDefenseBlock(sd, { cell: "support_confluence", session: "London" }), null);
  assert.equal(summarizePaperTrades([], { now: NOW }).self_defense.enforced, false, "the code default");
  // The same seeded ledger and the same setup, with the switch unset and set off: the same trade, row for row.
  const results = [];
  for (const env of [{ ALGO_LABS_MODE: "paper" }, { ALGO_LABS_MODE: "paper", ALGO_LABS_SELF_DEFENSE_ENFORCE: "off" }]) {
    const { raw, DB } = memDb();
    await seedClosed(DB, raw, { n: 20, r: -0.2, cell: "support_confluence", session: "Asia" });
    const step = await algoLabsPaperStep({ DB, ...env }, { now: NOW, evalBundle: buyBundle(NOW), omegaGates: OPEN_GATES });
    assert.ok(step.opened, "a muted cell does not block while off");
    assert.equal(step.entry_block, null);
    results.push(raw.prepare("SELECT * FROM algo_labs_paper_trades ORDER BY trade_key").all());
  }
  assert.deepEqual(results[0], results[1]);
});

test("ALS-5: self-defense on: a muted cell, a muted session or the global demotion blocks a new paper entry, nothing else", async () => {
  const cases = [
    [{ n: 20, r: -0.2, cell: "support_confluence", session: "Asia" }, "self_defense_cell_muted"],
    [{ n: 20, r: -0.2, cell: "bearish_divergence", session: "London" }, "self_defense_session_muted"],
    [{ n: 8, r: -1, cell: "bearish_divergence", session: "Asia" }, "self_defense_demoted"],
  ];
  for (const [seed, reason] of cases) {
    const { raw, DB } = memDb();
    await seedClosed(DB, raw, seed);
    const step = await algoLabsPaperStep({ DB, ALGO_LABS_MODE: "paper", ALGO_LABS_SELF_DEFENSE_ENFORCE: "on" }, { now: NOW, evalBundle: buyBundle(NOW), omegaGates: OPEN_GATES });
    assert.equal(step.opened, null, reason);
    assert.equal(step.status, "blocked", reason);
    assert.equal(step.entry_block.reason, reason);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM algo_labs_paper_trades WHERE status != 'CLOSED'").get().n, 0, reason);
  }
  // On, with a healthy record: it opens as before.
  const { raw, DB } = memDb();
  await seedClosed(DB, raw, { n: 20, r: 0.3, cell: "support_confluence", session: "London" });
  const ok = await algoLabsPaperStep({ DB, ALGO_LABS_MODE: "paper", ALGO_LABS_SELF_DEFENSE_ENFORCE: "on" }, { now: NOW, evalBundle: buyBundle(NOW), omegaGates: OPEN_GATES });
  assert.ok(ok.opened);
  // Omega's gates still come first.
  const killed = memDb();
  await seedClosed(killed.DB, killed.raw, { n: 8, r: -1, cell: "x", session: "Asia" });
  const k = await algoLabsPaperStep({ DB: killed.DB, ALGO_LABS_MODE: "paper", ALGO_LABS_SELF_DEFENSE_ENFORCE: "on" }, { now: NOW, evalBundle: buyBundle(NOW), omegaGates: { ...OPEN_GATES, kill: true, kill_source: "omega" } });
  assert.equal(k.entry_block.reason, "omega_killed");
});

test("ALS-6: paper ledger only: self-defense never reaches Omega, the EA or an order path", () => {
  const src = new URL("../src/", import.meta.url);
  const users = readdirSync(src)
    .filter((f) => /\.(mjs|ts)$/.test(f) && !f.endsWith(".d.mts"))
    .filter((f) => /algoSelfDefenseBlock|algoSelfDefenseEnforced|ALGO_LABS_SELF_DEFENSE_ENFORCE/.test(readFileSync(new URL(f, src), "utf8")));
  assert.deepEqual(users.sort(), ["algo-labs-paper.mjs", "algo-labs-view.mjs", "feature-switches.mjs"]);
});
