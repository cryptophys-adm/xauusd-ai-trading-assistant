// The Algo Labs page's fixtures (test/fixtures/nexus-algo-labs/*.json): GET /api/algo-labs as readAlgoLabsView composes
// it, with the paper part from the ledger's own pure functions (summarizePaperTrades, shadow1rSummary, paperByNoise) over
// synthetic algo_labs_paper_trades rows from a seeded generator, the plan's R form from planRForm, the order-block
// distances from zoneDistAtr and the noise readings from noiseOfBars / algoNoiseReading over synthetic bars. The rows and
// the view's market shell (bars, zones, pools, targets, drawings) are stated here: a seed, not a capture. Prices are
// in the fixtures on purpose, as the real read carries them; the page must show none of them outside the chart's axis.
//   algo-labs.json        paper mode, 42 closed trades with the 1R arm and a noise reading each, 1 open trade at
//                         breakeven, 6 expired limits; a BUY plan on the 5m bar.
//   algo-labs-few.json    3 closed trades, no loss on the plan arm (profit factor 99: "no losses"), no open trade.
//   algo-labs-empty.json  no trade yet (profit factor null), WAIT, no plan.
// Regenerate: node test/support/nexus-algo-labs-seed.mjs --write
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generateSynthetic5mBars } from "../../scripts/algo-labs-study.mjs";
import { ALGO_MICRO_LOT_MODEL, ALGO_SESSIONS, paperByNoise, shadow1rSummary, summarizePaperTrades } from "../../src/algo-labs-paper.mjs";
import { planRForm, zoneDistAtr } from "../../src/algo-labs-view.mjs";
import { algoNoiseReading, noiseOfBars } from "../../src/algo-labs-noise.mjs";

export const ALGO_LABS_FILES = { "algo-labs.json": "overview", "algo-labs-few.json": "few", "algo-labs-empty.json": "empty" };
export const AL_SEED_NOW = Date.parse("2026-12-10T09:40:20.000Z");
const M5 = 300_000;
const CELLS = ["support_confluence", "resistance_confluence", "bearish_divergence", "bullish_divergence"];

function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const r2 = (x) => Math.round(x * 100) / 100;
const iso = (ms) => new Date(ms).toISOString();

/** Synthetic bars ending on the last closed 5m bar before AL_SEED_NOW, near 4,200 (feed scale). */
function barsEnding(count, seed, stepMs = M5) {
  const raw = generateSynthetic5mBars(count, seed);
  const lastOpen = Math.floor(AL_SEED_NOW / stepMs) * stepMs - stepMs;
  const shift = 4212 - raw[raw.length - 1].close;
  return raw.map((b, i) => {
    const open = lastOpen - (raw.length - 1 - i) * stepMs;
    return { time: open / 1000, open: r2(b.open + shift), high: r2(b.high + shift), low: r2(b.low + shift), close: r2(b.close + shift), close_s: (open + stepMs) / 1000 };
  });
}
const LONG_5M = barsEnding(1400, 43);
const LONG_15M = barsEnding(400, 44, 900_000);
const LONG_1H = barsEnding(200, 45, 3_600_000);

/** The record-only noise reading stored on a trade opened `k` bars before the end of the long series. */
function noiseAt(k) {
  const cut = (bars, step) => bars.slice(0, bars.length - Math.floor(k / step));
  return {
    schema: "algo_noise_v1",
    applied: false,
    tf: { "5m": noiseOfBars(cut(LONG_5M, 1)), "15m": noiseOfBars(cut(LONG_15M, 3)), "1H": noiseOfBars(cut(LONG_1H, 12)) },
    hud: { "15m": { entropy: r2(0.4 + (k % 7) * 0.05), is_chaos: false, age_min: 4, fresh: true }, "1H": null },
    would_be_multiplier: null,
  };
}

