// War Room › Cockpit and Records (owner 2026-12-11: "ok bangun, key levels cukup di chart saja"; the approved mockup).
// The cockpit: a lamp rail, the chart (unchanged, full width), then the instruments: decision, quorum, guardrails, next
// event, witnesses, rooms, the plan in R, the controls (the trading-mode knob, Auto and Veto, and the two plan
// switches), the session clock and sentiment. No price here: only the chart carries prices; key levels are drawn on
// the chart only. The records (the rooms' threads, the decision's words, guardrail detail, witness notes, the market
// context) sit on their own tab. The pure helpers are lib/warRoomCockpit.ts; the writes are the trading-mode POST
// (lib/tradingMode.ts, shared with the Decision card) and the switch rack's one write (SwitchRack, components/AlgoCockpit.tsx).
import { useEffect, useState, type ReactNode } from "react";
import clsx from "clsx";
import { ShieldAlert } from "lucide-react";
import { Inst, Kv, Lamp, Ring, Segmented, SwitchRack } from "./AlgoCockpit";
import { SessionClock, regimeText } from "./AssistantPanel";
import { countdown, nextEventOf } from "./NextEventCard";
import { MarketContext as CouncilContext, checkLabel } from "./GlobalDecision";
import { C, DivergingBar, RegimeRadar, StackedBar } from "./charts";
import { Panel } from "./ui";
import { TONE_VAR, type LampTone } from "../lib/algoCockpit";
import { AUTO_CONFIRM, TRADING_MODES, vetoConfirm, type TradingMode } from "../lib/tradingMode";
import { witnessBoard } from "../lib/witnesses";
import { pct } from "../lib/format";
import { obj } from "../lib/intel";
import type { Role } from "../lib/access";
import {
  TREND_GLYPH, alStampsOf, clockPair, decisionOf, dialArc, dialPoint, guardLampsOf, leadOf, leanBandOf, planROf, quorumOf, railOf, rScale, rWord, roomsOf,
  sentimentOf, warRoomRackOf, witnessBarsOf, type PlanR,
} from "../lib/warRoomCockpit";

