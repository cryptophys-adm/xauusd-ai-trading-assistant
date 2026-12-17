// Athena (owner 2026-12-17: "menu Athena setelah Execution, owner only, 3 halaman"): the cloud record of Nexus Local
// (RFC #1064, NL-1 and NL-2). Pure helpers for its three pages (pages/Athena.tsx): Live Reading, Paper Ledger and
// vs Omega. Record only: no order is sent and no decision reads Athena. Everything is in R; no price, level or account
// figure is read from a body or written to the page, whatever the body carries.
import { num, obj, str } from "./intel";
import { whenPair } from "./algoLabs";
import { T, type Tone } from "./tokens";

// ---------------------------------------------------------------- reads (GET only, the three Athena endpoints)

/**
 * The pages' reads, GET only, through the Nexus /api/* proxy to the AI Worker. The ledger has two variants: 1 position
 * (the variant of record, owner NL-D4) and up to 5. Nothing else is read on these pages.
 */
export const ATHENA_READS = {
  reading: { path: "/api/athena/reading", everyMs: 60_000, chart: false },
  ledger1: { path: "/api/athena/ledger?variant=1", everyMs: 120_000, chart: false },
  ledger5: { path: "/api/athena/ledger?variant=5", everyMs: 120_000, chart: false },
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
export const LOCK_HINT = "The lock ladder: at +0.13R the stop moves to +0.02R (lock 1), at +0.33R to +0.13R (lock 2), at +0.67R to +0.42R (lock 3). A stop is never widened.";
export const VARIANT_HINT = "1 position is the variant of record (owner decision NL-D4). Up to 5 positions on one side is logged beside it.";
export const GATE_HINT = "Stage 1 gate (RFC #1064, owner NL-D2): 8 trading weeks and 100 resolved paper trades, whichever is later. Then E with its bootstrap lower bound above 0, PF at least 1.3, and max drawdown within 8R for 1 position.";
export const BASELINE_HINT = "The 1H-only baseline: the same hours, stop, target and locks, entered on the 1H trend alone.";

/** The four timeframes, highest first, with their body keys. */
export const ATHENA_TFS = [["d1", "D1"], ["h4", "4H"], ["h1", "1H"], ["m15", "15m"]] as const;
export type AthenaTf = (typeof ATHENA_TFS)[number][0];
export const DEFAULT_MARK = 0.15;
export const DEFAULT_HOURS = { from: "07:00", to: "20:00" } as const;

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
 * (null with no side or no reading); the page's tick beside a bar, never a second verdict on the rule (`entry_ok` is).
 */
export function trendRows(d: unknown): TrendRow[] {
  const o = obj(d);
  const r = obj(o?.readings);
  const side = sideOf(o?.side);
  const mark = markOf(d);
  return ATHENA_TFS.map(([tf, label]) => {
    const row = obj(r?.[tf]);
    const lean = clampLean(row?.lean);
    const cloud = clampLean(row?.cloud);
    const passes = lean == null || !side ? null : side === "long" ? lean >= mark : lean <= -mark;
    return { tf, label, lean, cloud, passes };
  });
}

/** Whether the entry rule holds now, as the body says (null when it does not say). */
export const entryOk = (d: unknown): boolean | null => (typeof obj(d)?.entry_ok === "boolean" ? (obj(d)!.entry_ok as boolean) : null);

/** The trading-hours window: the body's, else 07:00–20:00 UTC; with the same window in GMT+7 and whether it is open. */
export function hoursOf(d: unknown): { from: string; to: string; gmt7: string; open: boolean | null } {
  const h = obj(obj(d)?.hours);
  const hhmm = (x: unknown, dflt: string) => (typeof x === "string" && /^\d{2}:\d{2}$/.test(x) ? x : dflt);
  const from = hhmm(h?.from, DEFAULT_HOURS.from), to = hhmm(h?.to, DEFAULT_HOURS.to);
  const plus7 = (t: string) => { const [a, b] = t.split(":").map(Number); return `${String((a + 7) % 24).padStart(2, "0")}:${String(b).padStart(2, "0")}`; };
  const open = obj(d)?.in_hours;
  return { from, to, gmt7: `${plus7(from)}–${plus7(to)}`, open: typeof open === "boolean" ? open : null };
}

export type DecisionRow = { at: string; side: Side | null; entryOk: boolean | null; inHours: boolean | null; opened: boolean; note: string | null };
/** The recent decisions, newest first, at most `max`. */
export function decisionRows(d: unknown, max = 12): DecisionRow[] {
  const list = obj(d)?.decisions;
  if (!Array.isArray(list)) return [];
  const rows = list.map((x) => obj(x)).filter((x): x is Record<string, any> => !!x).map((x) => ({
    at: whenPair(x.at),
    ms: Date.parse(String(x.at ?? "")),
    side: sideOf(x.side),
    entryOk: typeof x.entry_ok === "boolean" ? x.entry_ok : null,
    inHours: typeof x.in_hours === "boolean" ? x.in_hours : null,
    opened: x.opened === true,
    note: str(x.note)
  }));
  rows.sort((a, b) => (Number.isFinite(b.ms) ? b.ms : 0) - (Number.isFinite(a.ms) ? a.ms : 0));
  return rows.slice(0, max).map(({ ms: _ms, ...r }) => r);
}
export const barCloseText = (d: unknown): string => whenPair(obj(d)?.bar_close);

// ---------------------------------------------------------------- Paper Ledger

export type Variant = 1 | 5;
export const VARIANTS: [Variant, string][] = [[1, "1 position"], [5, "Up to 5"]];
export const variantRead = (v: Variant): AthenaRead => (v === 5 ? "ledger5" : "ledger1");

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
  opposite: "Opposite plan", day_limit: "Day limit"
};
export const exitWord = (x: unknown): string => { const s = str(x); return s ? EXIT_WORDS[s] ?? s.replace(/_/g, " ") : "—"; };
export const exitTone = (x: unknown): Tone => { const s = str(x); return s === "target" ? "bull" : s === "stop" ? "bear" : s?.startsWith("lock") ? "ok" : "plain"; };

