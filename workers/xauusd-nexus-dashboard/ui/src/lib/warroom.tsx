import { createContext, useContext, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { get, type Dated } from "./api";
import { readDated, usePoll, useWakeAt, type Poll } from "./usePoll";
import { usePushMany, type Snapshot } from "./push";
import { tickStore, usePageVisible, useTickWanted } from "./liveTick";
import { checkingUntil, checkingWithin, isStale, localNow, pageServer, shownFacts, shownSide, takePush, turnedLive, type PushSlots, type ReadSide } from "./pollState";

export type Room = any;
/**
 * `error` is the header's (AppShell): set only while there is no room. `poll` is the read of /api/war-room/latest
 * as a poll (review of #520): the room on screen, the read's error and times with a live push counted as a good arrival
 * (a hub replay never is: fourth review),
 * for the 15m tab's error box and stale tag.
 */
type Ctx = { room: Room | null; enabled: boolean | null; h1: any | null; error: string | null; loading: boolean; poll: Poll };
const idlePoll: Poll = { data: null, error: null, loading: true, refresh: () => {}, lastOk: null, lastFail: null, failures: 0, stale: false, intervalMs: 0 };
const WarRoomContext = createContext<Ctx>({ room: null, enabled: null, h1: null, error: null, loading: true, poll: idlePoll });

/** The War Room read's path, so the 15m tab names it. */
export const WAR_ROOM_PATH = "/api/war-room/latest";

/** While the push hub delivers the room, the read is a fallback every 5 minutes (ADR-0015 phase 1). */
const POLL_LIVE_MS = 300_000;
const POLL_MS = 10_000;

/** The algo-tick snapshots go to the tick store (lib/liveTick.ts), never to React state. */
const tickSink = (topic: string, s: Snapshot): boolean => {
  if (topic !== "algo-tick") return false;
  tickStore.set(s);
  return true;
};

/** No push applied yet. */
const noPush: PushSlots = { pushed: null, push: null, pushAt: null };

/**
 * The latest Live War Room 15m and the latest H1 decision (60 s), shared by the page. The room comes from the
 * push hub as it changes; the read every 10 seconds stays until the hub has delivered a snapshot, then runs
 * every 5 minutes as a fallback. Which of the read and the push is shown: shownSide (below).
 */
export function WarRoomProvider({ children }: { children: ReactNode }) {
  // Live tick (owner 2026-12-13): the page's one socket also carries algo-tick while a chart wants it and the tab is
  // visible (lib/liveTick.ts); the ticks go to the tick store, never to this provider's state, and `live` is the
  // room's alone. The hub takes its topics at connect, so a change of the list reconnects this socket once (the room
  // replays; a read only when the room's read is in error, as on any replay).
  const tickWanted = useTickWanted();
  const visible = usePageVisible();
  const tickOn = tickWanted && visible;
  const many = usePushMany(tickOn ? ["war-room", "algo-tick"] : ["war-room"], "/api/stream", { liveTopics: ["war-room"], sink: tickSink });
  useEffect(() => { if (!tickOn) tickStore.set(null); }, [tickOn]);
  const push = { snap: (many.snap["war-room"] ?? null) as Snapshot<any> | null, live: many.live };
  // The read is dated (fourth review of #520): no-store, same-origin, its Date noted into the page's server clock.
  // Fifth review of #520: while the read's last try failed it stays on the fast 10 s cadence even with the push live
  // (errorMs), and the schedule keeps its phase across the cadence changes (usePoll, dueReads).
  const war = usePoll(() => readDated(WAR_ROOM_PATH), push.live ? POLL_LIVE_MS : POLL_MS, [], POLL_MS);
  const dec = usePoll(() => get("/api/decisions?limit=1"), 60_000);
  // The read's room, its send and its Date; the pushes kept apart (pollState.ts takePush), as lib/market.tsx's routes:
  // - a live push is shown when it arrived after the read on screen was sent; its arrival counts toward lastOk and
  //   clears the read's error only when it arrived after the failed read was sent (withPush);
  // - a hub replay is shown only when its `at` is newer than the read's Date (less 1 s), in either arrival order
  //   (shownSide runs on every render, so a read in flight is compared when it settles); it never clears the error
  //   or moves lastOk, and its age is its `at` on the server clock (unknown, so stale, until a read brings a Date).
  const dated = war.data as Dated | null;
  const read: ReadSide | null = dated != null && war.sentSeq != null ? { data: dated.data, seq: war.sentSeq, date: dated.date } : null;
  const readRef = useRef(read);
  readRef.current = read;
  const [slots, setSlots] = useState<PushSlots>(noPush);
  // An errored read reads once when a replay arrives or the push turns live (the hub answers again), never beside its
  // read in flight and never sooner than the fast cadence after the last such read (usePoll's nudge: single-flight,
  // recoveryGate; follow-up of #520: a hub that opens, replays and closes the socket adds at most one read per 10 s).
  const recover = useRef(() => {});
  recover.current = () => { if (war.error != null) war.nudge(); };
  useEffect(() => {
    const snap = push.snap;
    if (!snap?.data) return;
    setSlots((s) => takePush(s, readRef.current, snap.data, snap) ?? s);
    if (snap.replay) recover.current();
  }, [push.snap]);
  const wasLive = useRef(false);
  useEffect(() => {
    if (turnedLive(wasLive.current, push.live)) recover.current();
    wasLive.current = push.live;
  }, [push.live]);
  const shown = shownSide(read, slots.pushed);
  const latest = (shown.data ?? null) as any;
  // Checking (fifth review): a replay of unknown age while the read's own first try is in flight (none has settled),
  // for at most CHECKING_MS from its send (follow-up of #520: checkingWithin); one render at its end (useWakeAt).
  const now = localNow();
  const firstPending = war.loading && war.lastOk == null && war.lastFail == null && checkingWithin(war.firstSentAt, now);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useWakeAt(firstPending ? checkingUntil(war.firstSentAt) : null, rerender);
  const f = shownFacts({ error: war.error, lastOk: war.lastOk, lastFail: war.lastFail, failSeq: war.failSeq, failures: war.failures }, slots.push, shown.push, pageServer.offset(), firstPending);
  const poll: Poll = {
    ...war, ...f, data: latest,
    replayed: f.replayed ?? false, replayAt: f.replayAt ?? null, checking: f.checking ?? false,
    loading: !latest && war.loading,
    stale: isStale({ hasData: latest != null, ...f, intervalMs: war.intervalMs }, now),
  };
  const value: Ctx = {
    room: latest?.room ?? null,
    enabled: latest?.enabled ?? null,
    h1: (dec.data as any)?.items?.[0] ?? null,
    error: latest ? null : war.error,
    loading: !latest && war.loading,
    poll,
  };
  return <WarRoomContext.Provider value={value}>{children}</WarRoomContext.Provider>;
}

export const useWarRoom = () => useContext(WarRoomContext);