const signed = (x: number | null) => (x == null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(Math.round(x * 100))}`);
const dirTone = (d: 1 | -1 | 0): "bull" | "bear" | "neutral" => (d === 1 ? "bull" : d === -1 ? "bear" : "neutral");
const glyph = (d: 1 | -1 | 0) => (d === 1 ? "▲" : d === -1 ? "▼" : "◆");

// ── Instruments ────────────────────────────────────────────────────────────────────────────────────────────────────

function DecisionInst({ e, s }: { e: any; s: any }) {
  const d = decisionOf(e, s);
  const ok = d.confidence != null && (d.floor == null || d.confidence >= d.floor);
  const c = TONE_VAR[dirTone(d.dir)];
  return (
    <Inst id="decision" title="Decision" right={<span className="text-muted">{d.source}</span>}>
      <div className="flex items-center justify-between gap-3">
        <div className={clsx("text-[30px] leading-none font-semibold tracking-[0.02em]", d.dir === 1 ? "text-bull" : d.dir === -1 ? "text-bear" : "text-neutral")}
          style={{ textShadow: `0 0 18px ${c.fill}` }} data-decision={d.word}>{glyph(d.dir)} {d.word}</div>
        <Ring pct={d.confidence ?? 0} tone={d.confidence == null ? "off" : ok ? "ok" : "late"} size={66} label={pct(d.confidence)} tick={d.floor}
          aria={`Confidence ${pct(d.confidence)}${d.floor != null ? `, floor ${pct(d.floor)}` : ""}`} />
      </div>
      <div className="mt-auto">
        <Kv items={[
          ["Guardrails", d.guards.total ? <span className={d.guards.pass === d.guards.total ? "text-ok" : "text-late"}>{d.guards.pass}/{d.guards.total}</span> : "—"],
          ["5m trigger", <span style={{ color: TONE_VAR[d.m5.tone].text }} data-m5={d.m5.tone}>{d.m5.word}</span>],
          ["Floor", d.floor != null ? pct(d.floor) : "—"],
        ]} />
      </div>
    </Inst>
  );
}

function QuorumInst({ e }: { e: any }) {
  const q = quorumOf(e);
  const W = 180, cx = 90, cy = 86, r = 70;
  const tip = q.score != null ? dialPoint(q.score, cx, cy, r) : null;
  const fill = q.score == null ? C.muted : Math.abs(q.score) < q.band ? C.neutralFill : q.score > 0 ? C.bullFill : C.bearFill;
  return (
    <Inst id="quorum" title="Weighted vote" right={q.met != null ? <Lamp label={q.met ? "met" : "not met"} tone={q.met ? "ok" : "late"} /> : null}>
      <svg viewBox={`0 0 ${W} 120`} width="100%" style={{ maxWidth: 220 }} className="mx-auto" role="img" aria-label={`Weighted average score ${signed(q.score)}, score band ${Math.round(q.band * 100)}`}>
        <path d={dialArc(-1, 1, cx, cy, r)} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={9} strokeLinecap="round" />
        <path d={dialArc(-q.band, q.band, cx, cy, r)} fill="none" stroke={C.neutralFill} strokeOpacity={0.35} strokeWidth={9} data-lean-band />
        {q.score != null && q.score !== 0 ? <path d={dialArc(0, q.score, cx, cy, r)} fill="none" stroke={fill} strokeWidth={9} style={{ filter: `drop-shadow(0 0 4px ${fill})` }} /> : null}
        {tip ? <line x1={cx} y1={cy} x2={tip.x} y2={tip.y} stroke="var(--color-fg)" strokeWidth={2} strokeLinecap="round" /> : null}
        <circle cx={cx} cy={cy} r={3.5} fill="var(--color-fg)" />
        <text x={cx} y={cy + 30} textAnchor="middle" fontSize={20} fill="var(--color-fg)" className="mono">{signed(q.score)}</text>
        <text x={cx - r} y={cy + 9} textAnchor="middle" fontSize={8} fill="var(--color-muted)">−1</text>
        <text x={cx + r} y={cy + 9} textAnchor="middle" fontSize={8} fill="var(--color-muted)">+1</text>
      </svg>
      <div className="mt-auto" title={`Long share against the share needed${q.need != null ? ` (${pct(q.need)})` : ""}`}>
        <div className="relative h-2 w-full overflow-hidden rounded-full" style={{ background: C.track }}>
          {q.long != null ? <span className="absolute inset-y-0 left-0" style={{ width: `${q.long * 100}%`, background: C.bullFill }} /> : null}
          {q.short != null ? <span className="absolute inset-y-0 right-0" style={{ width: `${q.short * 100}%`, background: C.bearFill }} /> : null}
          {q.need != null ? <span className="absolute -top-0.5 h-3 w-px bg-white/80" style={{ left: `${q.need * 100}%` }} data-quorum-need aria-hidden="true" /> : null}
        </div>
        <div className="mono mt-1 flex justify-between text-[10.5px] text-fg-2">
          <span className="text-bull">▲ {pct(q.long)}</span>
          <span className="text-muted">need &gt; {pct(q.need)}</span>
          <span className="text-bear">▼ {pct(q.short)}</span>
        </div>
      </div>
    </Inst>
  );
}

function GuardInst({ e }: { e: any }) {
  const g = guardLampsOf(e);
  return (
    <Inst id="guardrails" title="Guardrails"
      right={g.side ? <span className="flex items-center gap-1.5"><span className={g.side === "BUY" ? "text-bull" : "text-bear"}>{g.side === "BUY" ? "▲" : "▼"}</span>{g.allowed != null ? <Lamp label={g.allowed ? "clear" : "held"} tone={g.allowed ? "ok" : "late"} /> : null}</span> : null}>
      {g.lamps.length ? (
        <div className="grid flex-1 grid-cols-3 content-center gap-1.5" role="list" aria-label="Guardrails of the lead side">
          {g.lamps.map((l) => {
            const c = TONE_VAR[l.tone];
            return (
              <span key={l.id} role="listitem" title={l.title} data-guard={l.id} data-pass={l.pass ? "yes" : "no"}
                className="mono flex h-8 items-center justify-center rounded-md border text-[11px] font-semibold tracking-[0.06em]"
                style={l.pass
                  ? { color: c.text, opacity: 0.55, borderColor: `color-mix(in srgb, ${c.fill} 30%, transparent)` }
                  : { color: c.text, background: `color-mix(in srgb, ${c.fill} 16%, transparent)`, borderColor: `color-mix(in srgb, ${c.fill} 60%, transparent)`, boxShadow: `0 0 10px color-mix(in srgb, ${c.fill} 35%, transparent)` }}>
                {l.code}
              </span>
            );
          })}
        </div>
      ) : <div className="flex flex-1 items-center justify-center"><Lamp label="no guardrails" tone="off" /></div>}
    </Inst>
  );
}

function EventInst({ cal, now }: { cal: any; now: number }) {
  const ev = nextEventOf(cal, now);
  const risk = Array.isArray(cal?.risk?.active) && cal.risk.active.length > 0;
  const t = ev ? Date.parse(ev.time) : null;
  const proj = (x: any) => (x == null || x === 0 ? <span className="text-fg-2">◆</span> : x > 0 ? <span className="text-bull">▲</span> : <span className="text-bear">▼</span>);
  return (
    <Inst id="event" title="Next event" right={<Lamp label={risk ? "risk on" : cal ? "clear" : "unread"} tone={risk ? "late" : cal ? "ok" : "off"} />}>
      {ev && t != null ? (
        <a href="/#/calendar" className="flex flex-1 flex-col gap-1.5" data-next-event={ev.title}>
          <span className="truncate text-[12.5px] text-fg" title={ev.title}>{ev.title}</span>
          <span className="mono text-[24px] leading-none font-semibold text-ok" style={{ textShadow: `0 0 14px ${TONE_VAR.ok.fill}` }}>{countdown(t - now)}</span>
          <span className="mono text-[10.5px] text-muted">{clockPair(t)}</span>
          <span className="mono mt-auto flex gap-4 text-[11px] text-fg-2" title="The Calendar Agent's gold projection for a print above or below the forecast">
            <span>above {proj(ev.projection?.gold_if_above_forecast)}</span><span>below {proj(ev.projection?.gold_if_below_forecast)}</span>
          </span>
        </a>
      ) : <div className="flex flex-1 items-center justify-center"><Lamp label={cal ? "none this week" : "calendar unread"} tone="off" /></div>}
    </Inst>
  );
}

function WitnessInst({ e }: { e: any }) {
  const w = witnessBarsOf(e);
  return (
    <Inst id="witnesses" title="Signal sources" wide className="xl:row-span-2" right={<span className="text-muted">{w.rows.filter((r) => r.voting).length} vote</span>}>
      <div className="grid grid-cols-2 gap-3" title="The weighted average score of the voting technical signal sources and of the voting fundamental ones, with their share of the vote">
        {([["Technical", w.split.tech], ["Fundamental", w.split.fund]] as const).map(([name, x]) => (
          <div key={name} data-split={name}>
            <div className="mb-1 flex items-baseline justify-between text-[10.5px]"><span className="tracking-[0.08em] text-muted uppercase">{name}</span><span className="mono text-fg">{x ? signed(x.lean) : "—"}<span className="ml-1 text-muted">{x ? pct(x.share) : ""}</span></span></div>
            <DivergingBar value={x?.lean ?? null} height={8} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-col gap-1.5" role="list" aria-label="Signal sources: directional score, thickness by weight">
        {w.rows.length ? w.rows.map((r) => (
          <div key={r.key} role="listitem" className={clsx("grid grid-cols-[7.5rem_minmax(0,1fr)_2.4rem] items-center gap-2 text-[11px]", !r.voting && "opacity-40")}
            title={[r.name, r.weight != null ? `weight ${pct(r.weight)}` : null, r.note].filter(Boolean).join(" · ")} data-witness={r.key} data-voting={r.voting ? "yes" : "no"}>
            <span className="truncate text-fg-2">{r.name}</span>
            <DivergingBar value={r.lean} height={r.thick} />
            <span className="mono text-right text-fg-2">{signed(r.lean)}</span>
          </div>
        )) : <Lamp label="no signal sources" tone="off" />}
      </div>
    </Inst>
  );
}

function RoomsInst({ e, levels }: { e: any; levels: any }) {
  const rooms = roomsOf(e);
  const d = decisionOf(e, null);
  // Only well-formed axes (a key, a label, a number or null): a partial read draws what it has.
  const axes = (Array.isArray(levels?.regime?.axes) ? levels.regime.axes : [])
    .filter((a: any) => a && typeof a === "object" && typeof a.key === "string")
    .map((a: any) => ({ key: a.key, label: typeof a.label === "string" ? a.label : a.key, value: typeof a.value === "number" && Number.isFinite(a.value) ? a.value : null }));
  const hasRegime = axes.some((a: any) => a?.value != null);
  const chaos = levels?.regime?.chaos === true;
  return (
    <Inst id="rooms" title="Rooms" wide right={hasRegime ? <span className="text-muted">{regimeText(axes) ?? "regime"}</span> : null}>
      <div className="flex flex-1 flex-wrap items-center justify-around gap-3">
        <div className="flex flex-wrap items-end justify-around gap-3">
          {rooms.map((r) => (
            <div key={r.key} className={clsx("flex flex-col items-center gap-1", r.stale && "opacity-40")} data-room={r.key}
              title={`${r.tf}: score ${signed(r.lean)}${r.decision ? ` · ${r.decision}` : ""}${r.label ? ` · ${r.label}` : ""}`}>
              <Ring pct={r.pct} tone={r.lean == null ? "off" : dirTone(r.dir)} size={58} label={signed(r.lean)} aria={`${r.tf} score ${signed(r.lean)}`} />
              <span className="mono flex items-center gap-1 text-[11px] text-fg-2">
                {r.tf}
                {r.trend ? <b className={clsx("text-[12px]", r.trend === "up" ? "text-bull" : r.trend === "down" ? "text-bear" : "text-fg-2")} data-trend={r.trend}>{TREND_GLYPH[r.trend] ?? "·"}</b> : null}
              </span>
            </div>
          ))}
          <div className="flex flex-col items-center gap-1" data-room="M5" title="The Prophet R38 confirmation of the latest closed 5m bar: the entry trigger, not a vote">
            <span className="flex h-[58px] w-[58px] items-center justify-center rounded-xl border text-center text-[10.5px] leading-tight"
              style={{ color: TONE_VAR[d.m5.tone].text, borderColor: `color-mix(in srgb, ${TONE_VAR[d.m5.tone].fill} 45%, transparent)` }}>{d.m5.word}</span>
            <span className="mono text-[11px] text-fg-2">5m</span>
          </div>
        </div>
        {hasRegime ? (
          <div className="w-[170px] shrink-0" data-regime title="Hurst, efficiency, z-score, volume, cycles and entropy, each scaled 0 to 100">
            <RegimeRadar axes={axes} size={130} color={chaos ? C.bear : C.cyan} />
          </div>
        ) : <Lamp label="regime unread" tone="off" />}
      </div>
    </Inst>
  );
}

function PlanTape({ plan }: { plan: PlanR }) {
  const W = 520, H = 64, y = 30;
  const x = rScale(plan, W);
  const marks: { r: number; label: string; tone: LampTone; key: string }[] = [
    { key: "sl", r: -1, label: "SL", tone: "fault" },
    ...(plan.tp1 != null ? [{ key: "tp1", r: plan.tp1, label: "TP1", tone: "ok" as LampTone }] : []),
    ...(plan.tp2 != null ? [{ key: "tp2", r: plan.tp2, label: "TP2", tone: "ok" as LampTone }] : []),
  ];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Plan in R: stop −1R${plan.tp1 != null ? `, TP1 ${rWord(plan.tp1)}` : ""}${plan.tp2 != null ? `, TP2 ${rWord(plan.tp2)}` : ""}`} data-plan-tape>
      <line x1={x(-1)} y1={y} x2={x(0)} y2={y} stroke={TONE_VAR.fault.fill} strokeOpacity={0.45} strokeWidth={4} />
      <line x1={x(0)} y1={y} x2={x(Math.max(plan.tp2 ?? 0, plan.tp1 ?? 0))} y2={y} stroke={TONE_VAR.ok.fill} strokeOpacity={0.45} strokeWidth={4} />
      {plan.zone ? <rect x={x(plan.zone.lo)} y={y - 9} width={Math.max(2, x(plan.zone.hi) - x(plan.zone.lo))} height={18} rx={3} fill={TONE_VAR.ok.fill} fillOpacity={0.16} stroke={TONE_VAR.ok.fill} strokeOpacity={0.5} data-plan-zone /> : null}
      <line x1={x(0)} y1={y - 12} x2={x(0)} y2={y + 12} stroke="var(--color-fg)" strokeWidth={1.5} />
      <text x={x(0)} y={y + 24} textAnchor="middle" fontSize={9} fill="var(--color-fg-2)">0</text>
      {marks.map((m) => (
        <g key={m.key} data-plan-mark={m.key}>
          <circle cx={x(m.r)} cy={y} r={5} fill={TONE_VAR[m.tone].fill} style={{ filter: `drop-shadow(0 0 4px ${TONE_VAR[m.tone].fill})` }} />
          <text x={x(m.r)} y={y - 12} textAnchor="middle" fontSize={9} fill="var(--color-muted)">{m.label}</text>
          <text x={x(m.r)} y={y + 24} textAnchor="middle" fontSize={9} fill={TONE_VAR[m.tone].text} className="mono">{rWord(m.r)}</text>
        </g>
      ))}
      {plan.now != null ? <path d={`M ${x(plan.now)} ${y - 15} l -5 -7 h 10 z`} fill="var(--color-fg)" data-plan-now><title>{`now ${rWord(plan.now)}`}</title></path> : null}
    </svg>
  );
}

