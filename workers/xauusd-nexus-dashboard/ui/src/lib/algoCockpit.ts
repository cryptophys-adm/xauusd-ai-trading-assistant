// Technical › Algo Labs › Cockpit (owner 2026-12-10: "bangun kokpitnya, switch dibuat bisa diubah langsung"): the pure
// helpers of components/AlgoCockpit.tsx. Instruments, not records: lamps, rings, gauges, a tape in R and the switch
// rack. No price: every level is in R, ATR, a share or an age. Tones: pass, on and a positive R are ok (cyan), never
// green; green and red stay for ▲ long / ▼ short and bull / bear direction only; late amber, fault red, off grey,
// shadow (paper, record) violet. Every helper is null-safe: a missing read gives an "off" lamp or an empty list.
import { arr, num, obj, str } from "./intel";
import { CHECK_WORD, ageText, checksVerdict, gradRows, noiseOf, rText } from "./algoLabs";
import { confirmText, isReset, optionsOf, controlKind, rowOf, switchesOf, valueText, type Change, type ConfirmText, type SwitchRow } from "./featureSwitches";
import type { Tone } from "./tokens";

/** A lamp's tone: the status set only (no bull or bear). */
export type LampTone = "ok" | "late" | "fault" | "off" | "shadow";
export type Lamp = { key: string; label: string; value: string; tone: LampTone; title: string };

// ── Ring and arc geometry ──────────────────────────────────────────────────────────────────────────────────────────

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);

/** A ring's radius and its stroke-dasharray for a share (0..1) of the circle: "<lit> <circumference>". */
export function ringDash(pct: number | null, size: number, stroke = 5): { r: number; c: number; dash: string; lit: number } {
  const r = size / 2 - stroke - 1;
  const c = 2 * Math.PI * r;
  const lit = clamp01(pct ?? 0) * c;
  return { r, c, dash: `${lit.toFixed(2)} ${c.toFixed(2)}`, lit };
}
/** A tick across the ring at a share of the circle (0 at the top, clockwise). */
export function ringTick(share: number, size: number, r: number): { x1: number; y1: number; x2: number; y2: number } {
  const a = -Math.PI / 2 + 2 * Math.PI * clamp01(share);
  const m = size / 2;
  const f = (k: number) => Math.round(k * 100) / 100;
  return { x1: f(m + (r - 6) * Math.cos(a)), y1: f(m + (r - 6) * Math.sin(a)), x2: f(m + (r + 5) * Math.cos(a)), y2: f(m + (r + 5) * Math.sin(a)) };
}
/** A half-circle gauge (left 0, right 1): the track, the lit arc to the needle and the needle's end. */
export function arcGauge(pct: number | null, w: number): { h: number; cx: number; cy: number; r: number; track: string; lit: string; x: number; y: number } {
  const h = w / 2 + 8, r = w / 2 - 6, cx = w / 2, cy = w / 2 + 2;
  const a = Math.PI * (1 - clamp01(pct ?? 0));
  const f = (k: number) => Math.round(k * 100) / 100;
  const x = f(cx + r * Math.cos(a)), y = f(cy - r * Math.sin(a));
  return { h, cx, cy, r, track: `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`, lit: `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${x} ${y}`, x, y };
}

