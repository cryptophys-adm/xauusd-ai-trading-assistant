// Athena (owner 2026-12-17: "menu Athena setelah Execution, owner only, 3 halaman"): the cloud record of Nexus Local
// (RFC #1064, NL-1 and NL-2). Pure helpers for its three pages (pages/Athena.tsx): Live Reading, Paper Ledger and
// vs Omega. Record only: no order is sent and no decision reads Athena. Everything is in R; no price, level or account
// figure is read from a body or written to the page, whatever the body carries.
import { num, obj, str } from "./intel";
import { whenPair } from "./algoLabs";
import { T, type Tone } from "./tokens";

// ---------------------------------------------------------------- reads (GET only, the three Athena endpoints)

/**
 * The contracts are cryptophys.athena.reading.v1, .ledger.v1 and .compare.v1 (the AI Worker's NL-1 and NL-2). The pages' reads, GET only, through the Nexus /api/* proxy to the AI Worker. The ledger has two variants: 1 position
 * (the variant of record, owner NL-D4) and up to 5, and three experimental management arms (#1076, ?arm=; experimental,
 * not the live version). Nothing else is read on these pages.
 */
export const ATHENA_READS = {
  reading: { path: "/api/athena/reading?limit=50", everyMs: 60_000, chart: false },
  ledger1: { path: "/api/athena/ledger?variant=1&limit=100", everyMs: 120_000, chart: false },
  ledger5: { path: "/api/athena/ledger?variant=5&limit=100", everyMs: 120_000, chart: false },
  armMomentum: { path: "/api/athena/ledger?arm=momentum&limit=100", everyMs: 120_000, chart: false },
  armAtrStop: { path: "/api/athena/ledger?arm=atr_stop&limit=100", everyMs: 120_000, chart: false },
  armMomentumAtr: { path: "/api/athena/ledger?arm=momentum_atr&limit=100", everyMs: 120_000, chart: false },
  compare: { path: "/api/athena/compare?weeks=8", everyMs: 300_000, chart: false }
} as const;
export type AthenaRead = keyof typeof ATHENA_READS;

// ---------------------------------------------------------------- words

export const ATHENA_SWITCH = "ATHENA_MODE";
/** The banner on each page. */
export const ATHENA_BANNER = "Record only: no order is sent and no decision reads Athena.";
/** The empty state while the switch is off. */
export const ATHENA_OFF_TEXT = `Recording starts when ${ATHENA_SWITCH} is record.`;
export const ATHENA_HINT = "Athena is the cloud record of Nexus Local: a four-trend reading taken at each closed 15m bar inside the trading hours, with a paper plan resolved in R. It runs beside Omega for comparison only.";
export const RULE_HINT = "Each trend reading is (close − mean of the last 20 closes) / (2 × 14-bar ATR), clamped to −1..+1. The entry rule holds when all four readings are at least the mark on the quorum's side, at a 15m close inside the hours.";
export const CLOUD_HINT = "The cloud TF room's own value for the same timeframe, logged beside the reading so a difference is seen, not assumed away.";
export const HISTORY_HINT = "Not enough closed bars for the engine's buffers yet. The reading is recorded as missing, never guessed.";
export const GAP_HINT = "A 15m, 1H or 4H bar is missing. The decision is recorded as incomplete, never guessed.";
export const LOCK_HINT = "The lock ladder: at +0.13R the stop moves to +0.02R (lock 1), at +0.33R to +0.13R (lock 2), at +0.67R to +0.42R (lock 3). A stop is never widened.";
export const VARIANT_HINT = "1 position is the variant of record (owner decision NL-D4). Up to 5 positions on one side is logged beside it.";
export const GATE_HINT = "Stage 1 gate (RFC #1064, owner NL-D2): 8 trading weeks and 100 resolved paper trades on the up-to-5 variant, whichever is later. Then, for 1 position: E with its bootstrap 95% lower bound above 0, PF at least 1.3, and max drawdown within 8R. The verdict is the owner's.";
export const BASELINE_HINT = "The 1H-only baseline: the same hours, stop, target and locks, entered on the 1H trend alone.";