/** One closed trade: the plan's outcome, its 1R arm and the noise reading at entry. */
function closedTrade(i, rnd, openMs) {
  const side = rnd() < 0.5 ? "BUY" : "SELL";
  const dir = side === "BUY" ? 1 : -1;
  const atr = r2(3 + rnd() * 2);
  const stopAtr = 0.8 + rnd() * 0.7;
  const risk = r2(stopAtr * atr);
  const entry = r2(4150 + rnd() * 120);
  const stop = r2(entry - dir * risk);
  const tp1R = 1.0 + rnd() * 1.2;
  const tp1 = r2(entry + dir * risk * tp1R);
  const tp2 = r2(entry + dir * risk * (tp1R + 1.2));
  const u = rnd();
  const kind = u < 0.42 ? "stop" : u < 0.62 ? "trail" : u < 0.78 ? "time" : u < 0.9 ? "be" : "tp2";
  const mfe = kind === "stop" ? r2(rnd() * 0.95) : kind === "time" ? r2(0.1 + rnd() * 1.9) : r2(1 + rnd() * 2.4);
  const mae = kind === "stop" ? -1 : r2(-(rnd() * 0.95));
  const realised = kind === "stop" ? -1.04 : kind === "trail" ? r2(0.9 + rnd() * 1.1) : kind === "time" ? r2(-0.5 + rnd() * 1.1) : kind === "be" ? -0.04 : r2(tp1R + 1.1);
  const exit = { stop: "SL_HIT", trail: "TP1_TRAIL", time: "TIME_STOP", be: "BE_HIT", tp2: "TP2_HIT" }[kind];
  const bars = kind === "time" ? 36 : 4 + Math.floor(rnd() * 30);
  const shadow = mfe >= 1 ? { r: 0.96, exit: "target", bars: Math.max(1, bars - 6) } : kind === "stop" ? { r: -1.04, exit: "stop", bars } : { r: realised, exit: "shared_exit", bars };
  const k = 40 + i * 24;
  return {
    trade_key: `al${String(i).padStart(3, "0")}`,
    status: "CLOSED",
    side,
    order_type: rnd() < 0.55 ? "LIMIT" : "MARKET",
    pattern_cell: CELLS[Math.floor(rnd() * 4)],
    session: ALGO_SESSIONS[Math.floor(rnd() * 4)],
    sd_confirmed: rnd() < 0.4 ? 1 : 0,
    risk_pct: 0.5,
    opened_at: iso(openMs),
    filled_at: iso(openMs + M5),
    closed_at: iso(openMs + (bars + 1) * M5),
    bar_close_ms: openMs,
    entry_price: entry,
    stop_price: stop,
    current_stop: kind === "be" || kind === "trail" ? entry : stop,
    tp1_price: tp1,
    tp2_price: tp2,
    atr_5m: atr,
    partial_taken: kind === "trail" || kind === "tp2" ? 1 : 0,
    be_moved: kind === "stop" || kind === "time" ? 0 : 1,
    realised_r: realised,
    bars_held: bars,
    mfe_r: mfe,
    mae_r: mae,
    exit_reason: exit,
    ttl_bars_5m: 6,
    max_hold_bars_5m: 36,
    meta_json: JSON.stringify({
      mgmt: { model: ALGO_MICRO_LOT_MODEL },
      shadow_1r: { schema: "algo_shadow_1r_v1", applied: false, target_r: 1, ...shadow },
      noise: noiseAt(k),
    }),
  };
}

/** The ledger's rows: `closed` closed trades 4 h apart (the last one this morning), plus expired limits and an open trade. */
export function paperRows({ closed = 42, expired = 6, open = true, seed = 4303 } = {}) {
  const rnd = mulberry32(seed);
  const rows = [];
  const firstMs = AL_SEED_NOW - (closed + 1) * 4 * 3_600_000;
  for (let i = 0; i < closed; i++) rows.push(closedTrade(i + 1, rnd, firstMs + i * 4 * 3_600_000));
  for (let j = 0; j < expired; j++) {
    const ms = firstMs + j * 17 * 3_600_000 + 1_800_000;
    rows.push({ trade_key: `alx${j + 1}`, status: "EXPIRED", side: "SELL", order_type: "LIMIT", pattern_cell: "resistance_confluence", session: "Asia", sd_confirmed: 0, opened_at: iso(ms), closed_at: iso(ms + 6 * M5), bar_close_ms: ms, entry_price: 4231.5, stop_price: 4235.2, current_stop: 4235.2, tp1_price: 4227.8, tp2_price: 4223.9, atr_5m: 3.6, realised_r: null, exit_reason: "EXPIRED", bars_held: 0, meta_json: "{}" });
  }
  if (open) {
    const ms = AL_SEED_NOW - 14 * M5;
    rows.push({ trade_key: "al-open", status: "BE_PROTECTED", side: "BUY", order_type: "LIMIT", pattern_cell: "support_confluence", session: "London", sd_confirmed: 1, risk_pct: 0.5, opened_at: iso(ms), filled_at: iso(ms + M5), bar_close_ms: ms, entry_price: 4203.4, stop_price: 4198.6, current_stop: 4203.4, tp1_price: 4213.67, tp2_price: 4220.87, atr_5m: 3.64, partial_taken: 0, be_moved: 1, realised_r: null, bars_held: 14, mfe_r: 1.31, mae_r: -0.22, ttl_bars_5m: 6, max_hold_bars_5m: 36, meta_json: JSON.stringify({ mgmt: { model: ALGO_MICRO_LOT_MODEL } }) });
  }
  return rows;
}