// ── The lamp rail ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The rail over the instruments: mode, entries, Omega's gate, the tick's age, the equity throttle, self-defense, PM shadow. */
export function railOf(d: any, tickAgeS: number | null): Lamp[] {
  if (!obj(d)) return [];
  const mode = str(d.mode) ?? "off";
  const refused = str(d.mode_warning);
  const gate = obj(d.entry_gate);
  const block = obj(gate?.block);
  const om = obj(gate?.omega);
  const paper = obj(d.paper);
  const th = obj(paper?.equity_throttle);
  const sd = obj(paper?.self_defense);
  const pm = str(obj(d.pm_shadow)?.mode);
  const lamps: Lamp[] = [
    { key: "mode", label: "Mode", value: refused ? "refused" : mode, tone: refused ? "late" : mode === "off" ? "off" : "shadow", title: refused ?? "ALGO_LABS_MODE: paper only; demo and live are refused" },
    mode === "off"
      ? { key: "entries", label: "Entries", value: "off", tone: "off", title: "Algo Labs is off" }
      : { key: "entries", label: "Entries", value: block ? "held" : "open", tone: block ? "late" : "ok", title: block ? str(block.detail) ?? str(block.reason) ?? "held" : "Paper entries open" },
    om
      ? { key: "omega", label: "Omega gate", value: om.kill ? "kill" : om.paused ? "paused" : om.blackout ? "blackout" : "clear", tone: om.kill ? "fault" : om.paused || om.blackout ? "late" : "ok", title: "Omega's kill switch, pause and news blackout hold paper entries too" }
      : { key: "omega", label: "Omega gate", value: "—", tone: "off", title: "Omega's gates not read" },
    tickAgeS != null && num(tickAgeS)
      ? { key: "tick", label: "Tick", value: ageText(tickAgeS), tone: tickAgeS <= 60 ? "ok" : "late", title: "Age of the last live tick" }
      : { key: "tick", label: "Tick", value: "—", tone: "off", title: "No live tick" },
    th && num(th.dd_from_peak_r) && num(th.threshold_r)
      ? { key: "throttle", label: "Throttle", value: `${th.dd_from_peak_r.toFixed(1)}/${th.threshold_r}R`, tone: th.active ? "late" : "ok", title: `Drawdown from peak against the equity throttle${th.active ? "; risk throttled" : ""}` }
      : { key: "throttle", label: "Throttle", value: "—", tone: "off", title: "Equity throttle not read" },
    sd
      ? { key: "defense", label: "Self-defense", value: sd.global_demote_triggered ? "demote" : str(sd.status) === "healthy" ? "ok" : str(sd.status)?.replace(/_/g, " ") ?? "—",
          tone: sd.global_demote_triggered ? "late" : str(sd.status) === "healthy" ? "ok" : "off",
          title: `Rolling 30: ${rText(num(sd.rolling30_expectancy_r) ? sd.rolling30_expectancy_r : null, 3)} expectancy; enforced: ${sd.enforced === true ? "yes" : "no"}` }
      : { key: "defense", label: "Self-defense", value: "—", tone: "off", title: "Self-defense not read" },
    { key: "pm", label: "PM shadow", value: pm ?? "—", tone: pm === "on" ? "ok" : pm === "record" ? "shadow" : "off", title: "AL_INTEGRATION pm_shadow: record only, R only" },
  ];
  return lamps;
}

// ── Signal ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type SignalView = {
  action: "BUY" | "SELL" | "WAIT"; dir: 1 | -1 | 0;
  rrr: number | null; order: string | null; ttl: number | null; riskPct: number | null; stopAtr: number | null; tp1: number | null; tp2: number | null;
};
/** The signal now: the action, the plan's net reward to risk, and its order, risk, stop in ATR and TP1 · TP2 in R. */
export function signalOf(d: any): SignalView {
  const ev = obj(d?.evaluation);
  const a = str(obj(ev?.reading)?.action);
  const action = a === "BUY" || a === "SELL" ? a : "WAIT";
  const p = obj(ev?.plan);
  const rf = obj(p?.r_form);
  const n = (x: unknown) => (num(x) ? x : null);
  return {
    action, dir: action === "BUY" ? 1 : action === "SELL" ? -1 : 0,
    rrr: n(p?.net_rrr), order: str(p?.order_type), ttl: n(p?.ttl_bars_5m), riskPct: n(p?.risk_pct),
    stopAtr: n(rf?.stop_atr) ?? n(p?.risk_atr), tp1: n(rf?.tp1_r), tp2: n(rf?.tp2_r),
  };
}

