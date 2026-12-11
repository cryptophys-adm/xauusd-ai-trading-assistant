// War Room › Cockpit (owner 2026-12-11: "ok bangun, key levels cukup di chart saja"): the pure helpers of
// components/WarRoomCockpit.tsx. Instruments, not records: lamps, rings, dials, bars and the plan in R. No price: the
// chart is the only place a price is drawn; every level here is in R, a share, a lean or a time. Tones: pass, on and a
// positive R are ok (cyan), never green; green and red stay for ▲ long / ▼ short and bull / bear direction only; holds
// late amber, fault red, off grey. Every helper is null-safe: a missing read gives an "off" lamp or an empty list.
import { arr, num, obj, str } from "./intel";
import { bandSource, gmt7ClockOf, utcClockOf } from "./entryZone";
import { DEFAULT_LEAN_BAND, biasSplit, witnessBoard, type WitnessRow } from "./witnesses";
import { driftNote, effectiveOf, LOCK_MISSING, LOCK_OWNER, LOCK_READ_ONLY, LOCK_UNREAD, type Lamp, type LampTone, type RackRow } from "./algoCockpit";
import { optionsOf, switchesOf, valueText } from "./featureSwitches";
import type { Role } from "./access";

// ── Shared reads ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The quorum's lean band (src/decision-engine.mjs LEAN) of a decision, else the default. */
export const leanBandOf = (e: any): number => (num(e?.rules?.quorum_lean_band) ? e.rules.quorum_lean_band : DEFAULT_LEAN_BAND);
/** The side the guardrails are read for: the stance's, else the larger share's. */
export const leadOf = (e: any): "long" | "short" | null =>
  !obj(e) ? null : e.stance === "SELL" ? "short" : e.stance === "BUY" ? "long" : (e.quorum?.short_share ?? 0) > (e.quorum?.long_share ?? 0) ? "short" : "long";

const MS = (iso: unknown): number | null => { const t = typeof iso === "string" ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };
/** "14:00 UTC · 21:00 GMT+7", or "—". */
export const clockPair = (ms: number | null): string => (ms != null ? `${utcClockOf(ms)} UTC · ${gmt7ClockOf(ms)} GMT+7` : "—");

// ── The lamp rail ──────────────────────────────────────────────────────────────────────────────────────────────────

export type ModeLampState = { mode: string | null; pinned: boolean; auto: boolean | null };

/**
 * The rail over the chart: engine source, the bar close the decision read, the trading mode (auto or pinned), market,
 * session and event risk with the next release's countdown. `next` is the next high-impact USD event and `cd` its
 * countdown (components/NextEventCard.tsx nextEventOf and countdown).
 */
