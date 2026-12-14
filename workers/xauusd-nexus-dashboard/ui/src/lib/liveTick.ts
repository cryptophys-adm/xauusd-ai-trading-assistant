import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { localNow, pageServer } from "./pollState";
import type { Snapshot } from "./push";
import type { Poll } from "./usePoll";

/**
 * Live tick on the Nexus charts (owner 2026-12-13 via the Orchestrator: "update tick live untuk semua chart di nexus
 * kecuali omega sudah streaming"). The push hub's `algo-tick` topic (a price-only quote: mid, at_ms, source) moves
 * the forming bar of every chart on the page; nothing else. The rules:
 * - one socket per page: the topic rides the page's existing /api/stream socket (lib/warroom.tsx), and only while a
 *   chart wants it (wantTick) and the tab is visible; several charts share it;
 * - a tick only moves the provisional bars after the last closed bar (close, high, low; a new provisional bar on
 *   rollover): never a read, never an overlay, never the price-scale fit; the next read's closed bars replace them;
 * - feed ticks only (`source === "feed"`): a bridge tick is broker scale, the charts are feed scale;
 * - a tick more than TICK_MAX_AGE_MS old, or more than one interval past the bar it would form, draws nothing; nor
 *   does a chart whose candle read is in error or stale;
 * - the provisional bar sits on the last closed bar's own grid (its time + k x interval), never the epoch's: a D1 or
 *   H4 bar of the feed need not start at 00:00Z.
 */

/** A tick older than this (ms) draws no forming bar. */
export const TICK_MAX_AGE_MS = 60_000;

/** How often a chart with a forming bar checks the tick's age (ms): a tick that stops is dropped within this. */
export const TICK_AGE_CHECK_MS = 5_000;

/** A tick the charts may use: the mid price and the server's time of the quote (ms). */
export type FeedTick = { mid: number; at_ms: number };

/** An OHLC bar (time: its open, epoch seconds). */
export type TickBar = { time: number; open: number; high: number; low: number; close: number };

const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** Pure: the tick a feed-scale chart may use: a feed tick (never a bridge one) with a finite positive mid and a time. */
export function feedTick(d: unknown): FeedTick | null {
  const t = d as { mid?: unknown; at_ms?: unknown; source?: unknown } | null;
  if (!t || typeof t !== "object" || t.source !== "feed") return null;
  if (!fin(t.mid) || t.mid <= 0 || !fin(t.at_ms) || t.at_ms <= 0) return null;
  return { mid: t.mid, at_ms: t.at_ms };
}

/**
 * Pure: a tick's age (ms) at the steady local time `now`. With the page's server-to-local offset (pageServer, from the
 * dated reads; the tick's at_ms is the server's clock) it is `now - (at_ms + offset)`. Without one, a live publish is
 * as old as its arrival (`local`); a hub replay of unknown age is null (not believed).
 */
export function tickAgeMs(s: Pick<Snapshot, "local" | "replay">, atMs: number, now: number, offset: number | null): number | null {
  if (offset != null && fin(offset)) return now - (atMs + offset);
  return s.replay ? null : now - s.local;
}

/** Pure: whether a tick of that age draws (known, at most TICK_MAX_AGE_MS old; a little in the future is the clocks). */
export const tickFresh = (age: number | null): boolean => age != null && age <= TICK_MAX_AGE_MS && age >= -TICK_MAX_AGE_MS;

/** Pure: whether a chart's candle read lets a forming bar show: read, no error, not stale. */
export const pollReadOk = (p: Pick<Poll, "data" | "error" | "stale"> | null | undefined): boolean =>
  p != null && p.data != null && p.error == null && !p.stale;

/**
 * Pure: the provisional bars after a tick, on the last closed bar's grid (`last.time + k * intervalS`):
 * - k = 1: the forming bar right after the last closed bar (opened at the last close);
 * - k = 2: the rollover, only from a forming k = 1 bar (it stays as the provisional close, the new bar opens at its
 *   close) until the next read brings the closed bar;
 * - k > 2, or k = 2 with no forming bar to roll from (the read lags more than one interval): [] (draw none);
 * - k < 1 (a tick inside a closed bar: late) or a tick older than the newest provisional bar (out of order): null
 *   (ignore it, keep what is drawn).
 */
