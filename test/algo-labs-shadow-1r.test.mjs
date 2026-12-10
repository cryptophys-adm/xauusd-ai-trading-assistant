// Record-only +1R target arm of Algo Labs paper trades (xauusd#903): meta_json.shadow_1r in src/algo-labs-paper.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  ALGO_SHADOW_1R_VERSION,
  algoLabsPaperStep,
  readAlgoLabsPaperSummary,
  resetAlgoPaperSchemaForTests,
  shadow1rOutcome,
  shadow1rSummary,
  stepAlgoPaperTrade,
  summarizePaperTrades,
  withShadow1r,
} from "../src/algo-labs-paper.mjs";

const T0 = Date.parse("2026-12-09T06:35:00Z"); // the fill bar's close
const bar = (k, low, high, close = (low + high) / 2) => ({ close_ms: T0 + k * 300_000, open: close, high, low, close });
// BUY 100, stop 98: risk 2, +1R = 102; atr 2 -> cost 0.08 x 2 / 2 = 0.08R
const buy = (over = {}) => ({ trade_key: "algo5m:t:BUY", side: "BUY", entry_price: 100, stop_price: 98, current_stop: 98, tp1_price: 104.3, tp2_price: 108, atr_5m: 2, bar_close_ms: T0 - 300_000, filled_bar_ms: T0, status: "CLOSED", closed_at: new Date(T0 + 10 * 300_000).toISOString(), realised_r: -1.08, mfe_r: 0.5, ...over });

test("S1R-1: the arm takes +1R when a bar after the fill reaches it before the stop; stop first when one bar touches both", () => {
  assert.deepEqual(shadow1rOutcome(buy(), [bar(0, 99, 103), bar(1, 99.5, 102.2), bar(2, 97.5, 100)]), { schema: ALGO_SHADOW_1R_VERSION, applied: false, target_r: 1, r: 0.92, exit: "target", bars: 1 });
  assert.equal(shadow1rOutcome(buy(), [bar(1, 97.9, 102.5)]).exit, "stop", "the fill bar is skipped, and stop wins a shared bar");
  assert.equal(shadow1rOutcome(buy(), [bar(1, 97.9, 102.5)]).r, -1.08);
  // A bar after the trade closed does not count.
  assert.equal(shadow1rOutcome(buy({ closed_at: new Date(T0 + 300_000).toISOString(), realised_r: 0.3, mfe_r: 0.6 }), [bar(1, 99, 101), bar(2, 99, 103)]).exit, "shared_exit");
});

test("S1R-2: SELL is the mirror image", () => {
  const sell = buy({ side: "SELL", entry_price: 100, stop_price: 102, tp1_price: 95.7 });
  assert.equal(shadow1rOutcome(sell, [bar(1, 97.9, 101)]).exit, "target");
  assert.equal(shadow1rOutcome(sell, [bar(1, 99, 102.1)]).r, -1.08);
});

test("S1R-3: undecided by closed bars, the arm made +1R if the trade reached it, else shared the trade's own exit", () => {
  const bars = [bar(1, 99.5, 101)];
  assert.deepEqual([shadow1rOutcome(buy({ realised_r: 0.35, mfe_r: 0.8 }), bars).exit, shadow1rOutcome(buy({ realised_r: 0.35, mfe_r: 0.8 }), bars).r], ["shared_exit", 0.35]);
  assert.equal(shadow1rOutcome(buy({ realised_r: -0.08, mfe_r: 1.1 }), bars).r, 0.92, "a tick reached +1R, then breakeven");
  assert.equal(shadow1rOutcome(buy({ realised_r: 2.07, mfe_r: 2.2 }), []).r, 0.92);
  assert.equal(shadow1rOutcome(buy({ filled_bar_ms: null }), bars), null, "never filled");
  assert.equal(shadow1rOutcome(buy({ stop_price: 100 }), bars), null, "no risk");
});

test("S1R-4: it is added only when a step closes a filled trade, keeping the rest of the meta", () => {
  const open = buy({ status: "OPEN", closed_at: null, realised_r: null });
  const closed = { ...buy({ realised_r: 0.35, mfe_r: 0.8 }), meta_json: JSON.stringify({ reason: "x", noise: { schema: "algo_noise_v1" } }) };
  const meta = JSON.parse(withShadow1r(open, closed, [bar(1, 99.5, 101)]).meta_json);
  assert.equal(meta.reason, "x");
  assert.equal(meta.noise.schema, "algo_noise_v1");
  assert.equal(meta.shadow_1r.exit, "shared_exit");
  assert.equal(withShadow1r(closed, closed, []), closed, "already closed: unchanged");
  assert.equal(withShadow1r(open, { ...open, status: "BE_PROTECTED" }, []).meta_json, undefined);
  const expired = { ...open, status: "EXPIRED" };
  assert.equal(withShadow1r(open, expired, []), expired);
  assert.equal(JSON.parse(withShadow1r(open, { ...closed, meta_json: "{bad" }, []).meta_json).shadow_1r.r, 0.35);
});

