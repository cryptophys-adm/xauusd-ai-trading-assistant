// GET /api/amd (#707 PR 4): read-only Nexus Intelligence view of ICT/SMC AMD structure and the amd_distribution
// shadow strategy agent (`cryptophys.amd-view.v1`). Nexus only (behind Cloudflare Access): prices are strictly
// on the TradingView/MT5 feed scale (`scale.prices: "feed"`), never broker-scale, and never exposed on public routes.
import { analyzeAmd, amdReading, amdMode } from "./amd-analyzer.mjs";
import { DECISION_LATEST_KEY } from "./decision-engine.mjs";
import { CONTROL_ARM, PLAN_LEARNING_KEY } from "./plan-learning.mjs";
import { STRATEGY_PARAMS, atr } from "./strategy-engine.mjs";
import { readLiquidityState } from "./liquidity-lens.mjs";
import { readLensState } from "./lens-policy.mjs";
import { amdInputsOf } from "./amd-inputs.mjs";
export { amdInputsOf };

export const AMD_VIEW_SCHEMA = "cryptophys.amd-view.v1";
export const AMD_VIEW_BARS = 120;
export const AMD_RECENT_SETUPS = 10;
const SYMBOL = "OANDA:XAUUSD";

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const r2 = (v) => (finite(v) ? Math.round(v * 100) / 100 : null);
const str = (v) => (typeof v === "string" && v ? v : null);
const parse = (s, d = null) => { try { return typeof s === "string" ? JSON.parse(s) : (s ?? d); } catch { return d; } };
const noTable = (e) => /no such table/i.test(String(e?.message ?? e));
const isoMs = (s) => { const t = Date.parse(String(s ?? "")); return Number.isFinite(t) ? t : null; };

async function select(db, sql, ...params) {
  if (!db?.prepare) return [];
  try { return (await db.prepare(sql).bind(...params).all())?.results ?? []; } catch (e) { if (noTable(e)) return []; throw e; }
}

async function kvJson(kv, key) {
  try { return parse(await kv?.get?.(key), null); } catch { return null; }
}

/** The shadow AMD variants listed next to amd_distribution (`variants` in the payload; owner 2026-12-01). */
export const AMD_VARIANT_AGENTS = Object.freeze(["amd_distribution_15r"]);

function planOf(record, side, agent = "amd_distribution") {
  const p = record?.strategy_plans?.[side]?.[agent];
  if (!p) return null;
  const trade = record?.trade, dir = side === "long" ? "BUY" : "SELL";
  return {
    entry: r2(p.entry), stop: r2(p.stop), tp1: r2(p.tp1), tp2: r2(p.tp2),
    rrr: finite(p.rrr?.tp1) ? p.rrr.tp1 : null,
    entry_type: p.at_level ? "at_level" : "limit",
    role: str(p.status),
    picked: trade?.strategy === agent && trade?.side === dir
  };
}

function openMsAt(bars, idx) {
  if (!Number.isInteger(idx) || idx < 0 || idx >= bars.length) return null;
  return isoMs(bars[idx]?.open_time ?? bars[idx]?.close_time);
}

const recordOf = (a) => ({
  setups: a?.setups ?? 0,
  mean_r: finite(a?.mean_r) ? a.mean_r : null,
  fill_rate: finite(a?.fill_rate) ? a.fill_rate : null,
  target_rate: finite(a?.target_rate) ? a.target_rate : null
});