/** The four timeframes, highest first, with their body keys. */
export const ATHENA_TFS = [["D1", "D1"], ["H4", "4H"], ["H1", "1H"], ["M15", "15m"]] as const;
export type AthenaTf = (typeof ATHENA_TFS)[number][0];
export const DEFAULT_MARK = 0.15;
export const DEFAULT_HOURS = { from: "07:00", to: "20:00" } as const;
/** Why a 15m close opened no paper position (the body's `reason`), in words. */
export const REASON_WORDS: Record<string, string> = {
  ok: "Entry", no_quorum: "No quorum side", trend_not_aligned: "Trends not aligned", outside_burst_hours: "Outside the hours",
  not_enough_history: "Not enough history", bar_gap: "Incomplete bars"
};
export const reasonWord = (x: unknown): string => { const s = str(x); return s ? REASON_WORDS[s] ?? s.replace(/_/g, " ") : "—"; };
/** The reasons that leave a decision incomplete (history_ok false): shown amber, never as a reading. */
export const INCOMPLETE_REASONS: readonly string[] = ["not_enough_history", "bar_gap"];
export const reasonTone = (x: unknown): Tone => (str(x) === "ok" ? "ok" : INCOMPLETE_REASONS.includes(str(x) ?? "") ? "late" : "plain");
/** Why an incomplete reading is incomplete: a gap in the bars, or not enough history (the default). */
export const incompleteKind = (d: unknown): "gap" | "short" => (str(obj(d)?.reason) === "bar_gap" ? "gap" : "short");

// ---------------------------------------------------------------- state

export type AthenaState = "unread" | "off" | "no_history" | "ready";
/** The page's state from a body: no body (or not an object) is unread; `mode: "off"` is off; `history_ok: false` no history. */
export function athenaState(d: unknown): AthenaState {
  const o = obj(d);
  if (!o) return "unread";
  if (str(o.mode) === "off") return "off";
  if (o.history_ok === false) return "no_history";
  return "ready";
}
export const modeWord = (d: unknown): string => str(obj(d)?.mode) ?? "not read";

// ---------------------------------------------------------------- numbers in R

const MINUS = "−";
/** "+0.13R", "−1.00R", "0.00R"; "—" when missing. */
export function rText(x: unknown, digits = 2): string {
  if (!num(x)) return "—";
  const v = Number(x.toFixed(digits));
  return `${v > 0 ? "+" : v < 0 ? MINUS : ""}${Math.abs(v).toFixed(digits)}R`;
}
/** A distance in R with no sign ("5.8R"). */
export const rAbs = (x: unknown, digits = 1): string => (num(x) ? `${Math.abs(x).toFixed(digits)}R` : "—");
/** A reading −1..+1 as "+0.42". */
export function leanText(x: unknown): string {
  if (!num(x)) return "—";
  const v = Number(x.toFixed(2));
  return `${v > 0 ? "+" : v < 0 ? MINUS : ""}${Math.abs(v).toFixed(2)}`;
}
/** A share 0..1 as "91%". */
export const pctText = (x: unknown): string => (num(x) ? `${Math.round(x * 100)}%` : "—");
export const pfText = (x: unknown): string => (num(x) ? x.toFixed(2) : "—");
export const rTone = (x: unknown): Tone => (!num(x) || Math.abs(x) < 0.005 ? "plain" : x > 0 ? "bull" : "bear");
export const clampLean = (x: unknown): number | null => (num(x) ? Math.max(-1, Math.min(1, x)) : null);

// ---------------------------------------------------------------- the side

export type Side = "long" | "short";
export function sideOf(x: unknown): Side | null {
  const s = (str(x) ?? "").toLowerCase();
  return s === "long" || s === "buy" ? "long" : s === "short" || s === "sell" ? "short" : null;
}
export const sideWord = (s: Side | null): string => (s === "long" ? "▲ Buy" : s === "short" ? "▼ Sell" : "· None");
export const sideTone = (s: Side | null): Tone => (s === "long" ? "bull" : s === "short" ? "bear" : "neutral");

// ---------------------------------------------------------------- Live Reading