export type OpenRow = { id: string; side: Side | null; opened: string; rNow: number | null; lock: number };
export type ClosedRow = { id: string; side: Side | null; opened: string; closed: string; r: number | null; lock: number; exit: string | null };

const rows = (x: unknown): Record<string, any>[] => (Array.isArray(x) ? x.map((y) => obj(y)).filter((y): y is Record<string, any> => !!y) : []);
const idOf = (x: Record<string, any>, i: number): string => str(x.id) ?? (num(x.id) ? String(x.id) : `#${i + 1}`);

export function openRows(d: unknown): OpenRow[] {
  return rows(obj(d)?.open).map((x, i) => ({ id: idOf(x, i), side: sideOf(x.side), opened: whenPair(x.opened_at), rNow: num(x.r_now) ? x.r_now : null, lock: lockStage(x.lock) }));
}
/** The closed positions, newest close first, at most `max`. */
export function closedRows(d: unknown, max = 50): ClosedRow[] {
  const list = rows(obj(d)?.closed).map((x, i) => ({ ms: Date.parse(String(x.closed_at ?? "")), row: { id: idOf(x, i), side: sideOf(x.side), opened: whenPair(x.opened_at), closed: whenPair(x.closed_at), r: num(x.r) ? x.r : null, lock: lockStage(x.lock), exit: str(x.exit) } }));
  list.sort((a, b) => (Number.isFinite(b.ms) ? b.ms : 0) - (Number.isFinite(a.ms) ? a.ms : 0));
  return list.slice(0, max).map((x) => x.row);
}

/** The R curve: the body's points in time order, else the closed trades' running sum. */
export function curveOf(d: unknown): number[] {
  const c = rows(obj(d)?.curve).filter((p) => num(p.r)).map((p) => ({ ms: Date.parse(String(p.at ?? "")), r: p.r as number }));
  if (c.length) return c.sort((a, b) => (Number.isFinite(a.ms) ? a.ms : 0) - (Number.isFinite(b.ms) ? b.ms : 0)).map((p) => p.r);
  const closed = rows(obj(d)?.closed).filter((x) => num(x.r)).map((x) => ({ ms: Date.parse(String(x.closed_at ?? "")), r: x.r as number }));
  closed.sort((a, b) => (Number.isFinite(a.ms) ? a.ms : 0) - (Number.isFinite(b.ms) ? b.ms : 0));
  let run = 0;
  return closed.map((x) => (run += x.r));
}