/** GET /api/algo-labs' paper part, as readAlgoLabsPaperSummary and the view's withRefAge build it. */
function paperOf(rows, price, refAgeS) {
  const s = { ...summarizePaperTrades(rows, { now: AL_SEED_NOW, currentPrice: price }), shadow_1r: shadow1rSummary(rows), by_noise: paperByNoise(rows) };
  if (s.active_trade?.r_form) s.active_trade = { ...s.active_trade, r_form: { ...s.active_trade.r_form, ref_age_s: refAgeS } };
  return s;
}

const VALIDATORS = [
  ["liquidity", "Liquidity Lens B + LEI H4", "pass", "lens_b_ok"],
  ["amd", "AMD Phase + GMI Absorption", "boost", "distribution_aligned"],
  ["trend", "Trend Strength R²(72) + RSI(12)", "pass", "trend_ok"],
  ["harmonic", "Harmonic (Forming & Fit)", "pass", "gartley_fit_aligned"],
  ["orb_classic", "ORB Width + Classic Levels", "caution", "orb_wide"],
  ["chart_pattern", "Chart Patterns (Forming & Fit)", "pass", "double_bottom_aligned"],
  ["price_projection", "Price Projection", "advisory_off", "advisory_off_uncalibrated"],
].map(([id, label, status, detail]) => ({ id, label, status, detail }));