export type TrendRow = { tf: AthenaTf; label: string; lean: number | null; cloud: number | null; passes: boolean | null };

/** The mark in force (the body's, else 0.15). */
export const markOf = (d: unknown): number => {
  const m = obj(d)?.mark;
  return num(m) && m > 0 && m < 1 ? m : DEFAULT_MARK;
};

/**
 * The four readings, highest timeframe first. `passes`: whether this reading is at least the mark on the quorum's side
 * (null with no side or no reading); the page's tick beside a bar, never a second verdict on the rule (`entry_rule_holds` is).
 */
export function trendRows(d: unknown): TrendRow[] {
  const o = obj(d);
  const r = obj(o?.readings), c = obj(o?.cloud_tf);
  const side = sideOf(o?.side);
  const mark = markOf(d);
  return ATHENA_TFS.map(([tf, label]) => {
    const lean = clampLean(r?.[tf]);
    const cloud = clampLean(c?.[tf]);
    const passes = lean == null || !side ? null : side === "long" ? lean >= mark : lean <= -mark;
    return { tf, label, lean, cloud, passes };
  });
}

/** Whether the entry rule holds now, as the body says (null when it does not say). */
export const entryOk = (d: unknown): boolean | null => (typeof obj(d)?.entry_rule_holds === "boolean" ? (obj(d)!.entry_rule_holds as boolean) : null);
/** The quorum's long and short shares, "long 71% · short 29%"; null without a quorum. */
export function quorumText(d: unknown): string | null {
  const q = obj(obj(d)?.quorum);
  return q && num(q.long_share) && num(q.short_share) ? `long ${pctText(q.long_share)} · short ${pctText(q.short_share)}` : null;
}

/** The trading-hours window: the body's, else 07:00–20:00 UTC; with the same window in GMT+7 and whether it is open. */
export function hoursOf(d: unknown): { from: string; to: string; gmt7: string; open: boolean | null } {
  const h = obj(obj(d)?.hours);
  const hhmm = (x: unknown, dflt: string) => (typeof x === "string" && /^\d{2}:\d{2}$/.test(x) ? x : dflt);
  const from = hhmm(h?.from, DEFAULT_HOURS.from), to = hhmm(h?.to, DEFAULT_HOURS.to);
  const plus7 = (t: string) => { const [a, b] = t.split(":").map(Number); return `${String((a + 7) % 24).padStart(2, "0")}:${String(b).padStart(2, "0")}`; };
  const open = obj(d)?.in_hours;
  return { from, to, gmt7: `${plus7(from)}–${plus7(to)}`, open: typeof open === "boolean" ? open : null };
}

export type DecisionRow = { at: string; side: Side | null; held: boolean | null; stance: string; reason: string | null; historyOk: boolean | null };
/** The recent decisions, newest first, at most `max`. */
export function decisionRows(d: unknown, max = 12): DecisionRow[] {
  const list = obj(d)?.decisions;
  if (!Array.isArray(list)) return [];
  const rows = list.map((x) => obj(x)).filter((x): x is Record<string, any> => !!x).map((x) => ({
    at: whenPair(x.bar_close),
    ms: Date.parse(String(x.bar_close ?? "")),
    side: sideOf(x.side),
    held: typeof x.held === "boolean" ? x.held : null,
    stance: str(x.stance) ?? "—",
    reason: str(x.reason),
    historyOk: typeof x.history_ok === "boolean" ? x.history_ok : null
  }));
  rows.sort((a, b) => (Number.isFinite(b.ms) ? b.ms : 0) - (Number.isFinite(a.ms) ? a.ms : 0));
  return rows.slice(0, max).map(({ ms: _ms, ...r }) => r);
}
export const barCloseText = (d: unknown): string => whenPair(obj(d)?.bar_close);

// ---------------------------------------------------------------- Paper Ledger