// ── Attitude ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const ATTITUDE_TFS = ["5m", "15m", "1H"] as const;
export type AttitudeTf = { tf: string; pd: number | null; loc: string | null; dir: 1 | -1 | 0 };
/** Premium / discount per timeframe (pd_pct 0 discount .. 100 premium) and the swing's direction. */
export function attitudeOf(mtf: unknown): AttitudeTf[] {
  const m = obj(mtf);
  return ATTITUDE_TFS.map((tf) => {
    const x = obj(m?.[tf]);
    const ok = x && x.available !== false;
    return {
      tf,
      pd: ok && num(x.pd_pct) ? Math.max(0, Math.min(100, x.pd_pct)) : null,
      loc: ok ? str(x.location) : null,
      dir: ok && x.swing_dir === 1 ? 1 : ok && x.swing_dir === -1 ? -1 : 0,
    };
  });
}
/** The marker's height on a vertical gauge from y0 (premium, top) to y0 + span (discount, bottom). */
export const gaugeY = (pd: number, y0 = 8, span = 104): number => Math.round((y0 + (1 - Math.max(0, Math.min(100, pd)) / 100) * span) * 10) / 10;

// ── Checks ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const CHECK_CODE: Record<string, string> = {
  liquidity: "LIQ", amd: "AMD", trend: "TRD", harmonic: "HAR", orb_classic: "ORB", chart_pattern: "PAT", price_projection: "PRJ",
};
const CHECK_TONE: Record<string, LampTone> = { boost: "ok", pass: "ok", caution: "late", block: "fault", advisory_off: "off", neutral: "off" };
export type CheckLamp = { id: string; code: string; tone: LampTone; lit: boolean; title: string };
/** The seven checks as annunciator lamps (a boost reads "+"), and the verdict GO / STOP. */
export function checkLampsOf(validators: unknown): { lamps: CheckLamp[]; verdict: { word: string; tone: LampTone }; counts: string } {
  const list = arr(validators).filter((v) => obj(v) && str(v.id));
  const lamps = list.map((v) => {
    const s = str(v.status) ?? "neutral";
    const code = CHECK_CODE[v.id] ?? String(v.id).slice(0, 3).toUpperCase();
    return { id: v.id, code: `${code}${s === "boost" ? "+" : ""}`, tone: CHECK_TONE[s] ?? "off", lit: s === "boost" || s === "caution" || s === "block", title: `${CHECK_WORD[v.id] ?? str(v.label) ?? v.id}: ${s.replace(/_/g, " ")}` };
  });
  const blocked = list.some((v) => v.status === "block");
  const verdict = !list.length ? { word: "—", tone: "off" as LampTone } : blocked ? { word: "STOP", tone: "fault" as LampTone } : { word: "GO", tone: "ok" as LampTone };
  return { lamps, verdict, counts: checksVerdict(validators).counts };
}

// ── Noise ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export const NOISE_TONE: Record<string, LampTone> = { stable: "ok", transition: "late", turbulent: "fault" };
export type NoiseGauge = { tf: string; cls: string | null; pct: number | null; tone: LampTone };
/** The three noise needles (the reading's rank 0..1) and the chaos flag (15m or 1H). */
export function noiseGaugesOf(n: unknown): { gauges: NoiseGauge[]; chaos: boolean | null } {
  const gauges = ATTITUDE_TFS.map((tf) => {
    const r = noiseOf(n, tf);
    return { tf, cls: r?.cls ?? null, pct: r?.pct ?? null, tone: (r ? NOISE_TONE[r.cls] : null) ?? "off" };
  });
  const hud = obj(obj(n)?.hud);
  const flags = [obj(hud?.["15m"])?.is_chaos, obj(hud?.["1H"])?.is_chaos].filter((x) => typeof x === "boolean");
  return { gauges, chaos: flags.length ? flags.some(Boolean) : null };
}

