// Algo Labs redesign: additive R / ATR fields on the view payload (no prices needed to show them).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateSynthetic5mBars } from "../scripts/algo-labs-study.mjs";
import {
  ALGO_PAPER_BY_NOISE_VERSION,
  ALGO_PAPER_NOISE_BUCKETS,
  paperByNoise,
  rCurveStats,
  rFormOf,
  shadow1rSummary,
  summarizePaperTrades,
} from "../src/algo-labs-paper.mjs";
import { planRForm, readAlgoLabsView, zoneDistAtr } from "../src/algo-labs-view.mjs";
import { priceKeysIn } from "../src/cfc-pack.mjs";

const noise = (cls5m, cls15m = null) => ({
  schema: "algo_noise_v1",
  applied: false,
  tf: {
    "5m": cls5m ? { available: true, class: cls5m, noise: 0.5, noise_pct: 0.5 } : { available: false, reason: "insufficient_history" },
    ...(cls15m ? { "15m": { available: true, class: cls15m, noise: 0.4, noise_pct: 0.4 } } : {}),
  },
});
const closedRow = (i, r, { shadow = null, n = null, side = "BUY" } = {}) => ({
  trade_key: `t${i}`,
  status: "CLOSED",
  side,
  order_type: "LIMIT",
  pattern_cell: "support_confluence",
  session: "London",
  opened_at: new Date(Date.UTC(2026, 11, 1, i)).toISOString(),
  closed_at: new Date(Date.UTC(2026, 11, 1, i, 30)).toISOString(),
  bar_close_ms: Date.UTC(2026, 11, 1, i),
  entry_price: side === "BUY" ? 100 : 100,
  stop_price: side === "BUY" ? 98 : 102,
  current_stop: side === "BUY" ? 98 : 102,
  tp1_price: side === "BUY" ? 102 : 98,
  tp2_price: side === "BUY" ? 104 : 96,
  atr_5m: 4,
  realised_r: r,
  mfe_r: 1,
  mae_r: -0.5,
  meta_json: JSON.stringify({ ...(shadow != null ? { shadow_1r: { schema: "algo_shadow_1r_v1", applied: false, target_r: 1, r: shadow, exit: "target", bars: 3 } } : {}), ...(n ? { noise: n } : {}) }),
});

test("RF-1: rCurveStats gives max drawdown from a peak starting at 0, the profit factor and the cumulative R", () => {
  assert.deepEqual(rCurveStats([1, -0.5, -1, 2]), { max_dd_r: 1.5, profit_factor: 2, curve: [1, 0.5, -0.5, 1.5] });
  assert.deepEqual(rCurveStats([-1, -1]), { max_dd_r: 2, profit_factor: 0, curve: [-1, -2] });
  assert.equal(rCurveStats([1, 2]).profit_factor, 99, "wins and no loss: 99, as summarizePaperTrades");
  assert.deepEqual(rCurveStats([]), { max_dd_r: 0, profit_factor: null, curve: [] });
});

test("RF-2: shadow_1r carries max_dd_r, profit_factor and a curve per arm, in close order, R only", () => {
  // Rows come newest first from the ledger; the curve must follow the close order.
  const rows = [closedRow(3, 2, { shadow: 0.9 }), closedRow(2, -1, { shadow: -1.1 }), closedRow(1, 0.5, { shadow: 0.9 }), closedRow(4, 1, {})];
  const s = shadow1rSummary(rows);
  assert.equal(s.trades, 3);
  assert.deepEqual(s.plan.curve, [0.5, -0.5, 1.5]);
  assert.deepEqual(s.fixed_1r.curve, [0.9, -0.2, 0.7]);
  assert.equal(s.plan.max_dd_r, 1);
  assert.equal(s.fixed_1r.max_dd_r, 1.1);
  assert.equal(s.plan.profit_factor, 2.5);
  assert.equal(s.fixed_1r.profit_factor, 1.64);
  // The fields that were there before are unchanged.
  assert.equal(s.plan.expectancy_r, 0.5);
  assert.equal(s.plan.total_r, 1.5);
  assert.equal(s.fixed_1r.win_rate_pct, 66.67);
  assert.deepEqual(priceKeysIn(s), []);
});