/** The ledger's arms: the two variants (1 position, the live version; up to 5) and the three experimental arms. */
export type ExpArm = "momentum" | "atr_stop" | "momentum_atr";
export type Variant = 1 | 5 | ExpArm;
export const VARIANTS: [1 | 5, string][] = [[1, "1 position"], [5, "Up to 5"]];
/** The experimental management arms (#1076): same entries as the live arm (1 position), only the management differs. */
export const EXP_ARMS: { arm: ExpArm; label: string; read: AthenaRead; hint: string }[] = [
  { arm: "momentum", label: "Momentum", read: "armMomentum", hint: "Momentum: near the target, while the 5m trend still runs the trade's way, the target moves out by 2R (up to 4 times) and the stop locks most of the way to the old target." },
  { arm: "atr_stop", label: "ATR stop", read: "armAtrStop", hint: "ATR stop: once the first lock has fired, the stop trails 1.5 × the trade's 5m ATR behind its furthest point and only ever tightens." },
  { arm: "momentum_atr", label: "Momentum + ATR", read: "armMomentumAtr", hint: "Momentum + ATR: the target extension first; where it does not apply, the ATR trail." }
];
export const isExpArm = (v: unknown): v is ExpArm => EXP_ARMS.some((a) => a.arm === v);
export const armLabel = (v: unknown): string => EXP_ARMS.find((a) => a.arm === v)?.label ?? String(v ?? "—");
export const variantRead = (v: Variant): AthenaRead => (v === 5 ? "ledger5" : isExpArm(v) ? EXP_ARMS.find((a) => a.arm === v)!.read : "ledger1");
/** The tag every experimental arm carries (the body's `label`, in sentence case; this wording when it has none). */
export const EXP_WORD = "Experimental, not the live version";
export function expLabel(d?: unknown): string {
  const l = str(obj(d)?.label) ?? str(obj(obj(d)?.experimental)?.label);
  return l && /^[A-Za-z ,.-]{1,60}$/.test(l) ? l.charAt(0).toUpperCase() + l.slice(1) : EXP_WORD;
}
export const EXP_HINT = "The experimental arms take the same entries as the live arm (1 position); only the way a trade is managed differs. They are recorded for comparison, are not the live version and are not part of the stage-1 gate.";

// ---------------------------------------------------------------- the live version (#1064 follow-up)

/** The 1-position arm is the version Nexus Local runs live; up to 5 is logged beside it and never traded live. */
export const LIVE_WORD = "Live version";
export const NOT_LIVE_WORD = "Not traded live";
export type LiveVersion = { tag: string; commit: string | null };
/**
 * The body's `live_version` ({ tag, commit }; on compare also variant 1), or null. The tag is shown only when it is a
 * plain name (letters, digits, dot, dash, underscore); the commit only as 7 to 40 hex characters. A compare body whose
 * live variant is not 1 names no live arm on these pages.
 */
export function liveVersionOf(d: unknown): LiveVersion | null {
  const lv = obj(obj(d)?.live_version);
  const tag = str(lv?.tag);
  if (!lv || !tag || !/^[A-Za-z0-9._-]{1,64}$/.test(tag)) return null;
  if (lv.variant != null && lv.variant !== 1) return null;
  const commit = str(lv.commit);
  return { tag, commit: commit && /^[0-9a-f]{7,40}$/i.test(commit) ? commit.slice(0, 7) : null };
}
export const liveText = (lv: LiveVersion): string => `${LIVE_WORD} · ${lv.tag}`;
export const liveHint = (lv: LiveVersion): string =>
  `The 1-position arm is the version Nexus Local runs live: tag ${lv.tag}${lv.commit ? `, engine commit ${lv.commit}` : ""}. Up to 5 is logged beside it and is not traded live.`;
export const NOT_LIVE_HINT = "Up to 5 positions on one side is logged beside the live version for comparison. It is not traded live.";

/** The lock stage's word: 0 none, 1..3 "Lock 1".."Lock 3". */
export function lockWord(x: unknown): string {
  const n = num(x) ? x : Number(String(x ?? "").replace(/^lock/, ""));
  return Number.isInteger(n) && n >= 1 && n <= 3 ? `Lock ${n}` : "No lock";
}
export const lockStage = (x: unknown): number => {
  const n = num(x) ? x : Number(String(x ?? "").replace(/^lock/, ""));
  return Number.isInteger(n) && n >= 1 && n <= 3 ? n : 0;
};