// ── Open trade ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type TradeView = {
  side: "BUY" | "SELL"; session: string | null; status: string; pending: boolean;
  lo: number; hi: number; stopR: number | null; tp1: number | null; tp2: number | null; live: number | null;
  barsHeld: number | null; maxBars: number | null; mfe: number | null; mae: number | null; partial: boolean; model: string | null;
};
/** The open paper trade in R: the tape from the stop (−1R) to TP2, the stop now, TP1, the live R, the bars held. */
export function openTradeOf(active: unknown, liveR: number | null): TradeView | null {
  const a = obj(active);
  if (!a) return null;
  const side = a.side === "SELL" ? "SELL" : a.side === "BUY" ? "BUY" : null;
  if (!side) return null;
  const rf = obj(a.r_form);
  const n = (x: unknown) => (num(x) ? x : null);
  const tp1 = n(rf?.tp1_r), tp2 = n(rf?.tp2_r);
  const pending = a.status === "PENDING_LIMIT";
  const live = pending ? null : liveR;
  const hi = Math.max(1, tp2 ?? 0, tp1 ?? 0, live ?? 0);
  return {
    side, session: str(a.session), status: (str(a.status) ?? "open").replace(/_/g, " ").toLowerCase(), pending,
    lo: Math.min(-1, live ?? -1), hi, stopR: n(rf?.current_stop_r), tp1, tp2, live,
    barsHeld: n(a.bars_held), maxBars: n(a.max_hold_bars_5m), mfe: n(a.mfe_r), mae: n(a.mae_r), partial: a.partial_taken === true, model: str(a.mgmt_model),
  };
}
/** A tape's x for an R value: the scale from lo to hi across [x0, x0 + w], clamped. */
export function tapeX(r: number, lo: number, hi: number, x0 = 34, w = 392): number {
  const span = hi - lo || 1;
  const t = Math.max(0, Math.min(1, (r - lo) / span));
  return Math.round((x0 + t * w) * 10) / 10;
}
/** The stop marker's words: "stop · BE" at 0R, else the stop in R. */
export const stopWord = (r: number | null): string => (r == null ? "stop" : Math.abs(r) < 0.005 ? "stop · BE" : `stop ${rText(r)}`);

// ── Equity ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const EQUITY_MIN_TRADES = 20;
export type EquityView =
  | { state: "collecting"; n: number }
  | { state: "curve"; n: number; plan: string; fixed: string; area: string; zeroY: number; end: { x: number; y: number }; planEnd: number; fixedEnd: number | null };
/** The plan's cumulative R against the +1R arm (shadow_1r's curves), on one scale with a zero line; under 20 closed trades, collecting. */
export function equityOf(paper: unknown, w = 460, h = 130): EquityView {
  const p = obj(paper);
  const s = obj(p?.shadow_1r);
  const plan = arr(obj(s?.plan)?.curve).filter(num) as number[];
  const fixed = arr(obj(s?.fixed_1r)?.curve).filter(num) as number[];
  const closed = num(obj(p?.stats)?.closed_trades) ? p!.stats.closed_trades : plan.length;
  if (plan.length < 2 || closed < EQUITY_MIN_TRADES) return { state: "collecting", n: closed };
  const all = [...plan, ...fixed, 0];
  const mn = Math.min(...all), mx = Math.max(...all);
  const n = Math.max(plan.length, fixed.length);
  const px = (i: number) => Math.round((8 + (i / (n - 1)) * (w - 16)) * 10) / 10;
  const py = (v: number) => Math.round((8 + (1 - (v - mn) / (mx - mn || 1)) * (h - 16)) * 10) / 10;
  const path = (c: number[]) => c.map((v, i) => `${i ? "L" : "M"} ${px(i)} ${py(v)}`).join(" ");
  const zeroY = py(0);
  const planPath = path(plan);
  return {
    state: "curve", n: plan.length, plan: planPath, fixed: fixed.length > 1 ? path(fixed) : "",
    area: `${planPath} L ${px(plan.length - 1)} ${zeroY} L ${px(0)} ${zeroY} Z`, zeroY,
    end: { x: px(plan.length - 1), y: py(plan[plan.length - 1]) }, planEnd: plan[plan.length - 1], fixedEnd: fixed.length ? fixed[fixed.length - 1] : null,
  };
}

