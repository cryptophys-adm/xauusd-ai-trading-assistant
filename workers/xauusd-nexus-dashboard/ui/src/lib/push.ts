import { useEffect, useRef, useState } from "react";
import { isReplay, localNow, nextSeq, pushTime, reconnectBackoff, type PushArrival } from "./pollState";

/**
 * One topic's latest snapshot: its body, the hub's own time (`at`: when the hub published it, ms, the hub's clock; null
 * when the message had none), and its arrival (third review of #520): the local sequence (`seq`, nextSeq) and the
 * steady clock (`local`, localNow) when it reached the page, and `replay`: a snapshot the hub sends from its store on
 * a connect (its `replay: true`; with an older hub, the first snapshot of the topic on this socket). A page orders it by `seq` and counts its age from
 * `local`; `at` only recognises a replay older than the data on screen (pushApplies in lib/pollState.ts). Fourth
 * review: a replay never counts as a good arrival; its age is `at` on the server clock (the reads' Date, takePush).
 */
export type Snapshot<T = any> = PushArrival & { data: T };

/**
 * The push hub's snapshots of some topics (ADR-0015 phase 1, GET /api/stream on this origin, or Omega's
 * /omega/api/push for the Omega overview), over one socket:
 * the latest snapshot of each topic the hub holds as soon as the socket opens, then each new one as its cell
 * publishes it. The socket reconnects with a growing pause (up to a minute) and sends "ping" every 30 seconds,
 * which the hub answers without waking. `live` is true once every topic has delivered a snapshot on the open
 * socket: the page may then poll rarely. `snap` holds each topic's latest snapshot with its arrival (Snapshot), a
 * new object per message, so a replay of the same body is still an arrival the page judges (pushApplies).
 *
 * Follow-up of #520 (round 6): the pause is reset only once a socket has stayed open PUSH_STEADY_MS (5 s) or delivered
 * a live (non-replay) snapshot (pollState.ts reconnectBackoff), never on the open itself: a hub that accepts the
 * socket, replays and closes it keeps backing off (1 s, 2 s, 4 s … 60 s) instead of reconnecting every second.
 *
 * Live tick (owner 2026-12-13): `opts.liveTopics` are the topics `live` waits for (default: all), so a topic that may
 * stay quiet (algo-tick, while the market is closed) never holds the page's reads on the fast cadence; `opts.sink`
 * takes a topic's snapshots out of React state (it returns true for the ones it took: lib/liveTick.ts tickStore), so
 * a tick re-renders no provider.
 */
export function usePushMany(topics: string[], path = "/api/stream", opts: { liveTopics?: string[]; sink?: (topic: string, s: Snapshot) => boolean } = {}) {
  const key = topics.join(",");
  const liveKey = (opts.liveTopics ?? topics).join(",");
  const sink = useRef(opts.sink);
  sink.current = opts.sink;
  const [snap, setSnap] = useState<Record<string, Snapshot>>({});
  const [live, setLive] = useState(false);
  const stop = useRef(false);

  useEffect(() => {
    stop.current = false;
    const wanted = key.split(",").filter(Boolean);
    const liveWanted = liveKey.split(",").filter((t) => t && wanted.includes(t));
    let ws: WebSocket | null = null;
    const backoff = reconnectBackoff();
    let ping: number | undefined;
    let timer: number | undefined;
    let seen = new Set<string>();
    const open = () => {
      if (stop.current || typeof WebSocket === "undefined" || !wanted.length) return;
      const url = `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${path}?topics=${encodeURIComponent(key)}`;
      try { ws = new WebSocket(url); } catch { schedule(); return; }
      ws.onopen = () => {
        backoff.opened(localNow());
        seen = new Set();
        ping = window.setInterval(() => { try { ws?.send("ping"); } catch { /* reconnects on close */ } }, 30_000);
      };
      ws.onmessage = (ev) => {
        if (ev.data === "pong") return;
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg?.type === "snapshot" && wanted.includes(msg.topic) && msg.data) {
            // Fifth review of #520: the hub marks its connect sends `replay: true` and its live publishes `replay:
            // false` (push-hub.mjs pushMessage); that flag is used when it is a boolean. Without it (a hub deployed
            // before the flag) the first snapshot of a topic on this socket is taken for the replay (isReplay).
            const arrival: PushArrival = { seq: nextSeq(), local: localNow(), at: pushTime(msg.at), replay: isReplay(msg.replay, !seen.has(msg.topic)) };
            const s: Snapshot = { data: msg.data, ...arrival };
            if (!sink.current?.(msg.topic, s)) setSnap((d) => ({ ...d, [msg.topic]: s }));
            // A live publish: the hub serves this socket, so the next close retries soon.
            if (!arrival.replay) backoff.live();
            seen.add(msg.topic);
            if (liveWanted.every((t) => seen.has(t))) setLive(true);
          }
        } catch { /* not a snapshot */ }
      };
      ws.onclose = () => { window.clearInterval(ping); setLive(false); schedule(); };
      ws.onerror = () => { try { ws?.close(); } catch { /* closed */ } };
    };
    const schedule = () => {
      if (stop.current) return;
      timer = window.setTimeout(open, backoff.closed(localNow()));
    };
    // The first open waits a task (live tick, owner 2026-12-13): a topic list that changes as the page mounts (a chart
    // asking for algo-tick in the same commit) then opens one socket, never one it closes at once.
    timer = window.setTimeout(open, 0);
    return () => { stop.current = true; window.clearInterval(ping); window.clearTimeout(timer); try { ws?.close(); } catch { /* closed */ } };
  }, [key, liveKey, path]);

  return { snap, live };
}

/** One topic's snapshots (the War Room's): the latest with its arrival, or null before one. */
export function usePush<T = unknown>(topic: string) {
  const { snap, live } = usePushMany([topic]);
  return { snap: (snap[topic] ?? null) as Snapshot<T> | null, live };
}