/** The exit reasons in words; anything else is shown as it comes, underscores as spaces. */
export const EXIT_WORDS: Record<string, string> = {
  target: "Target", stop: "Stop", lock1: "Lock 1", lock2: "Lock 2", lock3: "Lock 3", time: "72 h in trade",
  opposite: "Opposite plan", day_limit: "Day limit",
  // the experimental arms' exits (#1076)
  target_ext: "Target, extended", ext_lock: "Extension lock", atr_trail: "ATR trail"
};
export const exitWord = (x: unknown): string => { const s = str(x); return s ? EXIT_WORDS[s] ?? s.replace(/_/g, " ") : "—"; };
export const exitTone = (x: unknown): Tone => { const s = str(x); return s === "target" || s === "target_ext" ? "bull" : s === "stop" ? "bear" : s?.startsWith("lock") || s === "ext_lock" || s === "atr_trail" ? "ok" : "plain"; };

export type OpenRow = { id: string; side: Side | null; opened: string; rNow: number | null; lock: number; held: string };
export type ClosedRow = { id: string; side: Side | null; opened: string; closed: string; r: number | null; lock: number; exit: string | null; held: string };
/** How long a position was held: "45 min", "3 h 15 min", "2 d 4 h". */
export function holdText(min: unknown): string {
  if (!num(min) || min < 0) return "—";
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
  return `${Math.floor(m / 1440)} d${Math.floor((m % 1440) / 60) ? ` ${Math.floor((m % 1440) / 60)} h` : ""}`;
}

const rows = (x: unknown): Record<string, any>[] => (Array.isArray(x) ? x.map((y) => obj(y)).filter((y): y is Record<string, any> => !!y) : []);
const idOf = (x: Record<string, any>, i: number): string => str(x.id) ?? (num(x.id) ? String(x.id) : `#${i + 1}`);

export function openRows(d: unknown): OpenRow[] {
  return rows(obj(d)?.open).map((x, i) => ({ id: idOf(x, i), side: sideOf(x.side), opened: whenPair(x.opened_at), rNow: num(x.r) ? x.r : null, lock: lockStage(x.lock_stage), held: holdText(x.hold_minutes) }));
}
/** The closed positions, newest close first, at most `max`. */
export function closedRows(d: unknown, max = 50): ClosedRow[] {
  const list = rows(obj(d)?.closed).map((x, i) => ({ ms: Date.parse(String(x.closed_at ?? "")), row: { id: idOf(x, i), side: sideOf(x.side), opened: whenPair(x.opened_at), closed: whenPair(x.closed_at), r: num(x.r) ? x.r : null, lock: lockStage(x.lock_stage), exit: str(x.exit_reason), held: holdText(x.hold_minutes) } }));
  list.sort((a, b) => (Number.isFinite(b.ms) ? b.ms : 0) - (Number.isFinite(a.ms) ? a.ms : 0));
  return list.slice(0, max).map((x) => x.row);
}

/** The R curve: the running sum of the closed positions in the body (the latest `limit`), oldest close first. */
export function curveOf(d: unknown): number[] {
  const closed = rows(obj(d)?.closed).filter((x) => num(x.r)).map((x) => ({ ms: Date.parse(String(x.closed_at ?? "")), r: x.r as number }));
  closed.sort((a, b) => (Number.isFinite(a.ms) ? a.ms : 0) - (Number.isFinite(b.ms) ? b.ms : 0));
  let run = 0;
  return closed.map((x) => (run += x.r));
}

