// N1-C (owner 2026-12-05, relayed: "tambahkan ticker harga live di header sehingga akan selalu terlihat"): the XAUUSD
// price in the sticky header on every page, for owner and viewer alike (market data only: no account, position or P&L).
//
// Source: the existing chart read GET /api/ohlcv?timeframe=M5 (market-data-ingestion chart-reader, closed bars only,
// edge-cached 30 s). No push topic carries a price (the Nexus hub's topics are war-room, threads and decision; the
// live bid/ask is only in the Omega overview, which a viewer's browser never reads). So the price is the last closed M5
// close: it moves every 5 minutes at bar close, not tick by tick. One shared poll every TICKER_POLL_MS, paused while
// the tab is hidden; every header subscribes to the same store.
import { useSyncExternalStore } from "react";
import { marketClosed } from "./health";

export const TICKER_PATH = "/api/ohlcv?timeframe=M5&limit=300";
export const TICKER_POLL_MS = 15_000;
/** Live up to this long after the last bar closed (a 5-minute bar plus the ingest's lag), Delayed after. */
export const TICKER_LIVE_MS = 10 * 60_000;

export type TickerState = "live" | "delayed" | "closed" | "none";
export type Ticker = {
  state: TickerState;
  price: number | null; change: number | null; pct: number | null; dir: 1 | -1 | 0;
  closeMs: number | null; ageMs: number | null; source: string | null;
};
export const NO_TICKER: Ticker = { state: "none", price: null, change: null, pct: null, dir: 0, closeMs: null, ageMs: null, source: null };

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const NY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
function nyParts(ms: number) {
  const p = Object.fromEntries(NY.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}
/** New York's offset from UTC at `ms`, in ms (negative: -4 h or -5 h). */
const nyOffset = (ms: number) => { const p = nyParts(ms); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000; };

/** Pure: the start of the trading day holding `ms`: the latest 17:00 New York at or before it (the broker's day). */
export function tradingDayStart(ms: number): number {
  const p = nyParts(ms);
  const back = p.h < 17 ? 1 : 0;
  const wall = Date.UTC(p.y, p.m - 1, p.d - back, 17, 0, 0);
  let t = wall - nyOffset(ms);
  t = wall - nyOffset(t);
  return t;
}

/** The source word for a candle's `src` ("mt5"; "tradingview" only for bars retained from before the TV exit), for the tooltip. */
const sourceWord = (src: unknown): string | null => (src === "mt5" ? "MT5" : src === "tradingview" ? "TradingView (retained history)" : typeof src === "string" && src ? src : null);

/**
 * Pure: the ticker from an /api/ohlcv M5 body at `now`. The price is the last closed bar's close; the change is against
 * the open of the first bar of that bar's trading day (17:00 New York). State: "closed" while the gold market is closed
 * (marketClosed; the last close shown), else "live" up to TICKER_LIVE_MS after the bar closed, else "delayed"; "none"
 * without a usable bar. Never throws.
 */
export function tickerOf(body: unknown, now: number, closed = marketClosed(now)): Ticker {
  const b = body as { candles?: unknown; interval_seconds?: unknown } | null;
  const candles = Array.isArray(b?.candles) ? (b!.candles as any[]).filter((c) => c && num(c.time) && num(c.open) && num(c.close)) : [];
  const last = candles.at(-1);
  if (!last) return NO_TICKER;
  const step = num(b?.interval_seconds) && b!.interval_seconds > 0 ? (b!.interval_seconds as number) : 300;
  const closeMs = (last.time + step) * 1000;
  const dayStart = tradingDayStart(last.time * 1000);
  const first = candles.find((c) => c.time * 1000 >= dayStart);
  const open = first ? first.open : null;
  const change = open != null ? last.close - open : null;
  const pct = open != null && open !== 0 && change != null ? (change / open) * 100 : null;
  const ageMs = Math.max(0, now - closeMs);
  const state: TickerState = closed ? "closed" : ageMs <= TICKER_LIVE_MS ? "live" : "delayed";
  return { state, price: last.close, change, pct, dir: change == null || change === 0 ? 0 : change > 0 ? 1 : -1, closeMs, ageMs, source: sourceWord(last.src) };
}

/** Pure: the age as the header writes it ("40s", "4m", "2h 5m", "3d"). */
export function ageText(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
  return `${Math.floor(h / 24)}d`;
}

export const STATE_WORD: Record<TickerState, string> = { live: "Live", delayed: "Delayed", closed: "Market closed", none: "No data" };

// The shared store: one poll for every header on the page, paused while the tab is hidden.
let body: unknown = null;
let version = 0;
let timer: number | undefined;
const listeners = new Set<() => void>();
const emit = () => { version += 1; listeners.forEach((l) => l()); };

async function load() {
  try {
    const res = await fetch(TICKER_PATH, { credentials: "same-origin", headers: { accept: "application/json" } });
    if (!res.ok) return;
    body = await res.json();
    emit();
  } catch { /* fail quietly: the last body stays, its age grows */ }
}
function schedule() {
  if (timer !== undefined || typeof document === "undefined" || document.hidden) return;
  void load();
  timer = window.setInterval(() => { if (!document.hidden) void load(); else stop(); }, TICKER_POLL_MS);
}
function stop() { if (timer !== undefined) { window.clearInterval(timer); timer = undefined; } }
const onVisibility = () => { if (document.hidden) stop(); else if (listeners.size) schedule(); };

function subscribe(fn: () => void) {
  listeners.add(fn);
  if (listeners.size === 1 && typeof document !== "undefined") { document.addEventListener("visibilitychange", onVisibility); schedule(); }
  return () => {
    listeners.delete(fn);
    if (!listeners.size) { stop(); if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility); }
  };
}

/** The latest /api/ohlcv M5 body (null until the first answer), shared by every caller. */
export function useTickerBody(): { body: unknown; version: number } {
  const v = useSyncExternalStore(subscribe, () => version, () => 0);
  return { body, version: v };
}

/** Tests and render-check: set the shared body without a read. */
export function setTickerBodyForTests(b: unknown) { body = b; emit(); }
