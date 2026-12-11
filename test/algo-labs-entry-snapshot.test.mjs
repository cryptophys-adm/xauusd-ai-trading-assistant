// The Algo Labs entry snapshot (src/algo-labs-entry-snapshot.mjs): the evaluation at entry, stored once in a paper
// trade's meta_json.entry_snapshot and never rewritten by the bar steps; record only, price-free. The guard's bar-close
// snapshot carries each validator per side as flags and the HTF reading (src/al-guard.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { algoEntrySnapshot, ALGO_ENTRY_SNAPSHOT_SCHEMA } from "../src/algo-labs-entry-snapshot.mjs";
import { algoLabsPaperStep, resetAlgoPaperSchemaForTests } from "../src/algo-labs-paper.mjs";
import { htfReadingOf } from "../src/algo-labs-engine.mjs";
import { alGuardChecks, alGuardStamp } from "../src/al-guard.mjs";
import { alGuardSnapshotFrom, validatorFlags } from "../src/al-guard-snapshot.mjs";

const PRICE_LIKE = /\d{3,}\.\d/;
const ev = {
  action: "SELL", candidate_pattern: "bearish_divergence", is_divergence: true, sd_confirmed: true, rel_vol_ratio: 1.8734, formation_buy_pct: 31.2, retest_buy_pct: 44.9, formation_source: "mt5",
  boost_count: 3, veto_side: null, risk_multiplier: 0.5,
  htf: { dir_15m: 1, dir_1h: 1, pd_15m: 86.4, pd_1h: 91 },
  mtf: { regime_tag: "counter_trend_extreme_divergence", aligned: false, allowed: true, risk_multiplier: 0.5, reason: "htf_pd_extreme" },
  validators: {
    liquidity: { pass: true, hard_block: false, boost: false, reason: "healthy" },
    amd: { pass: true, hard_block: false, boost: true, caution: false, direction: -1, reason: "amd_distribution" },
    trend: { pass: false, hard_block: false, boost: false, r2: 0.2, reason: "opposing_rsi12_climax" },
    harmonic: { pass: true, hard_block: false, boost: true, targets_ahead: 2, fit_in_dir: false, opposing_exhaustion_or_prz: false, reason: "2_active_confluence" },
    orb_classic: { pass: true, hard_block: false, boost: true, reason: "balanced" },
    chart_pattern: { pass: true, hard_block: false, boost: false, targets_ahead: 0, confirmed_aligned: false, reason: "neutral" },
    price_projection: { pass: true, hard_block: false, boost: false, reason: "advisory_off_uncalibrated" },
  },
  plan: { order_type: "LIMIT", entry: 2650.5, stop: 2654.25, tp1: 2646.75, tp2: 2643, risk_atr: 1.25, net_rrr: 0.92, risk_pct: 0.25 },
};

test("AES-1 the snapshot: each validator, veto at entry, MTF with HTF direction and P/E/D, OB volume detail, net_rrr and risk_atr, AMD, what lies ahead; price-free", () => {
  const s = algoEntrySnapshot(ev);
  assert.equal(s.schema, ALGO_ENTRY_SNAPSHOT_SCHEMA);
  assert.deepEqual(Object.keys(s.validators), ["liquidity", "amd", "trend", "harmonic", "orb_classic", "chart_pattern", "price_projection"]);
  assert.deepEqual(s.validators.trend, { pass: false, boost: false, hard_block: false, caution: false, reason: "opposing_rsi12_climax" });
  assert.equal(s.validators_all_pass, false, "strict: the opposing RSI climax is a pass:false");
  assert.deepEqual(s.mtf, { regime_tag: "counter_trend_extreme_divergence", aligned: false, allowed: true, risk_multiplier: 0.5, dir_15m: 1, dir_1h: 1, pd_15m: 86.4, pd_1h: 91 });
  assert.deepEqual(s.ob, { pattern: "bearish_divergence", is_divergence: true, sd_confirmed: true, rel_vol_ratio: 1.8734, formation_buy_pct: 31.2, retest_buy_pct: 44.9, formation_source: "mt5" });
  assert.deepEqual(s.plan, { net_rrr: 0.92, risk_atr: 1.25 });
  assert.deepEqual(s.amd, { reason: "amd_distribution", direction: -1, caution: false });
  assert.deepEqual(s.ahead, { harmonic_targets: 2, harmonic_fit_in_dir: false, opposing_prz: false, pattern_targets: 0, pattern_confirmed_aligned: false });
  assert.equal(s.veto_side, null);
  assert.doesNotMatch(JSON.stringify(s), PRICE_LIKE, "no level: the plan's prices are not in it");
  assert.equal(algoEntrySnapshot(null), null);
  assert.equal(algoEntrySnapshot({}).validators_all_pass, null);
  assert.deepEqual(htfReadingOf(null, { trend: { swing_dir: -1 }, dealing_range: { pd_pct: 12 } }), { dir_15m: null, dir_1h: -1, pd_15m: null, pd_1h: 12 });
});

