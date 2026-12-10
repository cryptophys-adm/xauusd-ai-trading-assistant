// Technical › Algo Labs › PM shadow (RFC #943 stage A, the owner-approved mockup "Omega PM shadow", 2026-12-10): the
// pure view of GET /api/algo-labs → pm_shadow (src/al-pm-shadow.mjs readAlPmShadowSummary, PR-ALI1 and PR-ALI1b).
// What Algo Labs' management rules would have done on Omega's own positions, in R only, record only: nothing here
// commands Omega. Each position's `key` ("p<n>") is a row id, never a ticket, and no price is read or shown. The gate's
// thresholds are ALI-D3 as proposed: `decided` is false, so the view calls them draft thresholds and graduates nothing.
import { arr, num, obj, str } from "./intel";
import { dayClockPair } from "./gating";

/** The rule families in the server's order (AL_PM_FAMILIES); combined is information only, never a gate family. */
export const PM_FAMILIES = ["veto", "be_1r", "time_36", "tp1_hybrid", "trail", "tp_extend", "combined"] as const;
export const PM_GATE_FAMILIES = PM_FAMILIES.filter((f) => f !== "combined");
/** Algo Labs' longest hold (AL_PM_SHADOW_HORIZON_BARS, ALGO_LABS_RULES.max_hold_bars_5m). */
export const PM_HORIZON_BARS = 36;
/** The ALI-D3 draft gate, used only when a read carries no thresholds (the server's AL_PM_GATE). */
export const PM_GATE_DRAFT = { min_acted: 30, mean_delta_r_gt: 0, sign_p_lt: 0.05, max_added_dd_r: 1, decided: false };

export const PM_FAMILY_WORD: Record<string, string> = {
  veto: "Close when Algo Labs' veto turns against the side",
  be_1r: "Stop to entry at +1R",
  time_36: "Close at bar 36, Algo Labs' longest hold",
  tp1_hybrid: "At Omega's TP with momentum: lock a stop above entry and run to TP2",
  trail: "tp1_hybrid plus the structure trail and the ATR ratchet",
  tp_extend: "trail plus the TP2 extension",
  combined: "Every rule at once: Algo Labs' own management"
};
export const PM_SKIP_WORD: Record<string, string> = {
  no_r: "no entry stop distance, so the whole position is skipped",
  no_tp: "no TP, so the TP families are skipped (counted per family row)",
  unknown_family: "an unknown family"
};
export const PM_RUN_WORD: Record<string, string> = {
  recorded: "recorded",
  idle: "idle: no Omega position to follow",
  no_broker_bars: "found no broker bars, so nothing was replayed",
  failed: "failed and recorded nothing"
};
export const PM_MODE_WORD: Record<string, string> = {
  off: "off: AL_INTEGRATION pm_shadow is off, so nothing is read or computed",
  record: "record: replays every bar close and stores R only",
  on: "on: records like record; nothing commands Omega yet"
};
/** The section's one line of purpose (also the Omega page's link text). */
export const PM_QUESTION = "What would Algo Labs' management rules have done on Omega's own positions? Each bar is a family's mean change per position against Omega's real result, in R.";
export const PM_OFF_NOTE = "AL_INTEGRATION pm_shadow is off (its code default), so nothing is read or computed. Only the owner changes it, through the Worker's config; there is no control here.";
export const PM_UNDECIDED = "Gate not decided yet: the thresholds are ALI-D3 as proposed, and nothing graduates from this section.";

export type PmBar = { side: "better" | "worse" | "none"; pct: number };
export type PmGateRow = { nActed: number; nRequired: number; enough: boolean; passes: boolean | null; misses: string[] };
export type PmFamilyRow = {
  key: string; word: string; info: boolean; n: number; nActed: number; ownerModified: number;
  meanActual: number | null; meanCf: number | null; meanDelta: number | null;
  better: number; worse: number; signP: number | null; worstDd: number | null;
  bar: PmBar; gate: PmGateRow | null; sample: "none" | "collecting" | "enough" | "info";
};
export type PmFamilyAt = { key: string; status: string; bars: number | null; cf: number | null; delta: number | null; dd: number | null; reason: string | null; lastAction: string | null; wouldStop: number | null };
export type PmPosition = {
  key: string | null; side: "BUY" | "SELL" | null; status: "open" | "closed" | "skipped" | string; reason: string | null;
  ownerModified: boolean; actualR: number | null; at: string | null; omegaBar: number | null; families: PmFamilyAt[];
};
export type PmView = {
  mode: string; windowDays: number | null; tracking: number; units: string;
  lastRun: { status: string; word: string; reason: string | null; at: string | null; ok: boolean } | null;
  thresholds: typeof PM_GATE_DRAFT; decided: boolean;
  rows: PmFamilyRow[]; scale: number; skipped: { reason: string; n: number; word: string }[];
  ownerModified: number; positions: PmPosition[]; closedInWindow: number; closed: number; open: number; collecting: boolean;
};