// ── Performance and graduation ─────────────────────────────────────────────────────────────────────────────────────

export type PerfRing = { key: string; label: string; pct: number; tone: LampTone; text: string; tick: number | null; title: string };
/** Win rate, profit factor (a tick at the graduation minimum), expectancy, max drawdown against its maximum, fill rate. */
export function perfRingsOf(stats: unknown, grad: unknown): PerfRing[] {
  const s = obj(stats);
  const g = obj(grad);
  const n = (x: unknown) => (num(x) ? x : null);
  const win = n(s?.win_rate_pct), pf = n(s?.profit_factor), ex = n(s?.expectancy_r), dd = n(s?.max_dd_r), fill = n(s?.fill_rate_pct);
  const minPf = n(g?.min_profit_factor) ?? 1.3;
  const maxDd = n(g?.max_drawdown_r) ?? 8;
  return [
    { key: "win", label: "Win", pct: win == null ? 0 : win / 100, tone: win == null ? "off" : "ok", text: win == null ? "—" : `${Math.round(win)}%`, tick: null, title: "Win rate of closed trades" },
    { key: "pf", label: "PF", pct: pf == null ? 0 : Math.min(1, pf / 2), tone: pf == null ? "off" : pf >= 1 ? "ok" : "fault", text: pf == null ? "—" : pf >= 99 ? "∞" : pf.toFixed(2), tick: Math.min(1, minPf / 2),
      title: `Profit factor${pf != null && pf >= 99 ? ": no losses" : ""}; the tick is the graduation minimum ${minPf}` },
    { key: "exp", label: "Exp", pct: ex == null ? 0 : Math.min(1, Math.abs(ex) / 0.5), tone: ex == null ? "off" : ex > 0.0049 ? "ok" : ex < -0.0049 ? "fault" : "off", text: ex == null ? "—" : rText(ex, 2), tick: null, title: "Expectancy per closed trade" },
    { key: "dd", label: "Max DD", pct: dd == null ? 0 : Math.min(1, dd / maxDd), tone: dd == null ? "off" : dd > maxDd ? "fault" : "late", text: dd == null ? "—" : `${dd.toFixed(1)}R`, tick: null, title: `Max drawdown against the graduation maximum ${maxDd}R` },
    { key: "fill", label: "Fill", pct: fill == null ? 0 : fill / 100, tone: fill == null ? "off" : "ok", text: fill == null ? "—" : `${Math.round(fill)}%`, tick: null, title: "Share of plans filled" },
  ];
}
export type GradBar = { key: string; label: string; pct: number; ok: boolean; text: string; title: string };
const GRAD_SHORT: Record<string, string> = { trades: "Trades", pf: "PF", expectancy: "Exp", dd: "DD" };
/** Graduation's four gates as bars (gradRows' share toward each gate; drawdown is the used share of its maximum). */
export function gradBarsOf(grad: unknown, stats: unknown): { bars: GradBar[]; ready: boolean | null } {
  const rows = gradRows(grad, stats);
  const g = obj(grad);
  return {
    bars: rows.map((r) => ({ key: r.key, label: GRAD_SHORT[r.key] ?? r.label, pct: r.pct, ok: r.ok, text: r.key === "trades" ? r.value.replace(" of ", "/") : r.value, title: `${r.label}: ${r.value}${r.need ? `, ${r.need}` : ""}` })),
    ready: g ? g.ready === true : null,
  };
}

// ── The switch rack ────────────────────────────────────────────────────────────────────────────────────────────────

/** The rack's rows, in order: Algo Labs' mode, its integration surfaces, the self-defense enforcement. */
export const COCKPIT_SWITCH_KEYS = ["ALGO_LABS_MODE", "AL_INTEGRATION", "ALGO_LABS_SELF_DEFENSE_ENFORCE"] as const;
export type CockpitSwitchKey = (typeof COCKPIT_SWITCH_KEYS)[number];
/**
 * The surfaces this UI was built with (src/al-integration.mjs AL_INTEGRATION_SURFACES at #964), a fallback only: the rack
 * draws the server's own list (alOrderOf), so a surface added on the server (levels, public, filter, zone_ladder) shows
 * and survives a save without a UI change (Orchestrator 2026-12-11: a save from the rack dropped guard=record).
 */
