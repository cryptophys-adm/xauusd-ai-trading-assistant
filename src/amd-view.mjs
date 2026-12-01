// GET /api/amd (#707 PR 4): read-only Nexus Intelligence view of ICT/SMC AMD structure and the amd_distribution
// shadow strategy agent (`cryptophys.amd-view.v1`). Nexus only (behind Cloudflare Access): prices are strictly
// on the TradingView/MT5 feed scale (`scale.prices: "feed"`), never broker-scale, and never exposed on public routes.
import { analyzeAmd, amdReading, amdMode } from "./amd-analyzer.mjs";
import { DECISION_LATEST_KEY } from "./decision-engine.mjs";
import { CONTROL_ARM, PLAN_LEARNING_KEY } from "./plan-learning.mjs";
import { atr } from "./strategy-engine.mjs";
import { readLiquidityState, LIQUIDITY_STATE_FRESH_MS, SWEEP_WITH_MAX_AGE_MIN } from "./liquidity-lens.mjs";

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

function planOf(record, side) {
  const p = record?.strategy_plans?.[side]?.amd_distribution;
  if (!p) return null;
  const trade = record?.trade, dir = side === "long" ? "BUY" : "SELL";
  return {
    entry: r2(p.entry), stop: r2(p.stop), tp1: r2(p.tp1), tp2: r2(p.tp2),
    rrr: finite(p.rrr?.tp1) ? p.rrr.tp1 : null,
    entry_type: p.at_level ? "at_level" : "limit",
    role: str(p.status),
    picked: trade?.strategy === "amd_distribution" && trade?.side === dir
  };
}

function openMsAt(bars, idx) {
  if (!Number.isInteger(idx) || idx < 0 || idx >= bars.length) return null;
  return isoMs(bars[idx]?.open_time ?? bars[idx]?.close_time);
}

/**
 * The analyzer's HTF bias and Lens B corroboration for the view (the #732 review, P2: the view called analyzeAmd
 * without them, so its HTF & corroboration pillar always read 0). The bias is the decision engine's rule (the strategy's
 * direction). The corroboration is read from what is stored:
 * - `lens_b_sweep`: lens B's state (KV liquidity:state:v1) is fresh and holds a reclaimed sweep at most
 *   SWEEP_WITH_MAX_AGE_MIN old;
 * - `gmi_absorption`: the latest 15m HUD's kinetic_engine fp_status reads ABSORPTION, SQUEEZE or WALL, as the engine.
 * Pure. No price.
 */
export function amdInputsOf({ strategy = null, liquidityState = null, m15Snapshot = null, now = Date.now() } = {}) {
  const dir = strategy?.direction;
  const htfBias = dir > 0 ? "BULLISH" : dir < 0 ? "BEARISH" : "NEUTRAL";
  const at = Number(liquidityState?.at_ms);
  const sweep = liquidityState?.facts?.sweep ?? null;
  const lensFresh = Number.isFinite(at) && now - at >= 0 && now - at <= LIQUIDITY_STATE_FRESH_MS;
  const lens_b_sweep = Boolean(lensFresh && sweep?.reclaimed === true && finite(sweep.age_min) && sweep.age_min <= SWEEP_WITH_MAX_AGE_MIN);
  const gmi_absorption = /ABSORPTION|SQUEEZE|WALL/i.test(String(m15Snapshot?.huds?.kinetic_engine?.fields?.fp_status ?? ""));
  return { htfBias, corroboration: { lens_b_sweep, gmi_absorption } };
}

/** Read-only AMD structure view payload (`cryptophys.amd-view.v1`). */
export async function readAmdView(env, { now = Date.now(), strategy = null } = {}) {
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  const series = await kvJson(kv, `market-data:v2:series:${SYMBOL}|15m`);
  const bars = (Array.isArray(series?.candles) ? series.candles : [])
    .filter((x) => finite(x?.close) && x.close > 0 && isoMs(x.close_time) !== null && isoMs(x.close_time) <= now)
    .sort((a, b) => isoMs(a.close_time) - isoMs(b.close_time))
    .slice(-AMD_VIEW_BARS);

  const price = finite(strategy?.price) ? r2(strategy.price) : r2(bars.at(-1)?.close ?? null);
  const atrH1 = finite(strategy?.atr_h1) ? strategy.atr_h1 : null;
  const atrM15 = r2(atr(bars.slice(-15)));
  const inputs = amdInputsOf({ strategy, liquidityState: await readLiquidityState(env), m15Snapshot: await kvJson(kv, "hud:15:latest"), now });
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
    record: {
      setups: mine?.setups ?? 0,
      mean_r: finite(mine?.mean_r) ? mine.mean_r : null,
      fill_rate: finite(mine?.fill_rate) ? mine.fill_rate : null,
      target_rate: finite(mine?.target_rate) ? mine.target_rate : null
    },
    recent
  };
}