/** Read-only AMD structure view payload (`cryptophys.amd-view.v1`); `tf` other than 15m: readAmdTfView. */
export async function readAmdView(env, { now = Date.now(), strategy = null, tf = "15m" } = {}) {
  if (tf !== "15m") return readAmdTfView(env, { now, strategy, tf });
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  const series = await kvJson(kv, `market-data:v2:series:${SYMBOL}|15m`);
  const bars = (Array.isArray(series?.candles) ? series.candles : [])
    .filter((x) => finite(x?.close) && x.close > 0 && isoMs(x.close_time) !== null && isoMs(x.close_time) <= now)
    .sort((a, b) => isoMs(a.close_time) - isoMs(b.close_time))
    .slice(-AMD_VIEW_BARS);

  const price = finite(strategy?.price) ? r2(strategy.price) : r2(bars.at(-1)?.close ?? null);
  const atrH1 = finite(strategy?.atr_h1) ? strategy.atr_h1 : null;
  const atrM15 = r2(atr(bars.slice(-15)));
  // Lens B's state only while the owner's lens B switch is on, as runDecisionEngine loads it (the #745 review, P2): with
  // the switch off the engine sees no state, so the view sees none either.
  let liquidityState = null;
  try { liquidityState = (await readLensState(env, { now })).switches.liquidity ? await readLiquidityState(env) : null; } catch { liquidityState = null; }
  const inputs = amdInputsOf({ strategy, liquidityState, m15Snapshot: await kvJson(kv, "hud:15:latest"), now });
  const analysis = analyzeAmd(bars, { atr15: atrM15, atr1h: atrH1, htfBias: inputs.htfBias, corroboration: inputs.corroboration });
  const reading = amdReading(analysis);

  let record = await kvJson(kv, DECISION_LATEST_KEY);
  if (!record?.decision_key) {
    record = parse((await select(db, "SELECT decision_json FROM engine_decisions ORDER BY bar_close DESC LIMIT 1"))[0]?.decision_json, null);
  }

  const learned = await kvJson(kv, PLAN_LEARNING_KEY);
  const agents = Array.isArray(learned?.agents) ? learned.agents : [];
  const mine = agents.find((a) => a?.agent === "amd_distribution") ?? null;

  const rows = await select(
    db,
    "SELECT side, opened_at, action, at_level, status, results_json FROM plan_setups WHERE agent = ? ORDER BY opened_at DESC LIMIT ?",
    "amd_distribution",
    AMD_RECENT_SETUPS
  );
  const recent = rows.map((x) => {
    const res = parse(x.results_json, null)?.[CONTROL_ARM] ?? null;
    return {
      side: x.side === "BUY" ? "long" : x.side === "SELL" ? "short" : null,
      opened_at: str(x.opened_at),
      entry_type: Number(x.at_level) === 1 ? "at_level" : "limit",
      status: str(x.status),
      exit: str(res?.s),
      r: finite(res?.r) ? res.r : null,
      filled: res ? res.f === 1 : null,
      arm: CONTROL_ARM
    };
  });

  const acc = analysis.accumulation;
  const manip = analysis.manipulation;
  const dist = analysis.distribution;
  const barsWindow = {
    acc_start_ms: openMsAt(bars, acc?.start_idx),
    acc_end_ms: openMsAt(bars, acc?.end_idx),
    sweep_ms: openMsAt(bars, manip?.sweep_idx),
    mss_ms: openMsAt(bars, dist?.mss_idx),
    fvg_ms: openMsAt(bars, dist?.fvg_box?.idx),
    last_bar_ms: bars.length ? openMsAt(bars, bars.length - 1) : null
  };

  return {
    schema: AMD_VIEW_SCHEMA,
    mode: amdMode(env),
    scale: { prices: "feed", symbol: SYMBOL },
    provenance: { bars: "feed_m15_closed", corroboration: "lens_b_non_pricing" },
    inputs: { htf_bias: inputs.htfBias, corroboration: inputs.corroboration },
    price,
    atr_h1: r2(atrH1),
    atr_m15: atrM15,
    bar_close: bars.length ? str(bars.at(-1).close_time) : null,
    bars_window: barsWindow,
    analysis,
    reading,
    decision: {
      decision_key: str(record?.decision_key),
      bar_close: str(record?.bar_close),
      amd: record?.amd ?? null
    },
    plans: {
      long: planOf(record, "long"),
      short: planOf(record, "short")
    },
    record: recordOf(mine),
    // The shadow variants (amd_distribution_15r: the same plan, only with the draw target at least 1.5R): each one's
    // plans on the latest decision and its own learning record.
    variants: Object.fromEntries(AMD_VARIANT_AGENTS.map((id) => [id, {
      plans: { long: planOf(record, "long", id), short: planOf(record, "short", id) },
      record: recordOf(agents.find((a) => a?.agent === id) ?? null)
    }])),
    recent
  };
}

// ---------------------------------------------------------------- AMD per timeframe (owner 2026-12-02)
// GET /api/amd?tf=5m|1h|4h|1d: the same analyzer over that chart's closed feed bars, with its inputs one step up. Read-only
// and display-only: the Decision Engine, the 15m room and Omega keep the 15m reading above (they never call this), and
// the shadow agents (amd_distribution, amd_distribution_15r), their plans and records stay 15m only. AMD_DEFAULTS were
// tuned on 15m bars, so every reading here carries `calibrated: false`; the 15m body is today's, byte for byte (no
// `calibrated` field: a missing one reads as calibrated).

/** The timeframes /api/amd serves; 15m is the default. */
export const AMD_TF_KEYS = Object.freeze(["5m", "15m", "1h", "4h", "1d"]);