export const AL_SURFACES = ["pm_shadow", "signal_stamp", "witness", "guard"] as const;
export const AL_MODES = ["off", "record", "on"] as const;
/** A surface name: any the server serves, not only AL_SURFACES. */
export type AlSurface = string;
export type AlMode = (typeof AL_MODES)[number];
/** A parsed AL_INTEGRATION: surface → mode, in the value's own order. A surface not in it is off. */
export type AlParts = Record<AlSurface, AlMode>;
const SURFACE_NAME = /^[a-z][a-z0-9_]*$/;
const isMode = (m: unknown): m is AlMode => (AL_MODES as readonly unknown[]).includes(m);

/**
 * AL_INTEGRATION's value as surface → mode (src/al-integration.mjs parseAlIntegration's grammar: comma-separated
 * surface=mode, case and spaces ignored, a malformed part dropped, the last of a repeated surface winning). Every
 * well-formed part is kept, a surface this UI does not know included, so a save that moves one surface writes the
 * others back unchanged.
 */
export function alParse(v: unknown): AlParts {
  const out: AlParts = {};
  if (typeof v !== "string") return out;
  for (const part of v.split(",")) {
    const [k, m, ...rest] = part.split("=").map((x) => x.trim().toLowerCase());
    if (rest.length || !SURFACE_NAME.test(k ?? "") || !isMode(m)) continue;
    out[k] = m;
  }
  return out;
}
/**
 * The server's surface order (formatAlIntegration's canonical order), from one payload row: its effective_surfaces' keys
 * (#957), else the surfaces of its longest listed value (`values` lists every canonical combination, so the longest names
 * every surface in order), else AL_SURFACES.
 */
export function alServerOrder(raw: any): string[] {
  const es = obj(raw?.effective_surfaces);
  const fromEs = es ? Object.keys(es).filter((k) => SURFACE_NAME.test(k)) : [];
  if (fromEs.length) return fromEs;
  const longest = arr(raw?.values).filter((x): x is string => typeof x === "string").reduce((a, b) => (b.split(",").length > a.split(",").length ? b : a), "");
  const fromValues = Object.keys(alParse(longest));
  return fromValues.length ? fromValues : [...AL_SURFACES];
}
/** The rack's surfaces: the server's order, then any surface a value carries that it does not list, in that value's order. */
export function alOrder(server: readonly string[], ...values: unknown[]): string[] {
  const out = [...server];
  for (const v of values) for (const k of Object.keys(alParse(v))) if (!out.includes(k)) out.push(k);
  return out;
}
/**
 * The canonical value (formatAlIntegration): non-off surfaces as k=m in `order`, "off" when all are off. A surface the
 * order does not list is never dropped: it follows, in the parts' own order.
 */
export function alFormat(p: AlParts, order: readonly string[] = AL_SURFACES): string {
  const keys = [...order, ...Object.keys(p).filter((k) => !order.includes(k))];
  return keys.filter((k) => p[k] && p[k] !== "off").map((k) => `${k}=${p[k]}`).join(",") || "off";
}
export const alSurfaceOf = (v: unknown, s: AlSurface): AlMode => alParse(v)[s] ?? "off";
/** The whole value with one surface moved and every other part kept, in the server's order. */
export const withAlSurface = (v: unknown, s: AlSurface, m: AlMode, order: readonly string[] = AL_SURFACES): string => alFormat({ ...alParse(v), [s]: m }, order);