export function railOf({ e, s, cal, next, cd, mode, now }: { e: any; s: any; cal: any; next: any; cd: string | null; mode: ModeLampState | null; now: number }): Lamp[] {
  const bar = MS(e?.bar_close);
  const ageMin = bar != null ? (now - bar) / 60_000 : null;
  const session = obj(e?.context?.market?.session);
  const open = typeof session?.market_open === "boolean" ? session.market_open : marketOpenAt(now);
  const active = arr(session?.active).filter((x): x is string => typeof x === "string");
  const risk = arr(cal?.risk?.active).length > 0;
  const nextMs = MS(next?.time);
  const m = mode?.mode ?? str(e?.trading_mode);
  const modeWord = mode?.pinned ? "server pin" : mode?.auto === true ? "auto" : mode?.auto === false ? "pinned" : null;
  return [
    obj(e)
      ? { key: "engine", label: "Engine", value: e.source === "council" ? "council" : "fallback", tone: e.source === "council" ? "ok" : "late", title: e.source === "council" ? "The AI council decided within the guardrails" : "The deterministic fallback decided (the council did not answer)" }
      : obj(s)
        ? { key: "engine", label: "Engine", value: "strategy", tone: "off", title: "Decision Engine off: the strategy engine's view, advisory only" }
        : { key: "engine", label: "Engine", value: "—", tone: "off", title: "No decision read" },
    { key: "bar", label: "15m close", value: clockPair(bar), tone: ageMin == null ? "off" : ageMin <= 35 ? "ok" : "late",
      title: bar != null ? `The closed 15m bar the decision read${num(e?.latency_seconds) ? `; decided in ${e.latency_seconds} s` : ""}` : "No decision bar" },
    m ? { key: "mode", label: "Mode", value: modeWord ? `${m} · ${modeWord}` : m, tone: mode?.pinned ? "late" : "ok", title: mode?.pinned ? "Pinned by the server (TRADING_MODE)" : mode?.auto ? "The selector and its council choose the mode" : "The trading mode of the next 15m decision" }
      : { key: "mode", label: "Mode", value: "—", tone: "off", title: "Trading mode not read" },
    { key: "market", label: "Market", value: open ? "open" : "closed", tone: open ? "ok" : "off", title: "XAUUSD trades Sunday 22:00 to Friday 22:00 UTC" },
    { key: "session", label: "Session", value: !open ? "—" : active.length ? active.join(" + ") : session ? "between" : "—", tone: open && active.length ? "ok" : "off",
      title: session?.liquidity ? `${session.liquidity} liquidity` : "Sessions the council read" },
    { key: "event", label: "Event risk", value: risk ? (cd ? `on · ${cd}` : "on") : cd ? `clear · ${cd}` : cal ? "clear" : "—", tone: risk ? "late" : cal ? "ok" : "off",
      title: next ? `${str(next.title) ?? "next release"} · ${clockPair(nextMs)}` : cal ? "No high-impact USD event ahead" : "Calendar not read" },
  ];
}

/** XAUUSD trades from Sunday 22:00 to Friday 22:00 UTC (the Decision Engine's market_open guardrail). */
export function marketOpenAt(ms: number): boolean {
  const d = new Date(ms), day = d.getUTCDay(), h = d.getUTCHours();
  return !(day === 6 || (day === 5 && h >= 22) || (day === 0 && h < 22));
}

// ── Decision ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type DecisionView = {
  word: "BUY" | "SELL" | "WAIT" | string; dir: 1 | -1 | 0; confidence: number | null; floor: number | null; source: string;
  guards: { pass: number; total: number }; m5: { word: string; tone: LampTone };
};
/** The decision: its word and direction, confidence against its floor, its source, the lead side's guardrails and the 5m trigger. */
export function decisionOf(e: any, s: any): DecisionView {
  const word = str(e?.stance) ?? str(s?.decision) ?? "WAIT";
  const dir = word === "BUY" ? 1 : word === "SELL" ? -1 : 0;
  const conf = num(e?.confidence) ? e.confidence : num(s?.confidence) ? s.confidence : null;
  const lead = leadOf(e);
  const checks = arr((lead === "short" ? e?.guardrails?.short : e?.guardrails?.long)?.checks).filter(obj);
  const m5 = obj(e?.context?.m5_trigger);
  const m5w = !obj(e) ? { word: "—", tone: "off" as LampTone }
    : !m5 ? { word: "no fresh bar", tone: "off" as LampTone }
    : m5.buy_confirmed || m5.sell_confirmed ? { word: `${m5.buy_confirmed ? "buy" : "sell"} confirmed${m5.verified ? "" : " · unverified"}`, tone: (m5.verified ? "ok" : "late") as LampTone }
    : { word: "waiting", tone: "off" as LampTone };
  return {
    word, dir, confidence: conf, floor: num(e?.rules?.min_confidence) ? e.rules.min_confidence : null,
    source: obj(e) ? (e.source === "council" ? "council" : "fallback") : obj(s) ? "strategy" : "—",
    guards: { pass: checks.filter((c) => c.pass === true).length, total: checks.length }, m5: m5w,
  };
}

