// Technical › Algo Labs (the owner-approved redesign, mockup 2, 2026-12-10): the pure view helpers of GET /api/algo-labs.
// The page shows no price outside the 5m chart's own axis: every level is in R (the trade's own risk), in 5m ATR from the
// reference bar, or a tick age. R is a result, not a direction: above 0 it reads in the ok tone (cyan), below 0 in the
// fault tone (red), never bull green. Green and red stay for ▲ long / ▼ short and bull / bear structure only.
import { arr, num, obj, str } from "./intel";
import { utcClockOf, gmt7ClockOf } from "./entryZone";
import { rText } from "./pmShadow";
import type { Tone } from "./tokens";

export { rText };

/** The tone of an R result: ok above 0, fault below, plain at 0 or unknown. Never "bull" or "bear". */
export function rTone(r: unknown): Tone {
  return num(r) && r > 0.0049 ? "ok" : num(r) && r < -0.0049 ? "fault" : "plain";
}
/** The text class of an R result (the rTone's text colour; 0 and unknown in the muted body colour). */
export function rClass(r: unknown): string {
  const t = rTone(r);
  return t === "ok" ? "text-ok" : t === "fault" ? "text-fault" : "text-fg-2";
}

/**
 * A profit factor in words: summarizePaperTrades and rCurveStats give 99 for wins with no loss and null with neither.
 * 99 reads "no losses", null "—, no trades", else two decimals.
 */
export function pfText(pf: unknown): string {
  if (!num(pf)) return "—, no trades";
  if (pf >= 99) return "no losses";
  return pf.toFixed(2);
}