test("RF-3: paper.by_noise groups closed trades by the noise class stored at entry, per timeframe, with 'unknown' for none", () => {
  const rows = [
    closedRow(1, 1, { n: noise("stable", "turbulent") }),
    closedRow(2, -1, { n: noise("turbulent", "turbulent") }),
    closedRow(3, 2, { n: noise("stable") }),
    closedRow(4, -0.5, {}),
    closedRow(5, 0.5, { n: noise(null) }),
    { ...closedRow(6, null, { n: noise("stable") }), status: "OPEN" },
  ];
  const b = paperByNoise(rows);
  assert.equal(b.schema, ALGO_PAPER_BY_NOISE_VERSION);
  assert.equal(b.applied, false);
  assert.equal(b.closed_trades, 5);
  assert.deepEqual(Object.keys(b.tf), ["5m", "15m", "1H"]);
  assert.deepEqual(Object.keys(b.tf["5m"]), [...ALGO_PAPER_NOISE_BUCKETS]);
  assert.deepEqual(b.tf["5m"].stable, { trades: 2, win_rate_pct: 100, expectancy_r: 1.5, total_r: 3, profit_factor: 99 });
  assert.deepEqual(b.tf["5m"].turbulent, { trades: 1, win_rate_pct: 0, expectancy_r: -1, total_r: -1, profit_factor: 0 });
  assert.equal(b.tf["5m"].transition.trades, 0);
  assert.equal(b.tf["5m"].transition.expectancy_r, null);
  assert.equal(b.tf["5m"].unknown.trades, 2, "no reading, or an unavailable one, is 'unknown'");
  assert.equal(b.tf["15m"].turbulent.trades, 2);
  assert.equal(b.tf["15m"].unknown.trades, 3);
  assert.equal(b.tf["1H"].unknown.trades, 5);
  assert.deepEqual(priceKeysIn(b), []);
});

test("RF-4: rFormOf states a trade's levels in R and ATR, signed by side, and carries no price", () => {
  const buy = rFormOf({ dir: 1, entry: 100, stop: 98, currentStop: 99, tp1: 102, tp2: 105, atr: 4, ref: 101 });
  assert.deepEqual(buy, { side: "BUY", stop_atr: 0.5, stop_r: -1, current_stop_r: -0.5, tp1_r: 1, tp2_r: 2.5, tp1_atr: 0.5, tp2_atr: 1.25, entry_dist_atr: 0.25 });
  const sell = rFormOf({ dir: -1, entry: 100, stop: 103, tp1: 97, tp2: 94, atr: 3, ref: 101.5 });
  assert.equal(sell.side, "SELL");
  assert.equal(sell.tp1_r, 1);
  assert.equal(sell.tp2_r, 2);
  assert.equal(sell.stop_atr, 1);
  assert.equal(sell.entry_dist_atr, -0.5, "price above a SELL entry: on the loss side");
  assert.equal(sell.current_stop_r, null);
  assert.equal(rFormOf({ dir: 1, entry: 100, stop: 101 }), null, "a stop on the wrong side has no risk");
  assert.equal(rFormOf({ dir: 0, entry: 100, stop: 98 }), null);
  const noAtr = rFormOf({ dir: 1, entry: 100, stop: 98, tp1: 102 });
  assert.equal(noAtr.stop_atr, null);
  assert.equal(noAtr.tp1_r, 1);
  assert.equal(noAtr.entry_dist_atr, null);
  assert.deepEqual(priceKeysIn(buy), []);
});

test("RF-5: the paper summary adds r_form to the open trade and R/ATR, the 1R arm and the noise reading to each recent trade", () => {
  const open = { ...closedRow(9, null, { n: noise("transition") }), status: "OPEN", closed_at: null, current_stop: 99, bars_held: 2 };
  const rows = [closedRow(1, 1, { shadow: 0.9, n: noise("stable") }), closedRow(2, -1, {}), open];
  const sum = summarizePaperTrades(rows, { now: Date.UTC(2026, 11, 2), currentPrice: 101 });
  assert.deepEqual(sum.active_trade.r_form, { side: "BUY", stop_atr: 0.5, stop_r: -1, current_stop_r: -0.5, tp1_r: 1, tp2_r: 2, tp1_atr: 0.5, tp2_atr: 1, entry_dist_atr: 0.25 });
  assert.equal(sum.active_trade.unrealized_r, 0.5, "existing fields unchanged");
  assert.equal(sum.active_trade.entry_price, 100, "the price fields stay for now");
  const [latest, second, first] = sum.recent_trades;
  assert.deepEqual({ stop_atr: latest.stop_atr, tp1_r: latest.tp1_r, tp2_r: latest.tp2_r }, { stop_atr: 0.5, tp1_r: 1, tp2_r: 2 });
  assert.equal(latest.noise.tf["5m"].class, "transition");
  assert.equal(latest.shadow_1r, null);
  assert.equal(second.shadow_1r, null);
  assert.equal(second.noise, null);
  assert.equal(first.shadow_1r.r, 0.9);
  assert.equal(first.noise.tf["5m"].class, "stable");
  assert.equal(sum.stats.closed_trades, 2);
  assert.deepEqual(sum.risk_state, { has_open_position: true, daily_r: 0, consecutive_losses: 1, bars_since_last_loss: sum.risk_state.bars_since_last_loss });
  // Without a current price the open trade's distance is unknown, the rest is still there.
  assert.equal(summarizePaperTrades(rows, { now: Date.UTC(2026, 11, 2) }).active_trade.r_form.entry_dist_atr, null);
});