// ── Quorum ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type QuorumView = { score: number | null; band: number; long: number | null; short: number | null; need: number | null; met: boolean | null };
export function quorumOf(e: any): QuorumView {
  const q = obj(e?.quorum);
  const need = num(q?.share_needed_above) ? q.share_needed_above : num(q?.quorum_min) ? q.quorum_min : num(e?.rules?.quorum_min) ? e.rules.quorum_min : null;
  return {
    score: num(q?.score) ? Math.max(-1, Math.min(1, q.score)) : null, band: leanBandOf(e),
    long: num(q?.long_share) ? q.long_share : null, short: num(q?.short_share) ? q.short_share : null, need,
    met: typeof q?.met === "boolean" ? q.met : null,
  };
}
/** A diverging dial: −1 left, +1 right, 0 straight up. The needle's end on a half circle of radius r around (cx, cy). */
export function dialPoint(v: number, cx: number, cy: number, r: number): { x: number; y: number } {
  const a = Math.PI * (1 - (Math.max(-1, Math.min(1, v)) + 1) / 2);
  const f = (k: number) => Math.round(k * 100) / 100;
  return { x: f(cx + r * Math.cos(a)), y: f(cy - r * Math.sin(a)) };
}
/** The arc between two leans on the dial (the lean band, or the lit part from 0 to the score). */
export function dialArc(from: number, to: number, cx: number, cy: number, r: number): string {
  const a = dialPoint(Math.min(from, to), cx, cy, r), b = dialPoint(Math.max(from, to), cx, cy, r);
  return `M ${a.x} ${a.y} A ${r} ${r} 0 0 1 ${b.x} ${b.y}`;
}

// ── Guardrails ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const GUARD_CODE: Record<string, string> = {
  market_open: "MKT", fresh: "FRS", quorum: "QRM", confirmation: "5M", no_veto: "VET", levels: "LVL", reward: "RWD", room: "ROOM", confidence: "CNF",
};
export type GuardLamp = { id: string; code: string; pass: boolean; tone: LampTone; title: string };
/** The lead side's checks as lamps: a hold lit amber, a pass dim cyan; the title is the check's own detail. */
export function guardLampsOf(e: any): { side: "BUY" | "SELL" | null; allowed: boolean | null; lamps: GuardLamp[] } {
  const lead = leadOf(e);
  const g = obj(lead === "short" ? e?.guardrails?.short : e?.guardrails?.long);
  const lamps = arr(g?.checks).filter((c) => obj(c) && str(c.id)).map((c) => ({
    id: c.id, code: GUARD_CODE[c.id] ?? String(c.id).slice(0, 4).toUpperCase(), pass: c.pass === true,
    tone: (c.pass === true ? "ok" : "late") as LampTone, title: `${String(c.id).replace(/_/g, " ")}: ${str(c.detail) ?? (c.pass ? "passes" : "holds")}`,
  }));
  return { side: lead === "short" ? "SELL" : lead === "long" ? "BUY" : null, allowed: typeof g?.allowed === "boolean" ? g.allowed : null, lamps };
}

// ── Witnesses ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type WitnessBar = WitnessRow & { voting: boolean; thick: number };
/** One bar per witness: the voting ones by weight, then the context ones faded. Thickness 3..10 px by weight. */
export function witnessBarsOf(e: any): { split: ReturnType<typeof biasSplit>; rows: WitnessBar[] } {
  const band = leanBandOf(e);
  const board = witnessBoard(e?.witnesses, band);
  const max = Math.max(0, ...[...board.counting, ...board.context].map((r) => r.weight ?? 0));
  const thick = (w: number | null) => (w == null || max <= 0 ? 3 : Math.round(3 + 7 * Math.max(0, w) / max));
  return {
    split: biasSplit(e?.witnesses, band),
    rows: [...board.counting.map((r) => ({ ...r, voting: true, thick: thick(r.weight) })), ...board.context.map((r) => ({ ...r, voting: false, thick: thick(r.weight) }))],
  };
}

