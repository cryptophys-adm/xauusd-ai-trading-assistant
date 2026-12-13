// The Market structure page's pure model (xauusd issue 780 PR-SMC3) over GET /api/smc-structure
// (cryptophys.smc-structure-view.v1): the layers, the chart overlays (zones, lines and IntelMarker circles on the
// existing primitives), the order block's volume badge, the analysis profile's chip, and the detail table's rows. Null-safe: every field may be
// missing. Pure: no React, no request. Colours from tokens.ts only.
import type { Time } from "lightweight-charts";
import type { IntelBar, IntelMarker } from "../components/IntelChart";
import type { ChartLine } from "./lines-primitive";
import type { ChartZone, ZoneVol } from "./zones-primitive";
import { T } from "./tokens";
import { CHART_TF_LABEL, arr, num, obj, price, priceRange, str, type ChartTf } from "./intel";

export const SMC_SCHEMA = "cryptophys.smc-structure-view.v1";

/** The layer chips, in order. */
export const SMC_LAYERS = [
  { key: "structure", label: "Structure" },
  { key: "eq", label: "EQH/EQL" },
  { key: "ped", label: "P/E/D" },
  { key: "ob", label: "OB & Breakers" },
  { key: "fvg", label: "FVG" },
  { key: "sweeps", label: "Sweeps" }
] as const;
export type SmcLayer = (typeof SMC_LAYERS)[number]["key"];
export const ALL_LAYERS: readonly SmcLayer[] = SMC_LAYERS.map((l) => l.key);

export const smcReady = (d: any): boolean =>
  d != null && typeof d === "object" && (d.status === "ok" || d.schema === SMC_SCHEMA) && d.status !== "not_found" && d.status !== "error";
export const smcIntelOff = (d: any): boolean => d?.status === "not_found" && d?.reason === "intel_views_off";
export const smcMode = (d: any): "off" | "record" | "on" => (d?.mode === "on" || d?.mode === "record" ? d.mode : "off");
/**
 * Pure: SMC_CONFIRM_MODE's chip (owner 2026-12-02): "5m confirm · waiting / confirmed / missing / unread" for the latest
 * decision (with its side), "no entry" when it has none; null while the mode is off or the view predates it.
 */
export function confirmChip(d: any): { text: string; tone: "ok" | "shadow" | "late" | "off" | "plain" } | null {
  const c = d?.confirm;
  const mode = c?.mode === "on" || c?.mode === "record" ? c.mode : null;
  if (!mode) return null;
  const status = ["confirmed", "waiting", "missing", "unread"].includes(c?.status) ? (c.status as string) : null;
  const side = c?.side === "BUY" || c?.side === "SELL" ? ` ${c.side}` : "";
  const text = `5m confirm (${mode}) · ${status ? `${status}${side}` : "no entry"}`;
  const tone = status === "confirmed" ? "ok" : status === "waiting" ? "shadow" : status === "missing" || status === "unread" ? "late" : "plain";
  return { text, tone };
}

const VOLUME_REASON: Record<string, string> = { mixed_source: "mixed source", no_volume: "no volume" };

/**
 * Pure: an order block's volume badge: "{n}% vol" when its share is a number; when it is null, the reason in words
 * ("mixed source", "no volume"), never 0%. A share above 0 that rounds to 0 reads "<1% vol".
 */
export function obVolumeText(o: any): string {
  const s = o?.volume_share;
  if (num(s)) {
    const pct = Math.round(s * 100);
    return pct === 0 && s > 0 ? "<1% vol" : `${pct}% vol`;
  }
  return VOLUME_REASON[str(o?.volume_reason) ?? ""] ?? "volume n/a";
}

/**
 * Pure: a raw tick volume, compact: "640", "4.33K", "12.4K", "128K", "1.25M" (three significant figures above 1,000);
 * "—" when it is not a number. A volume, never a price.
 */
export function volText(v: unknown): string {
  if (!num(v) || v < 0) return "—";
  if (v < 1_000) return String(Math.round(v));
  const [d, u] = v < 999_500 ? [1_000, "K"] : [1_000_000, "M"];
  const x = v / d;
  return `${x < 10 ? x.toFixed(2) : x < 100 ? x.toFixed(1) : x.toFixed(0)}${u}`;
}