test("RF-6: zoneDistAtr is 0 inside a zone, signed outside it; planRForm reads the plan's side from its stop", () => {
  assert.equal(zoneDistAtr({ low: 99, high: 101 }, 100, 2), 0);
  assert.equal(zoneDistAtr({ low: 104, high: 106 }, 100, 2), 2);
  assert.equal(zoneDistAtr({ low: 95, high: 97 }, 100, 2), -1.5);
  assert.equal(zoneDistAtr({ low: 106, high: 104 }, 100, 2), 2, "low and high in either order");
  assert.equal(zoneDistAtr({ low: 99, high: 101 }, null, 2), null);
  assert.equal(zoneDistAtr({ low: 99, high: 101 }, 100, 0), null);
  const p = planRForm({ entry: 100, stop: 102, tp1: 97, tp2: 94 }, { ref: 99, atr: 2, refAgeS: 40 });
  assert.equal(p.side, "SELL");
  assert.equal(p.stop_atr, 1);
  assert.equal(p.tp2_r, 3);
  assert.equal(p.entry_dist_atr, 0.5);
  assert.equal(p.ref_age_s, 40);
  assert.equal(planRForm(null), null);
});

test("RF-7: the view payload carries the new fields, price-free, and keeps every existing price field", async () => {
  const bars5m = generateSynthetic5mBars(400, 902);
  const now = Date.parse(bars5m.at(-1).close_time) + 30_000;
  const kv = { async get(key) { return JSON.stringify(key.endsWith("|5m") ? bars5m : bars5m.filter((_, i) => i % 3 === 0)); } };
  const view = await readAlgoLabsView({ SIGNAL_CACHE: kv, ALGO_LABS_MODE: "paper" }, { now });
  assert.equal(view.r_ref.source, "last_closed_5m");
  assert.ok(Number.isInteger(view.r_ref.age_s) && view.r_ref.age_s >= 0);
  assert.equal(view.r_ref.atr_available, true);
  assert.ok("price" in view && "atr_5m" in view, "existing fields stay");
  for (const z of [...Object.values(view.ob_matrix).flat(), ...view.ob_zones]) {
    assert.ok(z.dist_atr === null || Number.isFinite(z.dist_atr), "every OB zone has dist_atr");
    assert.ok("low" in z && "high" in z, "the zone's price fields stay");
  }
  if (view.evaluation.plan) {
    assert.ok(view.evaluation.plan.r_form, "a plan has its R/ATR form");
    assert.deepEqual(priceKeysIn(view.evaluation.plan.r_form), []);
    assert.ok("entry" in view.evaluation.plan, "the plan's price fields stay");
  }
  assert.equal(view.paper.by_noise.schema, ALGO_PAPER_BY_NOISE_VERSION);
  assert.ok(Array.isArray(view.paper.shadow_1r.plan.curve));
  assert.ok("max_dd_r" in view.paper.shadow_1r.fixed_1r && "profit_factor" in view.paper.shadow_1r.fixed_1r);
  for (const part of [view.r_ref, view.paper.by_noise, view.paper.shadow_1r]) assert.deepEqual(priceKeysIn(part), []);
});

test("RF-8: record only: the engine and the paper step never read the new fields", () => {
  const src = new URL("../src/", import.meta.url);
  const engine = readFileSync(new URL("algo-labs-engine.mjs", src), "utf8");
  assert.doesNotMatch(engine, /rFormOf|paperByNoise|by_noise|r_form|rCurveStats|planRForm|zoneDistAtr/);
  const paper = readFileSync(new URL("algo-labs-paper.mjs", src), "utf8");
  // Called only by the read-only summary (and the view): never in the step or open paths.
  const step = paper.slice(paper.indexOf("export async function algoLabsPaperStep"));
  assert.doesNotMatch(step, /rFormOf\(|paperByNoise\(|rCurveStats\(/);
  assert.equal(paper.match(/paperByNoise\(/g)?.length, 3, "defined once, called by readAlgoLabsPaperSummary (rows and empty)");
});