// ── Rooms ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const ROOM_TFS = [["D1", "D1", null], ["H4", "4H", "h4"], ["H1", "1H", "h1"], ["M15", "15m", "m15"]] as const;
export type RoomRing = { key: string; tf: string; lean: number | null; pct: number; dir: 1 | -1 | 0; decision: string | null; trend: string | null; label: string | null; stale: boolean };
/** The four rooms as rings (their lean's size, or confidence when the witness carries one) with the swing structure. */
export function roomsOf(e: any): RoomRing[] {
  const band = leanBandOf(e);
  const ws = arr(e?.witnesses);
  return ROOM_TFS.map(([key, tf, sk]) => {
    const w = ws.find((x) => obj(x) && x.key === key);
    const lean = num(w?.lean) ? w.lean : null;
    const st = sk ? obj(e?.structure?.[sk]) : null;
    return {
      key, tf, lean, pct: num(w?.confidence) ? w.confidence : lean != null ? Math.min(1, Math.abs(lean)) : 0,
      dir: lean == null || Math.abs(lean) < band ? 0 : lean > 0 ? 1 : -1, decision: str(w?.decision), trend: str(st?.trend), label: str(st?.label), stale: w?.stale === true || w?.available === false,
    };
  });
}
export const TREND_GLYPH: Record<string, string> = { up: "▲", down: "▼", contracting: "◇", expanding: "◆" };

// ── Plan in R ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type PlanR = {
  side: "BUY" | "SELL"; source: "engine" | "plan";
  zone: { lo: number; hi: number } | null; sl: -1; tp1: number | null; tp2: number | null; now: number | null; minR: number | null;
};
const r2 = (x: number) => Math.round(x * 100) / 100;
/**
 * The plan in R, computed here from the engine's trade (or the strategy plan with the engine off): entry 0, the stop
 * −1R, each target and the entry zone's edges in R of the entry-to-stop risk, signed so that profit is positive for
 * either side. `now` is the strategy's last price in R when it has one. Null: no plan (WAIT, or no usable entry/stop).
 */
export function planROf(e: any, s: any): PlanR | null {
  const b = bandSource({ engine: e, strategy: s });
  const p = obj(b.plan);
  if (!p || !b.side || !num(p.entry) || !num(p.stop)) return null;
  const risk = Math.abs(p.entry - p.stop);
  if (!(risk > 0)) return null;
  const sign = b.side === "BUY" ? 1 : -1;
  const R = (x: unknown) => (num(x) ? r2(((x - p.entry) / risk) * sign) : null);
  const lo = b.zone ? R(b.zone.low) : null, hi = b.zone ? R(b.zone.high) : null;
  const price = num(s?.price) ? s.price : num(e?.strategy?.price) ? e.strategy.price : null;
  return {
    side: b.side, source: b.source,
    zone: lo != null && hi != null ? { lo: Math.min(lo, hi), hi: Math.max(lo, hi) } : null,
    sl: -1, tp1: R(p.tp1), tp2: R(p.tp2), now: R(price), minR: num(e?.rules?.min_rrr) ? e.rules.min_rrr : num(s?.min_rrr) ? s.min_rrr : null,
  };
}
/** The tape's scale: x of an R value between −1.4R and the farther target (at least 3R), in a width. */
export function rScale(plan: PlanR, w: number, pad = 14): (r: number) => number {
  const hi = Math.max(3, plan.tp2 ?? 0, plan.tp1 ?? 0, plan.now ?? 0) + 0.3;
  const lo = Math.min(-1.4, (plan.now ?? 0) - 0.2);
  return (r: number) => Math.round((pad + ((r - lo) / (hi - lo)) * (w - 2 * pad)) * 10) / 10;
}
export const rWord = (r: number | null): string => (r == null ? "—" : `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(2)}R`);