/** The view's market shell around the last bar: zones, pools, targets and drawings, each with its price, as the read has them. */
function marketShell(bars) {
  const last = bars[bars.length - 1];
  const price = last.close;
  const atr = 3.64;
  const t = (k) => bars[bars.length - 1 - k].time;
  const zone = (low, high, extra) => ({ kind: "order_block", state: "active", tier: 1, low, high, mid: r2((low + high) / 2), origin_time_s: t(60), mitigation_pct: 0.34, formation_buy_pct: 0.71, retest_buy_pct: 0.64, retest_touches: 2, retest_bars_ago: 4, rel_vol_ratio: 1.4, formation_source: "mt5", sd_confirmed: false, sd_sources: [], veto_dir: 0, ...extra, dist_atr: zoneDistAtr({ low, high }, price, atr) });
  const obZones = [
    zone(r2(price - 3.6), r2(price - 2.2), { side: "demand", volume_pattern: "support_confluence", pattern_dir: 1, sd_confirmed: true, sd_sources: ["h1_demand"] }),
    zone(r2(price - 8.1), r2(price - 6.9), { side: "demand", volume_pattern: "support_confluence", pattern_dir: 1, mitigation_pct: 0.8, formation_buy_pct: 0.62, retest_buy_pct: 0.58, retest_touches: 1, formation_source: "vol" }),
    zone(r2(price + 5.1), r2(price + 6.4), { side: "supply", volume_pattern: "resistance_confluence", pattern_dir: -1, mitigation_pct: 0.52, formation_buy_pct: 0.31, retest_buy_pct: 0.36, retest_touches: 3 }),
    zone(r2(price - 11.2), r2(price - 9.8), { side: "supply_breaker", state: "breaker", volume_pattern: "bullish_divergence", pattern_dir: 1, sd_confirmed: true, mitigation_pct: 0.12, formation_buy_pct: 0.38, retest_buy_pct: 0.55, retest_touches: 1, formation_source: "vol" }),
  ];
  const pick = (p) => obZones.filter((z) => z.volume_pattern === p);
  const target = (dp, extra) => ({ price: r2(price + dp), dist_atr: r2(Math.abs(dp) / atr), confluence_score: 1, confluence_count: 1, states: ["intact"], sources: [], has_harmonic: false, has_chart_pattern: false, ...extra });
  return {
    price,
    atr,
    ob_zones: obZones,
    ob_matrix: { support_confluence: pick("support_confluence"), resistance_confluence: pick("resistance_confluence"), bearish_divergence: pick("bearish_divergence"), bullish_divergence: pick("bullish_divergence") },
    sd_streamline: { external_boxes: 9, confirmed_ob_count: 2, watch_only_count: 3, watch_only_sd: [{ source: "h1", side: "demand", low: r2(price - 14.2), high: r2(price - 12.9) }] },
    liquidity_streamline: { l1_intact_count: 4, pdh: r2(price + 2.9), pdl: r2(price - 9.6), reclaim_sweeps_count: 1, lens_b_healthy: true, lens_b_measured: true, lens_b_reason: "ok", lei_h4_bias: "idle" },
    intact_pools: [{ kind: "EQH", price: r2(price + 4.4), touches: 2 }, { kind: "EQL", price: r2(price - 5.3), touches: 3 }],
    target_confluence: {
      above: [target(2.91, { primary_kind: "classic_level", confluence_score: 7.2, confluence_count: 3, states: ["intact", "forming", "fit"], sources: ["classic_level:PDH", "order_block:supply", "harmonic_fit_t1:Gartley:T1"], has_harmonic: true })],
      below: [
        target(-4.0, { primary_kind: "liquidity_pool", confluence_score: 5.4, confluence_count: 2, sources: ["liquidity_pool:EQL", "chart_pattern_fit:Double bottom:measured_target"], has_chart_pattern: true }),
        target(-9.46, { primary_kind: "classic_level", confluence_score: 4.1, confluence_count: 2, sources: ["classic_level:PDL", "order_block:demand+sd"] }),
      ],
    },
    amd_draw: {
      state: "DIST", direction: -1,
      accumulation: { from_s: t(70), to_s: t(40), until_s: t(20), high: r2(price + 1.2), low: r2(price - 4.1), mid: r2(price - 1.45) },
      sweep: { time_s: t(38), to_s: t(30), price: r2(price + 2.1) },
      mss: { time_s: t(26), to_s: t(18), price: r2(price - 1.7) },
      fvg: { from_s: t(24), to_s: t(10), low: r2(price - 2.5), high: r2(price - 1.9) },
    },
    orb_draw: {
      active_width_atr: 2.4,
      sessions: [
        { session: "London", from_s: t(26), to_s: t(23), until_s: t(0), high: r2(price + 1.9), low: r2(price - 6.8), mid: r2(price - 2.45), width_atr: 2.4, status: "window_over", breakout: { way: "up", bar_s: t(12), invalidated: false } },
        { session: "Asia", from_s: t(140), to_s: t(137), until_s: t(110), high: r2(price - 3.1), low: r2(price - 9.4), mid: r2(price - 6.25), width_atr: 1.7, status: "window_over", breakout: null },
      ],
    },
    harmonics_draw: [{
      name: "Gartley", direction: 1, forming: false,
      pivots: { X: { time: t(80) }, A: { time: t(64) }, B: { time: t(50) }, C: { time: t(36) }, D: { time: t(20) } },
      legs: [{ from_s: t(80), to_s: t(64), p0: r2(price - 12.4), p1: r2(price + 3.3) }, { from_s: t(64), to_s: t(50), p0: r2(price + 3.3), p1: r2(price - 6.2) }],
      diagonals: [{ from_s: t(80), to_s: t(50), p0: r2(price - 12.4), p1: r2(price - 6.2) }],
      prz: { low: r2(price - 9.0), high: r2(price - 7.6), from_s: t(24), to_s: t(14) },
      t_from_s: t(18), t_to_s: t(4), t1: r2(price + 2.6), t2: r2(price + 6.1),
    }],
    chart_patterns_draw: [{
      name: "Double bottom", status: "confirmed", direction: 1,
      upper_line: { from_s: t(60), to_s: t(20), p0: r2(price + 0.8), p1: r2(price + 0.8) },
      lower_line: { from_s: t(60), to_s: t(20), p0: r2(price - 7.9), p1: r2(price - 7.7) },
      target_from_s: t(18), target_to_s: t(4), target: r2(price + 9.4),
    }],
  };
}

const MTF = {
  "5m": { available: true, swing_dir: 1, internal_dir: 1, location: "discount", pd_pct: 34, atr: 3.64 },
  "15m": { available: true, swing_dir: 1, internal_dir: -1, location: "equilibrium", pd_pct: 48, atr: 6.12 },
  "1H": { available: true, swing_dir: -1, internal_dir: -1, location: "premium", pd_pct: 71, atr: 11.8 },
  lei_h4: { mode: "off", fed: false, reading: null },
  trend_5m: { mode: "record", fed: false, reading: { trend_strength_r2: 0.61 } },
};