/** Pure: a 0..1 share as a whole percent: "26%", "<1%" above 0, "—" when it is not a number. */
export function pctText(x: unknown): string {
  if (!num(x)) return "—";
  const p = Math.round(x * 100);
  return p === 0 && x > 0 ? "<1%" : `${p}%`;
}

/** Pure: does this order block or breaker carry the split volume (owner 2026-12-02)? */
export const hasObVol = (o: any): boolean => num(o?.vol_total) && o.vol_total > 0;

/**
 * Pure: the compact mono label inside an order block's or breaker's box (owner 2026-12-02, after OpenMarket's
 * "11.784K (26%)"): "12.4K · 26% · B 61% / S 39%", its tick volume, its share of every box drawn on the chart and its
 * buy / sell split. No volume: the reason in words ("mixed source", "no volume"), never 0%. No price.
 */
export function obVolLabel(o: any): string {
  if (!hasObVol(o)) return VOLUME_REASON[str(o?.volume_reason) ?? ""] ?? "volume n/a";
  const parts = [volText(o.vol_total)];
  if (num(o.vol_share_drawn)) parts.push(pctText(o.vol_share_drawn));
  if (num(o.buy_pct)) parts.push(`B ${pctText(o.buy_pct)} / S ${pctText(1 - o.buy_pct)}`);
  return parts.join(" · ");
}

/** The ⓘ of the order block volume (owner 2026-12-02): what the split is, and what the share is of. */
export const OB_VOL_NOTE = "Tick-volume split by bar direction (close vs open) over the OB's formation bars: an approximation, not real order flow. Share is of all order blocks drawn on this chart.";

/**
 * The distribution column's partial mark (the orchestrator's ruling 2026-12-02): shown, with this ⓘ, whenever a drawn box
 * has no MT5 volume, so the shares are never taken for the whole picture.
 */
export const OB_VOL_PARTIAL_NOTE = "Some order blocks on this chart have no MT5 volume; shares are of the others.";
/** Pure: is the chart's distribution partial (some drawn boxes without volume, some with)? */
export const obVolPartial = (ch: any): boolean => obj(ch?.ob_volume)?.partial === true;

/** One row of the order block volume table: no price (the box's range stays in the detail table). */
export type ObVolRow = {
  kind: string; side: string; tone: "bull" | "bear"; state: string; time: number | null; early: boolean;
  total: string; buy: string; sell: string; buyPct: string; drawn: string; sideShare: string; label: string; mid: number | null;
};

/**
 * Pure: the order block volume table of one chart: every order block and breaker drawn, top to bottom as on the chart
 * (by the box's middle), with its tick volume, buy and sell, buy %, its share of the drawn boxes (vol_share_drawn) and,
 * for an active order block, the existing share of its side (volume_share). A box without volume shows its reason.
 */
export function obVolRows(ch: any): ObVolRow[] {
  const rows: ObVolRow[] = [];
  const add = (o: any, breaker: boolean) => {
    const bull = breaker ? o?.side === "demand_breaker" : o?.side === "demand";
    const v = hasObVol(o);
    const reason = VOLUME_REASON[str(o?.volume_reason) ?? ""] ?? "volume n/a";
    rows.push({
      kind: breaker ? "Breaker" : "Order block", side: bull ? "▲ demand" : "▼ supply", tone: bull ? "bull" : "bear",
      state: breaker ? "breaker" : str(o?.state) ?? "—",
      time: breaker ? (num(o?.breaker_time) ? o.breaker_time : null) : (num(o?.origin_time) ? o.origin_time : null), early: o?.from_edge === true,
      total: v ? volText(o.vol_total) : reason, buy: v ? volText(o.vol_buy) : "—", sell: v ? volText(o.vol_sell) : "—",
      buyPct: v ? pctText(o.buy_pct) : "—", drawn: v ? pctText(o.vol_share_drawn) : "—",
      sideShare: breaker ? "—" : num(o?.volume_share) ? pctText(o.volume_share) : reason,
      label: `${breaker ? (bull ? "Demand breaker" : "Supply breaker") : bull ? "Demand OB" : "Supply OB"} · ${obVolLabel(o)}`,
      mid: num(o?.top) && num(o?.bottom) ? (o.top + o.bottom) / 2 : null
    });
  };
  for (const o of arr(ch?.order_blocks)) add(o, false);
  for (const o of arr(ch?.breakers)) add(o, true);
  return rows.sort((a, b) => (b.mid ?? -Infinity) - (a.mid ?? -Infinity));
}