export type TotalTile = { key: string; label: string; value: string; tone: Tone };
/** The seven totals: trades, win%, E, PF, net R, max DD, longest losing run. */
/** The body's `win_pct`, a whole percentage 0..100 (null with no trades), as a share 0..1. */
export const winShare = (x: unknown): number | null => (!num(x) || x < 0 || x > 100 ? null : x / 100);
export function totalTiles(d: unknown, key: "totals" | "totals_cost_1x" = "totals"): TotalTile[] {
  const t = obj(obj(d)?.[key]);
  const n = (k: string) => (num(t?.[k]) ? (t![k] as number) : null);
  return [
    { key: "trades", label: "Trades", value: n("trades") == null ? "—" : String(Math.round(n("trades")!)), tone: "plain" },
    { key: "win_pct", label: "Win", value: pctText(winShare(n("win_pct"))), tone: "plain" },
    { key: "e", label: "E per trade", value: rText(n("e"), 3), tone: rTone(n("e")) },
    { key: "pf", label: "PF", value: pfText(n("pf")), tone: "plain" },
    { key: "net_r", label: "Net", value: rText(n("net_r"), 1), tone: rTone(n("net_r")) },
    { key: "max_dd_r", label: "Max DD", value: rAbs(n("max_dd_r")), tone: "plain" },
    { key: "longest_losing_run", label: "Longest losing run", value: n("longest_losing_run") == null ? "—" : String(Math.round(n("longest_losing_run")!)), tone: "plain" }
  ];
}
export const ledgerEmpty = (d: unknown): boolean => openRows(d).length === 0 && rows(obj(d)?.closed).length === 0;
/** The modelled cost ("1.5× spread") and the net at 1× beside it. */
export function costNote(d: unknown): string {
  const o = obj(d);
  const m = num(o?.cost_multiple) ? `${o!.cost_multiple}×` : "the modelled";
  // an experimental arm has no 1x arm beside it (its totals_cost_1x stays blank)
  const one = o?.experimental === true ? null : obj(o?.totals_cost_1x)?.net_r;
  return `At ${m} spread cost${num(one) ? ` · net at 1×: ${rText(one, 1)}` : ""}`;
}
/** How the closed positions ended, in the order of EXIT_WORDS, with their counts (zeros left out). */
export function exitCounts(d: unknown): { key: string; word: string; n: number; tone: Tone }[] {
  const e = obj(obj(d)?.exits);
  if (!e) return [];
  const keys = [...Object.keys(EXIT_WORDS), ...Object.keys(e).filter((k) => !(k in EXIT_WORDS)).sort()];
  return keys.filter((k) => num(e[k]) && e[k] > 0).map((k) => ({ key: k, word: exitWord(k), n: Math.round(e[k] as number), tone: exitTone(k) }));
}