test("AES-2 a paper trade stores it once at entry; the bar step keeps it and changes only mgmt; the trade is otherwise the same", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const now = Date.parse("2026-12-11T06:40:00Z");
  const gates = { kill: false, kill_source: "", paused: false, blackout: false, blackout_reason: null };
  resetAlgoPaperSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() { const r = raw.prepare(sql).run(...params); return { success: true, meta: { changes: r.changes } }; },
    async first() { return raw.prepare(sql).get(...params) ?? null; },
    async all() { return { results: raw.prepare(sql).all(...params) }; },
  });
  const env = { DB: { prepare: (sql) => stmt(sql) }, ALGO_LABS_MODE: "paper" };
  const buy = { ...ev, action: "BUY", veto_side: null, plan: { order_type: "MARKET", entry: 10, stop: 8, tp1: 14, tp2: 18, risk_pct: 0.5, risk_atr: 0.5, net_rrr: 1.9 }, ea_guard: { spread_to_sl_ratio: 0.04 } };
  const step = await algoLabsPaperStep(env, { now, evalBundle: { atr5m: 4, closed5m: [{ close_ms: now, high: 12, low: 8, close: 10 }], evalRes: buy }, omegaGates: gates });
  assert.ok(step.opened);
  const at = JSON.parse(raw.prepare("SELECT meta_json FROM algo_labs_paper_trades").get().meta_json);
  assert.deepEqual(at.entry_snapshot, algoEntrySnapshot(buy));
  // A later closed bar with a SELL veto: mgmt.veto_side moves, the entry snapshot does not.
  const next = now + 300_000;
  await algoLabsPaperStep(env, { now: next, evalBundle: { atr5m: 4, closed5m: [{ close_ms: now, high: 12, low: 8, close: 10 }, { close_ms: next, high: 11, low: 9.5, close: 10.5 }], evalRes: { action: "WAIT", veto_side: "BUY" }, trend5m: null }, omegaGates: gates });
  const later = JSON.parse(raw.prepare("SELECT meta_json FROM algo_labs_paper_trades").get().meta_json);
  assert.deepEqual(later.entry_snapshot, at.entry_snapshot, "never rewritten");
  assert.equal(at.entry_snapshot.veto_side, null);
});

test("AES-3 the guard's snapshot and stamp carry each validator per side as flags and the HTF reading; price-free", () => {
  const frame = { available: true, atr: 1, price: 100, primary_zones: [] };
  const ctx = { lensB: { measured: true }, amd: { phase: "MANIPULATION_ACTIVE", direction: 1 }, trendSignals: { available: true, signal_dir: 1, trend_strength_r2: 0.5, climax_exit: "short_exit" } };
  const at = Date.UTC(2026, 11, 11, 10, 15);
  const s = alGuardSnapshotFrom({ evalRes: {}, frame5m: frame, frame15m: { trend: { swing_dir: 1 }, dealing_range: { pd_pct: 22 } }, frame1h: null, validatorsCtx: ctx, barCloseMs: at });
  assert.equal(s.validators.SELL.amd, "h", "the SELL chases the up-sweep: hard block");
  assert.equal(s.validators.BUY.amd, "pc", "the BUY is aligned: pass with caution");
  assert.equal(s.validators.SELL.trend, "-", "the opposing climax: not pass, no boost");
  assert.equal(s.validators.BUY.liquidity, "p");
  assert.deepEqual(s.htf, { dir_15m: 1, dir_1h: null, pd_15m: 22, pd_1h: null });
  const st = alGuardStamp(alGuardChecks(s, { closeMs: at }), { mode: "record", stance: "SELL" });
  assert.deepEqual([st.validators, st.htf], [s.validators, s.htf]);
  assert.doesNotMatch(JSON.stringify(st), PRICE_LIKE);
  assert.equal(validatorFlags(null), null);
});
