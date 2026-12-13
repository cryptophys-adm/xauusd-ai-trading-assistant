// Technical › Algo Labs › Paper trades (the redesign's heart, mockup 2, 2026-12-10): the open trade in R, "Same trades,
// two targets" (the plan arm's cumulative R against the record-only +1R arm, from shadow_1r's own curves), graduation
// to demo against the real gates, the KPIs, the breakdowns and the recent trades. R and ATR only: no price is shown.
// R reads cyan above 0 and red below 0 (rTone); green and red as direction only, with ▲ / ▼.
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { Check, ChevronDown, ChevronRight, Circle, ClipboardList } from "lucide-react";
import { Badge, Empty, Hint, Panel } from "./ui";
import { CHIP } from "../lib/tokens";
import type { Poll } from "../lib/usePoll";
import { arr, num, obj, str } from "../lib/intel";
import {
  ARM_EXIT_WORD, NOISE_LEVEL, NOISE_WORD, PATTERNS, PATTERN_KEYS, SESSIONS, curveGeom, exitWord, gradRows, halfBar, levelR, noiseOf,
  pctText, pfText, rAxis, rClass, rText, sessionShort, whenPair, whenUtc, type CurveGeom,
} from "../lib/algoLabs";

/** Below this many closed trades with the 1R arm, the two curves are not drawn: the trades are listed instead. */
export const CURVE_MIN_TRADES = 20;

const sideText = (s: unknown) => (s === "BUY" ? "▲ BUY" : s === "SELL" ? "▼ SELL" : "·");
const sideClass = (s: unknown) => (s === "BUY" ? "text-bull" : s === "SELL" ? "text-bear" : "text-neutral");

/** A 3-step glyph of the noise class (stable 1, transition 2, turbulent 3 bars lit). */
export function NoiseGlyph({ cls }: { cls: string | null }) {
  const lit = cls ? NOISE_LEVEL[cls] ?? 0 : 0;
  const color = cls === "turbulent" ? "bg-late-fill" : "bg-fg-2";
  return (
    <span aria-hidden className="inline-flex items-end gap-[1.5px]">
      {[5, 8, 11].map((hgt, i) => <span key={hgt} className={clsx("w-[3px] rounded-[1px]", i < lit ? color : "bg-white/12")} style={{ height: hgt }} />)}
    </span>
  );
}
export function NoiseChip({ n, tf = "5m" }: { n: unknown; tf?: "5m" | "15m" | "1H" }) {
  const r = noiseOf(n, tf);
  if (!r) return <span className="text-[11.5px] text-muted">—</span>;
  return (
    <span className={clsx("inline-flex items-center gap-1.5 text-[11.5px]", r.cls === "turbulent" ? "text-late" : "text-fg-2")}>
      <NoiseGlyph cls={r.cls} />{r.cls}
    </span>
  );
}

function Stat({ k, v, cls }: { k: string; v: string; cls?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-white/10 bg-white/3 px-3 py-2">
      <span className="text-[11px] text-muted">{k}</span>
      <span className={clsx("mono truncate text-[13px] font-semibold", cls ?? "text-fg")}>{v}</span>
    </div>
  );
}

