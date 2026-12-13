// The data-flow heartbeat (owner 2026-12-12: "tambahkan animasi data flow sebagai heartbeat"): a slim trace on every
// cockpit page that pulses each time one of the page's own polls returns. Pure: no React, no request. The page's
// existing polls are the only input, so the heartbeat never adds a read.
//
// States, strongest first:
//   off    the view is switched off (intel_views_off, a mode off): a flat grey line and the page's code
//   error  the last read failed: a flat red line, ERR
//   stale  past the poll's own freshness bound (usePoll's stale: 2 × the interval without a good read): slow dim amber
//   fresh  the last read brought new data (its as_of moved): a bright spike
//   same   the last read brought the same data again: a soft pulse
//   wait   no read has returned yet

import { shortAge } from "./pollState";

export type BeatKind = "off" | "error" | "stale" | "fresh" | "same" | "wait";
export type BeatTone = "ok" | "late" | "fault" | "off";

/** What the heartbeat reads of one poll (a subset of usePoll's return) and, optionally, how to key its data. */
export type BeatInput = {
  data: unknown;
  error: string | null;
  lastOk: number | null;
  lastFail: number | null;
  failures: number;
  stale: boolean;
  intervalMs: number;
  /** The view is off: the short code to show (e.g. "INTEL OFF"); null or absent when on. */
  off?: string | null;
  /** The data's as-of key; a read whose key did not move is "same". Default: asOfOf, else a content hash. */
  key?: (data: unknown) => string | null;
};

/** Per poll: the last read seen and its key; for the page: the last beat, when data was last fresh, the beat count. */
export type BeatState = {
  seen: (number | null)[];
  keys: (string | null)[];
  last: "fresh" | "same" | null;
  lastFresh: number | null;
  beats: number;
};

export const BEAT0: BeatState = { seen: [], keys: [], last: null, lastFresh: null, beats: 0 };

const AS_OF_FIELDS = ["as_of", "asOf", "data_as_of", "generated_at", "generatedAt", "updated_at"] as const;

/** The body's own as-of stamp (the first of as_of, asOf, data_as_of, generated_at, generatedAt, updated_at), if any. */
export function asOfOf(data: unknown): string | null {
  if (data == null || typeof data !== "object" || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  for (const f of AS_OF_FIELDS) {
    const v = o[f];
    if (typeof v === "string" && v) return `${f}:${v}`;
    if (typeof v === "number" && Number.isFinite(v)) return `${f}:${v}`;
  }
  return null;
}

/** FNV-1a (32-bit) of a string, as 8 hex digits: a cheap content key for a body without an as-of stamp. */
export function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The data's key: the page's own key, else the as-of stamp, else a hash of the body. */
export function keyOf(input: Pick<BeatInput, "data" | "key">): string | null {
  if (input.data == null) return null;
  if (input.key) return input.key(input.data);
  const a = asOfOf(input.data);
  if (a) return a;
  try { return `#${fnv(JSON.stringify(input.data))}`; } catch { return null; }
}

/**
 * One step: for each poll whose lastOk moved since the last step, a beat. Fresh when its key moved (or on its first
 * read), same when not. Several polls returning in one step make one beat, fresh if any was fresh. Returns the same
 * object when nothing moved, so a render loop can compare by identity.
 */
export function beatStep(s: BeatState, inputs: readonly BeatInput[]): BeatState {
  let moved = false, fresh = false, same = false, freshAt: number | null = s.lastFresh;
  const seen = s.seen.slice(0, inputs.length), keys = s.keys.slice(0, inputs.length);
  inputs.forEach((p, i) => {
    if (p.lastOk == null || p.lastOk === seen[i]) return;
    moved = true;
    const k = keyOf(p), was = i < s.keys.length ? s.keys[i] : undefined;
    seen[i] = p.lastOk; keys[i] = k;
    if (was === undefined || was === null || k === null || k !== was) { fresh = true; freshAt = Math.max(freshAt ?? -Infinity, p.lastOk); }
    else same = true;
  });
  if (!moved) return s;
  return { seen, keys, last: fresh ? "fresh" : same ? "same" : s.last, lastFresh: freshAt, beats: s.beats + 1 };
}

/** A read that failed after (or without) the last good one. */
const failing = (p: BeatInput): boolean => p.error != null && (p.lastOk == null || (p.lastFail ?? -Infinity) >= p.lastOk);

export type BeatView = { kind: BeatKind; tone: BeatTone; code: string; age: string | null; ageMs: number | null; why: string };

const TONE: Record<BeatKind, BeatTone> = { off: "off", error: "fault", stale: "late", fresh: "ok", same: "ok", wait: "off" };

/** What the strip shows now: the strongest state over the page's polls, its code, and the age of the last fresh data. */
export function beatView(s: BeatState, inputs: readonly BeatInput[], now: number): BeatView {
  const ageMs = s.lastFresh == null ? null : Math.max(0, now - s.lastFresh);
  const age = ageMs == null ? null : shortAge(ageMs);
  const since = age ? `Last new data ${age} ago.` : "No new data yet.";
  const off = inputs.find((p) => p.off);
  if (off) return { kind: "off", tone: TONE.off, code: off.off!, age, ageMs, why: `The view is off (${off.off}): nothing flows. ${since}` };
  const bad = inputs.filter(failing);
  if (bad.length) {
    const n = Math.max(...bad.map((p) => p.failures));
    return { kind: "error", tone: TONE.error, code: n > 1 ? `ERR ×${n}` : "ERR", age, ageMs, why: `The last read failed${n > 1 ? ` ${n} times in a row` : ""}: ${bad[0].error}. ${since}` };
  }
  if (inputs.some((p) => p.stale)) return { kind: "stale", tone: TONE.stale, code: "STALE", age, ageMs, why: `No good read for more than twice the poll interval. ${since}` };
  if (s.last === "fresh") return { kind: "fresh", tone: TONE.fresh, code: "FRESH", age, ageMs, why: `The last read brought new data. ${since}` };
  if (s.last === "same") return { kind: "same", tone: TONE.same, code: "SAME", age, ageMs, why: `The last read brought the same data again (its as-of did not move). ${since}` };
  return { kind: "wait", tone: TONE.wait, code: "WAIT", age, ageMs, why: "Waiting for the first read." };
}

/** The pulse a beat sends along the trace: its height (0..1), how long it takes to cross (s), and its brightness. */
export type Pulse = { amp: number; travel: number; alpha: number };
export const PULSE: Record<"fresh" | "same" | "stale", Pulse> = {
  fresh: { amp: 1, travel: 1.6, alpha: 1 },
  same: { amp: 0.35, travel: 1.9, alpha: 0.55 },
  stale: { amp: 0.3, travel: 3.6, alpha: 0.4 },
};
/** While stale, a slow amber pulse every few seconds (the line still beats, weakly; error and off stay flat). */
export const STALE_EVERY_S = 4.5;