export type TotalTile = { key: string; label: string; value: string; tone: Tone };
/** The seven totals: trades, win%, E, PF, net R, max DD, longest losing run. */
export function totalTiles(d: unknown): TotalTile[] {
  const t = obj(obj(d)?.totals);
  const n = (k: string) => (num(t?.[k]) ? (t![k] as number) : null);
  return [
    { key: "trades", label: "Trades", value: n("trades") == null ? "—" : String(Math.round(n("trades")!)), tone: "plain" },
    { key: "win_rate", label: "Win", value: pctText(n("win_rate")), tone: "plain" },
    { key: "e", label: "E per trade", value: rText(n("e"), 3), tone: rTone(n("e")) },
    { key: "pf", label: "PF", value: pfText(n("pf")), tone: "plain" },
    { key: "net_r", label: "Net", value: rText(n("net_r"), 1), tone: rTone(n("net_r")) },
    { key: "max_dd_r", label: "Max DD", value: rAbs(n("max_dd_r")), tone: "plain" },
    { key: "longest_losing_run", label: "Longest losing run", value: n("longest_losing_run") == null ? "—" : String(Math.round(n("longest_losing_run")!)), tone: "plain" }
  ];
}
export const ledgerEmpty = (d: unknown): boolean => openRows(d).length === 0 && rows(obj(d)?.closed).length === 0;

// ---------------------------------------------------------------- vs Omega

export type WeekRow = { week: string; athena: number | null; omega: number | null; baseline: number | null };
/** The weeks, oldest first. */
export function weekRows(d: unknown): WeekRow[] {
  return rows(obj(d)?.weeks).map((w, i) => ({
    week: str(w.week) ?? `Week ${i + 1}`,
    athena: num(w.athena_r) ? w.athena_r : null,
    omega: num(w.omega_r) ? w.omega_r : null,
    baseline: num(w.baseline_r) ? w.baseline_r : null
  })).sort((a, b) => a.week.localeCompare(b.week));
}
export const WEEK_SERIES = [
  { key: "athena", label: "Athena", color: T.okFill },
  { key: "omega", label: "Omega realised", color: T.fg },
  { key: "baseline", label: "1H-only baseline", color: T.offFill }
] as const;
/** The series' totals over the weeks shown. */
export function weekTotals(w: WeekRow[]): Record<"athena" | "omega" | "baseline", number | null> {
  const sum = (k: "athena" | "omega" | "baseline") => { const v = w.map((x) => x[k]).filter(num); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  return { athena: sum("athena"), omega: sum("omega"), baseline: sum("baseline") };
}

export type GateRow = { key: string; label: string; value: string; need: string; met: boolean | null; progress: number | null };
/** The stage-1 gate's five rows; `met` null when the body has no value. */
export function gateRows(d: unknown): GateRow[] {
  const g = obj(obj(d)?.gate);
  const pair = (k: string, need: number) => {
    const p = obj(g?.[k]);
    const have = num(p?.have) ? p!.have as number : null;
    const n = num(p?.need) && p!.need > 0 ? p!.need as number : need;
    return { have, need: n };
  };
  const weeks = pair("weeks", 8), resolved = pair("resolved", 100);
  const e = num(g?.e) ? g!.e as number : null, lo = num(g?.e_lower) ? g!.e_lower as number : null;
  const pf = num(g?.pf) ? g!.pf as number : null, dd = num(g?.max_dd_r) ? Math.abs(g!.max_dd_r as number) : null;
  const frac = (h: number | null, n: number) => (h == null ? null : Math.max(0, Math.min(1, h / n)));
  return [
    { key: "weeks", label: "Trading weeks", value: weeks.have == null ? "—" : String(weeks.have), need: `of ${weeks.need}`, met: weeks.have == null ? null : weeks.have >= weeks.need, progress: frac(weeks.have, weeks.need) },
    { key: "resolved", label: "Resolved trades", value: resolved.have == null ? "—" : String(resolved.have), need: `of ${resolved.need}`, met: resolved.have == null ? null : resolved.have >= resolved.need, progress: frac(resolved.have, resolved.need) },
    { key: "e", label: "E per trade", value: e == null ? "—" : `${rText(e, 3)} (low ${rText(lo, 3)})`, need: "lower bound > 0", met: lo == null ? null : lo > 0, progress: null },
    { key: "pf", label: "PF", value: pfText(pf), need: "≥ 1.3", met: pf == null ? null : pf >= 1.3, progress: null },
    { key: "max_dd", label: "Max DD, 1 position", value: rAbs(dd), need: "≤ 8R", met: dd == null ? null : dd <= 8, progress: null }
  ];
}
export const gateWord = (met: boolean | null): string => (met == null ? "Not yet" : met ? "Met" : "Not met");
export const gateTone = (met: boolean | null): Tone => (met == null ? "off" : met ? "ok" : "late");