export const RACK_LABEL: Record<CockpitSwitchKey, string> = { ALGO_LABS_MODE: "Mode", AL_INTEGRATION: "Integration", ALGO_LABS_SELF_DEFENSE_ENFORCE: "Self-defense enforce" };
/** A row the viewer cannot change (viewer.can_control false). */
export const LOCK_OWNER = "owner only";
/** A row the store serves read only. */
export const LOCK_READ_ONLY = "read only";
export const LOCK_MISSING = "not a switch yet";
export const LOCK_UNREAD = "switches not read";

/**
 * The mode a row really runs at, as the server reports it beside the requested value (Orchestrator 2026-12-10: "on" can
 * be requested before its path is built, so it may run as record). The field's name is not fixed yet: effective, then
 * effective_value, else the requested value itself.
 */
export function effectiveOf(raw: any): string | null {
  for (const v of [raw?.effective, raw?.effective_value, raw?.value]) {
    if (typeof v === "string" && v) return v;
    if (Array.isArray(v)) return valueText(v);
  }
  return null;
}
/** The amber note of a row whose effective value differs from the requested one. */
export const driftNote = (requested: string, effective: string): string | null => (requested !== effective ? `requested ${requested} · effective ${effective}` : null);

export type RackSurface = { surface: AlSurface; mode: AlMode; requested: AlMode; note: string | null; options: { mode: AlMode; value: string }[] };
export type RackRow = {
  key: string; label: string; row: SwitchRow | null; live: boolean; lock: string | null;
  /** stepper: a long ordered value list (a number row such as LIMIT_TP_MAX_R), one step down or up. */
  kind: "toggle" | "segmented" | "surfaces" | "stepper";
  /** The requested value (the row's value); `effective` is what runs, and what the switch shows. */
  value: string; effective: string; note: string | null; options: string[]; surfaces: RackSurface[];
};
/** The tone of a switch value: on and edge (ENTRY_ZONE_MODE's default, an entry at the zone's edge) ok, paper and record shadow, off and anything else off. */
export const switchTone = (v: string): LampTone => (v === "on" || v === "edge" ? "ok" : v === "paper" || v === "record" ? "shadow" : "off");

/**
 * The rack from the switch store's GET (FS_PATH, null while unread) and the Algo Labs read (for a row the payload does
 * not carry yet: its value as the engine reports it). A row is live only when the payload has it and canChange holds
 * (the viewer can control, the row is not read only); otherwise it is drawn locked with its reason.
 */