const DAY_MS = 86_400_000, WEEK_MS = 7 * DAY_MS;
/**
 * Each non-15m chart and its inputs one step up (15m reads atr_h1 and the strategy's direction):
 * - `interval`: its feed series; `next`: the series of the next chart up, whose closed bars give the "1h" ATR the
 *   analyzer sizes its box with (5m: the 15m bars; 1d: the weekly bars built from the closed daily bars, weeklyFromDaily);
 * - `rooms`: the War Room layers of the next two charts up whose leans give the HTF bias, by buildStrategy's trend rule
 *   (the mean lean of the usable rooms, equal weights as TREND_WEIGHTS'; a lean inside STRATEGY_PARAMS.lean is neutral).
 *   5m: the 15m and 1H rooms; 1h: the 4H and 1D rooms (buildStrategy's own trend); 4h: the 1D room only (there is no
 *   weekly room); 1d: none (no weekly or monthly room), so its bias is null.
 * 5m (owner 2026-12-02, "perlu ditambahkan tf 5m sebagai konfirmasi di semua keputusan") is display only, as the others:
 * a 5m confirmation of decisions is a later study behind a mode switch.
 */
export const AMD_TF_CHARTS = Object.freeze({
  "5m": Object.freeze({ tf: "5m", label: "5m", interval: "5m", interval_s: 300, next: "15m", next_interval: "15m", rooms: Object.freeze(["M15", "H1"]) }),
  "1h": Object.freeze({ tf: "1h", label: "1H", interval: "1h", interval_s: 3_600, next: "4h", next_interval: "4h", rooms: Object.freeze(["H4", "D1"]) }),
  "4h": Object.freeze({ tf: "4h", label: "4H", interval: "4h", interval_s: 14_400, next: "1d", next_interval: "1D", rooms: Object.freeze(["D1"]) }),
  "1d": Object.freeze({ tf: "1d", label: "1D", interval: "1D", interval_s: 86_400, next: "1w", next_interval: "1D", rooms: Object.freeze([]) })
});

/** Pure: the `tf` query value as a key of AMD_TF_KEYS (missing or empty: "15m"), or null when it is none of them. */
export function amdTfOf(raw) {
  if (raw == null || String(raw).trim() === "") return "15m";
  const k = String(raw).trim().toLowerCase();
  return AMD_TF_KEYS.includes(k) ? k : null;
}

/** Pure: a stored series' closed bars (a close at or before `now`), oldest first, the newest `limit`. */
export function closedFeedBars(candles, now, limit = Infinity) {
  return (Array.isArray(candles) ? candles : [])
    .filter((x) => finite(x?.close) && x.close > 0 && isoMs(x.close_time) !== null && isoMs(x.close_time) <= now)
    .sort((a, b) => isoMs(a.close_time) - isoMs(b.close_time))
    .slice(-limit);
}

/**
 * Pure: weekly bars from closed daily bars, by the UTC week (Monday 00:00) of each bar's close (a session that opens on
 * Sunday evening belongs to the week it closes in). Only a week that has ended by `now` is kept (no forming week).
 */
export function weeklyFromDaily(daily, now) {
  const MON0 = Date.UTC(1970, 0, 5);
  const weeks = new Map();
  for (const b of closedFeedBars(daily, now)) {
    if (!finite(b.high) || !finite(b.low) || !finite(b.open)) continue;
    const start = MON0 + Math.floor((isoMs(b.close_time) - 1 - MON0) / WEEK_MS) * WEEK_MS;
    const w = weeks.get(start);
    if (!w) weeks.set(start, { open: b.open, high: b.high, low: b.low, close: b.close, open_time: new Date(start).toISOString(), close_time: b.close_time });
    else { w.high = Math.max(w.high, b.high); w.low = Math.min(w.low, b.low); w.close = b.close; w.close_time = b.close_time; }
  }
  return [...weeks.entries()].filter(([start]) => start + WEEK_MS <= now).sort((a, b) => a[0] - b[0]).map(([, w]) => w);
}

/**
 * Pure: the HTF bias one step up, from the strategy's room layers (`strategy.layers`, buildStrategy): the mean lean of
 * the named rooms that are available and not stale (equal weights, as TREND_WEIGHTS gives the 4H and 1D rooms), a
 * direction outside STRATEGY_PARAMS.lean, through amdInputsOf (the one bias rule of the engine and this view). No room
 * named: null.
 */