/**
 * Pure: the distribution's denominator in words: "7 boxes drawn, all with MT5 volume"; partial (some without volume:
 * their share is left out, the others' shares are of the boxes with volume only): "partial · 3 of 9 boxes with MT5 volume".
 */
export function obVolDistText(ch: any): string | null {
  const v = obj(ch?.ob_volume);
  const drawn = num(v?.drawn) ? v!.drawn : arr(ch?.order_blocks).length + arr(ch?.breakers).length;
  if (!drawn) return null;
  const counted = num(v?.counted) ? v!.counted : [...arr(ch?.order_blocks), ...arr(ch?.breakers)].filter(hasObVol).length;
  if (counted === 0) return `${drawn} ${drawn === 1 ? "box" : "boxes"} drawn, none with MT5 volume`;
  if (counted === drawn) return `${drawn} ${drawn === 1 ? "box" : "boxes"} drawn, all with MT5 volume`;
  return `partial · ${counted} of ${drawn} boxes with MT5 volume`;
}

/** The chart's distribution column's width (CSS pixels): the line labels keep clear of it (IntelChart's gutterPx). */
export { OB_COLUMN_W } from "./zones-primitive";

/** Pure: how many items one chart carries per layer. */
export function layerCounts(ch: any): Record<SmcLayer, number> {
  return {
    structure: arr(ch?.structure).length,
    eq: arr(ch?.eq_pools).length,
    ped: obj(ch?.range) ? 1 : 0,
    ob: arr(ch?.order_blocks).length + arr(ch?.breakers).length,
    fvg: arr(ch?.fvgs).length,
    sweeps: arr(ch?.sweeps).length
  };
}

/**
 * The order the default tab is looked for in: 15m first, then 1H, 4H, 1D, and 5m last (owner 2026-12-02: 5m is the first
 * tab, but the page still opens on 15m; 5m opens only when no other chart has any structure).
 */
export const DEFAULT_TF_ORDER: readonly ChartTf[] = ["15", "60", "240", "D", "5"];
/** Pure: the default chart tab: the first chart with any structure in DEFAULT_TF_ORDER, else 15m. */
export function defaultSmcTf(d: any): ChartTf {
  for (const tf of DEFAULT_TF_ORDER) if (arr(d?.charts?.[tf]?.structure).length > 0) return tf;
  return "15";
}

/**
 * Pure: the analysis profile's chip ("Toolkit · swing 50 · internal 5", owner 2026-12-02), from the answer's `profile`;
 * null for an older answer without one. No price.
 */
export function smcProfileText(d: any): string | null {
  const p = obj(d?.profile);
  if (!p || !num(p.swing_lookback) || !num(p.internal_k)) return null;
  const name = p.name === "toolkit" ? "Toolkit" : p.name === "v1" ? "V1" : "Custom";
  return `${name} · swing ${p.swing_lookback} · internal ${p.internal_k}`;
}

/** Pure: the profile chip's ⓘ text: the trailing swing leg and the analysis window, in words. */
export function smcProfileNote(d: any): string | null {
  const p = obj(d?.profile);
  if (!p || !num(p.swing_lookback)) return null;
  const k = p.swing_lookback, n = num(p.analysis_bars) ? p.analysis_bars : 160, drawn = num(p.drawn_bars) ? p.drawn_bars : 160;
  const leg = p.name === "toolkit"
    ? `P/E/D spans the trailing swing leg: a high or low unbeaten for ${k} bars on each side starts it once ${k} more bars have closed, and its high and low then follow price until the next ${k}-bar swing on that side, so a pause at the top of a move does not reset the leg.`
    : `P/E/D spans the last ${k}-bar swing high and low, extended by the extremes since.`;
  return `${leg} The analysis reads up to ${n} closed bars per chart; the chart draws the newest ${drawn}, and a band or box that began earlier starts at the chart's left edge.`;
}