function PlanInst({ e, s }: { e: any; s: any }) {
  const plan = planROf(e, s);
  if (!plan) {
    return (
      <Inst id="plan" title="Plan in R" wide right={<Lamp label="plan" value="none" tone="off" attr="plan-none" />}>
        <div className="flex flex-1 items-center gap-3 text-[12.5px] text-fg-2" data-plan="none">
          <span className="line-clamp-4 leading-relaxed" title={s?.headline ?? undefined}>{s?.headline ?? "No trade on this decision."}</span>
        </div>
      </Inst>
    );
  }
  return (
    <Inst id="plan" title="Plan in R" wide
      right={<span className="flex items-center gap-1.5"><span className={plan.side === "BUY" ? "text-bull" : "text-bear"}>{plan.side === "BUY" ? "▲ BUY" : "▼ SELL"}</span><span className="text-muted">{plan.source === "engine" ? "engine" : "strategy"}</span></span>}>
      <div data-plan={plan.side}><PlanTape plan={plan} /></div>
      <div className="mt-auto">
        <Kv items={[
          ["Entry zone", plan.zone ? `${rWord(plan.zone.lo)} … ${rWord(plan.zone.hi)}` : "at entry"],
          ["SL", rWord(-1)],
          ["TP1", <span className="text-ok">{rWord(plan.tp1)}</span>],
          ["TP2", <span className="text-ok">{rWord(plan.tp2)}</span>],
          ["Now", rWord(plan.now)],
          ["Min", plan.minR != null ? `${plan.minR}R` : "—"],
        ]} />
      </div>
    </Inst>
  );
}