export function switchRackOf(fs: unknown, d: any = null): { read: boolean; canControl: boolean; rows: RackRow[] } {
  const sw = switchesOf(fs);
  const read = obj(fs) != null && Array.isArray((fs as any).switches);
  const byKey = new Map(sw.rows.map((r) => [r.key, r]));
  const fallback: Record<CockpitSwitchKey, string> = {
    ALGO_LABS_MODE: str(d?.mode) ?? "—",
    AL_INTEGRATION: str(obj(d?.pm_shadow)?.mode) ? alFormat({ pm_shadow: (AL_MODES as readonly string[]).includes(d.pm_shadow.mode) ? d.pm_shadow.mode : "off" }) : "—",
    ALGO_LABS_SELF_DEFENSE_ENFORCE: obj(d?.paper?.self_defense) ? (d.paper.self_defense.enforced === true ? "on" : "off") : "—",
  };
  const raws = arr((fs as any)?.switches);
  const rows = COCKPIT_SWITCH_KEYS.map((key): RackRow => {
    const row = byKey.get(key) ?? null;
    const live = row != null && sw.canControl && !row.read_only;
    const lock = !read ? LOCK_UNREAD : row == null ? LOCK_MISSING : live ? null : !sw.canControl ? LOCK_OWNER : LOCK_READ_ONLY;
    const value = row ? valueText(row.value) : fallback[key];
    const effective = row ? effectiveOf(raws.find((x) => x?.key === key)) ?? value : value;
    const kind = key === "AL_INTEGRATION" ? "surfaces" : row ? (controlKind(row) === "toggle" ? "toggle" : "segmented") : key === "ALGO_LABS_MODE" ? "segmented" : "toggle";
    const options = row ? optionsOf(row) : key === "ALGO_LABS_MODE" ? ["off", "paper"] : ["off", "on"];
    // A row that lists no values (AL_INTEGRATION once the server checks a value with a predicate instead of listing every
    // combination) filters nothing: every surface × mode is offered and the server judges the write.
    const listed = row ? optionsOf(row) : [];
    const allowed = listed.length ? new Set(listed) : null;
    const base = value === "—" ? "off" : value;
    // AL_INTEGRATION: one line per surface the server serves, in its order (effective_surfaces), plus any the value carries;
    // a save moves one surface and writes every other part back. An option the row does not list is not offered, when it lists any.
    const rawRow = raws.find((x) => x?.key === key);
    const es = obj(rawRow?.effective_surfaces);
    const order = key === "AL_INTEGRATION" ? alOrder(row ? alServerOrder(rawRow) : [...AL_SURFACES], base, effective === "—" ? "" : effective) : [];
    const surfaces = order.map((s) => {
      const requested = alSurfaceOf(base, s);
      const served = obj(es?.[s])?.effective;
      const mode = effective === "—" ? "off" : isMode(served) ? served : alSurfaceOf(effective, s);
      return {
        surface: s, mode, requested, note: driftNote(requested, mode),
        options: AL_MODES.map((m) => ({ mode: m, value: withAlSurface(base, s, m, order) })).filter((o) => !allowed || allowed.has(o.value)),
      };
    });
    const note = key === "AL_INTEGRATION" ? null : driftNote(value, effective);
    return { key, label: row?.label ?? RACK_LABEL[key], row, live, lock, kind, value, effective, note, options, surfaces };
  });
  return { read, canControl: sw.canControl, rows };
}
/**
 * The confirm of a rack change: confirmText's (pages/Switches.tsx), except that AL_INTEGRATION moving any surface to
 * "on" asks for the key to be typed, as an emergency stop does (Orchestrator 2026-12-10), in the late tone, with the effective-mode line.
 */
export function rackConfirmText(r: SwitchRow, c: Change): ConfirmText {
  const t = confirmText(r, c);
  if (r.key !== "AL_INTEGRATION" || isReset(c)) return t;
  const from = alParse(valueText(r.value));
  const to = alParse(typeof c.value === "string" ? c.value : "");
  const turnsOn = Object.keys(to).filter((s) => to[s] === "on" && from[s] !== "on");
  if (!turnsOn.length) return t;
  return {
    ...t, tone: "late", typed: r.key,
    lines: [...t.lines, `${turnsOn.join(", ")} on: the switch shows the mode the server reports as effective; a path not built yet runs as record.`],
  };
}

/** One row of the payload by key (null-safe), for a caller holding a raw payload. */
export function rackRowOf(fs: unknown, key: string): SwitchRow | null {
  const x = arr((fs as any)?.switches).find((r) => r?.key === key);
  return x ? rowOf(x) : null;
}

/** A tone's CSS colour variables (the @theme names in src/index.css): the text and the fill. */
export const TONE_VAR: Record<LampTone | "bull" | "bear" | "neutral", { text: string; fill: string }> = {
  ok: { text: "var(--color-ok)", fill: "var(--color-ok-fill)" },
  late: { text: "var(--color-late)", fill: "var(--color-late-fill)" },
  fault: { text: "var(--color-fault)", fill: "var(--color-fault-fill)" },
  off: { text: "var(--color-off)", fill: "var(--color-off-fill)" },
  shadow: { text: "var(--color-ghost)", fill: "var(--color-ghost-fill)" },
  bull: { text: "var(--color-bull)", fill: "var(--color-bull-fill)" },
  bear: { text: "var(--color-bear)", fill: "var(--color-bear-fill)" },
  neutral: { text: "var(--color-neutral)", fill: "var(--color-neutral-fill)" },
};
export const lampTone = (t: Tone): LampTone => (t === "ok" || t === "late" || t === "fault" || t === "shadow" ? t : "off");