/**
 * Pure: a box's volume for the zones primitive: the in-box label, the buy share of the split bar (buy in bullish green,
 * sell in bearish red), the share of the drawn boxes for the distribution column, and whether that column is partial.
 */
export function obZoneVol(o: any, partial = false): ZoneVol {
  const v = hasObVol(o);
  const share = v && num(o.vol_share_drawn) ? o.vol_share_drawn : null;
  return { text: obVolLabel(o), buy: v && num(o.buy_pct) ? o.buy_pct : null, share, shareText: pctText(share), partial, buyColor: T.bull, sellColor: T.bear, text2: T.fg2 };
}

const dirColor = (dir: unknown) => (dir === 1 ? T.bull : dir === -1 ? T.bear : T.neutral);
const tierWord = (t: unknown) => (t === "swing" ? "swing" : "internal");
/** The P/E/D bands' fill: quiet, but visible over the grid. */
export const PED_ALPHA = 0.2;
/** The newest structure events drawn (the table lists them all). */
export const STRUCTURE_DRAWN = 12;

/**
 * Pure: the chart overlays of one chart for the chosen layers: zones (P/E/D bands, order blocks and breakers, FVGs),
 * lines (structure breaks, equal highs and lows) and IntelMarker circles (sweeps), plus the prices to fit. No
 * order or execution line.
 */