const n0 = (x: unknown): number => (num(x) ? x : 0);
const nn = (x: unknown): number | null => (num(x) ? x : null);

/** A nice axis end for the ΔR chart: the largest |mean| rounded up to 0.1, 0.25, 0.5, 1 or 2 R (at least 0.1R). */
export function pmScale(means: (number | null)[]): number {
  const m = Math.max(0, ...means.filter((x): x is number => x != null && Number.isFinite(x)).map(Math.abs));
  for (const s of [0.1, 0.25, 0.5, 1, 2, 5]) if (m <= s) return s;
  return Math.ceil(m);
}
/** A diverging bar: right (better than Omega) or left (worse), as a share of the half width (0 to 50). */
export function pmBar(mean: number | null, scale: number): PmBar {
  if (mean == null || !Number.isFinite(mean) || Math.abs(mean) < 1e-9 || !(scale > 0)) return { side: "none", pct: 0 };
  return { side: mean > 0 ? "better" : "worse", pct: Math.round(Math.min(50, (Math.abs(mean) / scale) * 50) * 10) / 10 };
}
/** "+0.26R", "−0.03R", "0R", "—". */
export function rText(x: number | null | undefined, digits = 2): string {
  if (x == null || !Number.isFinite(x)) return "—";
  if (Math.abs(x) < 0.5 * 10 ** -digits) return "0R";
  return `${x > 0 ? "+" : "−"}${Math.abs(x).toFixed(digits)}R`;
}
export const pText = (p: number | null): string => (p == null ? "—" : p < 0.001 ? "<0.001" : p.toFixed(3).replace(/0+$/, "").replace(/\.$/, ""));

/** Which draft thresholds a family with enough acted rows misses (mean, sign p, drawdown); none when inside. */
function missesOf(g: any, t: typeof PM_GATE_DRAFT): string[] {
  const out: string[] = [];
  if (!(num(g?.mean_delta_r) && g.mean_delta_r > t.mean_delta_r_gt)) out.push(`mean ΔR ≤ ${t.mean_delta_r_gt}`);
  if (!(num(g?.sign_p) && g.sign_p < t.sign_p_lt)) out.push(`sign p ≥ ${t.sign_p_lt}`);
  if (!(num(g?.worst_added_dd_r) && g.worst_added_dd_r <= t.max_added_dd_r)) out.push(`drawdown ${num(g?.worst_added_dd_r) ? rText(g.worst_added_dd_r).replace("+", "") : "—"} > ${t.max_added_dd_r}R`);
  return out;
}

/** The view of one position: R only; the key is shown as a row id (never a ticket), Omega's close bar from the families that kept the actual exit. */
export function pmPositionOf(p: any): PmPosition | null {
  const o = obj(p);
  if (!o) return null;
  const fams = obj(o.families) ?? {};
  const families: PmFamilyAt[] = PM_FAMILIES.filter((f) => obj(fams[f])).map((f) => {
    const x = obj(fams[f]) ?? {};
    return { key: f, status: str(x.status) ?? "—", bars: nn(x.bars_held), cf: nn(x.cf_r), delta: nn(x.delta_r), dd: nn(x.added_dd_r), reason: str(x.reason), lastAction: str(x.last_action), wouldStop: nn(x.would_stop_r) };
  });
  const kept = families.filter((f) => f.status === "actual" && f.bars != null).map((f) => f.bars as number);
  const side = o.side === "BUY" || o.side === "SELL" ? o.side : null;
  return {
    key: str(o.key), side, status: str(o.status) ?? "—", reason: str(o.reason), ownerModified: o.owner_modified === true,
    actualR: nn(o.actual_r), at: str(o.at), omegaBar: kept.length ? Math.max(...kept) : null, families
  };
}