/** The whole GET /api/algo-labs body for one ledger. */
function viewOf(rows, { action = "BUY", plan = true } = {}) {
  const bars = barsEnding(288, 47);
  const shell = marketShell(bars);
  const lastCloseS = bars[bars.length - 1].close_s;
  const refAgeS = Math.max(0, Math.round(AL_SEED_NOW / 1000 - lastCloseS));
  const paper = paperOf(rows, shell.price, refAgeS);
  const rawPlan = plan ? { entry: r2(shell.price - 2.2), stop: r2(shell.price - 7.0), tp1: r2(shell.price + 8.07), tp2: r2(shell.price + 15.27) } : null;
  const noise = algoNoiseReading({
    closed5m: LONG_5M, closed15m: LONG_15M, closed1h: LONG_1H,
    hud15: { candle_time: iso(AL_SEED_NOW - 25 * 60_000), huds: { kinetic_engine: { fields: { entropy: 0.58, is_chaos: false } } } },
    hud60: { candle_time: iso(AL_SEED_NOW - 100 * 60_000), huds: { kinetic_engine: { fields: { entropy: 0.44, is_chaos: false } } } },
    now: AL_SEED_NOW,
  });
  const { price, atr, ...market } = shell;
  return {
    schema: "cryptophys.algo-labs-view.v1",
    mode: "paper",
    paper_only: true,
    mode_warning: null,
    entry_gate: { omega: { kill: false, kill_source: null, paused: false, blackout: false, blackout_reason: null }, block: null },
    phase0_verdict: "hold",
    generated_at: iso(AL_SEED_NOW),
    scale: { prices: "feed", symbol: "XAUUSD" },
    price,
    atr_5m: atr,
    last_close_s: lastCloseS,
    bars: bars.map(({ close_s, ...b }) => ({ ...b, close_s })),
    mtf: MTF,
    noise,
    evaluation: {
      reading: { schema: "algo_labs_v1", available: true, mode: "paper", applied: false, action, direction: action === "BUY" ? 1 : action === "SELL" ? -1 : 0, candidate_pattern: plan ? "support_confluence" : null, is_divergence: false, sd_confirmed: plan, risk_multiplier: plan ? 1 : 0, boost_count: 1, reason: plan ? "support_confluence_retest_5m" : "no_pattern_cell" },
      veto_side: null,
      ea_guard: { session: { label: "London", blocked: false }, daily_loss_ok: true, daily_r: paper.stats.daily_r, cooldown_ok: true, position_slot_free: paper.active_trade == null },
      plan: rawPlan
        ? { order_type: "LIMIT", ttl_bars_5m: 6, ...rawPlan, risk_atr: 1.32, risk_pct: 0.5, net_rrr: 2.14, partial_tp1_pct: 50, be_trigger_r: 1, max_hold_bars_5m: 36, session: "London", sl_liquidity_buffered: true, tp1_sources: ["classic_level:PDH"], has_pattern_target_confluence: true, r_form: planRForm(rawPlan, { ref: price, atr, refAgeS }) }
        : null,
    },
    validators: plan ? VALIDATORS : VALIDATORS.map((v) => ({ ...v, status: v.id === "price_projection" ? "advisory_off" : "neutral", detail: "not evaluated" })),
    paper,
    r_ref: { source: "last_closed_5m", age_s: refAgeS, atr_available: true },
    pm_shadow: JSON.parse(readFileSync(new URL("../fixtures/nexus-pm-shadow/pm-shadow.json", import.meta.url), "utf8")),
    ...market,
  };
}

export function seedAlgoLabs() {
  const all = paperRows();
  const fewRows = paperRows({ closed: 0, expired: 2, open: false });
  // Three closed trades with no loss on the plan arm (a breakeven at 0R is no loss): profit factor 99, "no losses".
  const few = paperRows({ closed: 3, expired: 0, open: false, seed: 77 }).map((r, i) => {
    const meta = JSON.parse(r.meta_json);
    const plan = [0.92, 0.18, 0][i];
    const arm = [0.96, -1.04, 0.96][i];
    return { ...r, realised_r: plan, exit_reason: ["TP1_TRAIL", "TIME_STOP", "BE_HIT"][i], meta_json: JSON.stringify({ ...meta, shadow_1r: { ...meta.shadow_1r, r: arm, exit: arm > 0 ? "target" : "stop" } }) };
  });
  // As the read arrives over HTTP: through JSON, so a key the summary leaves undefined is absent, as in the files.
  const wire = (v) => JSON.parse(JSON.stringify(v));
  return {
    overview: wire(viewOf(all)),
    few: wire(viewOf([...few, ...fewRows])),
    empty: wire(viewOf([], { action: "WAIT", plan: false })),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const dir = new URL("../fixtures/nexus-algo-labs/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  const out = seedAlgoLabs();
  for (const [name, key] of Object.entries(ALGO_LABS_FILES)) writeFileSync(new URL(name, dir), JSON.stringify(out[key], null, 2) + "\n");
}