/** "1.3 ATR", "—". */
export const atrText = (x: unknown, digits = 1): string => (num(x) ? `${Math.abs(x).toFixed(digits)} ATR` : "—");
/** An order block's or a target's distance from price in ATR (0 inside, + above, − below): "0.6 ATR below", "inside". */
export function distText(d: unknown): string {
  if (!num(d)) return "—";
  if (d === 0) return "inside";
  return `${Math.abs(d).toFixed(1)} ATR ${d > 0 ? "above" : "below"}`;
}
/** "48%" from a 0..1 share or a 0..100 percent (pd_pct), "—". */
export const pctText = (x: unknown, scale: 1 | 100 = 100): string => (num(x) ? `${Math.round(scale === 1 ? x * 100 : x)}%` : "—");
/** "+0.96R" with a plain sign for an R level (TP1 2.14R reads without a +). */
export const levelR = (x: unknown): string => (num(x) ? `${x < 0 ? "−" : ""}${Math.abs(x).toFixed(2)}R` : "—");
/** A seconds age: "20 s", "4 min", "2 h". */
export function ageText(s: unknown): string {
  if (!num(s) || s < 0) return "—";
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "9 Dec 09:55 UTC · 16:55 GMT+7", with the GMT+7 day only when it differs. */
export function whenPair(iso: unknown): string {
  const ms = Date.parse(String(iso ?? ""));
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const u = new Date(ms), g = new Date(ms + 7 * 3_600_000);
  const gDay = g.getUTCDate() !== u.getUTCDate() ? `${g.getUTCDate()} ${MONTHS[g.getUTCMonth()]} ` : "";
  return `${u.getUTCDate()} ${MONTHS[u.getUTCMonth()]} ${utcClockOf(ms)} UTC · ${gDay}${gmt7ClockOf(ms)} GMT+7`;
}
/** "9 Dec 09:55 UTC" alone, for a compact row. */
export function whenUtc(iso: unknown): string {
  const ms = Date.parse(String(iso ?? ""));
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const u = new Date(ms);
  return `${u.getUTCDate()} ${MONTHS[u.getUTCMonth()]} ${utcClockOf(ms)} UTC`;
}

/** The four order-block volume cells, in the server's order, in sentence case. */
export const PATTERNS: Record<string, { label: string; short: string; subtitle: string; dir: 1 | -1 }> = {
  support_confluence: { label: "Support confluence", short: "Support", subtitle: "Buy dominant · price holds a bullish OB", dir: 1 },
  resistance_confluence: { label: "Resistance confluence", short: "Resistance", subtitle: "Sell dominant · price rejects a bearish OB", dir: -1 },
  bearish_divergence: { label: "Bearish divergence", short: "Bear div", subtitle: "Buy dominant · broken down (trapped buyers)", dir: -1 },
  bullish_divergence: { label: "Bullish divergence", short: "Bull div", subtitle: "Sell dominant · broken up (trapped sellers)", dir: 1 },
};
export const PATTERN_KEYS = Object.keys(PATTERNS);
export const SESSIONS = ["Asia", "London", "London/NY Overlap", "New York PM"] as const;
export const sessionShort = (s: unknown): string => (s === "London/NY Overlap" ? "Overlap" : str(s) ?? "—");

/** The seven checks in plain words, by the server's id (formatValidators); the server's own label stays in the hint. */
export const CHECK_WORD: Record<string, string> = {
  liquidity: "Liquidity",
  amd: "AMD phase",
  trend: "Trend strength",
  harmonic: "Harmonic",
  orb_classic: "Opening range",
  chart_pattern: "Chart pattern",
  price_projection: "Price projection",
};
/** A check's status: its word and tone. A boost is the ok tone: a check passing strongly is no direction. */
export const CHECK_STATUS: Record<string, { word: string; tone: Tone }> = {
  boost: { word: "boost", tone: "ok" },
  pass: { word: "pass", tone: "ok" },
  caution: { word: "caution", tone: "late" },
  block: { word: "block", tone: "fault" },
  advisory_off: { word: "off", tone: "off" },
  neutral: { word: "not read", tone: "plain" },
};
export const checkStatus = (s: unknown) => CHECK_STATUS[str(s) ?? "neutral"] ?? CHECK_STATUS.neutral;

/** The checks' one-line verdict: "No block" or "Blocked by Liquidity", then the counts. */
export function checksVerdict(validators: unknown): { head: string; tone: Tone; counts: string } {
  const list = arr(validators);
  const count = (s: string) => list.filter((v) => v?.status === s).length;
  const blocked = list.filter((v) => v?.status === "block").map((v) => CHECK_WORD[v?.id] ?? str(v?.label) ?? "a check");
  const parts = [["boost", "boost"], ["pass", "pass"], ["caution", "caution"], ["advisory_off", "off"], ["neutral", "not read"]]
    .map(([k, w]) => [count(k), w] as const)
    .filter(([n]) => n > 0)
    .map(([n, w]) => `${n} ${w}`);
  if (!list.length) return { head: "Not read", tone: "plain", counts: "" };
  if (blocked.length) return { head: `Blocked by ${blocked.join(", ")}`, tone: "fault", counts: parts.join(" · ") };
  if (list.every((v) => v?.status === "neutral" || v?.status === "advisory_off")) return { head: "Not evaluated", tone: "plain", counts: parts.join(" · ") };
  return { head: "No block", tone: "ok", counts: parts.join(" · ") };
}

/** How a paper trade ended, in words. */
export const EXIT_WORD: Record<string, string> = {
  SL_HIT: "Stop",
  TP1_TRAIL: "TP1, then trail",
  TP1_BE: "TP1, then breakeven",
  TP1_TP2: "TP1 and TP2",
  TP1_FULL: "TP1, whole position",
  TP1_TIME: "TP1, then time stop",
  TP2_HIT: "TP2",
  BE_HIT: "Breakeven",
  TRAIL_STOP: "Trail stop",
  TIME_STOP: "Time stop",
  VETO_EXIT: "Veto exit",
  EXPIRED: "Limit expired, not filled",
  OMEGA_KILLED: "Cancelled by Omega's kill",
};
export function exitWord(t: any): string {
  const code = str(t?.exit_reason);
  if (t?.status === "PENDING_LIMIT") return "Limit waiting";
  if (t?.status === "OPEN") return "Open";
  if (t?.status === "BE_PROTECTED") return "Open, stop at entry";
  if (!code) return str(t?.status)?.toLowerCase() ?? "—";
  const ext = /^TP(\d+)_HIT$/.exec(code);
  if (ext && !EXIT_WORD[code]) return `TP${ext[1]}, extended`;
  const word = EXIT_WORD[code] ?? code.toLowerCase().replace(/_/g, " ");
  return code === "TIME_STOP" || code === "TP1_TIME" ? `${word} (${num(t?.bars_held) ? t.bars_held : 36} bars)` : word;
}
/** The 1R arm's own end, in words. */
export const ARM_EXIT_WORD: Record<string, string> = { target: "target touched", stop: "stopped", shared_exit: "same exit as the plan" };

/**
 * An Algo Labs order block or breaker by its direction (owner 2026-12-16: the OB side is never named like the HTF zones).
 * `side` is the server's field, unchanged; a breaker reads in its new direction, so `demand_breaker` (a failed bearish OB,
 * now support) is a bullish breaker. `+sd` (an HTF zone confirms it) is dropped here; HTF_TAG says it.
 */
export function obSideWord(side: unknown, kind?: string): string | null {
  const base = (str(side) ?? "").replace("+sd", "");
  const bull = base.startsWith("demand"), bear = base.startsWith("supply");
  if (!bull && !bear) return null;
  return `${bull ? "Bullish" : "Bearish"} ${kind === "breaker" || base.endsWith("_breaker") ? "breaker" : "OB"}`;
}
/** The tag on an Algo Labs OB that an HTF zone confirms (`sd_confirmed`). */
export const HTF_TAG = "+HTF";
/** What an HTF zone is, for the ⓘ on the Algo Labs footer. */
export const HTF_ZONE_HINT = "Zones from the 15m/1H/4H indicators. One that overlaps an Algo Labs order block by 50% or more confirms it; the rest are shown as watch only.";

/** A target cluster's source ("classic_level:PDH", "order_block:<side>+sd") in words; no price in any of them. */
export function sourceWord(s: unknown): string {
  const raw = str(s) ?? "";
  const [kind, ...rest] = raw.split(":");
  const name = rest[0] ?? "";
  const part = rest[1] ?? "";
  switch (kind) {
    case "classic_level": return name || "classic level";
    case "liquidity_pool": return `${name || "liquidity"} pool`;
    case "order_block":
    case "breaker": return `${obSideWord(name, kind) ?? `${name.replace("+sd", "")} ${kind === "breaker" ? "breaker" : "OB"}`.trim()}${name.includes("+sd") ? ` ${HTF_TAG}` : ""}`;
    case "fvg": return "FVG";
    case "harmonic_forming_prz": return `${name} PRZ`;
    case "harmonic_fit_t1": return `${name} T1`;
    case "harmonic_fit_t2": return `${name} T2`;
    case "chart_pattern_fit": return `${name} target`;
    case "chart_pattern_forming": return `${name} ${part.replace("_", " ")}`.trim();
    default: return raw.replace(/_/g, " ");
  }
}

/** The noise class of a reading on one timeframe, with its rank, or null. */
export function noiseOf(n: unknown, tf: "5m" | "15m" | "1H" = "5m"): { cls: string; pct: number | null; er: number | null; noise: number | null; regime: string | null } | null {
  const r = obj(obj(obj(n)?.tf)?.[tf]);
  if (!r || r.available !== true || !str(r.class)) return null;
  return { cls: r.class, pct: num(r.noise_pct) ? r.noise_pct : null, er: num(r.er) ? r.er : null, noise: num(r.noise) ? r.noise : null, regime: str(r.regime) ?? null };
}
/** How many bars of a 3-step noise glyph are lit, by class. */
export const NOISE_LEVEL: Record<string, number> = { stable: 1, transition: 2, turbulent: 3 };
export const NOISE_WORD: Record<string, string> = { stable: "Stable", transition: "Transition", turbulent: "Turbulent", unknown: "No reading" };
/** market-regime.mjs's regime ("normal-trending") in words. */
export function regimeWord(r: unknown): string {
  const s = str(r);
  if (!s) return "—";
  const [vol, kind] = s.split("-");
  const v = vol === "low" ? "low ATR" : vol === "high" ? "high ATR" : "mid ATR";
  return kind ? `${kind}, ${v}` : s;
}

export type GradRow = { key: string; label: string; ok: boolean; value: string; need: string; pct: number; limit: boolean };
/**
 * Graduation to demo as four rows with a progress share (0..100) toward each real gate (ALGO_GRADUATION_GATES, read from
 * the paper summary's graduation object): trades toward min_trades, profit factor toward min_profit_factor, expectancy
 * toward min_expectancy_r, and drawdown as the used share of max_drawdown_r (a limit: fuller is worse).
 */
export function gradRows(grad: unknown, stats: unknown): GradRow[] {
  const g = obj(grad);
  const s = obj(stats);
  if (!g) return [];
  const clamp = (x: number) => Math.max(0, Math.min(100, Math.round(x)));
  const trades = num(g.trades) ? g.trades : num(s?.closed_trades) ? s.closed_trades : 0;
  const minT = num(g.min_trades) ? g.min_trades : 100;
  const pf = num(s?.profit_factor) ? s.profit_factor : null;
  const minPf = num(g.min_profit_factor) ? g.min_profit_factor : 1.3;
  const ex = num(s?.expectancy_r) ? s.expectancy_r : null;
  const minEx = num(g.min_expectancy_r) ? g.min_expectancy_r : 0.15;
  const dd = num(s?.max_dd_r) ? s.max_dd_r : 0;
  const maxDd = num(g.max_drawdown_r) ? g.max_drawdown_r : 8;
  return [
    { key: "trades", label: "Closed trades", ok: g.trades_ok === true, value: `${trades} of ${minT}`, need: "", pct: clamp((trades / minT) * 100), limit: false },
    { key: "pf", label: "Profit factor", ok: g.pf_ok === true, value: pf == null ? "—" : pf >= 99 ? "no losses" : pf.toFixed(2), need: `needs ${minPf.toFixed(2)}`, pct: pf == null ? 0 : clamp((pf / minPf) * 100), limit: false },
    { key: "expectancy", label: "Expectancy", ok: g.expectancy_ok === true, value: ex == null ? "—" : rText(ex, 3), need: `needs ${rText(minEx, 3)}`, pct: ex == null || ex <= 0 ? 0 : clamp((ex / minEx) * 100), limit: false },
    { key: "dd", label: "Max drawdown", ok: g.dd_ok !== false, value: `${dd.toFixed(2)}R`, need: `at most ${maxDd}R`, pct: clamp((dd / maxDd) * 100), limit: true },
  ];
}

export type CurveGeom = {
  w: number; h: number; plan: string; fixed: string; gap: string; zeroY: number;
  ticks: { y: number; label: string }[]; n: number; planEnd: { x: number; y: number } | null; fixedEnd: { x: number; y: number } | null;
  dd: { x0: number; x1: number } | null;
};
/**
 * The two cumulative R curves of "Same trades, two targets" in one box: x by trade (1..n), y by cumulative R, both arms
 * on one scale that holds 0. `gap` is the polygon between them (the hatched area). `dd` is the plan arm's largest
 * drawdown span, peak to trough. Drawn from the server's own `curve` arrays (shadow_1r.plan.curve, fixed_1r.curve).
 */
export function curveGeom(planCurve: unknown, fixedCurve: unknown, w = 640, h = 220, pad = { l: 40, r: 10, t: 12, b: 20 }): CurveGeom | null {
  const p = arr(planCurve).filter(num) as number[];
  const f = arr(fixedCurve).filter(num) as number[];
  const n = Math.max(p.length, f.length);
  if (n < 2) return null;
  const all = [0, ...p, ...f];
  let lo = Math.min(...all), hi = Math.max(...all);
  const step = hi - lo > 12 ? 4 : hi - lo > 5 ? 2 : hi - lo > 2 ? 1 : 0.5;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  if (hi === lo) hi = lo + step;
  const x = (i: number) => pad.l + (n === 1 ? 0 : (i / (n - 1)) * (w - pad.l - pad.r));
  const y = (v: number) => pad.t + ((hi - v) / (hi - lo)) * (h - pad.t - pad.b);
  const fx = (v: number) => Math.round(v * 10) / 10;
  const path = (c: number[]) => c.map((v, i) => `${i ? "L" : "M"}${fx(x(i))} ${fx(y(v))}`).join(" ");
  const m = Math.min(p.length, f.length);
  const gap = m >= 2
    ? `${p.slice(0, m).map((v, i) => `${i ? "L" : "M"}${fx(x(i))} ${fx(y(v))}`).join(" ")} ${f.slice(0, m).map((_, k) => { const i = m - 1 - k; return `L${fx(x(i))} ${fx(y(f[i]))}`; }).join(" ")} Z`
    : "";
  const ticks: { y: number; label: string }[] = [];
  for (let v = lo; v <= hi + 1e-9; v += step) ticks.push({ y: fx(y(v)), label: v === 0 ? "0R" : `${v > 0 ? "+" : "−"}${Math.abs(v)}R` });
  let peak = 0, peakI = -1, best = 0, dd: { x0: number; x1: number } | null = null;
  p.forEach((v, i) => {
    if (v > peak) { peak = v; peakI = i; }
    if (peak - v > best) { best = peak - v; dd = { x0: fx(x(Math.max(0, peakI))), x1: fx(x(i)) }; }
  });
  return {
    w, h, n, zeroY: fx(y(0)), ticks,
    plan: p.length >= 2 ? path(p) : "", fixed: f.length >= 2 ? path(f) : "", gap,
    planEnd: p.length ? { x: fx(x(p.length - 1)), y: fx(y(p[p.length - 1])) } : null,
    fixedEnd: f.length ? { x: fx(x(f.length - 1)), y: fx(y(f[f.length - 1])) } : null,
    dd,
  };
}

/** The share of a breakdown bar (|R| against the largest |total R| of its group), 0..50 of the track's half. */
export function halfBar(total: unknown, scale: number): { side: "pos" | "neg" | "none"; pct: number } {
  if (!num(total) || total === 0 || !(scale > 0)) return { side: "none", pct: 0 };
  return { side: total > 0 ? "pos" : "neg", pct: Math.round(Math.min(50, (Math.abs(total) / scale) * 50) * 10) / 10 };
}

/** The R axis of a trade's detail strip: stop −1R .. the furthest of TP2, MFE and the arm, mapped to 0..100. */
export function rAxis(points: (number | null | undefined)[]): (r: number) => number {
  const vals = points.filter(num) as number[];
  const lo = Math.min(-1, ...vals);
  const hi = Math.max(1, ...vals);
  return (r: number) => Math.round(((r - lo) / (hi - lo)) * 1000) / 10;
}