export function tickBars(prov: readonly TickBar[], last: TickBar | null | undefined, tick: FeedTick, intervalS: number): TickBar[] | null {
  if (!last || !fin(last.time) || !fin(last.close) || !(intervalS > 0)) return [];
  const k = Math.floor((tick.at_ms / 1000 - last.time) / intervalS);
  if (k < 1) return null;
  if (k > 2) return [];
  const bucket = last.time + k * intervalS;
  const live = keepAhead(prov, last, intervalS);
  const newest = live.at(-1);
  if (newest && newest.time > bucket) return null;
  if (newest && newest.time === bucket) {
    return live.map((b) => (b.time === bucket ? { ...b, high: Math.max(b.high, tick.mid), low: Math.min(b.low, tick.mid), close: tick.mid } : b));
  }
  if (k === 2 && !live.some((b) => b.time === last.time + intervalS)) return [];
  const open = (newest ?? last).close;
  return [...live, { time: bucket, open, high: Math.max(open, tick.mid), low: Math.min(open, tick.mid), close: tick.mid }];
}

/** Pure: the provisional bars still ahead of a new read's last closed bar (the read's closed bars replace the rest). */
export function keepAhead(prov: readonly TickBar[], last: TickBar | null | undefined, intervalS: number): TickBar[] {
  if (!last) return [];
  return prov.filter((b) => b.time > last.time && b.time <= last.time + 2 * intervalS);
}

// ---- The page's tick store: the socket's algo-tick snapshots in, the charts' wants out (no React state per tick) ----

type Listener = () => void;
let latest: Snapshot | null = null;
let wants = 0;
const tickListeners = new Set<Listener>();
const wantListeners = new Set<Listener>();

/** The page's tick store: lib/warroom.tsx writes each algo-tick snapshot; the charts read and listen. */
export const tickStore = {
  /** A new algo-tick snapshot from the socket (null: the topic was dropped from the socket; non-feed snapshots ignored). */
  set(s: Snapshot | null): void {
    if (s !== null && !feedTick(s.data)) return;
    latest = s;
    tickListeners.forEach((f) => f());
  },
  get(): Snapshot | null { return latest; },
  listen(f: Listener): () => void { tickListeners.add(f); return () => { tickListeners.delete(f); }; },
  /** A chart wants ticks while mounted: the socket carries the topic while any does (and the tab is visible). */
  want(): () => void {
    wants++; wantListeners.forEach((f) => f());
    let done = false;
    return () => { if (done) return; done = true; wants--; if (wants <= 0) { wants = 0; latest = null; } wantListeners.forEach((f) => f()); };
  },
  wanted(): boolean { return wants > 0; },
  listenWants(f: Listener): () => void { wantListeners.add(f); return () => { wantListeners.delete(f); }; },
};

/** Whether the tab is visible (document.visibilityState), re-rendered on each change. */
export function usePageVisible(): boolean {
  return useSyncExternalStore(
    (f) => { document.addEventListener("visibilitychange", f); return () => document.removeEventListener("visibilitychange", f); },
    () => document.visibilityState !== "hidden",
    () => true
  );
}

/** Whether any chart on the page wants ticks (for the socket's topic list). */
export function useTickWanted(): boolean {
  return useSyncExternalStore(tickStore.listenWants, tickStore.wanted, () => false);
}

/** The latest usable feed tick, its snapshot's arrival, or null: what a chart applies. */
export function currentTick(now: number = localNow(), offset: number | null = pageServer.offset()): FeedTick | null {
  const s = tickStore.get();
  const t = s ? feedTick(s.data) : null;
  if (!s || !t) return null;
  return tickFresh(tickAgeMs(s, t.at_ms, now, offset)) ? t : null;
}

/**
 * A chart's live forming bars: it wants ticks while mounted, and `apply(tick | null)` runs on each new snapshot and on
 * an age check every TICK_AGE_CHECK_MS (null: no usable tick, so drop the forming bars). Each apply moves only the
 * series' forming bars (the caller's series.update); the component re-renders only when `live` (the caption's
 * "+ live") turns, never per tick.
 */
export function useLiveTick(apply: (t: FeedTick | null) => boolean): boolean {
  const ref = useRef(apply);
  ref.current = apply;
  const [live, setLive] = useState(false);
  useEffect(() => {
    const unwant = tickStore.want();
    const run = () => setLive(ref.current(currentTick()));
    const off = tickStore.listen(run);
    const t = window.setInterval(run, TICK_AGE_CHECK_MS);
    return () => { off(); window.clearInterval(t); unwant(); };
  }, []);
  return live;
}

/**
 * A page that shows the tick itself (Algo Labs: its age chip and the open trade's live R) re-renders on each one: the
 * latest snapshot's body while it is a feed tick (feedTick: a bridge tick is broker scale), else null. It wants ticks
 * while mounted, on the page's one socket.
 */
export function useFeedTickData<T = unknown>(): T | null {
  useEffect(() => tickStore.want(), []);
  const s = useSyncExternalStore(tickStore.listen, tickStore.get, () => null);
  return s && feedTick(s.data) ? (s.data as T) : null;
}