/** The open (or waiting) paper trade on one line, in R. */
function OpenTrade({ t, liveR }: { t: any; liveR: number | null }) {
  const rf = obj(t?.r_form);
  const pending = t?.status === "PENDING_LIMIT";
  const stopR = num(rf?.current_stop_r) ? rf.current_stop_r : null;
  const stopWord = stopR == null ? "stop —" : Math.abs(stopR) < 0.005 ? "stop at entry" : `stop ${rText(stopR)}`;
  const micro = t?.mgmt_model === "micro_lot_v1";
  const ext = num(t?.tp_extensions) ? t.tp_extensions : 0;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-white/12 bg-white/3 px-3 py-2.5 text-[12px]" data-open-trade>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className={clsx("inline-flex items-center rounded-md border px-2 py-0.5", t?.side === "BUY" ? CHIP.bull : CHIP.bear)}>
          {sideText(t?.side)} · {pending ? "limit waiting" : "open"}
        </span>
        <span className="mono text-fg">{PATTERNS[t?.pattern_cell]?.label ?? str(t?.pattern_cell) ?? "—"}</span>
        {t?.be_moved ? <Badge tone="ok">Breakeven locked</Badge> : null}
        {t?.partial_taken ? <Badge tone="ok">{micro ? "TP1 hit, stop raised" : "TP1 half taken"}</Badge> : null}
        {ext > 0 ? <Badge tone="ok">TP{ext + 2} extended</Badge> : null}
        <span className="mono text-fg-2">bar {num(t?.bars_held) ? t.bars_held : 0} of {num(t?.max_hold_bars_5m) ? t.max_hold_bars_5m : 36}</span>
      </div>
      <div className="mono flex flex-wrap items-center gap-x-3 gap-y-1 text-fg-2">
        {pending && num(rf?.entry_dist_atr) ? <span>entry {Math.abs(rf.entry_dist_atr).toFixed(1)} ATR from price</span> : null}
        <span className={stopR != null && stopR >= 0 ? "text-ok" : undefined}>{stopWord}</span>
        <span>TP1 {levelR(rf?.tp1_r)}</span>
        <span>TP2 {levelR(rf?.tp2_r)}</span>
        {!pending ? <span>MFE {rText(num(t?.mfe_r) ? t.mfe_r : null)}</span> : null}
        {!pending && liveR != null ? <strong className={clsx("font-semibold", rClass(liveR))} title="now, in R of the trade's own risk">now {rText(liveR)}</strong> : null}
      </div>
    </div>
  );
}

/** The two cumulative R curves in one SVG; `marks` puts the data attributes on the one copy tests read. */
function CurveSvg({ g, plan, fixed, padL, padR, marks }: { g: CurveGeom; plan: any; fixed: any; padL: number; padR: number; marks: boolean }) {
  // The end labels, kept 12 px apart so the two totals never overlap.
  const p = g.planEnd ? g.planEnd.y + 3 : 0, f = g.fixedEnd ? g.fixedEnd.y + 3 : 0;
  const mid = (p + f) / 2;
  const endY = Math.abs(p - f) >= 12 ? { plan: p, fixed: f } : p <= f ? { plan: mid - 6, fixed: mid + 6 } : { plan: mid + 6, fixed: mid - 6 };
  const hatch = marks ? "al-gap-hatch" : "al-gap-hatch-sm";
  return (
    <svg viewBox={`0 0 ${g.w + 70} ${g.h}`} className="h-auto w-full" role="img" aria-label={`Cumulative R over ${g.n} trades: plan ${rText(plan?.total_r)}, +1R arm ${rText(fixed?.total_r)}`} {...(marks ? { "data-curve-points": g.n } : {})}>
      <defs>
        <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--color-ghost-fill)" strokeOpacity="0.45" strokeWidth="1" />
        </pattern>
      </defs>
      {g.dd ? <rect x={g.dd.x0} y={8} width={Math.max(1, g.dd.x1 - g.dd.x0)} height={g.h - 28} fill="var(--color-fault-fill)" fillOpacity="0.07" /> : null}
      {g.dd && num(plan?.max_dd_r) ? <text x={(g.dd.x0 + g.dd.x1) / 2} y={18} textAnchor="middle" className="fill-fault text-[9px]">plan&apos;s max drawdown {plan.max_dd_r.toFixed(2)}R</text> : null}
      {g.ticks.map((t) => (
        <g key={t.label}>
          <line x1={padL} x2={g.w - padR} y1={t.y} y2={t.y} stroke="white" strokeOpacity={t.label === "0R" ? 0.22 : 0.06} />
          <text x={padL - 6} y={t.y + 3} textAnchor="end" className="mono fill-muted text-[9px]">{t.label}</text>
        </g>
      ))}
      {g.gap ? <path d={g.gap} fill={`url(#${hatch})`} stroke="none" /> : null}
      <path d={g.fixed} fill="none" stroke="var(--color-ghost-fill)" strokeWidth="1.6" strokeDasharray="5 4" {...(marks ? { "data-arm": "fixed_1r" } : {})} />
      <path d={g.plan} fill="none" stroke="var(--color-fg)" strokeWidth="1.8" {...(marks ? { "data-arm": "plan" } : {})} />
      {g.fixedEnd ? <><circle cx={g.fixedEnd.x} cy={g.fixedEnd.y} r="3" fill="var(--color-ghost-fill)" /><text x={g.fixedEnd.x + 7} y={endY.fixed} className="mono fill-ghost text-[10px]">{rText(fixed?.total_r)} +1R</text></> : null}
      {g.planEnd ? <><circle cx={g.planEnd.x} cy={g.planEnd.y} r="3" fill="var(--color-fg)" /><text x={g.planEnd.x + 7} y={endY.plan} className="mono fill-fg text-[10px]">{rText(plan?.total_r)} plan</text></> : null}
      <text x={padL} y={g.h - 4} className="mono fill-muted text-[9px]">trade 1</text>
      <text x={g.w - padR} y={g.h - 4} textAnchor="end" className="mono fill-muted text-[9px]">{g.n}</text>
    </svg>
  );
}