// ---------------------------------------------------------------- vs Omega

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A week's Monday (ISO date, UTC) as "15 Dec". */
export function weekLabel(x: unknown): string {
  const s = str(x);
  const m = s ? /^(\d{4})-(\d{2})-(\d{2})/.exec(s) : null;
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : s ?? "—";
}
export type WeekRow = { week: string; label: string; athena: number | null; athena5: number | null; omega: number | null; baseline: number | null; trades: number | null } & Record<ExpArm, number | null>;
/** The weeks, oldest first. Athena is the variant of record (1 position); up to 5 is shown in the table only. */
export function weekRows(d: unknown): WeekRow[] {
  return rows(obj(d)?.weeks).map((w, i) => ({
    week: str(w.week) ?? `Week ${i + 1}`,
    label: weekLabel(w.week),
    athena: num(w.athena_1) ? w.athena_1 : null,
    athena5: num(w.athena_5) ? w.athena_5 : null,
    omega: num(w.omega) ? w.omega : null,
    baseline: num(w.baseline) ? w.baseline : null,
    trades: num(w.trades_1) ? w.trades_1 : null,
    momentum: num(w.momentum) ? w.momentum : null,
    atr_stop: num(w.atr_stop) ? w.atr_stop : null,
    momentum_atr: num(w.momentum_atr) ? w.momentum_atr : null
  })).sort((a, b) => a.week.localeCompare(b.week));
}
export const WEEK_SERIES = [
  { key: "athena", label: "Athena, 1 position", color: T.okFill },
  { key: "omega", label: "Omega realised", color: T.fg },
  { key: "baseline", label: "1H-only baseline", color: T.offFill }
] as const;
/** The experimental arms' weekly R sums over the weeks shown (null when no week has a value). */
export function expWeekTotals(w: WeekRow[]): Record<ExpArm, number | null> {
  const sum = (k: ExpArm) => { const v = w.map((x) => x[k]).filter(num); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  return { momentum: sum("momentum"), atr_stop: sum("atr_stop"), momentum_atr: sum("momentum_atr") };
}
export type ExpArmRow = { arm: ExpArm; label: string; tiles: TotalTile[] };
/** The compare body's experimental arms with their totals, in EXP_ARMS order; [] when the body has none. */
export function expArmRows(d: unknown): ExpArmRow[] {
  const arms = Array.isArray(obj(obj(d)?.experimental)?.arms) ? (obj(obj(d)!.experimental)!.arms as unknown[]) : [];
  return EXP_ARMS.flatMap((a) => {
    const t = arms.map(obj).find((x) => x && x.arm === a.arm);
    return t ? [{ arm: a.arm, label: a.label, tiles: totalTiles({ totals: t }) }] : [];
  });
}
/** Whether the compare body carries the experimental arms (block or weekly values). */
export const hasExperimental = (d: unknown, w: WeekRow[]): boolean => expArmRows(d).length > 0 || w.some((x) => EXP_ARMS.some((a) => x[a.arm] != null));

/** The series' totals over the weeks shown. */
export function weekTotals(w: WeekRow[]): Record<"athena" | "athena5" | "omega" | "baseline", number | null> {
  const sum = (k: "athena" | "athena5" | "omega" | "baseline") => { const v = w.map((x) => x[k]).filter(num); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  return { athena: sum("athena"), athena5: sum("athena5"), omega: sum("omega"), baseline: sum("baseline") };
}

export type GateRow = { key: string; label: string; value: string; need: string; met: boolean | null; progress: number | null };
/** The stage-1 gate's five rows; `met` null when the body has no value. */
export function gateRows(d: unknown): GateRow[] {
  const g = obj(obj(d)?.gate);
  const pair = (have: string, needKey: string, need: number) => ({
    have: num(g?.[have]) ? g![have] as number : null,
    need: num(g?.[needKey]) && g![needKey] > 0 ? g![needKey] as number : need
  });
  const weeks = pair("weeks_done", "weeks_needed", 8), resolved = pair("resolved_5", "resolved_needed", 100);
  const e = num(g?.e_1) ? g!.e_1 as number : null, lo = num(g?.e_1_lb95) ? g!.e_1_lb95 as number : null;
  const pf = num(g?.pf_1) ? g!.pf_1 as number : null, dd = num(g?.max_dd_1) ? Math.abs(g!.max_dd_1 as number) : null;
  const frac = (h: number | null, n: number) => (h == null ? null : Math.max(0, Math.min(1, h / n)));
  return [
    { key: "weeks", label: "Trading weeks", value: weeks.have == null ? "—" : String(weeks.have), need: `of ${weeks.need}`, met: weeks.have == null ? null : weeks.have >= weeks.need, progress: frac(weeks.have, weeks.need) },
    { key: "resolved", label: "Resolved trades, up to 5", value: resolved.have == null ? "—" : String(resolved.have), need: `of ${resolved.need}`, met: resolved.have == null ? null : resolved.have >= resolved.need, progress: frac(resolved.have, resolved.need) },
    { key: "e", label: "E per trade, 1 position", value: e == null ? "—" : `${rText(e, 3)} (95% low ${rText(lo, 3)})`, need: "lower bound > 0", met: lo == null ? null : lo > 0, progress: null },
    { key: "pf", label: "PF, 1 position", value: pfText(pf), need: "≥ 1.3", met: pf == null ? null : pf >= 1.3, progress: null },
    { key: "max_dd", label: "Max DD, 1 position", value: rAbs(dd), need: "≤ 8R", met: dd == null ? null : dd <= 8, progress: null }
  ];
}
/** Both counts reached: the gate can be read (the verdict is the owner's). */
export const gateReady = (d: unknown): boolean => obj(obj(d)?.gate)?.ready === true;
export const gateWord = (met: boolean | null): string => (met == null ? "Not yet" : met ? "Met" : "Not met");
export const gateTone = (met: boolean | null): Tone => (met == null ? "off" : met ? "ok" : "late");