/** The trading-mode knob, Auto and Veto: lib/tradingMode.ts, the same read, write and confirms as the Decision card. */
function ModeKnob({ tm, owner, current }: { tm: TradingMode; owner: boolean; current: string | null }) {
  const locked = !owner || tm.pinned || tm.mode == null;
  const lock = !owner ? "owner only" : tm.pinned ? "pinned by the server (TRADING_MODE)" : tm.mode == null ? "trading mode not read" : null;
  const pick = (v: string) => {
    if (locked || v === tm.mode) return;
    if (window.confirm(`Pin the trading mode ${tm.mode} → ${v} for the next 15m decision?`)) void tm.changeMode(v);
  };
  return (
    <div className="flex flex-col gap-1 py-1.5" data-switch="TRADING_MODE" data-switch-live={locked ? "no" : "yes"} title={["Trading mode", lock].filter(Boolean).join(" · ")}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <span className="mono text-fg">TRADING_MODE</span>
        <Segmented label="Trading mode" value={tm.mode ?? ""} disabled={locked} title={lock ?? undefined} onPick={pick} toneOf={() => "ok"}
          options={TRADING_MODES.map((m) => ({ key: m, value: m, enabled: m !== tm.mode }))} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {tm.pinned ? <Lamp label="server pin" tone="late" attr="mode-state" />
          : tm.sel ? <Lamp label={tm.sel.auto ? "auto" : "owner pin"} tone={tm.sel.auto ? "ok" : "off"} attr="mode-state" /> : <Lamp label="mode" value="—" tone="off" attr="mode-state" />}
        {owner && !tm.pinned && tm.sel && !tm.sel.auto ? (
          <button type="button" className="btn" data-mode-auto onClick={() => { if (window.confirm(AUTO_CONFIRM)) void tm.postMode({ action: "auto" }); }}>Auto</button>
        ) : null}
        {owner && tm.lastAuto ? (
          <button type="button" className="btn border-late-fill/40 text-late" data-mode-veto title={`${tm.lastAuto.actor}: ${tm.lastAuto.from} → ${tm.lastAuto.to}`}
            onClick={() => { if (tm.lastAuto && window.confirm(vetoConfirm(tm.lastAuto))) void tm.postMode({ action: "veto" }); }}>Veto · {tm.lastAuto.from}</button>
        ) : null}
        {current && tm.mode && current !== tm.mode ? <span className="text-late">current {current}</span> : null}
        {tm.error ? <span className="text-fault" role="alert">not changed: {tm.error}</span> : null}
      </div>
    </div>
  );
}