export function buildSmcOverlays(ch: any, layers: readonly SmcLayer[], bars: IntelBar[]): { zones: ChartZone[]; lines: ChartLine[]; markers: IntelMarker[]; fit: number[] } {
  const zones: ChartZone[] = [], lines: ChartLine[] = [], markers: IntelMarker[] = [], fit: number[] = [];
  if (!ch || !bars.length) return { zones, lines, markers, fit };
  const on = new Set(layers);
  const lastTime = bars[bars.length - 1].time;
  const t = (x: unknown): Time | null => (num(x) ? (x as Time) : null);

  if (on.has("ped")) {
    // Owner 2026-12-02 ("belum muncul premium & discount"): three labelled display bands from the server
    // (src/smc-structure-view.mjs pedDisplayBands: the swing high, the mid and the swing low, each +/- 5% of the range),
    // from the swing range's first bar to the last bar, semi-transparent under the candles (the zones primitive draws
    // below the series). An older answer without them draws its premium and discount halves, as before; nothing is
    // recomputed here.
    const r = obj(ch.range);
    const from = t(r?.start_time);
    const band = (b: unknown, color: string, label: string, alpha: number, start: Time | null) => {
      const v = arr(b);
      if (num(v[0]) && num(v[1]) && v[1] > v[0]) { zones.push({ low: v[0], high: v[1], color, alpha, label, text: color, ...(start ? { from: start } : {}) }); fit.push(v[0], v[1]); }
    };
    if (r) {
      const banded = arr(r.premium_band).length === 2 && arr(r.eq_band).length === 2 && arr(r.discount_band).length === 2;
      if (banded) {
        band(r.premium_band, T.bearFill, "Premium", PED_ALPHA, from);
        band(r.eq_band, T.neutralFill, "Equilibrium", PED_ALPHA, from);
        band(r.discount_band, T.bullFill, "Discount", PED_ALPHA, from);
      } else {
        band(r.premium, T.bearFill, "Premium", 0.05, null);
        band(r.equilibrium, T.neutralFill, "Equilibrium", 0.09, null);
        band(r.discount, T.bullFill, "Discount", 0.05, null);
      }
    }
  }
  if (on.has("ob")) {
    const partial = obVolPartial(ch);
    for (const o of arr(ch.order_blocks)) {
      if (!num(o?.top) || !num(o?.bottom)) continue;
      const demand = o.side === "demand";
      const color = demand ? T.bullFill : T.bearFill;
      // The volume (owner 2026-12-02): the zones primitive draws the split bar and the volume label ("12.4K · 26% · B 61% /
      // S 39%", or the reason in words) inside the box, or after the box's own label when the box is too thin, and the
      // distribution column at the right edge. The side's share ("24% vol", volume_share) moves to the tables, so the
      // chart shows one share only: of every box drawn.
      zones.push({ low: o.bottom, high: o.top, color, alpha: o.state === "mitigated" ? 0.08 : 0.16, ...(t(o.origin_time) ? { from: t(o.origin_time)! } : {}), label: `${demand ? "Demand" : "Supply"} OB`, text: demand ? T.bull : T.bear, vol: obZoneVol(o, partial) });
      fit.push(o.bottom, o.top);
    }
    for (const o of arr(ch.breakers)) {
      if (!num(o?.top) || !num(o?.bottom)) continue;
      const supply = o.side === "supply_breaker";
      zones.push({ low: o.bottom, high: o.top, color: supply ? T.bearFill : T.bullFill, alpha: 0.07, outline: true, dash: [4, 3], ...(t(o.breaker_time) ? { from: t(o.breaker_time)! } : {}), label: supply ? "Supply breaker" : "Demand breaker", text: supply ? T.bear : T.bull, vol: obZoneVol(o, partial) });
      fit.push(o.bottom, o.top);
    }
  }
  if (on.has("fvg")) {
    for (const f of arr(ch.fvgs)) {
      if (!num(f?.top) || !num(f?.bottom)) continue;
      const bull = f.direction === 1;
      zones.push({ low: f.bottom, high: f.top, color: T.shadowFill, alpha: 0.12, outline: true, ...(t(f.born_time) ? { from: t(f.born_time)! } : {}), label: bull ? "FVG ▲" : "FVG ▼", text: T.shadow });
      fit.push(f.bottom, f.top);
    }
  }
  if (on.has("structure")) {
    for (const e of arr(ch.structure).slice(-STRUCTURE_DRAWN)) {
      if (!num(e?.price) || !t(e?.pivot_time) || !t(e?.break_time)) continue;
      const swing = e.tier === "swing";
      lines.push({ from: t(e.pivot_time), to: t(e.break_time), p0: e.price, p1: e.price, color: dirColor(e.direction), alpha: swing ? 0.95 : 0.7, width: swing ? 2 : 1, ...(swing ? {} : { dash: [4, 3] }), label: `${str(e.kind) ?? "BOS"}${swing ? " · swing" : ""}`, text: dirColor(e.direction), place: "start" });
      fit.push(e.price);
    }
  }
  if (on.has("eq")) {
    for (const p of arr(ch.eq_pools)) {
      if (p?.status === "broken") continue;
      const high = p?.kind === "EQH";
      const level = high ? p?.price_high : p?.price_low;
      if (!num(level) || !t(p?.first_time)) continue;
      const swept = p.status === "swept";
      lines.push({ from: t(p.first_time), to: lastTime as Time, p0: level, p1: level, color: swept ? T.off : T.late, alpha: swept ? 0.6 : 0.9, width: 1, dash: swept ? [2, 3] : [6, 3], label: `${high ? "EQH" : "EQL"} ×${num(p.touches) ? p.touches : 2}${swept ? " · swept" : ""}`, text: swept ? T.off : T.late, place: "level" });
      fit.push(level);
    }
  }
  if (on.has("sweeps")) {
    for (const s of arr(ch.sweeps)) {
      if (!num(s?.time)) continue;
      // A bearish sweep takes liquidity above (its wick above the bar); a bullish one below.
      markers.push({ time: s.time, above: s.direction === -1, color: dirColor(s.direction), shape: "circle" });
    }
  }
  return { zones, lines, markers, fit };
}

/** `early`: the item began before the drawn bars (the view's `from_edge`): the table says so instead of a time. */
export type SmcRow = { kind: string; side: string; tone: "bull" | "bear" | "neutral" | "plain"; state: string; range: string; time: number | null; detail: string; early?: boolean };

const sideOf = (dir: unknown): { side: string; tone: SmcRow["tone"] } =>
  dir === 1 ? { side: "▲ bullish", tone: "bull" } : dir === -1 ? { side: "▼ bearish", tone: "bear" } : { side: "—", tone: "plain" };