/** The whole section's view of a pm_shadow body; null when there is none (the read carried no pm_shadow). */
export function pmShadowOf(d: unknown): PmView | null {
  const ps = obj(d);
  if (!ps) return null;
  const mode = str(ps.mode) ?? "off";
  const fams = obj(ps.families) ?? {};
  const gate = obj(ps.gate);
  const t0 = obj(gate?.thresholds);
  const thresholds = {
    min_acted: num(t0?.min_acted) ? t0.min_acted : PM_GATE_DRAFT.min_acted,
    mean_delta_r_gt: num(t0?.mean_delta_r_gt) ? t0.mean_delta_r_gt : PM_GATE_DRAFT.mean_delta_r_gt,
    sign_p_lt: num(t0?.sign_p_lt) ? t0.sign_p_lt : PM_GATE_DRAFT.sign_p_lt,
    max_added_dd_r: num(t0?.max_added_dd_r) ? t0.max_added_dd_r : PM_GATE_DRAFT.max_added_dd_r,
    decided: t0?.decided === true
  };
  const gf = obj(gate?.families) ?? {};
  const means = PM_FAMILIES.map((f) => nn(obj(fams[f])?.mean_delta_r));
  const scale = pmScale(means);
  const rows: PmFamilyRow[] = PM_FAMILIES.filter((f) => obj(fams[f])).map((f) => {
    const x = obj(fams[f]) ?? {};
    const info = f === "combined" || x.gate === false;
    const g = info ? null : obj(gf[f]);
    const nActed = num(g?.n_acted) ? g.n_acted : n0(x.n_acted);
    const nRequired = num(g?.n_required) ? g.n_required : thresholds.min_acted;
    const enough = g ? g.enough === true || nActed >= nRequired : nActed >= nRequired;
    const passes = enough && g ? (g.passes === true ? true : g.passes === false ? false : null) : null;
    const gateRow: PmGateRow | null = info ? null : { nActed, nRequired, enough, passes, misses: enough && g ? missesOf(g, thresholds) : [] };
    const n = n0(x.n);
    return {
      key: f, word: PM_FAMILY_WORD[f] ?? f, info, n, nActed, ownerModified: n0(x.owner_modified),
      meanActual: nn(x.mean_actual_r), meanCf: nn(x.mean_cf_r), meanDelta: nn(x.mean_delta_r),
      better: n0(x.better), worse: n0(x.worse), signP: nn(x.sign_p), worstDd: nn(x.worst_added_dd_r),
      bar: pmBar(nn(x.mean_delta_r), scale), gate: gateRow,
      sample: info ? "info" : n === 0 ? "none" : enough ? "enough" : "collecting"
    };
  });
  const skipped = Object.entries(obj(ps.skipped) ?? {}).filter(([, v]) => num(v) && v > 0).map(([reason, v]) => ({ reason, n: v as number, word: PM_SKIP_WORD[reason] ?? reason }));
  const lr = obj(ps.last_run);
  const runStatus = str(lr?.status);
  const positions = arr(ps.positions).map(pmPositionOf).filter((x): x is PmPosition => x != null);
  const gateRows = rows.filter((r) => r.gate);
  return {
    mode, windowDays: nn(ps.window_days), tracking: n0(ps.tracking), units: str(ps.units) ?? "R",
    lastRun: runStatus ? { status: runStatus, word: PM_RUN_WORD[runStatus] ?? runStatus, reason: str(lr?.reason), at: str(lr?.at), ok: runStatus === "recorded" || runStatus === "idle" } : null,
    thresholds, decided: thresholds.decided, rows, scale, skipped,
    ownerModified: Math.max(0, ...rows.map((r) => r.ownerModified)),
    positions, closedInWindow: Math.max(0, ...rows.map((r) => r.n)), closed: positions.filter((p) => p.status === "closed").length, open: positions.filter((p) => p.status === "open").length,
    collecting: gateRows.length > 0 && gateRows.every((r) => !r.gate?.enough)
  };
}

/** The gate cell's words: never "passes" or "meets": the thresholds are a draft (decided false), so nothing graduates. */
export function gateWord(r: PmFamilyRow, decided = false): { text: string; tone: "off" | "ok" | "late" | "fault" | "shadow" } {
  if (r.info || !r.gate) return { text: "info only", tone: "shadow" };
  if (!r.gate.enough) return { text: `collecting ${r.gate.nActed}/${r.gate.nRequired}`, tone: "off" };
  const draft = decided ? "" : "draft ";
  if (r.gate.passes === true) return { text: `inside the ${draft}thresholds`, tone: "ok" };
  return { text: `outside: ${r.gate.misses.length ? r.gate.misses.join(", ") : `the ${draft}thresholds`}`, tone: r.meanDelta != null && r.meanDelta < 0 ? "fault" : "late" };
}

/** The position's label: side and status words, never a ticket (the key is a row id, shown apart in small mono). */
export function positionLabel(p: PmPosition): string {
  const side = p.side === "BUY" ? "▲ long" : p.side === "SELL" ? "▼ short" : "side —";
  const st = p.status === "open" ? "open, tracking" : p.status === "skipped" ? `skipped${p.reason ? ` (${p.reason})` : ""}` : "closed";
  return `${side} · ${st}`;
}
export const atText = (iso: string | null): string => (iso ? dayClockPair(iso) : "—");