function AlMode({ mode }: { mode: string }) {
  const t = TONE_VAR[mode === "on" ? "ok" : "shadow"];
  return <span className="mono rounded border px-1.5 py-px text-[10.5px] font-normal" style={{ color: t.text, borderColor: `color-mix(in srgb, ${t.fill} 45%, transparent)` }}>{mode}</span>;
}

// Algo Labs (owner 2026-12-12): the record stamps of the latest decision, per bar. Information only: nothing here is acted
// on or written, and no price is drawn (levels are counts). A surface not stamped on the decision reads "—".
function AlInst({ e }: { e: any }) {
  const a = alStampsOf(e);
  return (
    <Inst id="algo-labs" title="Algo Labs" wide
      right={<span className="mono text-[11px] text-fg-2" title={a.ageS != null ? `The Algo Labs 5m snapshot this decision read, ${Math.round(a.ageS / 60)} min old` : "The Algo Labs 5m snapshot this decision read"}>
        5m bar {clockPair(a.barMs)}</span>}>
      <div className="flex flex-col" role="list" aria-label="Algo Labs stamps of the latest decision">
        {a.rows.map((r) => (
          <div key={r.key} role="listitem" data-al={r.key} data-al-mode={r.mode ?? "none"} title={r.title}
            className="grid grid-cols-[76px_minmax(0,1fr)] items-start gap-x-2.5 border-t border-white/5 py-1.5 first:border-t-0 sm:grid-cols-[76px_64px_minmax(0,1fr)]">
            <span className="flex flex-col text-[12.5px] font-medium leading-[22px] text-fg">{r.label}{r.mode ? <span className="sm:hidden"><AlMode mode={r.mode} /></span> : null}</span>
            <span className="hidden leading-[22px] sm:block">{r.mode ? <AlMode mode={r.mode} /> : null}</span>
            <div className="col-start-2 flex min-w-0 flex-wrap gap-x-3.5 gap-y-1 sm:col-start-3">
              {r.cells.map((c) => (
                <span key={c.k} className="flex min-w-0 items-baseline gap-1.5" title={c.title} data-al-cell={c.k}>
                  <small className="shrink-0 text-[10px] tracking-[0.08em] whitespace-nowrap text-muted uppercase">{c.k}</small>
                  <b className="mono text-[12.5px] font-medium break-words text-fg" style={c.tone === "plain" ? undefined : { color: TONE_VAR[c.tone].text }}>{c.v}</b>
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Inst>
  );
}

function SentimentInst({ e, news }: { e: any; news: any }) {
  const v = sentimentOf(e, news);
  return (
    <Inst id="sentiment" title="Sentiment" right={v.link ? <span className="text-muted" title="Gold and the dollar">{v.link}</span> : null}>
      <div>
        <div className="mb-1 flex justify-between text-[10.5px] tracking-[0.08em] text-muted uppercase"><span>News 24h</span></div>
        {v.mix ? (
          <>
            <StackedBar mix={{ BUY: v.mix.bullish, WAIT: v.mix.neutral, SELL: v.mix.bearish }} height={9} />
            <div className="mono mt-1 flex justify-between text-[10.5px] text-fg-2"><span className="text-bull">▲ {v.mix.bullish}</span><span>◆ {v.mix.neutral}</span><span className="text-bear">▼ {v.mix.bearish}</span></div>
          </>
        ) : <Lamp label="news unread" tone="off" />}
      </div>
      <div className="mt-auto flex flex-col gap-1.5" aria-label="Drivers, change over 24h">
        <div className="text-[10.5px] tracking-[0.08em] text-muted uppercase">Drivers 24h</div>
        {v.drivers.map((x) => (
          <div key={x.key} className="grid grid-cols-[2.6rem_minmax(0,1fr)_3.4rem] items-center gap-2 text-[11px]" data-driver={x.key}>
            <span className="text-fg-2">{x.label}</span>
            <DivergingBar value={x.pct} max={2} height={6} />
            <span className="mono text-right text-fg">{x.pct == null ? "—" : `${x.pct > 0 ? "+" : x.pct < 0 ? "−" : ""}${Math.abs(x.pct).toFixed(2)}%`}</span>
          </div>
        ))}
      </div>
    </Inst>
  );
}

function DebiasInst({ e, rk }: { e: any; rk: any }) {
  const db = rk?.debias_summary ?? e?.debias_audit ?? null;
  const ch = rk?.calibration_health ?? null;
  const dc = ch?.decision_calibration ?? e?.confidence_calibration ?? null;
  const flags: any[] = Array.isArray(db?.bias_flags) ? db.bias_flags : [];
  const hasCrit = flags.some((f) => f.severity === "critical");
  const hasWarn = flags.some((f) => f.severity === "warn");
  const tone: LampTone = hasCrit ? "fault" : hasWarn ? "late" : db ? "ok" : "off";
  const label = hasCrit ? "bias alert" : hasWarn ? "echo warn" : db ? "clear" : "unread";
  const effConf = dc?.effective_confidence ?? dc?.shrunk ?? dc?.calibrated ?? null;
  return (
    <section className="relative flex min-h-[178px] min-w-0 flex-col gap-2 rounded-[14px] border border-white/9 bg-linear-to-b from-white/4 to-white/1 px-3.5 pt-3 pb-3.5"
      data-quant-os="debias" aria-label="Debias & Calibration">
      <h3 className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-semibold tracking-[0.14em] text-muted uppercase">
        <span>Debias &amp; Calibration</span>
        <span className="flex flex-wrap items-center gap-1.5 font-medium tracking-normal normal-case"><Lamp label={label} tone={tone} /></span>
      </h3>
      <Kv items={[
        ["N_eff / Raw", db ? `${db.n_eff ?? 0} / ${db.n_raw ?? 0}` : "—"],
        ["Redundancy", db?.redundancy_ratio != null ? `${Math.round(db.redundancy_ratio * 100)}%` : "—"],
        ["Conf Raw → Eff", e?.confidence != null ? `${pct(e.confidence)} → ${effConf != null ? pct(effConf) : "—"}` : "—"],
        ["Model WR (n)", ch?.n ? `${pct(ch.win_rate)} (n=${ch.n})` : "—"]
      ]} />
      <div className="mt-auto flex flex-wrap gap-1 pt-1">
        {flags.length ? flags.slice(0, 3).map((f) => (
          <span key={f.code} title={f.detail} className={clsx("mono rounded border px-1.5 py-0.5 text-[10px]",
            f.severity === "critical" ? "border-fault-fill/40 bg-fault-fill/15 text-fault" : "border-late-fill/40 bg-late-fill/15 text-late")}>
            {f.code}
          </span>
        )) : <span className="text-[11px] text-fg-2">No echo-chamber or overconfidence bias flagged.</span>}
      </div>
    </section>
  );
}

function RiskKernelInst({ rk }: { rk: any }) {
  const tca = rk?.tca_realistic ?? null;
  const th = rk?.risk_throttle ?? null;
  const v = rk?.var_template_per_001_lot ?? null;
  const tone: LampTone = th?.state === "halted" ? "fault" : th?.state === "throttled" || (tca?.net_r != null && tca.net_r < 0) ? "late" : rk ? "ok" : "off";
  const label = th?.state ? String(th.state) : rk?.status === "ok" ? "standby" : "unread";
  const sw = rk?.active_switches;
  const swNote = sw ? `Debias ${sw.debias_quorum_mode ?? "off"} · RegML ${sw.model_baseline_regularized ?? "off"}` : null;
  return (
    <section className="relative flex min-h-[178px] min-w-0 flex-col gap-2 rounded-[14px] border border-white/9 bg-linear-to-b from-white/4 to-white/1 px-3.5 pt-3 pb-3.5"
      data-quant-os="risk-kernel" aria-label="Risk Kernel & TCA">
      <h3 className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-semibold tracking-[0.14em] text-muted uppercase">
        <span>Risk Kernel &amp; TCA</span>
        <span className="flex flex-wrap items-center gap-1.5 font-medium tracking-normal normal-case"><Lamp label={label} tone={tone} /></span>
      </h3>
      <Kv items={[
        ["TCA Gross → Net", tca?.gross_r != null && tca?.net_r != null ? `${tca.gross_r}R → ${tca.net_r}R` : "—"],
        ["Cost Drag / Trade", tca?.avg_cost_r_per_trade != null ? `${tca.avg_cost_r_per_trade}R` : "—"],
        ["Kelly / DD Throttle", th ? `${th.multiplier ?? 1}x (${th.effective_risk_pct ?? 0}%)` : "—"],
        ["24h 95% VaR (0.01)", v?.var_95_usd != null ? `$${v.var_95_usd} (CVaR $${v.cvar_95_usd})` : "—"]
      ]} />
      <div className="mt-auto pt-1 text-[11px] text-fg-2">
        {th?.reason ? th.reason : swNote ? `${swNote} · realistic cost model` : "Realistic cost model (spread, 8-pt slip, $7 comm, swap)"}
      </div>
    </section>
  );
}

// ── The cockpit ────────────────────────────────────────────────────────────────────────────────────────────────────

export type CockpitProps = {
  e: any; s: any; news?: any; cal: any; levels: any; tm: TradingMode; role: Role; now: number;
  /** Optional /api/risk-kernel snapshot for Debias & Risk Kernel cockpit cards. */
  rk?: any;
  /** The chart (the page passes <PriceChart />, unchanged); a render check passes a placeholder. */
  chart?: ReactNode;
  /** A feature-switch payload held still for a render check; the page's rack reads its own. */
  fs?: unknown;
};

/** Pure SSR-friendly view of War Room › Cockpit: the rail, the chart, the instruments. */
export function WarRoomCockpitView({ e, s, news = null, cal, levels, tm, role, now, rk = null, chart, fs }: CockpitProps) {
  const next = nextEventOf(cal, now);
  const rail = railOf({ e, s, cal, next, cd: next ? countdown(Date.parse(next.time) - now) : null, now,
    mode: tm.mode || e?.trading_mode ? { mode: tm.mode, pinned: tm.pinned, auto: tm.sel ? tm.sel.auto === true : null } : null });
  const owner = role === "owner";
  return (
    <div className="flex flex-col gap-3" data-wr-cockpit>
      <h2 className="sr-only">Cockpit instruments</h2>
      <div className="flex flex-wrap gap-1.5" data-wr-rail>
        {rail.map((l) => <Lamp key={l.key} attr={l.key} label={l.label} value={l.value} tone={l.tone} title={l.title} />)}
      </div>
      {chart}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4" data-wr-instruments>
        <DecisionInst e={e} s={s} />
        <QuorumInst e={e} />
        <GuardInst e={e} />
        <EventInst cal={cal} now={now} />
        <WitnessInst e={e} />
        <RoomsInst e={e} levels={levels} />
        <PlanInst e={e} s={s} />
        <SwitchRack data={e} fs={fs} id="controls" title="Controls" rackOf={(p) => warRoomRackOf(p, e, role)} foot={null} master={false}
          lead={<ModeKnob tm={tm} owner={owner} current={e?.trading_mode ?? null} />} />
        <div className="min-w-0" data-inst="session"><SessionClock compact /></div>
        <SentimentInst e={e} news={news} />
        <AlInst e={e} />
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-wr-quant-os>
        <DebiasInst e={e} rk={rk} />
        <RiskKernelInst rk={rk} />
      </div>
    </div>
  );
}

/** A 30 s clock for the countdowns (fixed in a render check). */
export function useNow(fixed: number | null = null, everyMs = 30_000): number {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => { if (fixed != null) return; const id = window.setInterval(() => setNow(Date.now()), everyMs); return () => window.clearInterval(id); }, [fixed, everyMs]);
  return fixed ?? now;
}

// ── Records ────────────────────────────────────────────────────────────────────────────────────────────────────────

function Words({ items, tone, label }: { items: unknown; tone: "ok" | "late"; label: string }) {
  const list = (Array.isArray(items) ? items : []).filter((x): x is string => typeof x === "string" && x !== "");
  if (!list.length) return null;
  return (
    <ul className="space-y-1 text-[12px]" aria-label={label}>
      {list.map((x, i) => <li key={i} className={clsx("flex gap-1.5", tone === "late" ? "text-late" : "text-fg")}><span aria-hidden="true" className={tone === "ok" ? "text-ok" : "text-late"}>{tone === "ok" ? "·" : "!"}</span>{x}</li>)}
    </ul>
  );
}

/** Pure SSR-friendly view of War Room › Records: the rooms' threads (`threads`), then the decision's words, guardrails, witness notes and the market context. */
export function WarRoomRecordsView({ e, s, threads }: { e: any; s: any; threads?: ReactNode }) {
  const lead = leadOf(e);
  const board = witnessBoard(e?.witnesses, leanBandOf(e));
  const notes = [...board.counting, ...board.context].filter((r) => r.note);
  const sides = obj(e?.guardrails) ? ([["long", "▲ BUY"], ["short", "▼ SELL"]] as const) : [];
  return (
    <div className="flex flex-col gap-4" data-wr-records>
      {threads}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Decision" hint="The council's words on the latest decision.">
          <div className="space-y-2.5" data-record="decision">
            <p className="text-[13px] leading-relaxed text-fg">{e?.summary ?? s?.headline ?? "No decision yet."}</p>
            {e?.summary_plan_note?.text ? <p className="text-[11.5px] leading-relaxed text-late" aria-label="Plan traded">{e.summary_plan_note.text}</p> : null}
            <Words items={e?.reasons} tone="ok" label="Reasons" />
            <Words items={e?.risks} tone="late" label="Risks" />
            <Words items={e?.cautions ?? s?.cautions} tone="late" label="Cautions" />
            {!e && Array.isArray(s?.vetoes) && s.vetoes.length ? (
              <ul className="space-y-1 text-[12px]">{s.vetoes.map((v: string, i: number) => <li key={i} className="flex gap-1.5 text-fault"><ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />{v}</li>)}</ul>
            ) : null}
          </div>
        </Panel>
        <Panel title="Guardrails" hint="Each side's checks with their detail.">
          {sides.length ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-record="guardrails">
              {sides.map(([k, title]) => {
                const g = e.guardrails[k];
                return (
                  <div key={k} className={clsx(lead !== k && "opacity-70")}>
                    <div className="mb-1 flex items-center justify-between text-[11.5px]"><span className={k === "long" ? "text-bull" : "text-bear"}>{title}</span><span className={g?.allowed ? "text-ok" : "text-late"}>{g?.allowed ? "allowed" : "held"}</span></div>
                    <ul className="space-y-1 text-[11px]">
                      {(Array.isArray(g?.checks) ? g.checks : []).filter((c: any) => obj(c)).map((c: any) => (
                        <li key={c.id} className="flex gap-1.5"><span className={c.pass ? "text-ok" : "text-late"} aria-label={c.pass ? "passes" : "holds"}>{c.pass ? "✓" : "✕"}</span><span className="text-fg-2">{checkLabel(c.id, e.rules)}</span><span className="min-w-0 flex-1 text-right text-muted">{c.detail}</span></li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          ) : <p className="text-[12px] text-muted">No guardrails on this decision.</p>}
        </Panel>
        <Panel title="Signal source notes" hint="What each signal source said, the voting ones first.">
          {notes.length ? (
            <ul className="space-y-1 text-[11.5px]" data-record="witnesses">
              {notes.map((r) => <li key={r.key} className="flex gap-2"><span className="w-28 shrink-0 text-fg-2">{r.name}</span><span className="min-w-0 flex-1 text-fg">{r.note}</span></li>)}
            </ul>
          ) : <p className="text-[12px] text-muted">No signal source notes.</p>}
        </Panel>
        <Panel title="Market context" hint="The market the council read.">
          <div data-record="context">
            {e?.context?.market ? <CouncilContext c={e.context.market} calendar={(Array.isArray(e?.witnesses) ? e.witnesses : []).find((w: any) => w?.key === "CALENDAR")} /> : <p className="text-[12px] text-muted">No market context.</p>}
          </div>
        </Panel>
      </div>
    </div>
  );
}