// ── Sentiment ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type SentimentView = { mix: { bullish: number; neutral: number; bearish: number } | null; drivers: { key: string; label: string; pct: number | null }[]; link: string | null };
/** The news 24h mix (the council's read, else News Daily's counts) and the drivers' 24h change in %. */
export function sentimentOf(e: any, news: any): SentimentView {
  const h = obj(e?.context?.market?.sentiment?.headlines) ?? obj(news?.counts);
  const n = (x: unknown) => (num(x) ? Math.max(0, x) : 0);
  const ch = obj(e?.context?.market?.macro_drivers?.change_24h_percent);
  return {
    mix: h ? { bullish: n(h.bullish), neutral: n(h.neutral), bearish: n(h.bearish) } : null,
    drivers: [["gold", "Gold"], ["dollar", "DXY"], ["oil", "Oil"]].map(([key, label]) => ({ key, label, pct: num(ch?.[key]) ? ch![key] : null })),
    link: str(e?.context?.market?.macro_drivers?.gold_dollar_link),
  };
}

// ── The plan switches ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The plan switches the cockpit drives (the AI Worker's switch registry, group "plans"): the two the owner approved with the
 * mockup, and the three the Orchestrator added on 2026-12-11 (they left System › Master Switch with the Master Switch PR).
 */
export const WR_SWITCH_KEYS = ["ENTRY_ZONE_MODE", "LIMIT_SIGNAL_MODE", "LIMIT_RR_MODE", "LIMIT_TP_MAX_R", "TREND_CONTINUATION_MODE"] as const;
type WrKey = (typeof WR_SWITCH_KEYS)[number];
const MODE3 = ["off", "record", "on"];
const WR_OPTIONS: Record<WrKey, string[]> = { ENTRY_ZONE_MODE: ["edge", "on", "off"], LIMIT_SIGNAL_MODE: MODE3, LIMIT_RR_MODE: MODE3, LIMIT_TP_MAX_R: [], TREND_CONTINUATION_MODE: MODE3 };
const WR_LABEL: Record<WrKey, string> = {
  ENTRY_ZONE_MODE: "Entry zone", LIMIT_SIGNAL_MODE: "Limit signal life and 5m confirmation", LIMIT_RR_MODE: "Limit target: swing/intraday, at least 1R",
  LIMIT_TP_MAX_R: "Limit target max (R)", TREND_CONTINUATION_MODE: "Trend continuation of a left-behind limit",
};
/** A number row (its values every step as text): a stepper, not a segmented control of every step. */
const STEPPED = new Set<string>(["LIMIT_TP_MAX_R"]);
export const LOCK_VIEWER = "owner only";

/**
 * The cockpit's switch rows from the switch store's GET (SwitchRack's read, null while unread). A row is live only when the
 * payload has it, the payload's viewer can control, the row is not read only, and the role read is the owner's
 * (lib/access useRole); otherwise it is drawn locked with its reason. The switch shows the effective value.
 */
export function warRoomRackOf(fs: unknown, e: any, role: Role): { read: boolean; canControl: boolean; rows: RackRow[] } {
  const sw = switchesOf(fs);
  const read = obj(fs) != null && Array.isArray((fs as any).switches);
  const raws = arr((fs as any)?.switches);
  const owner = role === "owner";
  const rows = WR_SWITCH_KEYS.map((key): RackRow => {
    const row = sw.rows.find((r) => r.key === key) ?? null;
    const live = row != null && sw.canControl && !row.read_only && owner;
    const lock = !read ? LOCK_UNREAD : row == null ? LOCK_MISSING : !sw.canControl ? LOCK_OWNER : row.read_only ? LOCK_READ_ONLY : !owner ? LOCK_VIEWER : null;
    const fallback = key === "ENTRY_ZONE_MODE" ? str(e?.entry_zone_mode) ?? "—" : "—";
    const value = row ? valueText(row.value) : fallback;
    const effective = row ? effectiveOf(raws.find((x) => x?.key === key)) ?? value : value;
    const allowed = row ? optionsOf(row) : WR_OPTIONS[key];
    const options = [...WR_OPTIONS[key].filter((o) => allowed.includes(o)), ...allowed.filter((o) => !WR_OPTIONS[key].includes(o))];
    return { key, label: row?.label ?? WR_LABEL[key], row, live, lock, kind: STEPPED.has(key) ? "stepper" : "segmented", value, effective, note: driftNote(value, effective), options, surfaces: [] };
  });
  return { read, canControl: sw.canControl, rows };
}