export function roomsBias(strategy, rooms) {
  if (!rooms.length) return { htfBias: null, rooms: [] };
  const layers = Array.isArray(strategy?.layers) ? strategy.layers : [];
  const usable = rooms.map((k) => layers.find((l) => l?.key === k)).filter((l) => l && l.available === true && l.stale !== true && finite(l.lean));
  const lean = usable.length ? usable.reduce((s, l) => s + l.lean, 0) / usable.length : null;
  const direction = lean != null && Math.abs(lean) >= STRATEGY_PARAMS.lean ? Math.sign(lean) : 0;
  return { htfBias: amdInputsOf({ strategy: { direction } }).htfBias, rooms: usable.map((l) => l.key) };
}

/** Read-only AMD view of one non-15m chart (`cryptophys.amd-view.v1`, `tf`, `calibrated: false`). */
export async function readAmdTfView(env, { now = Date.now(), strategy = null, tf } = {}) {
  const chart = AMD_TF_CHARTS[tf];
  if (!chart) throw new Error(`amd: unknown tf ${tf}`);
  const kv = env?.SIGNAL_CACHE;
  const seriesOf = async (interval) => {
    const s = await kvJson(kv, `market-data:v2:series:${SYMBOL}|${interval}`);
    return Array.isArray(s?.candles) ? s.candles : [];
  };
  const own = await seriesOf(chart.interval);
  const bars = closedFeedBars(own, now, AMD_VIEW_BARS);
  const nextRaw = chart.next_interval === chart.interval ? own : await seriesOf(chart.next_interval);
  const nextBars = chart.next === "1w" ? weeklyFromDaily(nextRaw, now) : closedFeedBars(nextRaw, now);
  const atrTf = r2(atr(bars.slice(-15)));
  // The next chart's ATR over its last 14 closed bars (as strategy.atr_h1 over the 1H bars); fewer than 15: none, and
  // the analyzer falls back to twice the chart's own ATR, as it does on 15m without atr_h1.
  const atrNext = nextBars.length >= 15 ? r2(atr(nextBars.slice(-15))) : null;
  const bias = roomsBias(strategy, chart.rooms);
  const analysis = analyzeAmd(bars, { atr15: atrTf, atr1h: atrNext, htfBias: bias.htfBias ?? "NEUTRAL", corroboration: {} });
  const acc = analysis.accumulation, manip = analysis.manipulation, dist = analysis.distribution;
  // A bar's open: its stored open_time, else its close minus the interval (the chart's time, as /api/smc-structure's).
  const openMs = (b) => isoMs(b?.open_time) ?? (isoMs(b?.close_time) != null ? isoMs(b.close_time) - chart.interval_s * 1000 : null);
  const at = (i) => (Number.isInteger(i) && i >= 0 && i < bars.length ? openMs(bars[i]) : null);
  return {
    schema: AMD_VIEW_SCHEMA,
    mode: amdMode(env),
    tf: chart.tf,
    calibrated: false,
    scale: { prices: "feed", symbol: SYMBOL },
    provenance: {
      bars: `feed_${chart.tf}_closed`,
      atr_next: chart.next === "1w" ? "weekly_from_feed_1d_closed" : `feed_${chart.next}_closed`,
      htf_bias: chart.rooms.length ? `rooms_${chart.rooms.join("_")}` : "none",
      corroboration: "15m_only"
    },
    inputs: { htf_bias: bias.htfBias, htf_rooms: bias.rooms, corroboration: null },
    price: finite(strategy?.price) ? r2(strategy.price) : r2(bars.at(-1)?.close ?? null),
    interval_s: chart.interval_s,
    next_tf: chart.next,
    atr_tf: atrTf,
    atr_next: atrNext,
    bar_close: bars.length ? str(bars.at(-1).close_time) : null,
    bars_window: {
      acc_start_ms: at(acc?.start_idx),
      acc_end_ms: at(acc?.end_idx),
      sweep_ms: at(manip?.sweep_idx),
      mss_ms: at(dist?.mss_idx),
      fvg_ms: at(dist?.fvg_box?.idx),
      last_bar_ms: bars.length ? at(bars.length - 1) : null
    },
    analysis,
    reading: amdReading(analysis),
    // The bars analysed, for the page's chart (times are each bar's open in unix seconds, as /api/ohlcv's).
    ohlcv: bars.map((b) => ({ time: openMs(b) != null ? Math.floor(openMs(b) / 1000) : null, open: r2(b.open), high: r2(b.high), low: r2(b.low), close: r2(b.close), volume: finite(b.volume) ? b.volume : null })),
    // The shadow AMD agents plan on 15m only: no plans, record or setups on this chart.
    strategy: "15m_only"
  };
}