test("S1R-5: the paper step records it on the trade it closes, and the trade itself is exactly what it was", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  resetAlgoPaperSchemaForTests();
  const raw = new DatabaseSync(":memory:");
  const stmt = (sql, params = []) => ({
    bind: (...a) => stmt(sql, a),
    async run() { const r = raw.prepare(sql).run(...params); return { success: true, meta: { changes: r.changes } }; },
    async first() { return raw.prepare(sql).get(...params) ?? null; },
    async all() { return { results: raw.prepare(sql).all(...params) }; },
  });
  const env = { DB: { prepare: (sql) => stmt(sql) }, ALGO_LABS_MODE: "paper" };
  const gates = { kill: false, kill_source: "", paused: false, blackout: false, blackout_reason: null };
  await algoLabsPaperStep(env, { now: T0, evalBundle: { closed5m: [bar(-1, 99, 101)], evalRes: { action: "WAIT" } }, omegaGates: gates });
  const row = { trade_key: "algo5m:shadow:BUY", opened_at: new Date(T0 - 300_000).toISOString(), bar_close_ms: T0 - 300_000, side: "BUY", order_type: "LIMIT", pattern_cell: "bullish_divergence", regime_tag: "with_trend", session: "Asia", sd_confirmed: 0, risk_multiplier: 1, risk_pct: 0.5, entry_price: 100, stop_price: 98, current_stop: 98, tp1_price: 104.3, tp2_price: 108, atr_5m: 2, ttl_bars_5m: 4, max_hold_bars_5m: 36, status: "OPEN", filled_at: new Date(T0).toISOString(), filled_bar_ms: T0, partial_taken: 0, be_moved: 0, bars_held: 0, mfe_r: 0, mae_r: 0, meta_json: JSON.stringify({ reason: "t" }) };
  const cols = Object.keys(row);
  raw.prepare(`INSERT INTO algo_labs_paper_trades (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => row[c]));
  // +1R on the first bar after the fill (breakeven moves), then back to the entry: the trade ends near 0, the arm at +1R.
  const bars = [bar(0, 99.5, 100.5), bar(1, 100.2, 102.6), bar(2, 99.8, 100.6)];
  const expected = stepAlgoPaperTrade({ ...row }, bars, {});
  assert.equal(expected.status, "CLOSED", "the scenario closes the trade");
  await algoLabsPaperStep(env, { now: T0 + 3 * 300_000, evalBundle: { closed5m: bars, evalRes: { action: "WAIT" } }, omegaGates: gates });
  const { meta_json, ...stored } = raw.prepare("SELECT * FROM algo_labs_paper_trades WHERE trade_key = ?").get(row.trade_key);
  for (const k of ["status", "exit_reason", "realised_r", "current_stop", "closed_at", "be_moved", "partial_taken", "mfe_r", "mae_r", "bars_held", "tp2_price"]) assert.deepEqual(stored[k], expected[k], k);
  const meta = JSON.parse(meta_json);
  assert.equal(meta.reason, "t");
  assert.deepEqual({ r: meta.shadow_1r.r, exit: meta.shadow_1r.exit }, { r: 0.92, exit: "target" });
  assert.ok(meta.shadow_1r.r > stored.realised_r);

  const summary = await readAlgoLabsPaperSummary(env, { now: T0 + 4 * 300_000 });
  const plain = summarizePaperTrades(raw.prepare("SELECT * FROM algo_labs_paper_trades").all(), { now: T0 + 4 * 300_000 });
  assert.deepEqual(summary.risk_state, plain.risk_state, "the summary the engine reads is unchanged");
  assert.equal(summary.shadow_1r.trades, 1);
  assert.equal(summary.shadow_1r.fixed_1r.expectancy_r, 0.92);
  assert.equal(summary.shadow_1r.plan.expectancy_r, stored.realised_r);
});

test("S1R-6: record only: no other module reads the arm, and the summary ignores rows without it", () => {
  const src = new URL("../src/", import.meta.url);
  const readers = readdirSync(src)
    .filter((f) => /\.(mjs|ts)$/.test(f))
    .filter((f) => /shadow_1r|shadow1rOutcome|withShadow1r|shadow1rSummary/.test(readFileSync(new URL(f, src), "utf8")));
  assert.deepEqual(readers, ["algo-labs-paper.mjs"]);
  const paper = readFileSync(new URL("algo-labs-paper.mjs", src), "utf8");
  assert.equal(paper.match(/withShadow1r\(row, stepAlgoPaperTrade\(/g)?.length, 2, "both close paths record it, after the step decided");
  assert.equal(paper.match(/\?\.shadow_1r\b/g)?.length, 1, "read once, by the summary for the view");
  assert.deepEqual(shadow1rSummary([{ status: "CLOSED", realised_r: -1, meta_json: "{}" }, { status: "OPEN" }, { status: "CLOSED", realised_r: 1, meta_json: "{bad" }]).trades, 0);
});