/** One mark on the 36-bar strip: where a family exits (acted), keeps Omega's exit (actual) or still runs (pending). */
export type PmMark = { key: string; bar: number; kind: "acted" | "actual" | "pending" | "skipped"; delta: number | null; cf: number | null; lastAction: string | null; wouldStop: number | null };
export function stripMarks(p: PmPosition): PmMark[] {
  return p.families.map((f) => ({
    key: f.key,
    bar: Math.max(0, Math.min(PM_HORIZON_BARS, f.bars ?? 0)),
    kind: f.status === "acted" ? "acted" : f.status === "actual" ? "actual" : f.status === "pending" ? "pending" : "skipped",
    delta: f.delta, cf: f.cf, lastAction: f.lastAction, wouldStop: f.wouldStop
  }));
}
/** A bar's place on the strip as a share of its width (0 to 100). */
export const barPct = (bar: number): number => Math.max(0, Math.min(100, (bar / PM_HORIZON_BARS) * 100));

// ---------------------------------------------------------------- the Omega page's one line (owner "setujui", 2026-12-10)

/** The Omega page's link to the section: the hash route's first part names the page, the second the section's anchor. */
export const PM_SHADOW_HREF = "/#/algo-labs/pm-shadow";
export const PM_LINE_HINT = "Record only: what Algo Labs' management rules would have done on Omega's own positions, in R. Nothing here acts on Omega, and this page does not wait for it: the line has its own read of GET /api/algo-labs. The full view is the PM shadow section on the Algo Labs page.";
/** The line's state: hidden before the first answer; unread (a failed read, said quietly); absent (no pm_shadow in the read); off; record. */
export type PmLineState = "hidden" | "unread" | "absent" | "off" | "record";
export type PmLinePart = { text: string; tone: "plain" | "ok" | "fault" | "late" | "muted" };
export type PmLineView = { state: PmLineState; parts: PmLinePart[] };

/**
 * The one line on the Omega page from GET /api/algo-labs (the whole body) or its failed read. R only: the closed
 * positions in the window, the gate family whose mean ΔR is the largest either way, the collecting count, "gate not
 * decided yet" while the thresholds are a draft (never passes, meets or graduated), and a run that did not record.
 */
export function pmLineOf(body: unknown, error: string | null = null): PmLineView {
  const b = obj(body);
  if (!b) return error ? { state: "unread", parts: [{ text: "not read just now; Omega does not depend on it", tone: "muted" }] } : { state: "hidden", parts: [] };
  const v = pmShadowOf(b.pm_shadow);
  if (!v) return { state: "absent", parts: [{ text: "not in this read", tone: "muted" }] };
  if (v.mode === "off") return { state: "off", parts: [{ text: "off: AL_INTEGRATION pm_shadow is off, so nothing is recorded", tone: "muted" }] };
  const parts: PmLinePart[] = [];
  const days = v.windowDays != null ? ` in ${v.windowDays} d` : "";
  parts.push({ text: v.closedInWindow ? `${v.closedInWindow} closed position${v.closedInWindow === 1 ? "" : "s"}${days}` : "no closed Omega position yet", tone: "plain" });
  if (v.open) parts.push({ text: `${v.open} open, tracking`, tone: "plain" });
  const moved = v.rows.filter((r) => r.gate && r.meanDelta != null && r.n > 0).sort((x, y) => Math.abs(y.meanDelta as number) - Math.abs(x.meanDelta as number))[0];
  if (moved) parts.push({ text: `largest mean ΔR ${moved.key} ${rText(moved.meanDelta)}`, tone: (moved.meanDelta as number) > 0 ? "ok" : (moved.meanDelta as number) < 0 ? "fault" : "plain" });
  const gates = v.rows.filter((r) => r.gate).map((r) => r.gate as PmGateRow);
  if (gates.length) {
    const enough = gates.filter((g) => g.enough).length;
    parts.push(enough
      ? { text: `${enough} of ${gates.length} families have ${v.thresholds.min_acted}+ acted`, tone: "plain" }
      : { text: `collecting ${Math.max(...gates.map((g) => g.nActed))}/${v.thresholds.min_acted}`, tone: "muted" });
  }
  if (!v.decided) parts.push({ text: "gate not decided yet", tone: "muted" });
  if (v.lastRun && !v.lastRun.ok) parts.push({ text: `last run ${v.lastRun.word}`, tone: "late" });
  return { state: "record", parts };
}