/** Pure: the detail table's rows of one chart, newest first within each kind. */
export function smcRows(ch: any): SmcRow[] {
  const rows: SmcRow[] = [];
  for (const e of [...arr(ch?.structure)].reverse()) {
    const s = sideOf(e?.direction);
    rows.push({ kind: str(e?.kind) ?? "—", ...s, state: tierWord(e?.tier), range: price(e?.price), time: num(e?.break_time) ? e.break_time : null, detail: "close beyond the pivot" });
  }
  for (const p of arr(ch?.eq_pools)) {
    rows.push({ kind: str(p?.kind) ?? "—", side: p?.kind === "EQH" ? "liquidity above" : "liquidity below", tone: "plain", state: str(p?.status) ?? "—", range: priceRange(p?.price_low, p?.price_high), time: num(p?.last_time) ? p.last_time : null, detail: `${num(p?.touches) ? p.touches : "—"} touches` });
  }
  for (const o of arr(ch?.order_blocks)) {
    const demand = o?.side === "demand";
    rows.push({ kind: "Order block", side: demand ? "▲ demand" : "▼ supply", tone: demand ? "bull" : "bear", state: str(o?.state) ?? "—", range: priceRange(o?.bottom, o?.top), time: num(o?.origin_time) ? o.origin_time : null, early: o?.from_edge === true, detail: `${obVolumeText(o)} · mitigated ${num(o?.mitigation_pct) ? Math.round(o.mitigation_pct * 100) : 0}% · ${tierWord(o?.tier)}` });
  }
  for (const o of arr(ch?.breakers)) {
    const supply = o?.side === "supply_breaker";
    rows.push({ kind: "Breaker", side: supply ? "▼ supply" : "▲ demand", tone: supply ? "bear" : "bull", state: "breaker", range: priceRange(o?.bottom, o?.top), time: num(o?.breaker_time) ? o.breaker_time : null, early: o?.from_edge === true, detail: `${tierWord(o?.tier)} order block flipped` });
  }
  for (const f of arr(ch?.fvgs)) {
    const s = sideOf(f?.direction);
    rows.push({ kind: "FVG", ...s, state: "open", range: priceRange(f?.bottom, f?.top), time: num(f?.born_time) ? f.born_time : null, early: f?.from_edge === true, detail: "three-bar gap, wick-trimmed" });
  }
  for (const w of arr(ch?.sweeps)) {
    const s = sideOf(w?.direction);
    rows.push({ kind: "Sweep", ...s, state: str(w?.target_kind) ?? "—", range: price(w?.level_price), time: num(w?.time) ? w.time : null, detail: `wick ${num(w?.wick_ratio) ? Math.round(w.wick_ratio * 100) : "—"}% of the bar` });
  }
  return rows;
}

/**
 * Pure: a bar's own close (unix seconds) from the view's ohlcv (its close_time), looked up by the bar's open time; else
 * open + interval (a bar the view did not carry a close for). A short-session bar never reads one interval late.
 */
export function barCloseSec(ch: any, openSec: number, intervalS: number): number {
  for (const b of arr(ch?.ohlcv)) if (b?.time === openSec && num(b?.close_time)) return b.close_time;
  return openSec + intervalS;
}

/** Pure: the last drawn bar's own close (unix seconds), or null. */
export const lastCloseSec = (ch: any): number | null => {
  const last = arr(ch?.ohlcv).at(-1);
  return num(last?.close_time) ? last.close_time : null;
};