/** The two curves, or the trade list while fewer than CURVE_MIN_TRADES have closed. */
function TwoTargets({ s, recent }: { s: any; recent: any[] }) {
  const n = num(s?.trades) ? s.trades : 0;
  const plan = obj(s?.plan), fixed = obj(s?.fixed_1r);
  const g = n >= CURVE_MIN_TRADES ? curveGeom(plan?.curve, fixed?.curve) : null;
  // A phone draws its own narrower box, so the axis and end labels keep a readable size.
  const gSmall = n >= CURVE_MIN_TRADES ? curveGeom(plan?.curve, fixed?.curve, 300, 210, { l: 30, r: 6, t: 12, b: 20 }) : null;
  const rows: [string, (a: any) => string, (a: any) => string | undefined, string?][] = [
    ["Trades", () => String(n), () => undefined, "Closed paper trades that carry the +1R arm: the same fills on both sides."],
    ["Win rate", (a) => pctText(a?.win_rate_pct), () => undefined],
    ["Expectancy", (a) => rText(num(a?.expectancy_r) ? a.expectancy_r : null, 3), (a) => rClass(a?.expectancy_r)],
    ["Total", (a) => rText(num(a?.total_r) && n > 0 ? a.total_r : null), (a) => rClass(a?.total_r)],
    ["Max drawdown", (a) => (num(a?.max_dd_r) ? `${a.max_dd_r.toFixed(2)}R` : "—"), () => undefined, "From the running peak of cumulative R, the peak starting at 0."],
    ["Profit factor", (a) => pfText(a?.profit_factor), () => undefined],
  ];
  const closed = recent.filter((t) => num(t?.realised_r) && t?.status === "CLOSED").slice().reverse();
  return (
    <section className="rounded-xl border border-white/10 bg-white/2 p-4" data-two-targets>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-2">
          <h3 className="text-[14px] font-semibold text-fg">Same trades, two targets</h3>
          <p className="max-w-[72ch] text-[12px] leading-relaxed text-fg-2">
            Cumulative R of every closed paper trade with the plan&apos;s targets, against the same trades with the target at +1R. The hatched gap is what the +1R target would have changed.
          </p>
          {g ? (
            <>
              <div className="hidden sm:block"><CurveSvg g={g} plan={plan} fixed={fixed} padL={40} padR={10} marks /></div>
              {gSmall ? <div className="sm:hidden"><CurveSvg g={gSmall} plan={plan} fixed={fixed} padL={30} padR={6} marks={false} /></div> : null}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px]">
                <span className="inline-flex items-center gap-1.5 text-fg-2"><span className="h-0.5 w-4 bg-fg" />Plan targets (in use)</span>
                <span className="inline-flex items-center gap-1.5 text-ghost"><span className="h-0 w-4 border-t-2 border-dashed border-ghost-fill" />+1R target · record only, not applied</span>
              </div>
            </>
          ) : n > 0 ? (
            <div className="flex flex-col gap-2" data-few-trades>
              <div className="rounded-lg border border-dashed border-white/15 px-4 py-3">
                <p className="text-[13px] font-semibold text-fg">{n} closed {n === 1 ? "trade" : "trades"} so far</p>
                <p className="text-[12px] text-fg-2">The two curves appear once {CURVE_MIN_TRADES} trades have closed. Each trade below already carries both results: the plan, and the record-only +1R target in violet.</p>
              </div>
              <ul className="flex flex-col">
                {closed.map((t, i) => (
                  <li key={str(t?.trade_key) ?? i} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 border-b border-white/5 py-1.5 text-[11.5px]">
                    <span className="mono text-fg-2">#{i + 1} {whenUtc(t?.opened_at)}</span>
                    <span className="text-fg">{PATTERNS[t?.pattern_cell]?.short ?? "—"} · {exitWord(t)}</span>
                    <span className="mono"><span className={rClass(t?.realised_r)}>{rText(t?.realised_r)}</span> · <span className="text-ghost">{rText(num(t?.shadow_1r?.r) ? t.shadow_1r.r : null)}</span></span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <Empty when="Each closed paper trade adds a point to both curves: the plan's own result and the +1R arm's.">No closed trades yet</Empty>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <table className="w-full table-fixed border-collapse text-[12px]" data-arm-table>
            <thead>
              <tr className="text-left">
                <th className="w-[38%] pb-2 font-normal" />
                <th className="pb-2 font-medium text-fg">Plan targets<div className="mt-1"><Badge tone="ok">in use</Badge></div></th>
                <th className="rounded-t-md bg-ghost-fill/6 px-2 pb-2 font-medium text-ghost">+1R target<div className="mt-1"><Badge tone="shadow">record only</Badge></div></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([k, val, cls, hint]) => (
                <tr key={k} className="border-t border-white/6">
                  <td className="py-1.5 text-fg-2"><span className="inline-flex items-center gap-1.5">{k}{hint ? <Hint text={hint} /> : null}</span></td>
                  <td className={clsx("mono py-1.5", cls(plan) ?? "text-fg")}>{val(plan)}</td>
                  <td className={clsx("mono bg-ghost-fill/6 px-2 py-1.5", cls(fixed) === "text-fault" ? "text-fault" : "text-ghost")}>{val(fixed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-[11.5px] leading-relaxed text-fg-2">
            Same fills, same stop and cost. The +1R arm records what each trade would have returned with its target at +1R. Nothing reads it to decide, gate or size{n > 0 && n < 100 ? `; with ${n} trades the gap is not evidence` : ""}.
          </p>
        </div>
      </div>
    </section>
  );
}

function Graduation({ grad, stats }: { grad: unknown; stats: unknown }) {
  const rows = gradRows(grad, stats);
  if (!rows.length) return null;
  const closed = num(obj(stats)?.closed_trades) ? (stats as any).closed_trades : 0;
  const met = rows.filter((r) => r.ok).length;
  return (
    <section className="flex flex-col gap-2" data-graduation>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold text-fg">Graduation to demo<Hint text="The paper ledger graduates to a demo account only when all four gates hold at once (ALGO_GRADUATION_GATES). Nothing here switches anything: graduation is the owner's call." /></h3>
        <span className="text-[11.5px] text-fg-2">{closed < CURVE_MIN_TRADES ? `not read under ${CURVE_MIN_TRADES} closed trades` : `${met} of 4 met`}</span>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {rows.map((r) => (
          <div key={r.key} className="flex flex-col gap-1.5 rounded-lg border border-white/10 bg-white/3 px-3 py-2.5" data-gate={r.key} data-gate-ok={r.ok ? "yes" : "no"}>
            <div className="flex items-center justify-between gap-2 text-[12px] text-fg-2">
              <span className="inline-flex items-center gap-1.5">{r.ok ? <Check className="h-3.5 w-3.5 text-ok" aria-label="met" /> : <Circle className="h-3 w-3 text-muted" aria-label="not met" />}{r.label}</span>
              {r.limit ? <span className="mono text-[10.5px] text-muted">limit</span> : null}
            </div>
            <span className="mono text-[13px] text-fg">{r.value}{r.need ? <span className="text-fg-2"> · {r.need}</span> : null}</span>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/8" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={r.pct} aria-label={`${r.label} ${r.pct}%`}>
              <div className={clsx("h-full rounded-full", r.limit ? (r.pct >= 75 ? "bg-late-fill" : "bg-ok-fill/70") : r.ok ? "bg-ok-fill" : "bg-ok-fill/55")} style={{ width: `${r.pct}%` }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

type GroupRow = { key: string; label: string; s: any; muted?: boolean };
function Breakdown({ title, rows, hint, right }: { title: ReactNode; rows: GroupRow[]; hint: string; right?: ReactNode }) {
  const scale = Math.max(0.0001, ...rows.map((r) => (num(r.s?.total_r) ? Math.abs(r.s.total_r) : 0)));
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-white/10 bg-white/3 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-fg-2">
        <span className="inline-flex flex-wrap items-center gap-1.5">{title}</span>
        <span className="inline-flex items-center gap-1.5">{right}<Hint text={hint} /></span>
      </div>
      <ul className="flex flex-col gap-1">
        {rows.map((r) => {
          const b = halfBar(r.s?.total_r, scale);
          const trades = num(r.s?.trades) ? r.s.trades : 0;
          return (
            <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto_64px] items-center gap-2 text-[12px]">
              <span className="truncate text-fg">{r.label}{r.muted ? <span className="ml-1.5"><Badge tone="late">muted</Badge></span> : null}</span>
              <span className="mono whitespace-nowrap text-[11.5px]"><span className="text-fg-2">{trades}t · </span><span className={rClass(r.s?.expectancy_r)}>{trades ? rText(r.s?.expectancy_r) : "—"}</span></span>
              <span className="relative h-1.5 rounded-full bg-white/8" aria-hidden>
                <span className="absolute left-1/2 top-[-2px] h-[10px] w-px bg-white/25" />
                {b.side !== "none" ? <span className={clsx("absolute top-0 h-full rounded-full", b.side === "pos" ? "left-1/2 bg-ok-fill" : "right-1/2 bg-fault-fill")} style={{ width: `${b.pct}%` }} /> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function TradeDetail({ t }: { t: any }) {
  const arm = obj(t?.shadow_1r);
  const plan = num(t?.realised_r) ? t.realised_r : null;
  const armR = num(arm?.r) ? arm.r : null;
  const axis = rAxis([t?.tp1_r, t?.tp2_r, t?.mfe_r, plan, armR, 1]);
  const n = obj(t?.noise);
  const hud = obj(n?.hud);
  const mark = (r: number | null, cls: string, label: string, below = false) =>
    r == null ? null : (
      <span className="absolute top-0 flex -translate-x-1/2 flex-col items-center" style={{ left: `${axis(r)}%` }}>
        <span className={clsx("h-4 w-0.5", cls)} />
        <span className={clsx("mono mt-0.5 whitespace-nowrap text-[10px]", below ? "text-fg-2" : "text-muted")}>{label}</span>
      </span>
    );
  return (
    <div className="grid grid-cols-1 gap-3 border-b border-white/8 bg-white/2 px-3 py-3 lg:grid-cols-[1.2fr_1fr_1.1fr]" data-trade-detail={str(t?.trade_key) ?? ""}>
      <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-white/10 p-3">
        <h4 className="text-[12.5px] font-semibold text-fg">Plan exit and the +1R arm</h4>
        <div className="relative mx-2 mb-5 mt-2 h-4" aria-hidden>
          <span className="absolute left-0 right-0 top-[7px] h-0.5 rounded bg-white/10" />
          {num(t?.mfe_r) ? <span className="absolute top-[6px] h-1 rounded bg-white/25" style={{ left: `${axis(0)}%`, width: `${Math.max(0, axis(t.mfe_r) - axis(0))}%` }} /> : null}
          {mark(-1, "bg-fault-fill", "stop −1R")}
          {mark(0, "bg-fg", "entry")}
          {mark(1, "bg-ghost-fill", "+1R")}
          {num(t?.tp1_r) ? mark(t.tp1_r, "bg-white/40", `TP1 ${levelR(t.tp1_r)}`) : null}
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12px]">
          <dt className="text-fg-2">Plan</dt><dd><span className={clsx("mono", rClass(plan))}>{rText(plan)}</span> · {exitWord(t)}</dd>
          <dt className="text-ghost">+1R arm</dt><dd className="text-ghost">{armR == null ? "not recorded for this trade" : <><span className="mono">{rText(armR)}</span> · {ARM_EXIT_WORD[str(arm?.exit) ?? ""] ?? str(arm?.exit) ?? "—"}{num(arm?.bars) ? ` at bar ${arm.bars}` : ""} · not applied</>}</dd>
          <dt className="text-fg-2">Excursion</dt><dd className="mono">MFE {rText(num(t?.mfe_r) ? t.mfe_r : null)} · MAE {rText(num(t?.mae_r) ? t.mae_r : null)}</dd>
          <dt className="text-fg-2">Management</dt><dd>{t?.partial_taken ? "TP1 taken" : t?.be_moved ? "Breakeven at +1R" : "Stop unchanged"}</dd>
        </dl>
      </div>
      <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-white/10 p-3">
        <h4 className="text-[12.5px] font-semibold text-fg">The trade</h4>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12px]">
          <dt className="text-fg-2">Opened</dt><dd className="mono">{whenPair(t?.opened_at)}</dd>
          <dt className="text-fg-2">Side · order</dt><dd><span className={sideClass(t?.side)}>{sideText(t?.side)}</span> · {str(t?.order_type) ?? "—"}</dd>
          <dt className="text-fg-2">Pattern</dt><dd>{PATTERNS[t?.pattern_cell]?.label ?? "—"}{t?.sd_confirmed ? <span className="text-ok"> +S&amp;D</span> : null}</dd>
          <dt className="text-fg-2">Session</dt><dd>{str(t?.session) ?? "—"}</dd>
          <dt className="text-fg-2">Stop</dt><dd className="mono">{num(t?.stop_atr) ? `${t.stop_atr.toFixed(2)} ATR from entry` : "—"}</dd>
          <dt className="text-fg-2">Targets</dt><dd className="mono">TP1 {levelR(t?.tp1_r)} · TP2 {levelR(t?.tp2_r)}</dd>
        </dl>
      </div>
      <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-white/10 p-3">
        <h4 className="flex items-center gap-2 text-[12.5px] font-semibold text-fg">Market noise at entry <Badge tone="shadow">record only</Badge></h4>
        {n ? (
          <>
            <table className="w-full border-collapse text-[11.5px]">
              <thead><tr className="text-left text-muted"><th className="py-1 font-normal" /><th className="py-1 font-normal">ER</th><th className="py-1 font-normal">Noise</th><th className="py-1 font-normal">Its own rank</th><th className="py-1 font-normal">Class</th></tr></thead>
              <tbody>
                {(["5m", "15m", "1H"] as const).map((tf) => {
                  const r = noiseOf(n, tf);
                  return (
                    <tr key={tf} className="border-t border-white/6">
                      <td className="py-1 text-fg-2">{tf}</td>
                      <td className="mono py-1">{r?.er != null ? r.er.toFixed(2) : "—"}</td>
                      <td className="mono py-1">{r?.noise != null ? r.noise.toFixed(2) : "—"}</td>
                      <td className="mono py-1">{r?.pct != null ? pctText(r.pct, 1) : "—"}</td>
                      <td className="py-1"><NoiseChip n={n} tf={tf} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="text-[11.5px] leading-relaxed text-fg-2">
              GMI entropy 15m {num(hud?.["15m"]?.entropy) ? hud["15m"].entropy.toFixed(2) : "—"}, 1H {num(hud?.["1H"]?.entropy) ? hud["1H"].entropy.toFixed(2) : "—"}
              {hud?.["15m"]?.is_chaos || hud?.["1H"]?.is_chaos ? ", chaos flag on" : ", no chaos flag"}.
              {num(n.would_be_multiplier) ? ` A noise-damped size would have been ×${n.would_be_multiplier.toFixed(2)}; never applied.` : " Never applied to the size."}
            </p>
          </>
        ) : (
          <p className="text-[12px] text-fg-2">No noise reading on this trade (opened before the reading was stored).</p>
        )}
      </div>
    </div>
  );
}

const TRADE_GRID = "lg:grid lg:grid-cols-[minmax(150px,2.1fr)_92px_minmax(90px,1fr)_92px_92px_minmax(110px,1.1fr)_36px_100px_64px_64px] lg:items-center lg:gap-2";

function RecentTrades({ trades, initialKey = null }: { trades: any[]; initialKey?: string | null }) {
  const [openKey, setOpenKey] = useState<string | null>(initialKey);
  if (!trades.length) {
    return <Empty when="The paper ledger records each closed-bar 5m setup on its own while ALGO_LABS_MODE is paper.">No paper trades recorded yet</Empty>;
  }
  return (
    <section className="flex flex-col gap-1.5" data-recent-trades>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-fg">Recent trades <span className="font-normal text-fg-2">· last {trades.length} · select a row for its detail</span></h3>
        <span className="text-[11.5px] text-fg-2">Plan R in cyan or red, the +1R arm in violet</span>
      </div>
      <div className={clsx("hidden border-b border-white/10 px-2 pb-1.5 text-[11px] text-muted", TRADE_GRID)}>
        <span>Opened (UTC · GMT+7)</span><span>Side</span><span>Pattern</span><span>Session</span>
        <span className="inline-flex items-center gap-1">Noise<Hint text="The 5m noise class stored at entry: its own rank against the last 200 bars (stable at or below 30%, turbulent above 70%). Record only." /></span>
        <span>Exit</span><span className="text-right">Bars</span><span className="text-right">MFE · MAE</span><span className="text-right">Plan</span><span className="text-right text-ghost">+1R arm</span>
      </div>
      <ul className="flex flex-col">
        {trades.map((t, i) => {
          const key = str(t?.trade_key) ?? `row${i}`;
          const open = openKey === key;
          const arm = num(t?.shadow_1r?.r) ? t.shadow_1r.r : null;
          return (
            <li key={key} className="border-b border-white/6">
              <button type="button" aria-expanded={open} onClick={() => setOpenKey(open ? null : key)}
                className={clsx("flex min-h-[44px] w-full flex-wrap items-center gap-x-3 gap-y-0.5 px-2 py-1.5 text-left text-[12px] hover:bg-white/3", TRADE_GRID, open && "bg-white/4")}>
                <span className="mono inline-flex items-center gap-1.5 text-fg-2">{open ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}<span className="hidden whitespace-nowrap xl:inline">{whenPair(t?.opened_at)}</span><span className="whitespace-nowrap xl:hidden" title={whenPair(t?.opened_at)}>{whenUtc(t?.opened_at)}</span></span>
                <span className="whitespace-nowrap"><span className={sideClass(t?.side)}>{sideText(t?.side)}</span> <span className="text-fg-2">{str(t?.order_type)?.toLowerCase() ?? ""}</span></span>
                <span className="truncate text-fg">{PATTERNS[t?.pattern_cell]?.short ?? "—"}{t?.sd_confirmed ? <span className="text-ok"> +S&amp;D</span> : null}</span>
                <span className="hidden truncate text-fg-2 lg:inline">{sessionShort(t?.session)}</span>
                <span className="hidden lg:inline"><NoiseChip n={t?.noise} /></span>
                <span className="hidden truncate text-fg-2 lg:inline">{exitWord(t)}</span>
                <span className="mono hidden text-right text-fg-2 lg:inline">{num(t?.bars_held) ? t.bars_held : 0}</span>
                <span className="mono hidden whitespace-nowrap text-right text-fg-2 lg:inline">{rText(num(t?.mfe_r) ? t.mfe_r : null).replace("R", "")} · {rText(num(t?.mae_r) ? t.mae_r : null).replace("R", "")}</span>
                <span className={clsx("mono hidden text-right font-semibold lg:inline", rClass(t?.realised_r))}>{num(t?.realised_r) ? rText(t.realised_r) : "open"}</span>
                <span className="mono hidden text-right text-ghost lg:inline">{rText(arm)}</span>
                {/* A phone: the exit on the left, the plan's R and the +1R arm's on the right, on one line. */}
                <span className="flex w-full items-baseline justify-between gap-3 pl-[18px] lg:hidden">
                  <span className="truncate text-fg-2">{exitWord(t)}</span>
                  <span className="mono whitespace-nowrap"><span className={clsx("font-semibold", rClass(t?.realised_r))}>{num(t?.realised_r) ? rText(t.realised_r) : "open"}</span><span className="text-muted"> · </span><span className="text-ghost">{rText(arm)}</span></span>
                </span>
              </button>
              {open ? <TradeDetail t={t} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The noise breakdown's timeframe pick (record only). */
const NOISE_TFS = ["5m", "15m", "1H"] as const;

/** Paper trades: everything the paper ledger has closed and holds, in R. */
export function AlgoPaperLedger({ paper, liveR = null, initialTradeKey = null, poll }: { paper: unknown; liveR?: number | null; initialTradeKey?: string | null; poll?: Poll }) {
  const p = obj(paper);
  const stats = obj(p?.stats);
  const selfDef = obj(p?.self_defense);
  const throttle = obj(p?.equity_throttle);
  const active = obj(p?.active_trade);
  const recent = arr(p?.recent_trades);
  const byNoise = obj(p?.by_noise);
  const [noiseTf, setNoiseTf] = useState<(typeof NOISE_TFS)[number]>("5m");
  const closed = num(stats?.closed_trades) ? stats.closed_trades : 0;
  const sdStatus = str(selfDef?.status) ?? "healthy";
  const kpis: { k: string; v: string; cls?: string }[] = [
    { k: "Setups", v: String(num(stats?.total_setups) ? stats.total_setups : 0) },
    { k: "Fill rate", v: pctText(stats?.fill_rate_pct) },
    { k: "Win rate", v: pctText(stats?.win_rate_pct) },
    { k: "Profit factor", v: pfText(stats?.profit_factor) },
    { k: "Expectancy", v: rText(num(stats?.expectancy_r) ? stats.expectancy_r : null, 3), cls: rClass(stats?.expectancy_r) },
    { k: "Total net", v: closed ? rText(stats?.total_r) : "—", cls: rClass(stats?.total_r) },
    { k: "Avg MFE · MAE", v: num(stats?.avg_mfe_r) ? `${rText(stats.avg_mfe_r)} · ${rText(num(stats?.avg_mae_r) ? stats.avg_mae_r : null)}` : "—" },
    { k: "Today", v: num(stats?.daily_r) && stats.daily_r !== 0 ? rText(stats.daily_r) : "0R", cls: rClass(stats?.daily_r) },
  ];
  return (
    <Panel title="Paper trades" icon={<ClipboardList className="h-3.5 w-3.5 text-ok" />} poll={poll}
      hint="The paper ledger: every 5m setup Algo Labs proposes is simulated on closed bars, with its stop, targets and management, and kept here in R. Nothing is sent to a broker, the decision engine or Omega."
      right={
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge tone={sdStatus === "demote_triggered" ? "fault" : sdStatus === "cell_muted" ? "late" : "ok"}>
            Self-defense {sdStatus === "demote_triggered" ? "would demote" : sdStatus === "cell_muted" ? "would mute" : "healthy"}{selfDef?.enforced === false ? " · telemetry only" : ""}
          </Badge>
          {throttle ? <Badge tone={throttle.active ? "late" : "plain"}>{throttle.active ? `Equity throttle ×${num(throttle.multiplier) ? throttle.multiplier : 0.5}` : "Equity throttle off"}</Badge> : null}
        </span>
      }>
      {!p ? (
        <Empty when="This read carries no paper part: ALGO_LABS_MODE may be off on the AI Worker.">Paper ledger unread</Empty>
      ) : (
        <div className="flex flex-col gap-4">
          {active ? <OpenTrade t={active} liveR={liveR} /> : null}
          <TwoTargets s={p.shadow_1r} recent={recent} />
          <Graduation grad={p.graduation} stats={stats} />
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">{kpis.map((m) => <Stat key={m.k} {...m} />)}</div>
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-3">
            <Breakdown title="By session" hint="Closed paper trades by the session they opened in: count and expectancy, the bar their total R. Asia runs at half risk so the paper ledger can test it."
              rows={SESSIONS.map((s) => ({ key: s, label: sessionShort(s), s: obj(p.by_session?.[s]), muted: p.by_session?.[s]?.auto_muted === true }))} />
            <Breakdown title="By pattern" hint="Closed paper trades by the order-block volume pattern that triggered them. A pattern whose last 20 trades average below 0R would be muted (telemetry only)."
              rows={PATTERN_KEYS.map((k) => ({ key: k, label: PATTERNS[k].label, s: obj(p.by_cell?.[k]), muted: p.by_cell?.[k]?.auto_muted === true }))} />
            <Breakdown
              title={<>By market noise at entry <Badge tone="shadow">record only</Badge></>}
              hint="Closed paper trades by the noise class stored when they opened, on the timeframe picked. Information only: nothing decides, gates or sizes on it."
              right={
                <span className="inline-flex gap-0.5" role="group" aria-label="Noise timeframe">
                  {NOISE_TFS.map((tf) => (
                    <button key={tf} type="button" aria-pressed={noiseTf === tf} onClick={() => setNoiseTf(tf)}
                      className={clsx("mono inline-flex h-[44px] min-w-[44px] items-center justify-center rounded px-1.5 text-[10.5px] sm:h-6 sm:min-w-0", noiseTf === tf ? "bg-white/10 text-fg" : "text-muted hover:text-fg-2")}>{tf}</button>
                  ))}
                </span>
              }
              rows={(["stable", "transition", "turbulent", "unknown"] as const)
                .filter((c) => c !== "unknown" || (num(byNoise?.tf?.[noiseTf]?.unknown?.trades) && byNoise.tf[noiseTf].unknown.trades > 0))
                .map((c) => ({ key: c, label: NOISE_WORD[c], s: obj(byNoise?.tf?.[noiseTf]?.[c]) }))} />
          </div>
          <RecentTrades trades={recent} initialKey={initialTradeKey} />
        </div>
      )}
    </Panel>
  );
}