/** Pure: the reading's words (no price): trend, the last event, where price sits in the range. */
export function readingFacts(r: any): { k: string; v: string }[] {
  const trend = (x: unknown) => (x === "up" ? "▲ up" : x === "down" ? "▼ down" : "—");
  const last = obj(r?.last_structure_event);
  return [
    { k: "Swing trend", v: trend(r?.swing_trend) },
    { k: "Internal trend", v: trend(r?.internal_trend) },
    { k: "Last event", v: last ? `${str(last.kind) ?? "—"} ${last.direction === 1 ? "▲" : last.direction === -1 ? "▼" : ""} · ${tierWord(last.tier)} · ${num(last.bars_ago) ? `${last.bars_ago} bars ago` : "—"}` : "—" },
    { k: "Range location", v: str(r?.range_location) ? `${r.range_location}${num(r?.pct_in_range) ? ` · ${Math.round(r.pct_in_range * 100)}%` : ""}` : "—" },
    { k: "Intact EQH / EQL", v: `${num(r?.active_eqh_count) ? r.active_eqh_count : 0} / ${num(r?.active_eql_count) ? r.active_eql_count : 0}` },
    { k: "Nearest OB / FVG", v: `${num(r?.nearest_ob_atr) ? `${r.nearest_ob_atr.toFixed(2)} ATR` : "—"} / ${num(r?.nearest_fvg_atr) ? `${r.nearest_fvg_atr.toFixed(2)} ATR` : "—"}` }
  ];
}

/**
 * The War Room chart's timeframes (components/PriceChart.tsx) and the view's chart each one reads (owner 2026-12-13): the
 * chart's own timeframe, never another one's.
 */
export const WAR_ROOM_SMC_TF: Readonly<Record<string, ChartTf>> = { M5: "5", M15: "15", H1: "60", H4: "240", D1: "D" };

/**
 * The smc layers the War Room chart's Structure layer draws (owner 2026-12-13, "Setuju, OB dan FVG juga ikut"): the
 * BOS / CHoCH breaks, the order blocks and breakers, and the FVGs. Never EQH/EQL, P/E/D or sweeps.
 */
export const WAR_ROOM_SMC_LAYERS: readonly SmcLayer[] = ["structure", "ob", "fvg"];

/**
 * The War Room chart's Structure layer: `state` "ok" or "empty" leaves the chip usable; "unread", "off", "missing" and
 * "error" disable it, with `title` saying why. `lines` and `zones` are what the chart draws (none unless "ok").
 */
export type WarStructure = { state: "unread" | "off" | "missing" | "error" | "empty" | "ok"; title: string; lines: ChartLine[]; zones: ChartZone[] };

/**
 * Pure: the War Room chart's Structure layer (owner 2026-12-13: "Tambahkan market structure di war room chart", then "OB
 * dan FVG juga ikut") over the Market structure page's read: the view's structure, OB & Breakers and FVG layers of the
 * chart's own timeframe, as that page draws them (buildSmcOverlays: the newest BOS / CHoCH from pivot to break, every
 * order block and breaker the view keeps, mitigated ones fainter, and every FVG it keeps). The boxes carry no volume:
 * the War Room chart has no distribution column; the Market structure page keeps the numbers. Never EQH/EQL, P/E/D or
 * sweeps. Null-safe: no read yet, a failed read, intel views off, no view, an error answer and SMC off each draw nothing.
 */
export function warRoomStructure(d: any, chartTf: string, bars: IntelBar[], error?: string | null): WarStructure {
  const none = (state: WarStructure["state"], title: string): WarStructure => ({ state, title, lines: [], zones: [] });
  if (d == null) return error ? none("error", `Structure: the read failed (${error})`) : none("unread", "Structure: not read yet");
  if (smcIntelOff(d)) return none("off", "Structure: intel views are off");
  if (d?.status === "not_found") return none("missing", "Structure: no structure view yet");
  if (!smcReady(d)) return none("error", "Structure: the structure view answered an error");
  if (smcMode(d) === "off") return none("off", "Structure: market structure is off");
  const tf = WAR_ROOM_SMC_TF[chartTf];
  const label = tf ? CHART_TF_LABEL[tf] : chartTf;
  const ch = tf ? obj(d?.charts)?.[tf] : null;
  const o = ch ? buildSmcOverlays(ch, WAR_ROOM_SMC_LAYERS, bars) : { lines: [], zones: [] };
  const zones = o.zones.map(({ vol: _vol, ...z }) => z);
  return o.lines.length || zones.length
    ? { state: "ok", title: `Structure: BOS / CHoCH, order blocks, breakers and FVGs of the ${label} chart`, lines: o.lines, zones }
    : none("empty", `Structure: no BOS / CHoCH, order block or FVG on the ${label} chart`);
}
