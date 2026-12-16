import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import clsx from "clsx";
import { AlertTriangle, ChevronDown, ChevronRight, Lock, LockOpen, Maximize2, Minus, Network, Pin, Plus, X } from "lucide-react";
import { Dot, Hint, PollError, Skeleton, phaseOf } from "../components/ui";
import { get } from "../lib/api";
import { usePoll, type Poll } from "../lib/usePoll";
import { CHIP, T, TEXT, rgba, type Tone } from "../lib/tokens";
import { GATING_READS, arr, intelGet, num, obj, str } from "../lib/intel";
import { confirmText, errorWords, isTokens, optionsOf, rowOf, valueText, type SwitchRow, type SwitchValue } from "../lib/featureSwitches";
import { gmt7ClockOf, utcClockOf } from "../lib/entryZone";
import { homeOf } from "../lib/switchHomes";
import SwitchCard from "../components/SwitchCard";
import {
  AMD_IDS, ICT_IDS, PRE_IDS, CONTROL_HINT, CONTROL_ROUTES, ERA_WARNING, EV_WARNING, GATE_IDS, GUARD_IDS, MODE_LIST, NODE_BY_ID, OWNER_ONLY, QUORUM_PROMPT_MISMATCH, STAGES, STATE_TONE, STATE_WORD,
  WHERE_HINT, WHERE_TEXT, clockPair, directional, eaLine, eaSide, edgeOf, freshOf, leanTone, omegaSetting, omegaValueError, overallOf, pct, resultOf, sendChange,
  signedText, smcRecordLines, mssRows, mssTallyLine, strategyLine, weightText, witnessNodeId, witnessesOf, numberOf, numberText, stepNumber, sameTokens, tapToken, tokenChangeText, TOKEN_HINT,
  MODE_LIST as ROOM_MODE_LIST, ROOM_FROZEN_TEXT, ROOM_SOURCE_WORD, previewRoomPin, roomEvidenceLines, roomErrorWords, roomOf, roomText, stepRoom,
  ARM_VERDICT_WORD, WEIGHTS_BOUNDS, WEIGHTS_READ_ONLY_NOTE, WEIGHTS_UNPINNED_NOTE, accPct, armAccuracyText, weightDelta, weightPct, weightsOf,
  IMPACT_DAYS, PIN_REFUSED_WORD, dayClockPair, WEIGHTS_CONFIRM_WORD, WEIGHTS_ROUTES, WEIGHTS_SOURCE_WORD, WITNESS_WORD, draftChanges, draftOf, draftProblemText, draftProblems, draftSum, impactOf, impactVerdict, impactWorse,
  ownerPinOf, pinWeights, previewImpact, previewPin, setDraftWeight, transitionText, weightsErrorWords,
  type ImpactView, type WeightsBounds, type WeightsDraft, type WeightRow, type WeightGroup,
  boundsText, stripLegend, stripSegTitle, stripText, STRATEGY_NOT_COUNTED, effectiveWeightsOf, weightGroupsOf, weightStripOf, type WeightStrip, type WeightsView, type OwnerPin,
  KNOB_IDS, knobErrorWords, knobEvidenceLines, knobOf, knobRangeText, knobRevertText, knobText, previewKnob, stepKnob,
  type Change, type Control, type EdgeState, type Knob, type NodeDef, type OwnerResult, type Result, type Setting, type StageId, type State, type Witness
} from "../lib/gating";

// Execution › Gating (owner 2026-12-02: "visualisasi kartu panel gating di Nexus > Execution > Gating ... sehingga semua rule
// diketahui, transparan, dan adjustable di kartu ini"; the owner-approved mockup "Gating", phase 1). Every rule between the
// witnesses and the EA as a node graph in the order the code applies it, with the latest decision's results, from one read
// (GET /api/gating, src/gating-view.mjs: price-free, nothing recomputed here). The owner changes a rule only where a write
// path already exists (lib/gating.ts CONTROL_ROUTES: FS1, the Omega settings, the control, the trading mode and the
// strategy arm; PR-G2.2: the council knobs, previewed with their shadow evidence first; PR-G2.3: the room pin per mode,
// previewed with the learner's replay), each change confirmed; everything
// else is read only with where it changes. The graph is plain SVG and
// HTML with pan and zoom; a phone gets the same nodes as a staged list with a graph toggle, and the side panel becomes a
// bottom sheet. GatingView is pure and null-safe (the render check renders it over test/fixtures/nexus-gating/*.json).

export type QuorumTab = "rule" | "weights" | "arms" | "history";
type Status = { phase: "saving" } | { phase: "saved"; at: number } | { phase: "failed"; error: string };
/** `knob`: a council knob's preview on screen (the render check's views of the preview and its refusals). */
export type Initial = { sel?: string | null; mode?: string; view?: "list" | "graph"; pending?: Change | null; status?: Status | null; statusFor?: Change | null; knob?: { id: string; draft?: number; preview?: any; error?: string } | null; room?: { mode: string; draft?: number; preview?: any; error?: string } | null;
  /** Item 7: the witness-weights editor's state on screen (the render check's views of the draft, the impact and the confirm). */
  /** Gating polish: the Quorum panel's tab on screen (default "rule"; the editor's state opens "weights"). */
  tab?: QuorumTab;
  /** Risk Gates' page tab on screen (owner 2026-12-11: the switches on a Setup tab of their own); `fs` holds the card's payload. */
  page?: GatingTab; fs?: unknown;
  weights?: { edit?: boolean; draft?: Record<string, number>; locked?: string[]; days?: number; preview?: any; impact?: any; confirm?: boolean; error?: string; status?: Status } | null };
/** `weights`: GET /api/weighting/engine's body for the Quorum node's read-only section (undefined while loading; `weightsError` when the read failed). */
export type GatingTab = "pipeline" | "setup";
/** #/gating/setup opens Setup (Master Switch's "On their cards" and a node's "changes on Setup" link). */
export const gatingTabOfHash = (hash: string): GatingTab => (/^#\/gating\/setup(?:$|\/)/.test(hash) ? "setup" : "pipeline");
export type ViewProps = { d: any; canControl?: boolean; poll?: Poll; unread?: boolean; initial?: Initial; onSaved?: () => void; fetchImpl?: typeof fetch; weights?: any; weightsError?: string | null };

const STAGE_TITLE: Record<StageId, string> = Object.fromEntries(STAGES.map((s) => [s.id, `${s.n} ${s.title}`])) as Record<StageId, string>;
const CODE = "mono whitespace-nowrap rounded-sm border border-white/10 bg-white/4 px-[5px] text-[10.5px] leading-4 text-slate-300";
const Chip = ({ tone, title, children, className }: { tone: Tone; title?: string; children: ReactNode; className?: string }) => <span className={clsx("chip", CHIP[tone], className)} title={title}>{children}</span>;
const SMALL_CHIP = "px-1.5 py-0 text-[10px]";
const STATE_GLYPH: Record<State, string> = { pass: "✓", fail: "✕", unread: "–", skip: "–", read: "◆" };

function ResultChip({ state, side, label, unread }: { state: State; side?: "long" | "short"; label?: string; unread?: boolean }) {
  const s: State = unread ? "unread" : state;
  const text = unread ? "—" : label ?? (s === "unread" ? "—" : s === "skip" ? "n/a" : STATE_WORD[s]);
  return (
    <span className={clsx("chip", CHIP[STATE_TONE[s]], SMALL_CHIP, "gap-1")} title={STATE_WORD[s]}>
      {side === "long" ? <span className="font-bold text-bull">▲</span> : side === "short" ? <span className="font-bold text-bear">▼</span> : null}{text}
    </span>
  );
}
function StateIcon({ state, unread }: { state: State; unread?: boolean }) {
  const s: State = unread ? "unread" : state;
  return <span className={clsx("inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-[11px]", CHIP[STATE_TONE[s]])} aria-label={STATE_WORD[s]}>{STATE_GLYPH[s]}</span>;
}
function WhereChip({ where }: { where: NonNullable<Setting["where"]> }) {
  return <span className={clsx("mono whitespace-nowrap rounded-sm border px-[5px] text-[9.5px] leading-4", where === "knob" || where === "auto" ? "border-white/10 text-fg-2" : "border-off-fill/30 text-off")} title={WHERE_HINT[where]}>{where === "config" ? "config" : where === "knob" ? "council knob" : where === "auto" ? "auto-tuned" : where === "fs1_page" ? "FS1 page" : "Omega page"}</span>;
}
function OwnerTag({ c }: { c: Control }) {
  const word = c.kind === "fs1" ? "FS1 · owner" : c.kind === "omega" ? "Omega settings · owner" : c.kind === "knob" ? "council knob · owner" : c.kind === "room_pin" ? "room pin · owner" : "owner route";
  return <span className="mono whitespace-nowrap rounded-sm border border-ok-fill/30 px-[5px] text-[9.5px] leading-4 text-ok" title={CONTROL_HINT[c.kind]}>{word}</span>;
}
const EraTag = () => <span className="mono rounded-sm border border-late-fill/35 px-1 text-[9.5px] leading-4 text-late" title="era: a change starts a new parity era.">era</span>;
const EvTag = () => <span className="mono rounded-sm border border-dashed border-late-fill/35 px-1 text-[9.5px] leading-4 text-late" title={EV_WARNING}>ev</span>;

function SettingLine({ s, unread }: { s: Setting; unread?: boolean }) {
  return (
    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-fg-2">
      <span className="mono text-[10.5px] text-muted">{s.k}</span>
      <span className="mono text-[10.5px] text-fg">{unread && s.control ? "—" : s.v}</span>
      {s.control ? <OwnerTag c={s.control} /> : s.where ? <WhereChip where={s.where} /> : null}
      {s.era ? <EraTag /> : null}{s.ev ? <EvTag /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- node cards

type Box = { x: number; y: number; w: number; h: number };
/** `weights`: GET /api/weighting/engine's body (the Quorum card's weight strip and the set in force; undefined while unread). */
type CardProps = { def: NodeDef; g: any; mode: string; unread: boolean; inList?: boolean; box?: Box; selected?: boolean; onSelect: (id: string) => void; weights?: any };
const CARD = "rounded-xl border bg-bar px-2.5 pb-2 pt-2 text-[11px] leading-[1.35] shadow-[0_2px_10px_rgba(0,0,0,0.35)] cursor-pointer text-left";

function Port({ side, top, mark }: { side: "in" | "out"; top: string; mark?: "long" | "short" }) {
  return (
    <span className={clsx("absolute h-2.5 w-2.5 rounded-full border border-white/25 bg-panel", side === "in" ? "-left-[5px]" : "-right-[5px]")} style={{ top, marginTop: -5 }} aria-hidden="true">
      {mark ? <span className={clsx("absolute -top-3 text-[9px]", side === "out" ? "-left-3" : "left-3", mark === "long" ? "text-bull" : "text-bear")}>{mark === "long" ? "▲" : "▼"}</span> : null}
    </span>
  );
}

function NodeShell({ id, selected, inList, box, onSelect, children, ports, className, pinned }: { id: string; selected?: boolean; inList?: boolean; box?: Box; onSelect: (id: string) => void; children: ReactNode; ports?: ReactNode; className?: string; pinned?: boolean }) {
  // A graph card sits at its box (left, top, width as a style object: React sets it through the DOM, which the CSP allows).
  return (
    <div role="button" style={!inList && box ? { left: box.x, top: box.y, width: box.w } : undefined} tabIndex={0} data-node={id} aria-pressed={selected ? "true" : "false"} onClick={(e) => { e.stopPropagation(); onSelect(id); }}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(id); } }}
      className={clsx(CARD, inList ? "relative mb-2 w-full" : "absolute", selected ? "border-ok-fill/60 ring-1 ring-ok-fill/40" : pinned ? "border-dashed border-ghost-fill/60 hover:border-ghost-fill/80" : "border-white/10 hover:border-white/25", className)}>
      {children}
      {inList ? null : ports}
    </div>
  );
}

function Head({ state, unread, title, code }: { state: State; unread: boolean; title: string; code: string }) {
  return (
    <div className="mb-1 flex min-w-0 items-center gap-1.5">
      <StateIcon state={state} unread={unread} />
      <span className="truncate text-[12.5px] font-semibold text-fg">{title}</span>
      <span className="mono ml-auto whitespace-nowrap text-[10px] text-muted">{code}</span>
    </div>
  );
}

function GuardCard({ def, g, mode, unread, inList, box, selected, onSelect, weights }: CardProps) {
  const r = resultOf(g, def.id);
  const th = def.threshold?.(g, mode) ?? null;
  const q = def.id === "quorum" ? obj(g?.quorum) : null;
  // Gating polish: the Quorum card shows the set in force from the engine read (its strip, and the pin), in place of the
  // decision's recorded weights id; without the read it keeps the decision's line.
  const wv = q ? weightsOf(weights) : null;
  const pinned = Boolean(wv && ownerPinOf(weights)?.pinned);
  const settings = def.settings(g).filter((s) => !(wv && s.k === "signal source weights"));
  return (
    <NodeShell id={def.id} selected={selected} inList={inList} box={box} onSelect={onSelect} pinned={pinned}
      ports={<><Port side="in" top="50%" /><Port side="out" top="38%" mark="long" /><Port side="out" top="62%" mark="short" /></>}>
      <Head state={overallOf(r)} unread={unread} title={def.title} code={def.code} />
      <div className="mb-1.5 text-fg-2">{def.rule}</div>
      <div className="mb-1 flex flex-wrap gap-1">
        <ResultChip state={r.long?.state ?? "unread"} side="long" unread={unread} />
        <ResultChip state={r.short?.state ?? "unread"} side="short" unread={unread} />
      </div>
      {q ? (
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <span className="mono text-bull">▲ {unread ? "—" : pct(q.long_share)}</span>
          <span className="mono text-bear">▼ {unread ? "—" : pct(q.short_share)}</span>
          <span className="text-muted">vs</span><span className="mono text-fg">&gt; {pct(obj(obj(g?.thresholds)?.modes)?.[mode]?.quorum_min)}</span>
          {QUORUM_PROMPT_MISMATCH ? <QuorumMismatchChip g={g} /> : null}
        </div>
      ) : null}
      {def.id === "no_veto" ? <VetoList inList={inList} /> : null}
      {th ? <div className="mt-1 flex flex-wrap items-center gap-1.5"><span className="text-muted">threshold</span><span className="text-fg-2">{th}</span><span className="text-[10px] text-muted">({mode})</span></div> : null}
      {settings.map((s) => <SettingLine key={s.k} s={s} unread={unread} />)}
      {wv ? <QuorumWeightsLine v={wv} weights={weights} g={g} /> : null}
      <div className="mono mt-1.5 truncate text-[9.5px] text-muted">{def.source}</div>
    </NodeShell>
  );
}

/** The weight strip (Gating polish): one stacked bar of the set's shares, grouped and shaded as the canvas groups the
 * witnesses; cyan while the tuner owns the set, violet while the owner's set is pinned. `ticks`: another set's group
 * boundaries above it (the editor's active set); `outline`: keys drawn with an outline (the witness just moved). */
function WeightStripBar({ s, h = 8, legend = false, ticks, outline, className }: { s: WeightStrip; h?: number; legend?: boolean; ticks?: number[]; outline?: string[]; className?: string }) {
  const fill = s.tone === "shadow" ? T.shadowFill : T.okFill;
  const total = s.total || 1;
  const counted = s.groups.filter((g) => g.counted);
  const last = counted[counted.length - 1]?.id;
  // A group the quorum does not count (STRATEGY, SW1) draws no width: a thin hatched marker where it sits in the order.
  const hatch = `repeating-linear-gradient(135deg, ${rgba(fill, 0.9)} 0 2px, transparent 2px 4px)`;
  const markers: { g: (typeof s.groups)[number]; at: number }[] = [];
  let acc = 0;
  for (const g of s.groups) { if (!g.counted) markers.push({ g, at: acc / total }); acc += g.share; }
  return (
    <div className={className}>
      {ticks?.length ? <div className="relative mb-0.5 h-1.5" aria-hidden="true">{ticks.map((x, i) => <span key={i} className="absolute top-0 h-1.5 w-px bg-fg-2" style={{ left: `${(x * 100).toFixed(2)}%` }} />)}</div> : null}
      <div role="img" aria-label={stripText(s)} className={clsx("relative flex w-full overflow-hidden rounded-[3px]", s.tone === "shadow" && "ring-1 ring-ghost-fill/50")} style={{ height: h }}>
        {counted.map((g) => g.segs.map((x, i) => (
          <span key={x.key} title={stripSegTitle(x, g)}
            className={clsx("block h-full shrink-0", outline?.includes(x.key) && "relative z-10 outline outline-1 -outline-offset-1 outline-fg")}
            style={{ width: `${((x.share / total) * 100).toFixed(3)}%`, background: rgba(fill, g.alpha), boxShadow: i === g.segs.length - 1 ? (g.id === last ? undefined : `inset -2px 0 0 ${T.panel}`) : `inset -1px 0 0 ${T.panel}` }} />
        )))}
        {markers.map(({ g, at }) => <span key={g.id} title={stripSegTitle(g.segs[0], g)} className="absolute top-0 z-20 block h-full w-[3px] -translate-x-1/2" style={{ left: `${(at * 100).toFixed(3)}%`, background: hatch, boxShadow: `0 0 0 1px ${T.panel}` }} />)}
      </div>
      {legend ? (
        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-fg-2">
          {s.groups.map((g) => g.counted
            ? <span key={g.id} className="inline-flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-[2px]" style={{ background: rgba(fill, g.alpha) }} aria-hidden="true" />{g.label} <span className="mono text-fg">{weightPct(g.share)}</span></span>
            : <span key={g.id} className="inline-flex items-center gap-1 text-muted" title={`stored ${weightPct(g.stored)}; the engine spreads it over D1, H4, H1 and M15 by their own weights`}><span className="inline-block h-2 w-2 rounded-[2px]" style={{ background: hatch }} aria-hidden="true" />{g.label} {STRATEGY_NOT_COUNTED}</span>)}
        </div>
      ) : null}
    </div>
  );
}

/** The Quorum card's set in force: the pin's badge, the set's id and the tuner, the strip and its one-line legend. */
function QuorumWeightsLine({ v, weights, g }: { v: WeightsView; weights: any; g: any }) {
  const pin = ownerPinOf(weights);
  const pinned = pin?.pinned === true;
  const s = weightStripOf(obj(obj(weights)?.active)?.weights, { groups: pin?.bounds.groups, pinned });
  const used = str(obj(g?.decision)?.weights_id);
  return (
    <div className="mt-1.5">
      {pinned ? <div className="mb-1"><Chip tone="shadow" className={clsx(SMALL_CHIP, "gap-1")}><Pin className="h-3 w-3" aria-hidden="true" />pinned by owner · since {dayClockPair(pin?.pinnedAt)}</Chip></div> : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-muted">weights</span><span className="mono text-fg">{v.id ?? "—"}</span>
        <Chip tone={pinned ? "shadow" : "plain"} className={SMALL_CHIP}>{pinned ? "owner's set" : v.mode === "auto" ? "tuner auto" : v.mode === "default" ? "frozen B-11" : v.mode}</Chip>
      </div>
      {s ? <><WeightStripBar s={s} h={7} className="mt-1" /><div className="mono mt-1 text-[10px] text-muted">{stripLegend(s)}</div></> : null}
      {used && used !== v.id ? <div className="mt-0.5 text-[10px] text-muted">this decision used <span className="mono">{used}</span></div> : null}
    </div>
  );
}

function QuorumMismatchChip(_: { g: any }) {
  return <Chip tone="late" className={SMALL_CHIP} title={`Known mismatch: the council's prompt states a fixed vote share of 0.5 (QUORUM_MIN) while this guardrail asks the mode's quorum_min. PR 802 fixes it.`}><AlertTriangle className="h-3 w-3" aria-hidden="true" />known mismatch</Chip>;
}

function VetoList({ inList }: { inList?: boolean }) {
  return (
    <div className={clsx("mt-1 rounded-lg border border-white/5 bg-black/20 px-2 py-1 text-[10.5px] text-fg-2", inList && "text-[11px]")}>
      <div><b className="text-fg">▲ long</b> Prophet ruthless cut loss (1H)</div>
      <div><b className="text-fg">▲ long</b> GMI verdict −3 · <b className="text-fg">▼ short</b> GMI verdict +3</div>
      <div><b className="text-fg">swing</b> composite sentiment ≤ −0.6 against</div>
    </div>
  );
}

function FlowCard({ def, g, mode, unread, inList, box, selected, onSelect }: CardProps) {
  const r = resultOf(g, def.id);
  const d = obj(g?.decision);
  const th = def.threshold?.(g, mode) ?? null;
  const two = def.id === "allowed";
  const ports = <>{two ? <><Port side="in" top="38%" /><Port side="in" top="62%" /></> : <Port side="in" top="50%" />}<Port side="out" top="50%" /></>;
  return (
    <NodeShell id={def.id} selected={selected} inList={inList} box={box} onSelect={onSelect} ports={ports}>
      <Head state={def.id === "stance" ? (unread ? "unread" : "read") : overallOf(r)} unread={unread} title={def.title} code={def.code} />
      <div className="mb-1.5 text-fg-2">{def.rule}</div>
      <div className="mb-1 flex flex-wrap gap-1">
        {two ? <><ResultChip state={r.long?.state ?? "unread"} side="long" label={r.long?.state === "fail" ? "blocked" : r.long?.state === "pass" ? "allowed" : undefined} unread={unread} />
          <ResultChip state={r.short?.state ?? "unread"} side="short" label={r.short?.state === "fail" ? "blocked" : r.short?.state === "pass" ? "allowed" : undefined} unread={unread} /></>
          : def.id === "stance" ? <StanceChips g={g} unread={unread} />
          : <ResultChip state={r.one?.state ?? "unread"} label={r.label} unread={unread} />}
      </div>
      {two && !unread ? <>
        <div className="mt-0.5 text-fg-2"><span className="text-bull">▲</span> long {r.long?.detail ?? "—"}</div>
        <div className="mt-0.5 text-fg-2"><span className="text-bear">▼</span> short {r.short?.detail ?? "—"}</div>
      </> : null}
      {def.id === "council" ? <KV k="source" v={unread ? "—" : str(d?.source) ?? "—"} /> : null}
      {def.id === "stance" ? <><KV k="bias" v={unread ? "—" : <BiasText bias={str(d?.bias)} />} /><KV k="confidence" v={unread ? "—" : pct(d?.confidence)} /></> : null}
      {th ? <KV k="floor" v={th} /> : null}
      {def.settings(g).map((s) => <SettingLine key={s.k} s={s} unread={unread} />)}
      <div className="mono mt-1.5 truncate text-[9.5px] text-muted">{def.source}</div>
    </NodeShell>
  );
}

function GateCard({ def, g, unread, inList, box, selected, onSelect }: CardProps) {
  const r = resultOf(g, def.id);
  return (
    <NodeShell id={def.id} selected={selected} inList={inList} box={box} onSelect={onSelect} ports={<><Port side="in" top="50%" /><Port side="out" top="50%" /></>}>
      <Head state={overallOf(r)} unread={unread} title={def.title} code={def.code} />
      <div className="mb-1.5 text-fg-2">{def.rule}</div>
      <div className="mb-1 flex flex-wrap items-center gap-1">
        <ResultChip state={r.one?.state ?? "unread"} label={r.label} unread={unread} />
        {!unread && r.one?.detail ? <span className="min-w-0 text-[10.5px] text-fg-2">{r.one.detail}</span> : null}
      </div>
      {def.settings(g).map((s) => <SettingLine key={s.k} s={s} unread={unread} />)}
      <div className="mono mt-1.5 truncate text-[9.5px] text-muted">{def.source}</div>
    </NodeShell>
  );
}

const KV = ({ k, v }: { k: string; v: ReactNode }) => <div className="mt-0.5 flex flex-wrap items-center gap-1.5"><span className="text-muted">{k}</span><span className="text-fg">{v}</span></div>;
function BiasText({ bias }: { bias: string | null }) {
  if (!bias) return <>—</>;
  const t = leanTone(bias === "BULLISH" ? 1 : bias === "BEARISH" ? -1 : 0);
  return <span className={TEXT[t.tone]}>{t.glyph} {bias.toLowerCase()}</span>;
}
function StanceWord({ s }: { s: string | null }) {
  if (!s) return <>—</>;
  const tone: Tone = s === "BUY" ? "bull" : s === "SELL" ? "bear" : "neutral";
  return <Chip tone={tone} className={SMALL_CHIP}>{s === "BUY" ? "▲" : s === "SELL" ? "▼" : "·"} {s}</Chip>;
}
function StanceChips({ g, unread }: { g: any; unread: boolean }) {
  const d = obj(g?.decision);
  if (unread || !d) return <ResultChip state="unread" unread />;
  const o = obj(d.overruled);
  return <><StanceWord s={str(d.stance)} />{o ? <Chip tone="fault" className={SMALL_CHIP} title={`overruled by ${o.by ?? "—"}: wanted ${o.wanted ?? "—"}`}>overruled</Chip> : null}</>;
}
const overruledText = (g: any): string | null => {
  const o = obj(obj(g?.decision)?.overruled);
  if (!o) return null;
  return `${str(o.wanted) ?? "trade"} held back: ${arr(o.failed).map((f: any) => str(f?.check) ?? "—").join(", ") || str(o.by) || "—"}`;
};

function FinalCard({ def, g, unread, inList, box, selected, onSelect }: CardProps) {
  const d = obj(g?.decision);
  const s = obj(obj(g?.execution)?.signal);
  const over = overruledText(g);
  return (
    <NodeShell id={def.id} selected={selected} inList={inList} box={box} onSelect={onSelect} className="border-white/20" ports={<><Port side="in" top="50%" /></>}>
      <Head state={unread ? "unread" : "read"} unread={unread} title={def.title} code={def.code} />
      <div className="mt-1 flex flex-wrap items-center gap-1.5"><span className="text-muted">stance</span>{unread ? "—" : <StanceWord s={str(d?.stance)} />}<span className="text-muted">bias</span>{unread ? "—" : <BiasText bias={str(d?.bias)} />}<span className="text-muted">conf</span><span className="mono text-fg">{unread ? "—" : pct(d?.confidence)}</span></div>
      <KV k="source" v={unread ? "—" : `${str(d?.source) ?? "—"}${d?.source !== "council" && str(d?.council_note) ? ` · ${d?.council_note}` : ""}`} />
      <div className="mt-0.5 flex flex-wrap items-center gap-1.5"><span className="text-muted">overruled</span>{unread || !over ? <span className="text-fg">{unread ? "—" : "no"}</span> : <Chip tone="fault" className={SMALL_CHIP}>{over}</Chip>}</div>
      <KV k="strategy" v={unread ? "—" : strategyLine(g)} />
      <div className="mt-1.5 rounded-lg border border-white/5 bg-black/20 px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5"><span className="text-muted">EA receives</span><span className="mono font-semibold text-fg">side {unread ? "—" : eaSide(g)}</span></div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5"><span className="text-muted">awaiting_reason</span><span className="mono text-fg">{unread ? "—" : str(s?.awaiting_reason) ?? (d?.stance === "WAIT" ? "— (a WAIT has none)" : "—")}</span></div>
      </div>
      <div className="mono mt-1.5 truncate text-[9.5px] text-muted">{def.source}</div>
    </NodeShell>
  );
}

function OmegaCard({ def, g, unread, inList, box, selected, onSelect }: CardProps) {
  const rc = resultOf(g, "flag_control"), rb = resultOf(g, "flag_blackout");
  const flag = (id: string, title: string, r: Result) => (
    <button type="button" data-node={id} onClick={(e) => { e.stopPropagation(); onSelect(id); }}
      className={clsx("flex min-w-0 flex-1 flex-col items-start gap-1 rounded-lg border px-2 py-1.5 text-left", selected ? "border-white/10" : "border-white/10 hover:border-white/25", "bg-black/25")}>
      <span className="text-[10.5px] text-muted">{title}</span>
      <ResultChip state={r.one?.state ?? "unread"} label={r.label} unread={unread} />
    </button>
  );
  return (
    <NodeShell id={def.id} selected={selected} inList={inList} box={box} onSelect={onSelect} ports={<Port side="in" top="0%" />}>
      <Head state={unread ? "unread" : "read"} unread={unread} title={def.title} code={def.code} />
      <div className="mb-1.5 text-fg-2">{def.rule}</div>
      <div className="mb-1.5 flex gap-1.5" aria-label="Flags the EA honours">{flag("flag_control", "Kill and pause", rc)}{flag("flag_blackout", "Event blackout", rb)}</div>
      <div className="mb-1 flex flex-wrap gap-1"><ResultChip state={unread || eaSide(g) === "NONE" || eaSide(g) === "—" ? "unread" : "pass"} label={unread ? undefined : eaSide(g) === "NONE" ? "no signal" : eaSide(g) === "—" ? "not evaluated" : `${eaSide(g)} signal`} unread={unread} /></div>
      {def.settings(g).map((s) => <SettingLine key={s.k} s={s} unread={unread} />)}
      <div className="mt-1 flex flex-wrap items-center gap-1.5"><span className="text-muted">writes</span><span className="mono text-[10.5px] text-fg">POST {CONTROL_ROUTES.omega.path}</span></div>
      <div className="mono mt-1.5 truncate text-[9.5px] text-muted">{def.source}</div>
    </NodeShell>
  );
}

function WitnessCard({ w, unread, inList, box, selected, onSelect }: { w: Witness; unread: boolean; inList?: boolean; box?: Box; selected?: boolean; onSelect: (id: string) => void }) {
  const lt = leanTone(unread ? null : w.lean);
  const dec = !unread && w.decision ? w.decision : null;
  return (
    <NodeShell id={witnessNodeId(w.key)} selected={selected} inList={inList} box={box} onSelect={onSelect} className="py-1.5" ports={<Port side="out" top="50%" />}>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-[11.5px] font-semibold text-fg">{w.label}</span>
        {w.liquidity ? <span className="mono rounded-sm border border-white/15 px-1 text-[9.5px] text-fg-2" title="Lens B's card for the council only: it never counts in the weighted vote.">council only</span>
          : !w.counts ? <span className="mono rounded-sm border border-off-fill/30 px-1 text-[9.5px] text-off" title="Context only: it never counts in the weighted vote.">not counted</span> : null}
        <span className="mono ml-auto text-[10px] text-muted" title="The weight in the weighted vote, auto-tuned (phase 2)">w {unread ? "—" : weightText(w.weight)}</span>
      </div>
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5">
        {dec ? <StanceWord s={dec} /> : null}
        <span className={clsx("mono", TEXT[lt.tone === "off" ? "plain" : lt.tone])}>{lt.glyph} {unread ? "—" : signedText(w.lean)}</span>
        <LeanBar lean={unread ? null : w.lean} tone={lt.tone} />
        {!unread && w.confidence != null ? <span className="mono text-[10px] text-muted">conf {pct(w.confidence)}</span> : null}
        {!unread && !w.available && !w.liquidity ? <span className="text-[10px] text-muted">unavailable</span> : null}
        {!unread && w.stale ? <span className="text-[10px] text-late">stale</span> : null}
      </div>
    </NodeShell>
  );
}
function LeanBar({ lean, tone }: { lean: number | null; tone: Tone }) {
  const fill = tone === "bull" ? T.bullFill : tone === "bear" ? T.bearFill : tone === "neutral" ? T.neutralFill : T.offFill;
  const w = lean == null ? 0 : Math.min(50, Math.abs(lean) * 50);
  return (
    <span className="relative inline-block h-1 w-12 rounded-full bg-white/10" aria-hidden="true">
      <span className="absolute left-1/2 top-[-2px] h-2 w-px bg-white/20" />
      {lean == null ? null : <span className="absolute top-0 h-1 rounded-full" style={{ background: fill, width: `${w}%`, left: lean >= 0 ? "50%" : `${50 - w}%` }} />}
    </span>
  );
}

function CardFor(p: CardProps) {
  const id = p.def.id;
  if ((GUARD_IDS as readonly string[]).includes(id)) return <GuardCard {...p} />;
  if ((GATE_IDS as readonly string[]).includes(id)) return <GateCard {...p} />;
  if (id === "final") return <FinalCard {...p} />;
  if (id === "omega") return <OmegaCard {...p} />;
  return <FlowCard {...p} />;
}

// ---------------------------------------------------------------- the graph's layout

const COLS = { W: { x: 0, w: 252 }, G1: { x: 330, w: 296 }, G2: { x: 660, w: 296 }, D: { x: 1010, w: 262 }, X: { x: 1330, w: 290 }, F: { x: 1680, w: 300 } } as const;
type Col = keyof typeof COLS;
const COL_GAP: Record<Col, number> = { W: 6, G1: 16, G2: 16, D: 22, X: 14, F: 60 };
const COL_OF: Record<string, Col> = {
  market_open: "G1", fresh: "G1", quorum: "G1", no_veto: "G1", levels: "G2", reward: "G2", zone_ahead: "G2", smc_zone_ahead: "G2", room: "G2", room_liquidity: "G2", pre_council_gates: "G1", amd_guard: "G2", amd_corroboration: "G2", ict_setup: "G2", mss_witness: "G2",
  allowed: "D", council: "D", confidence: "D", stance: "D", smc_confirm: "D", harmonic_prz: "D", harmonic_nav: "D",
  entry_trigger: "X", grid_adapt: "X", range_mode: "X", cell_gate: "X", arm_gate: "X", final: "F", omega: "F"
};
/** The node ids drawn in the graph, by column, in order. */
export function graphIds(ws: Witness[]): { id: string; col: Col }[] {
  return [...ws.map((w) => ({ id: witnessNodeId(w.key), col: "W" as Col })), ...[...GUARD_IDS, ...PRE_IDS, ...AMD_IDS, ...ICT_IDS, "allowed", "council", "confidence", "stance", "smc_confirm", "harmonic_prz", "harmonic_nav", ...GATE_IDS, "final", "omega"].map((id) => ({ id, col: COL_OF[id] }))];
}
const EST: Record<Col, number> = { W: 52, G1: 150, G2: 150, D: 140, X: 128, F: 230 };
/** Pure: each node's box from the measured heights (an estimate before the first measure), shorter columns centred. */
export function layoutOf(ids: { id: string; col: Col }[], heights: Record<string, number>): { pos: Record<string, Box>; w: number; h: number } {
  const pos: Record<string, Box> = {};
  const colY: Partial<Record<Col, number>> = {};
  for (const { id, col } of ids) {
    const y = colY[col] ?? 0;
    const h = heights[id] ?? (id === "quorum" || id === "no_veto" ? 190 : EST[col]);
    pos[id] = { x: COLS[col].x, y, w: COLS[col].w, h };
    colY[col] = y + h + COL_GAP[col];
  }
  const tall = Math.max(...Object.values(colY).map((v) => v ?? 0));
  for (const c of ["D", "X", "F"] as Col[]) {
    const off = Math.max(0, (tall - (colY[c] ?? 0)) / 2);
    for (const { id, col } of ids) if (col === c) pos[id] = { ...pos[id], y: pos[id].y + off };
  }
  const boxes = Object.values(pos);
  return { pos, w: Math.max(...boxes.map((b) => b.x + b.w)) + 40, h: Math.max(...boxes.map((b) => b.y + b.h)) + 40 };
}

const EDGE_STROKE: Record<EdgeState, { c: string; dash?: string }> = { pass: { c: T.okFill }, fail: { c: T.faultFill }, unread: { c: T.dim, dash: "5 5" } };
/** `ghost`: a witness edge into the Quorum while the owner's set is pinned (drawn violet, the pin's tone). */
type Edge = { d: string; s: EdgeState; w: number; o: number; label?: string; lx?: number; ly?: number; ghost?: boolean };
const curve = (x1: number, y1: number, x2: number, y2: number) => { const dx = Math.max(36, Math.abs(x2 - x1) / 2); return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`; };
const loop = (x1: number, y1: number, x2: number, y2: number) => `M${x1},${y1} C${x1 + 40},${y1} ${x1 + 40},${(y1 + y2) / 2} ${(x1 + x2) / 2},${(y1 + y2) / 2} S${x2 - 40},${y2} ${x2},${y2}`;

/** Pure: the edges, each coloured by the latest result upstream (pass ok, fail red, not evaluated grey dashed). */
export function edgesOf(g: any, pos: Record<string, Box>, ws: Witness[], unread: boolean, pinned = false): Edge[] {
  const out: Edge[] = [];
  const st = (s: State | undefined): EdgeState => (unread ? "unread" : edgeOf(s));
  const R = (id: string, f = 0.5): [number, number] => [pos[id].x + pos[id].w, pos[id].y + pos[id].h * f];
  const L = (id: string, f = 0.5): [number, number] => [pos[id].x, pos[id].y + pos[id].h * f];
  const add = (a: [number, number], b: [number, number], s: EdgeState, w = 1.6, o = 0.85, label?: string, loopy = false) =>
    out.push({ d: (loopy ? loop : curve)(a[0], a[1], b[0], b[1]), s, w, o, label, lx: (a[0] + b[0]) / 2, ly: (a[1] + b[1]) / 2 - 6 });
  for (const w of ws) {
    const id = witnessNodeId(w.key);
    if (!pos[id]) continue;
    if (w.liquidity) { add(R(id), L("council"), "unread", 1.2, 0.7); continue; }
    const on = !unread && directional(w);
    add(R(id), L("quorum"), on ? "pass" : "unread", 1.1, on ? (pinned ? 0.6 : 0.45) : 0.55);
    if (on && pinned) out[out.length - 1].ghost = true;
  }
  const fresh = resultOf(g, "fresh");
  for (const k of ["M15", "H1"]) if (pos[witnessNodeId(k)]) add(R(witnessNodeId(k)), L("fresh"), st(fresh.long?.state), 1.1, 0.4);
  if (pos[witnessNodeId("SESSION")]) add(R(witnessNodeId("SESSION")), L("market_open"), st(resultOf(g, "market_open").long?.state), 1.1, 0.4);
  for (const id of GUARD_IDS) {
    const r = resultOf(g, id);
    add(R(id, 0.38), L("allowed", 0.38), st(r.long?.state), 1.5);
    add(R(id, 0.62), L("allowed", 0.62), st(r.short?.state), 1.5);
  }
  // PR-RFC2a: the AMD guard feeds both sides' "allowed" (its check, in on); the corroboration is a caution for the council.
  if (pos.amd_guard) add(R("amd_guard"), L("allowed", 0.5), st(resultOf(g, "amd_guard").one?.state), 1.5);
  // The pre-council gates feed both sides' "allowed" (their pre_* checks, in on).
  if (pos.pre_council_gates) add(R("pre_council_gates"), L("allowed", 0.45), st(resultOf(g, "pre_council_gates").one?.state), 1.5);
  if (pos.amd_corroboration) add(R("amd_corroboration"), L("council", 0.7), "unread", 1.2, 0.7);
  // The ICT setup: context for the council (a caution or a confluence note in on), never a check.
  if (pos.ict_setup) add(R("ict_setup"), L("council", 0.8), "unread", 1.2, 0.7);
  // The MSS witness: a quorum witness in on (feeds "allowed" through the quorum), a counterfactual in record.
  if (pos.mss_witness) add(R("mss_witness"), L("allowed", 0.5), "unread", 1.2, 0.7);
  const allowed = resultOf(g, "allowed");
  const anyAllowed = allowed.long?.state === "pass" || allowed.short?.state === "pass";
  add(R("allowed"), L("council"), unread ? "unread" : anyAllowed ? "pass" : "fail", 1.8, 0.9, unread ? undefined : anyAllowed ? "allowed" : "both blocked", true);
  const council = resultOf(g, "council");
  add(R("council"), L("confidence"), st(council.one?.state), 1.8, 0.9, unread ? undefined : council.label === "skipped" ? "skipped" : undefined, true);
  add(R("confidence"), L("stance"), st(resultOf(g, "confidence").one?.state), 1.8, 0.9, undefined, true);
  add(R("stance"), L("smc_confirm"), "unread", 1.2, 0.6, undefined, true);
  // PR-RFC2b: the harmonic PRZ record, read only beside the stance (it acts on the key levels, never on a gate here).
  if (pos.harmonic_prz) add(R("stance"), L("harmonic_prz"), "unread", 1.2, 0.6, undefined, true);
  // PR-H2: the harmonic navigator's record, read only beside the stance (it informs the council and the key levels only).
  if (pos.harmonic_nav) add(R("stance"), L("harmonic_nav"), "unread", 1.2, 0.6, undefined, true);
  const stance = str(obj(g?.decision)?.stance);
  add(R("stance"), L("entry_trigger"), unread ? "unread" : stance === "BUY" || stance === "SELL" ? "pass" : "unread", 1.8, 0.9, unread ? undefined : stance ?? undefined);
  for (let i = 0; i < GATE_IDS.length - 1; i++) {
    const s = resultOf(g, GATE_IDS[i]).one?.state;
    add(R(GATE_IDS[i]), L(GATE_IDS[i + 1]), st(s === "skip" ? "pass" : s), 1.8, 0.9, undefined, true);
  }
  const last = resultOf(g, "arm_gate").one?.state;
  add(R("arm_gate"), L("final"), st(last === "skip" ? "pass" : last), 1.8, 0.9, unread ? undefined : `side ${eaSide(g)}`);
  const fx = pos.final.x + pos.final.w / 2;
  out.push({ d: `M${fx},${pos.final.y + pos.final.h} L${fx},${pos.omega.y}`, s: unread ? "unread" : "pass", w: 1.8, o: 0.9 });
  return out;
}

// ---------------------------------------------------------------- the side panel

function PanelSection({ title, children, right }: { title: ReactNode; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="border-b border-white/5 px-4 py-3">
      <h3 className="mb-2 flex flex-wrap items-center gap-2 text-[12px] font-medium text-muted">{title}{right}</h3>
      {children}
    </section>
  );
}

function ModesTable({ def, g, mode }: { def: NodeDef; g: any; mode: string }) {
  const rows = def.modes?.(g) ?? [];
  const live = str(obj(g?.thresholds)?.mode_in_force);
  return (
    <PanelSection title={<>Thresholds per mode <Hint text="From MODE_THRESHOLDS and the council's live knobs (src/decision-engine.mjs modeThresholds); the mode in force is marked." /></>}>
      <table className="w-full border-collapse text-[12px]">
        <thead><tr className="text-left text-[11px] text-muted"><th className="border-b border-white/10 py-1.5 pr-2 font-medium">mode</th><th className="border-b border-white/10 py-1.5 pr-2 font-medium">threshold</th><th className="border-b border-white/10 py-1.5 font-medium">where it changes</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.mode} className={clsx(r.mode === mode && "bg-white/3")}>
            <td className="border-b border-white/5 py-1.5 pr-2 text-fg">{r.mode}{r.mode === live ? <span className="ml-1 text-[10px] text-ok">in force</span> : null}</td>
            <td className="mono border-b border-white/5 py-1.5 pr-2 text-fg">{r.value}</td>
            <td className="border-b border-white/5 py-1.5"><Chip tone={r.where === "config" ? "off" : "plain"} className={SMALL_CHIP} title={WHERE_HINT[r.where]}>{WHERE_TEXT[r.where]}</Chip></td>
          </tr>))}</tbody>
      </table>
    </PanelSection>
  );
}

function ResultRow({ state, side, label, detail, unread }: { state: State; side?: "long" | "short"; label?: string; detail: string; unread: boolean }) {
  return (
    <div className="mb-1.5 flex items-start gap-2 rounded-lg border border-white/5 bg-black/20 px-2.5 py-2">
      <ResultChip state={state} side={side} label={label} unread={unread} />
      <span className="min-w-0 break-words text-[12px] leading-snug text-fg">{unread ? "—" : detail || "—"}</span>
    </div>
  );
}

function LatestSection({ def, g, unread }: { def: NodeDef; g: any; unread: boolean }) {
  const r = resultOf(g, def.id);
  const d = obj(g?.decision);
  const f = freshOf(g);
  return (
    <PanelSection title="Latest decision" right={!unread && d ? <><span className="mono text-[11px] text-fg-2">{clockPair(d.bar_close)}</span>{f ? <Chip tone={f.tone} className={SMALL_CHIP} title={f.title}>{f.text}</Chip> : null}</> : null}>
      {r.one ? <ResultRow state={r.one.state} label={r.label} detail={r.one.detail} unread={unread} />
        : <><ResultRow state={r.long?.state ?? "unread"} side="long" detail={r.long?.detail ?? ""} unread={unread} /><ResultRow state={r.short?.state ?? "unread"} side="short" detail={r.short?.detail ?? ""} unread={unread} /></>}
      {def.id === "quorum" && !unread ? <QuorumExtra g={g} /> : null}
    </PanelSection>
  );
}

/** PR-RFC2b-SMC: the SMC order-block zone_ahead record (the latest trade's verdict and the 7-day tally). No price. */
/** The MSS witness's per-timeframe table and its 7-day counterfactual tally (price-free). */
export function MssSection({ g, unread }: { g: any; unread: boolean }) {
  const m = obj(obj(g?.mss_witness)?.latest);
  const rows = mssRows(m);
  const tally = mssTallyLine(obj(g?.mss_witness)?.recent);
  return (
    <PanelSection title={<>Per timeframe <Hint text="decision.mss_witness (src/mss-witness.mjs): the newest BOS / CHoCH on each chart, its age in that chart's bars, whether it is fresh and with the 4H/1D swing structure, and the chart's weight in the directional score (5m is a trigger only). Under record the stance, trade, EA signal and Omega are as off." /></>} right={str(m?.mode) ? <Chip tone={m?.mode === "on" ? "ok" : m?.mode === "record" ? "shadow" : "off"} className={SMALL_CHIP}>{str(m?.mode)}</Chip> : null}>
      {unread || (!m && !tally) ? <p className="text-[12px] text-fg-2">No record read: MSS_WITNESS_MODE off, or the latest decision predates it.</p> : (
        <div className="flex flex-col gap-2 text-[12px] text-fg-2">
          {rows.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[12px]" data-mss-table="">
                <thead><tr className="border-b border-white/10 text-[11px] text-muted"><th className="py-1 pr-2 font-medium">TF</th><th className="px-2 py-1 font-medium">Side</th><th className="px-2 py-1 font-medium">MSS</th><th className="px-2 py-1 font-medium">Age</th><th className="px-2 py-1 font-medium">Fresh</th><th className="px-2 py-1 font-medium">HTF</th><th className="py-1 pl-2 font-medium">Weight</th></tr></thead>
                <tbody className="mono divide-y divide-white/5 text-slate-300">
                  {rows.map((r) => <tr key={r.tf} data-mss-tf={r.tf}><td className="py-1 pr-2 text-fg">{r.tf}</td><td className="px-2 py-1">{r.side}</td><td className="px-2 py-1">{r.kind}</td><td className="px-2 py-1">{r.age}</td><td className="px-2 py-1">{r.fresh ? "yes" : "no"}</td><td className="px-2 py-1">{r.trend}</td><td className="py-1 pl-2">{r.weight}</td></tr>)}
                </tbody>
              </table>
            </div>
          ) : null}
          {m ? <p>Directional score <span className="mono text-fg">{num(m?.lean) ? (m.lean >= 0 ? "+" : "") + fixedTwo(m.lean) : "—"}</span> · replay without <span className="mono text-fg">{str(m?.replay_without) ?? "—"}</span> · with <span className="mono text-fg">{str(m?.replay_with) ?? "—"}</span>{m?.would_change ? <> · <span className="text-fg">would change to {str(m?.to) ?? "—"}</span></> : null}</p> : null}
          {tally ? <p className="mono text-[11px]">{tally}</p> : null}
        </div>
      )}
    </PanelSection>
  );
}
const fixedTwo = (x: number) => x.toFixed(2);

export function SmcRecordSection({ g, unread }: { g: any; unread: boolean }) {
  const r = smcRecordLines(g);
  return (
    <PanelSection title={<>What it decided or would have <Hint text="decision.smc_zone_ahead (src/smc-zone-ahead.mjs): under record the check is computed and recorded only; the stance, trade, EA signal and Omega are as off." /></>} right={r.mode ? <Chip tone={r.mode === "on" ? "ok" : r.mode === "record" ? "shadow" : "off"} className={SMALL_CHIP}>{r.mode}</Chip> : null}>
      {unread || (!r.latest && !r.tally) ? <p className="text-[12px] text-fg-2">No record read: SMC_ZONE_AHEAD_MODE off, or the latest decision predates it.</p> : (
        <div className="flex flex-col gap-1.5 text-[12px] text-fg-2">
          {r.latest ? <p>Latest decision: <span className="text-fg">{r.latest}</span></p> : null}
          {r.trade ? <p>Its trade: <span className="text-fg">{r.trade}</span></p> : null}
          {r.tally ? <p className="mono text-[11px]">{r.tally}</p> : null}
        </div>
      )}
    </PanelSection>
  );
}

function QuorumExtra({ g }: { g: any }) {
  const q = obj(g?.quorum);
  return (
    <div className="mt-1 flex flex-col gap-1 text-[12px] text-fg-2">
      <div>▲ <span className="mono text-bull">{pct(q?.long_share)}</span> · ▼ <span className="mono text-bear">{pct(q?.short_share)}</span> · neutral <span className="mono text-neutral">{pct(q?.neutral_share)}</span> · score <span className="mono text-fg">{signedText(num(q?.score) ? q?.score : null)}</span></div>
      <div>quorum_min <span className="mono text-fg">{num(q?.quorum_min) ? q?.quorum_min : "—"}</span> · or score ≥ <span className="mono text-fg">{num(q?.lean) ? q?.lean : "—"}</span> with the side's share above the other's</div>
      <div className="flex flex-wrap items-center gap-1.5">share_needed_above <span className="mono text-fg">{num(q?.share_needed_above) ? q?.share_needed_above : "—"}</span><Hint text="quorumOf's analytics value (a surcharge for friction and volatility): the guardrail does not read it." /></div>
      {QUORUM_PROMPT_MISMATCH ? <div className="flex flex-wrap items-center gap-1.5"><QuorumMismatchChip g={g} /><span>the council's prompt states 0.5; PR 802 fixes it</span></div> : null}
    </div>
  );
}

/** Where an FS1 switch is changed now: its page's card once moved there (lib/switchHomes.ts), else Master Switch. */
function fs1Home(k: string): { text: string; hint: string; href: string; link: string } {
  const h = homeOf(k);
  if (!h?.moved) return { text: WHERE_TEXT.fs1_page, hint: WHERE_HINT.fs1_page, href: "/#/switches", link: "Master Switch" };
  const link = h.page === "gating" ? "Setup" : h.label;
  return { text: `FS1: changes on ${link}`, hint: `An FS1 switch the owner changes on ${h.page === "gating" ? "this page's Setup tab" : `the ${h.label} page`}; shown read only here.`, href: h.href, link };
}

function SettingsSection({ def, g, canControl, unread, initial, onSaved, fetchImpl }: { def: NodeDef; g: any; canControl: boolean; unread: boolean; initial?: Initial; onSaved?: () => void; fetchImpl?: typeof fetch }) {
  const list = def.settings(g);
  if (!list.length) return null;
  return (
    <PanelSection title="Switch or setting">
      <div className="flex flex-col gap-2">
        {list.map((s) => s.control
          ? <ControlBox key={s.k} s={s} g={g} canControl={canControl && !unread} initial={initial} onSaved={onSaved} fetchImpl={fetchImpl} />
          : (
            <div key={s.k} className="rounded-lg border border-white/5 bg-black/20 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2"><span className="mono text-[12px] text-fg">{s.k}</span><span className="mono text-[12px] text-fg-2">{s.v}</span>{s.era ? <EraTag /> : null}</div>
              {s.where ? <div className="mt-1.5 flex flex-wrap items-center gap-1.5"><Chip tone={s.where === "config" ? "off" : "plain"} className={SMALL_CHIP}>{s.where === "fs1_page" ? fs1Home(s.k).text : WHERE_TEXT[s.where]}</Chip><Hint text={s.where === "fs1_page" ? fs1Home(s.k).hint : WHERE_HINT[s.where]} />{s.where === "fs1_page" ? <a href={fs1Home(s.k).href} className="text-[11px] text-ok underline decoration-white/20">{fs1Home(s.k).link}</a> : s.where === "omega_page" ? <a href="/#/omega" className="text-[11px] text-ok underline decoration-white/20">Omega</a> : null}</div> : null}
            </div>
          ))}
      </div>
    </PanelSection>
  );
}

// ---------------------------------------------------------------- the controls (owner only, existing routes)

const BTN = "inline-flex h-11 items-center justify-center rounded-lg border px-3 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 sm:h-8";
const SEG = "h-11 rounded-md px-3 text-[12px] sm:h-8 disabled:cursor-not-allowed";
const savedLine = (at: number) => `saved ${utcClockOf(at)} UTC · ${gmt7ClockOf(at)} GMT+7`;

function StatusLine({ status, onRetry, words }: { status: Status | null; onRetry?: () => void; words?: (code: string) => string }) {
  if (!status) return null;
  if (status.phase === "saving") return <div className="mt-2 text-[12px] text-fg-2">Saving…</div>;
  if (status.phase === "saved") return <div className="mt-2 text-[12px]"><span className="text-ok">{savedLine(status.at)}</span><span className="text-fg-2"> · owner</span></div>;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
      <span className="text-fault">failed</span><span className="mono text-fg-2">{status.error}{words ? `: ${words(status.error)}` : ""}</span>
      {onRetry ? <button type="button" className={clsx(BTN, "border-white/10 bg-white/4 text-fg")} onClick={onRetry}>Retry</button> : null}
    </div>
  );
}

function ConfirmBox({ title, lines, tone, confirmLabel, typed, typedLabel = "Type the key to confirm", onCancel, onConfirm, busy }: { title: string; lines: ReactNode[]; tone: "ok" | "late" | "fault"; confirmLabel: string; typed?: string | null; typedLabel?: string; onCancel: () => void; onConfirm: () => void; busy: boolean }) {
  const [text, setText] = useState("");
  const ready = !typed || text === typed;
  return (
    <div role="dialog" aria-label="Confirm the change" className={clsx("mt-2 rounded-xl border px-3 py-3", tone === "fault" ? "border-fault-fill/35 bg-fault-fill/6" : tone === "late" ? "border-late-fill/30 bg-late-fill/5" : "border-ok-fill/30 bg-ok-fill/5")}>
      <div className="text-[13px] font-semibold text-fg">{title}</div>
      <ul className="mt-1.5 list-disc pl-5 text-[12px] leading-relaxed text-fg-2">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      {typed ? <label className="mt-2 block text-[11px] text-fg-2">{typedLabel} <input value={text} onChange={(e) => setText(e.target.value)} aria-label={typedLabel} className="mono mt-1 block h-11 w-full rounded-md border border-white/10 bg-black/30 px-2 text-[12px] text-fg sm:h-8" placeholder={typed} /></label> : null}
      <div className="mt-2.5 flex justify-end gap-2">
        <button type="button" className={clsx(BTN, "border-white/10 bg-white/4 text-fg")} onClick={onCancel}>Cancel</button>
        <button type="button" disabled={!ready || busy} className={clsx(BTN, "border-ok-fill/40 bg-ok-fill/10 text-ok")} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </div>
  );
}

function useSend(onSaved: (() => void) | undefined, fetchImpl: typeof fetch | undefined, initial: Status | null, initialChange: Change | null = null) {
  const [status, setStatus] = useState<Status | null>(initial);
  const [last, setLast] = useState<Change | null>(initial ? initialChange : null);
  const send = useCallback(async (c: Change) => {
    setLast(c); setStatus({ phase: "saving" });
    const r: OwnerResult = await sendChange(c, fetchImpl ?? fetch);
    setStatus(r.ok ? { phase: "saved", at: Date.now() } : { phase: "failed", error: r.error });
    if (r.ok) onSaved?.();
  }, [onSaved, fetchImpl]);
  return { status, send, retry: last ? () => void send(last) : undefined };
}

function ControlBox({ s, g, canControl, initial, onSaved, fetchImpl }: { s: Setting; g: any; canControl: boolean; initial?: Initial; onSaved?: () => void; fetchImpl?: typeof fetch }) {
  const c = s.control as Control;
  const head = (
    <div className="flex flex-wrap items-center gap-2"><span className="mono text-[12px] text-fg">{s.k}</span><OwnerTag c={c} />{s.era ? <EraTag /> : null}{s.ev ? <EvTag /> : null}</div>
  );
  const pend = initial?.pending && pendingFor(initial.pending, c) ? initial.pending : null;
  const init = initial?.statusFor && pendingFor(initial.statusFor, c) ? (initial.status ?? null) : null;
  return (
    <div className="rounded-xl border border-white/10 bg-black/20 px-3 py-2.5">
      {head}
      {c.kind === "fs1" ? <Fs1Control k={c.key} g={g} canControl={canControl} pending={pend} status={init} statusFor={init ? initial?.statusFor ?? null : null} onSaved={onSaved} fetchImpl={fetchImpl} />
        : c.kind === "omega" ? <OmegaControl k={c.key} g={g} canControl={canControl} pending={pend} status={init} statusFor={init ? initial?.statusFor ?? null : null} onSaved={onSaved} fetchImpl={fetchImpl} />
        : c.kind === "control" ? <EaControl g={g} canControl={canControl} pending={pend} status={init} statusFor={init ? initial?.statusFor ?? null : null} onSaved={onSaved} fetchImpl={fetchImpl} />
        : c.kind === "trading_mode" ? <ModeControl g={g} canControl={canControl} pending={pend} status={init} statusFor={init ? initial?.statusFor ?? null : null} onSaved={onSaved} fetchImpl={fetchImpl} />
        : c.kind === "room_pin" ? <RoomPinControl mode={c.mode} g={g} canControl={canControl} pending={pend} status={init} statusFor={init ? initial?.statusFor ?? null : null} onSaved={onSaved} fetchImpl={fetchImpl} start={initial?.room?.mode === c.mode ? initial.room : null} />
        : c.kind === "knob" ? <KnobControl id={c.id} g={g} canControl={canControl} pending={pend} status={init} statusFor={init ? initial?.statusFor ?? null : null} onSaved={onSaved} fetchImpl={fetchImpl} start={initial?.knob?.id === c.id ? initial.knob : null} />
        : <ArmControl g={g} canControl={canControl} pending={pend} status={init} statusFor={init ? initial?.statusFor ?? null : null} onSaved={onSaved} fetchImpl={fetchImpl} />}
      <div className="mono mt-2 text-[10.5px] text-muted">{CONTROL_HINT[c.kind]}</div>
    </div>
  );
}
const pendingFor = (p: Change, c: Control) => (p.kind === "knob" || p.kind === "knob_reset") ? c.kind === "knob" && c.id === p.knob
  : (p.kind === "room_pin" || p.kind === "room_unpin") ? c.kind === "room_pin" && c.mode === p.mode
  : p.kind === c.kind && (p.kind !== "fs1" || (c.kind === "fs1" && p.key === c.key)) && (p.kind !== "omega" || (c.kind === "omega" && p.key === c.key));

type CtlProps = { g: any; canControl: boolean; pending: Change | null; status: Status | null; statusFor?: Change | null; onSaved?: () => void; fetchImpl?: typeof fetch };
const OwnerOnly = () => <div className="mt-2 flex items-center gap-1.5 text-[11.5px] text-fg-2"><Lock className="h-3.5 w-3.5 text-muted" aria-hidden="true" /><span>{OWNER_ONLY}</span></div>;

function Fs1Control({ k, g, canControl, pending, status: init, statusFor, onSaved, fetchImpl }: CtlProps & { k: string }) {
  const raw = arr(g?.switches).find((r: any) => r?.key === k);
  const row: SwitchRow | null = raw ? rowOf(raw) : null;
  const [want, setWant] = useState<SwitchValue | null>(pending?.kind === "fs1" ? pending.value : null);
  const { status, send, retry } = useSend(onSaved, fetchImpl, init, statusFor ?? null);
  if (!row) return <div className="mt-1.5 text-[12px] text-fg-2">The switch could not be read.</div>;
  const values = optionsOf(row);
  // PR-G2.6: a token row (STRATEGY_VETOES_OFF) shows one toggle per token; the draft is the on-list, sent whole.
  const tokens = isTokens(row);
  const inForce: string[] = Array.isArray(row.value) ? row.value : [];
  const value = tokens ? valueText(row.value) : typeof row.value === "string" ? row.value : "—";
  const ct = want != null ? confirmText(row, { value: want }) : null;
  // PR-G2.1: a number row (the blackout minutes) is a stepper inside its bounds and step, not a row of every step.
  const n = tokens ? null : numberOf(raw);
  const shown = typeof want === "string" ? want : value;
  const shownOn: string[] = Array.isArray(want) ? want : inForce;
  const noun = k === "STRATEGY_VETOES_OFF" ? "veto" : null;
  return (
    <>
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-fg-2">
        <span>in force <span className="mono text-fg">{value}</span></span><span>· source {row.source ?? "—"}</span><span>· allowed {n ? numberText(n) : tokens ? `any of ${values.join(", ")}` : values.join(", ")}</span>
        {row.config_only.length ? <span>· config only {row.config_only.join(", ")}</span> : null}
        {k === "ZONE_AHEAD_MODE" ? <span>· needs ZONE_PRIORITY on</span> : null}
        {row.auto_revert || k === "ROOM_BREAKOUT_WAIVE" || k === "AGENT_VETO_RULE" ? <span>· has its own automatic revert; the owner's choice wins over it</span> : null}
      </div>
      {row.restarts_mode_evidence ? <Warn text={EV_WARNING} strong="Not an era switch." /> : null}
      {row.era_switch ? <Warn text={ERA_WARNING} /> : null}
      {canControl && !row.read_only ? (
        <>
          {tokens ? (
            <>
              {TOKEN_HINT[k] ? <div className="mt-1.5 text-[11.5px] text-fg-2">{TOKEN_HINT[k]}</div> : null}
              <div role="group" aria-label={`${row.label} (${row.key}), the tokens on`} className="mt-2 flex flex-wrap gap-1">
                {values.map((t) => {
                  const on = shownOn.includes(t), moved = on !== inForce.includes(t);
                  return (
                    <button key={t} type="button" aria-pressed={on} disabled={status?.phase === "saving"}
                      onClick={() => { const next = tapToken(values, shownOn, t); setWant(sameTokens(next, inForce) ? null : next); }}
                      className={clsx("mono h-11 rounded-md border px-3 text-[12px] sm:h-8 disabled:cursor-not-allowed", moved ? "ring-1 ring-late-fill/60" : "",
                        on ? "border-ok-fill/50 bg-ok-fill/12 text-ok" : "border-off-fill/25 bg-off-fill/6 text-off hover:text-fg")}>
                      {t}{moved ? <span className="ml-1 text-[10px] text-late">{on ? "· back on" : "· off"}</span> : null}
                    </button>
                  );
                })}
              </div>
            </>
          ) : n ? (
            <div role="group" aria-label={`${row.label} (${row.key})`} className="mt-2 inline-flex items-center rounded-lg border border-white/10 bg-black/30">
              <button type="button" aria-label={`Lower ${row.key}`} disabled={status?.phase === "saving" || Number(shown) <= n.min} onClick={() => { const v = stepNumber(shown, -1, n); setWant(v === value ? null : v); }} className={clsx(SEG, "text-fg")}><Minus className="h-3.5 w-3.5" /></button>
              <output aria-live="polite" className={clsx("mono flex h-11 min-w-16 items-center justify-center border-x border-white/10 px-2 text-[13px] sm:h-8", want ? "text-ok" : "text-fg")}>{shown}{n.unit === "minutes" ? " min" : ""}</output>
              <button type="button" aria-label={`Raise ${row.key}`} disabled={status?.phase === "saving" || Number(shown) >= n.max} onClick={() => { const v = stepNumber(shown, 1, n); setWant(v === value ? null : v); }} className={clsx(SEG, "text-fg")}><Plus className="h-3.5 w-3.5" /></button>
            </div>
          ) : <div role="radiogroup" aria-label={`${row.label} (${row.key})`} className="mt-2 inline-flex flex-wrap gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
            {values.map((v) => (
              <button key={v} type="button" role="radio" aria-checked={v === value} disabled={status?.phase === "saving"} onClick={() => setWant(v === value ? null : v)}
                className={clsx(SEG, v === value ? "bg-white/10 text-fg" : v === want ? "bg-ok-fill/15 text-ok ring-1 ring-ok-fill/40" : "text-fg-2 hover:text-fg")}>{v}</button>
            ))}
            {row.config_only.map((v) => <button key={v} type="button" disabled title="config only: the panel never sets it" className={clsx(SEG, "italic text-muted")}>{v}</button>)}
          </div>}
          {ct && want != null ? <ConfirmBox title={ct.title} tone={ct.tone} confirmLabel="Confirm change" typed={ct.typed} busy={status?.phase === "saving"}
            lines={[<><span className="mono">{ct.change}</span> (an owner override in FS1)</>, ...(Array.isArray(want) ? [tokenChangeText(inForce, want, noun)] : []),
              ...(k === "ZONE_AHEAD_MODE" && want === "all" ? ["all also blocks a with-trend long or short whose room to an opposing zone is short of what it needs; the guardrail adds one warning line per decision"] : []),
              "takes effect within ~30 s, from the next 15m decision · one Telegram line and an audit row", ...ct.lines, ...(ct.caution ? [ct.caution] : [])]}
            onCancel={() => setWant(null)} onConfirm={() => { const v = want; setWant(null); void send({ kind: "fs1", key: k, value: v }); }} /> : null}
          <StatusLine status={status} onRetry={retry} words={(code) => errorWords(code, row)} />
        </>
      ) : <OwnerOnly />}
    </>
  );
}

function Warn({ text, strong }: { text: string; strong?: string }) {
  return <div className="mt-2 flex items-start gap-2 rounded-lg border border-late-fill/30 bg-late-fill/6 px-2.5 py-2 text-[12px] text-late"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>{strong ? <b>{strong} </b> : null}{strong ? text.replace(/^Not an era switch\. /, "") : text}</span></div>;
}

const OMEGA_WORDS: Record<string, string> = { be_commission_per_lot: "USD per standard lot, round trip: a break-even stop moves past the costs", be_slippage_points: "points per side, counted twice" };
function OmegaControl({ k, g, canControl, pending, status: init, statusFor, onSaved, fetchImpl }: CtlProps & { k: "be_commission_per_lot" | "be_slippage_points" }) {
  const o = omegaSetting(g, k);
  const [draft, setDraft] = useState<number | null>(pending?.kind === "omega" ? pending.value : null);
  const [ask, setAsk] = useState(pending?.kind === "omega");
  const { status, send, retry } = useSend(onSaved, fetchImpl, init, statusFor ?? null);
  const shown = draft ?? o.value;
  const err = draft != null ? omegaValueError(k, draft, o.min, o.max) : null;
  const step = (dir: number) => setDraft(Math.min(o.max, Math.max(o.min, Math.round(((draft ?? o.value ?? 0) + dir) * 100) / 100)));
  return (
    <>
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-fg-2"><span>in force <span className="mono text-fg">{o.value ?? "—"}</span></span><span>· {o.min}–{o.max}</span><span>· default {o.def ?? "—"}</span><span>· {OMEGA_WORDS[k]}</span></div>
      <Warn text={`${ERA_WARNING} ${k} is in ERA_SWITCHES (ledger-omega4.mjs); it is an Omega setting, not an FS1 row.`} />
      {canControl ? (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-lg border border-white/10 bg-black/30">
              <button type="button" aria-label={`Lower ${k}`} className={clsx(SEG, "text-fg")} onClick={() => step(-1)}><Minus className="h-3.5 w-3.5" /></button>
              <input type="number" inputMode="decimal" aria-label={k} value={shown ?? ""} min={o.min} max={o.max} step={1}
                onChange={(e) => setDraft(e.target.value === "" ? null : Number(e.target.value))} className="mono h-11 w-20 border-x border-white/10 bg-transparent text-center text-[13px] text-fg sm:h-8" />
              <button type="button" aria-label={`Raise ${k}`} className={clsx(SEG, "text-fg")} onClick={() => step(1)}><Plus className="h-3.5 w-3.5" /></button>
            </span>
            <button type="button" disabled={draft == null || draft === o.value || !!err} className={clsx(BTN, "border-white/10 bg-white/4 text-fg")} onClick={() => setAsk(true)}>Save</button>
          </div>
          {err ? <div className="mt-1.5 text-[12px] text-fault">{err}</div> : null}
          {ask && draft != null && !err ? <ConfirmBox title={`Set ${k} from ${o.value ?? "—"} to ${draft}?`} tone="late" confirmLabel="Confirm change" busy={status?.phase === "saving"}
            lines={[`saved through POST /omega/api/settings (writeSettings): validation, an audit row, a new parity era`, k === "be_commission_per_lot" ? "the next break-even stop sits at the entry plus the new round-trip cost" : "the next break-even stop counts the new slippage on both sides"]}
            onCancel={() => setAsk(false)} onConfirm={() => { setAsk(false); void send({ kind: "omega", key: k, value: draft }); }} /> : null}
          <StatusLine status={status} onRetry={retry} />
        </>
      ) : <OwnerOnly />}
    </>
  );
}

function EaControl({ g, canControl, pending, status: init, statusFor, onSaved, fetchImpl }: CtlProps) {
  const now = str(obj(g?.execution)?.control_mode) ?? "—";
  const [want, setWant] = useState<"active" | "paused" | "killed" | null>(pending?.kind === "control" ? pending.mode : null);
  const [reason, setReason] = useState(pending?.kind === "control" ? pending.reason : "");
  const { status, send, retry } = useSend(onSaved, fetchImpl, init, statusFor ?? null);
  return (
    <>
      <div className="mt-1.5 text-[11.5px] text-fg-2">in force <span className="mono text-fg">{now}</span> · killed closes the EA's positions and stops it; paused allows no new entry</div>
      {canControl ? (
        <>
          <div role="radiogroup" aria-label="Omega control" className="mt-2 inline-flex gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
            {(["active", "paused", "killed"] as const).map((m) => <button key={m} type="button" role="radio" aria-checked={m === now} onClick={() => setWant(m === now ? null : m)}
              className={clsx(SEG, m === now ? "bg-white/10 text-fg" : m === want ? "bg-ok-fill/15 text-ok ring-1 ring-ok-fill/40" : m === "killed" ? "text-fault" : "text-fg-2")}>{m}</button>)}
          </div>
          {want ? (
            <>
              {want !== "active" ? <label className="mt-2 block text-[11px] text-fg-2">Reason (required) <input value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason" className="mt-1 block h-11 w-full rounded-md border border-white/10 bg-black/30 px-2 text-[12px] text-fg sm:h-8" /></label> : null}
              <ConfirmBox title={`Set the Omega control to ${want}?`} tone={want === "killed" ? "fault" : want === "paused" ? "late" : "ok"} confirmLabel={want === "killed" ? "Kill" : "Confirm change"} typed={want === "killed" ? "KILL" : null} busy={status?.phase === "saving" || (want !== "active" && !reason.trim())}
                lines={[`control: ${now} → ${want}`, want === "killed" ? "the EA closes its positions and stops; every armed strategy is disarmed" : want === "paused" ? "no new entry and no pending order; open positions keep their stop and target" : "entries resume at the next EA poll", "applied at the next EA poll · audited"]}
                onCancel={() => setWant(null)} onConfirm={() => { const m = want; setWant(null); void send({ kind: "control", mode: m, reason: reason.trim(), ...(m === "killed" ? { confirm: "KILL" } : {}) }); }} />
            </>
          ) : null}
          <StatusLine status={status} onRetry={retry} />
        </>
      ) : <OwnerOnly />}
    </>
  );
}

function ModeControl({ g, canControl, pending, status: init, statusFor, onSaved, fetchImpl }: CtlProps) {
  const now = str(obj(g?.thresholds)?.mode_in_force) ?? "—";
  const [want, setWant] = useState<string | null>(pending?.kind === "trading_mode" ? (pending.action ?? pending.mode ?? null) : null);
  const { status, send, retry } = useSend(onSaved, fetchImpl, init, statusFor ?? null);
  return (
    <>
      <div className="mt-1.5 text-[11.5px] text-fg-2">in force <span className="mono text-fg">{now}</span> · Auto hands the mode to the mode selector and its council</div>
      {canControl ? (
        <>
          <div role="radiogroup" aria-label="Trading mode" className="mt-2 inline-flex flex-wrap gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
            {[...MODE_LIST, "auto"].map((m) => <button key={m} type="button" role="radio" aria-checked={m === now} onClick={() => setWant(m === now ? null : m)}
              className={clsx(SEG, m === now ? "bg-white/10 text-fg" : m === want ? "bg-ok-fill/15 text-ok ring-1 ring-ok-fill/40" : "text-fg-2")}>{m === "auto" ? "Auto" : m}</button>)}
          </div>
          {want ? <ConfirmBox title={want === "auto" ? "Hand the trading mode to Auto?" : `Pin the trading mode to ${want}?`} tone="late" confirmLabel="Confirm change" busy={status?.phase === "saving"}
            lines={[`trading mode: ${now} → ${want}`, "the next 15m decision uses it; its thresholds are the mode's row in the tables here"]}
            onCancel={() => setWant(null)} onConfirm={() => { const m = want; setWant(null); void send(m === "auto" ? { kind: "trading_mode", action: "auto" } : { kind: "trading_mode", mode: m }); }} /> : null}
          <StatusLine status={status} onRetry={retry} />
        </>
      ) : <OwnerOnly />}
    </>
  );
}

function ArmControl({ g, canControl, pending, status: init, statusFor, onSaved, fetchImpl }: CtlProps) {
  const s = obj(obj(g?.execution)?.signal);
  const armed = String(s?.armed ?? "").split(",").filter(Boolean);
  const [arm, setArm] = useState<any>(null);
  const [want, setWant] = useState<{ id: string; action: "arm" | "disarm" } | null>(pending?.kind === "strategy_arm" ? { id: pending.strategy_id, action: pending.action } : null);
  const { status, send, retry } = useSend(() => { onSaved?.(); setArm(null); }, fetchImpl, init, statusFor ?? null);
  // The arm's own read (the Strategy agents page's), for the owner only: the live agents, the version and the limit.
  useEffect(() => {
    if (!canControl || arm) return;
    let live = true;
    get(CONTROL_ROUTES.strategy_arm.read as string).then((d) => { if (live) setArm(d); }, () => { if (live) setArm({ error: "unreadable" }); });
    return () => { live = false; };
  }, [canControl, arm]);
  const ids: string[] = arr(arm?.allowed).filter((x: unknown): x is string => typeof x === "string");
  const now: string[] = arr(obj(arm?.state)?.ids).filter((x: unknown): x is string => typeof x === "string");
  const list = [...new Set([...now, ...ids])];
  return (
    <>
      <div className="mt-1.5 text-[11.5px] text-fg-2">armed <span className="mono text-fg">{armed.length ? armed.join(", ") : s?.arm_mode === "auto" ? "none (auto)" : "—"}</span> · at most 3; none armed is auto</div>
      {canControl ? (
        <>
          {arm == null ? <div className="mt-2 text-[12px] text-fg-2">Reading the arm state…</div> : arm.error ? <div className="mono mt-2 text-[12px] text-fault">{CONTROL_ROUTES.strategy_arm.read} {String(arm.error)}</div> : (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {list.map((id) => { const on = now.includes(id); return (
                <button key={id} type="button" onClick={() => setWant({ id, action: on ? "disarm" : "arm" })} disabled={!on && (arm.can_arm === false || now.length >= (num(arm.max) ? arm.max : 3))}
                  className={clsx(BTN, on ? "border-ok-fill/40 bg-ok-fill/10 text-ok" : "border-white/10 bg-white/4 text-fg-2")}>{on ? `${id} · armed` : id}</button>); })}
            </div>
          )}
          {want ? <ConfirmBox title={`${want.action === "arm" ? "Arm" : "Disarm"} ${want.id}?`} tone="late" confirmLabel="Confirm change" busy={status?.phase === "saving"}
            lines={[want.action === "arm" ? "only the armed strategies open positions" : "this strategy stops opening positions; its open ones keep being managed", "read again at signal time"]}
            onCancel={() => setWant(null)} onConfirm={() => { const w = want; setWant(null); void send({ kind: "strategy_arm", strategy_id: w.id, action: w.action, expected_version: num(obj(arm?.state)?.version) ? obj(arm?.state)?.version : null, request_id: requestId() }); }} /> : null}
          <StatusLine status={status} onRetry={retry} />
        </>
      ) : <OwnerOnly />}
    </>
  );
}
const requestId = () => (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `gating-${Date.now()}`);

/**
 * PR-G2.2: a council knob, the owner's direct write (POST /omega/api/council-knobs). The value in force, the code's
 * default, who set it and since when; a stepper inside the owner's bounds; Preview asks the route for the value's shadow
 * evidence (no write); the confirm repeats `from`, the value the preview showed in force (a `stale` refusal brings the
 * fresh preview). The owner's own value has a reset. A viewer reads the values only.
 */
function KnobControl({ id, g, canControl, pending, status: init, statusFor, onSaved, fetchImpl, start }: CtlProps & { id: string; start?: Initial["knob"] }) {
  const k = knobOf(g, id);
  const [draft, setDraft] = useState<number | null>(pending?.kind === "knob" ? pending.value : num(start?.draft) ? start!.draft! : null);
  const [preview, setPreview] = useState<any>(pending?.kind === "knob" ? { knob: id, from: pending.from, value: pending.value } : obj(start?.preview));
  const [perr, setPerr] = useState<string | null>(start?.error ?? null);
  const [busy, setBusy] = useState(false);
  const [askReset, setAskReset] = useState(pending?.kind === "knob_reset");
  const [status, setStatus] = useState<Status | null>(init);
  const [last, setLast] = useState<Change | null>(init ? statusFor ?? null : null);
  if (!k) return <div className="mt-1.5 text-[12px] text-fg-2">The knob could not be read.</div>;
  const shown = draft ?? k.value;
  const send = async (c: Change) => {
    setLast(c); setStatus({ phase: "saving" });
    const r: OwnerResult = await sendChange(c, fetchImpl ?? fetch);
    if (r.ok) { setStatus({ phase: "saved", at: Date.now() }); setPreview(null); setDraft(null); onSaved?.(); return; }
    setStatus({ phase: "failed", error: r.error });
    // stale: the value in force moved since the preview; the route answers with the fresh one to confirm again.
    if (r.error === "stale" && obj(r.preview)) setPreview(r.preview);
  };
  const ask = async () => {
    if (draft == null) return;
    setBusy(true); setPerr(null); setStatus(null);
    const r = await previewKnob(id, draft, fetchImpl ?? fetch);
    setBusy(false);
    if (r.ok && obj(r.data?.preview)) setPreview(r.data.preview); else setPerr(r.ok ? "no_preview" : r.error);
  };
  const pv = obj(preview);
  const ev = pv?.evidence;
  const owner = k.set_by === "owner";
  return (
    <>
      <div className="mt-1 text-[12px] text-fg">{k.label}</div>
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-fg-2">
        <span>in force <span className="mono text-fg">{knobText(k.value, k)}</span></span>
        <span>· code default <span className="mono">{knobText(k.code, k)}</span></span>
        <span>· set by {k.set_by ?? "code"}{k.set_by && k.since ? ` since ${clockPair(k.since)}` : ""}</span>
        <span>· allowed {knobRangeText(k)}</span>
      </div>
      {owner ? <div className="mt-1.5 rounded-lg border border-white/10 bg-white/3 px-2.5 py-2 text-[12px] text-fg-2">The owner's value{k.from != null ? ` (was ${knobText(k.from, k)})` : ""}: the tuner never rolls it back; it {k.revert ? knobRevertText(k.revert) : "goes back by itself after 5 losing trades while the net is below 0R"}.</div> : null}
      {canControl ? (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <div role="group" aria-label={`${k.label} (${id})`} className="inline-flex items-center rounded-lg border border-white/10 bg-black/30">
              <button type="button" aria-label={`Lower ${id}`} disabled={busy || status?.phase === "saving" || !num(shown) || shown <= k.min + 1e-9} onClick={() => { const v = stepKnob(shown, -1, k); setDraft(v === k.value ? null : v); setPreview(null); setPerr(null); }} className={clsx(SEG, "text-fg")}><Minus className="h-3.5 w-3.5" /></button>
              <output aria-live="polite" className={clsx("mono flex h-11 min-w-16 items-center justify-center border-x border-white/10 px-2 text-[13px] sm:h-8", draft != null ? "text-ok" : "text-fg")}>{knobText(shown, k)}</output>
              <button type="button" aria-label={`Raise ${id}`} disabled={busy || status?.phase === "saving" || !num(shown) || shown >= k.max - 1e-9} onClick={() => { const v = stepKnob(shown, 1, k); setDraft(v === k.value ? null : v); setPreview(null); setPerr(null); }} className={clsx(SEG, "text-fg")}><Plus className="h-3.5 w-3.5" /></button>
            </div>
            <button type="button" disabled={draft == null || busy || !!pv} className={clsx(BTN, "border-white/10 bg-white/4 text-fg")} onClick={() => void ask()}>{busy ? "Reading…" : "Preview"}</button>
            {owner ? <button type="button" disabled={askReset || status?.phase === "saving"} className={clsx(BTN, "border-white/10 bg-white/4 text-fg-2")} onClick={() => setAskReset(true)}>Reset</button> : null}
          </div>
          {perr ? <div className="mt-1.5 text-[12px]"><span className="text-fault">refused </span><span className="mono text-fg-2">{perr}: {knobErrorWords(perr)}</span></div> : null}
          {pv ? <ConfirmBox title={`Set ${k.label.toLowerCase()} from ${knobText(pv.from, k)} to ${knobText(pv.value, k)}?`} tone="late" confirmLabel="Confirm change" busy={status?.phase === "saving"}
            lines={[<><span className="mono">{id}: {knobText(pv.from, k)} → {knobText(pv.value, k)}</span> (code default {knobText(num(pv.code) ? pv.code : k.code, k)})</>,
              ...(ev !== undefined ? [<span key="ev" className="font-medium text-fg">Shadow evidence (replayed from stored decisions, an estimate)</span>, ...knobEvidenceLines(ev)] : []),
              `the owner's value: the tuner never rolls it back; it ${knobRevertText(pv.revert ?? k.revert)}`,
              "not an era switch: every decision records the rules it used · one Telegram line and an Omega event"]}
            onCancel={() => { setPreview(null); setDraft(null); setStatus(null); }} onConfirm={() => { const c: Change = { kind: "knob", knob: id, value: Number(pv.value), from: Number(pv.from) }; void send(c); }} /> : null}
          {askReset ? <ConfirmBox title={`Reset ${k.label.toLowerCase()}?`} tone="late" confirmLabel="Reset" busy={status?.phase === "saving"}
            lines={[`${id}: ${knobText(k.value, k)} → ${k.from != null ? `${knobText(k.from, k)}, ` : ""}the value before the owner's (the tuner's earlier value, else the code's ${knobText(k.code, k)})`, "the tuner may test and move it again · one Telegram line and an Omega event"]}
            onCancel={() => setAskReset(false)} onConfirm={() => { setAskReset(false); void send({ kind: "knob_reset", knob: id }); }} /> : null}
          <StatusLine status={status} onRetry={last && last.kind === "knob_reset" ? () => void send(last) : undefined} words={knobErrorWords} />
        </>
      ) : <OwnerOnly />}
    </>
  );
}

/**
 * PR-G2.3: the room guardrail's pin for one trading mode (POST /omega/api/room-pin). The value in force, who set it
 * (default, the learner, the owner's pin), the learner's own value beside a pin; a stepper inside 0.5–1.5 in steps of
 * 0.05; Preview reads the learner's replay of the mode (no write); the confirm repeats `from` (`stale` brings the fresh
 * preview); Unpin returns the learner's value. Frozen (ROOM_TUNING_MODE default): no control, the reason instead.
 */
function RoomPinControl({ mode, g, canControl, pending, status: init, statusFor, onSaved, fetchImpl, start }: CtlProps & { mode: string; start?: Initial["room"] }) {
  const r = roomOf(g, mode);
  const [draft, setDraft] = useState<number | null>(pending?.kind === "room_pin" ? pending.value : num(start?.draft) ? start!.draft! : null);
  const [preview, setPreview] = useState<any>(pending?.kind === "room_pin" ? { mode, from: pending.from, value: pending.value } : obj(start?.preview));
  const [perr, setPerr] = useState<string | null>(start?.error ?? null);
  const [busy, setBusy] = useState(false);
  const [askUnpin, setAskUnpin] = useState(pending?.kind === "room_unpin");
  const [status, setStatus] = useState<Status | null>(init);
  const [last, setLast] = useState<Change | null>(init ? statusFor ?? null : null);
  if (!r) return <div className="mt-1.5 text-[12px] text-fg-2">The room could not be read.</div>;
  const shown = draft ?? r.value;
  const pinned = r.source === "owner_pinned";
  const send = async (c: Change) => {
    setLast(c); setStatus({ phase: "saving" });
    const res: OwnerResult = await sendChange(c, fetchImpl ?? fetch);
    if (res.ok) { setStatus({ phase: "saved", at: Date.now() }); setPreview(null); setDraft(null); onSaved?.(); return; }
    setStatus({ phase: "failed", error: res.error });
    if (res.error === "stale" && obj(res.preview)) setPreview(res.preview);
  };
  const ask = async () => {
    if (draft == null) return;
    setBusy(true); setPerr(null); setStatus(null);
    const res = await previewRoomPin(mode, draft, fetchImpl ?? fetch);
    setBusy(false);
    if (res.ok && obj(res.data?.preview)) setPreview(res.data.preview); else setPerr(res.ok ? "no_preview" : res.error);
  };
  const pv = obj(preview);
  return (
    <>
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-fg-2">
        <span>in force <span className="mono text-fg">{roomText(r.value)}</span></span>
        <Chip tone={pinned ? "shadow" : r.frozen ? "off" : "plain"} className={SMALL_CHIP}>{ROOM_SOURCE_WORD[r.source]}</Chip>
        {r.since && (pinned || r.source === "auto_tuned") ? <span>since {clockPair(r.since)}</span> : null}
        {pinned ? <span>· the learner's value <span className="mono">{roomText(r.learner)}</span></span> : null}
        {!r.frozen ? <span>· allowed {roomText(r.min)}–{roomText(r.max)}, step {r.step}</span> : null}
      </div>
      {r.frozen ? <div className="mt-1.5 rounded-lg border border-white/10 bg-white/3 px-2.5 py-2 text-[12px] text-fg-2">{ROOM_FROZEN_TEXT}</div>
        : pinned ? <div className="mt-1.5 rounded-lg border border-white/10 bg-white/3 px-2.5 py-2 text-[12px] text-fg-2">Pinned by the owner: the learner pauses for {mode} (no rollback, no activation) and keeps replaying its arms around the pin. Unpin returns the learner's value.</div> : null}
      {r.frozen ? null : canControl ? (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <div role="group" aria-label={`Room, ${mode} mode`} className="inline-flex items-center rounded-lg border border-white/10 bg-black/30">
              <button type="button" aria-label={`Lower the ${mode} room`} disabled={busy || status?.phase === "saving" || shown <= r.min + 1e-9} onClick={() => { const v = stepRoom(shown, -1, r); setDraft(v === r.value ? null : v); setPreview(null); setPerr(null); }} className={clsx(SEG, "text-fg")}><Minus className="h-3.5 w-3.5" /></button>
              <output aria-live="polite" className={clsx("mono flex h-11 min-w-20 items-center justify-center border-x border-white/10 px-2 text-[13px] sm:h-8", draft != null ? "text-ok" : "text-fg")}>{roomText(shown)}</output>
              <button type="button" aria-label={`Raise the ${mode} room`} disabled={busy || status?.phase === "saving" || shown >= r.max - 1e-9} onClick={() => { const v = stepRoom(shown, 1, r); setDraft(v === r.value ? null : v); setPreview(null); setPerr(null); }} className={clsx(SEG, "text-fg")}><Plus className="h-3.5 w-3.5" /></button>
            </div>
            <button type="button" disabled={draft == null || busy || !!pv} className={clsx(BTN, "border-white/10 bg-white/4 text-fg")} onClick={() => void ask()}>{busy ? "Reading…" : "Preview"}</button>
            {pinned ? <button type="button" disabled={askUnpin || status?.phase === "saving"} className={clsx(BTN, "border-white/10 bg-white/4 text-fg-2")} onClick={() => setAskUnpin(true)}>Unpin</button> : null}
          </div>
          {perr ? <div className="mt-1.5 text-[12px]"><span className="text-fault">refused </span><span className="mono text-fg-2">{perr}: {roomErrorWords(perr)}</span></div> : null}
          {pv ? <ConfirmBox title={`Pin the ${mode} room at ${roomText(pv.value)}?`} tone="late" confirmLabel="Confirm pin" busy={status?.phase === "saving"}
            lines={[<><span className="mono">room · {mode}: {roomText(pv.from)} → {roomText(pv.value)}</span> (the learner's value {roomText(num(pv.learner) ? pv.learner : r.learner)})</>,
              ...(pv.evidence !== undefined ? [<span key="ev" className="font-medium text-fg">The learner's replay (from stored decisions, an estimate)</span>, ...roomEvidenceLines(pv.evidence, num(pv.value) ? pv.value : null)] : []),
              `the learner pauses for ${mode} until the owner unpins it; it keeps replaying its arms around the pin`,
              "not an era switch: every decision records the room it asked for · one Telegram line and an Omega event"]}
            onCancel={() => { setPreview(null); setDraft(null); setStatus(null); }} onConfirm={() => void send({ kind: "room_pin", mode, value: Number(pv.value), from: Number(pv.from) })} /> : null}
          {askUnpin ? <ConfirmBox title={`Unpin the ${mode} room?`} tone="late" confirmLabel="Unpin" busy={status?.phase === "saving"}
            lines={[`room · ${mode}: ${roomText(r.value)} → ${roomText(r.learner)}, the learner's value`, "the learner adjusts it again · one Telegram line and an Omega event"]}
            onCancel={() => setAskUnpin(false)} onConfirm={() => { setAskUnpin(false); void send({ kind: "room_unpin", mode }); }} /> : null}
          <StatusLine status={status} onRetry={last && last.kind === "room_unpin" ? () => void send(last) : undefined} words={roomErrorWords} />
        </>
      ) : <OwnerOnly />}
    </>
  );
}

/** PR-G2.3: the room node's other trading modes (the mode in force is the node's own setting above). */
function RoomModesSection({ g, mode, canControl, unread, initial, onSaved, fetchImpl }: { g: any; mode: string; canControl: boolean; unread: boolean; initial?: Initial; onSaved?: () => void; fetchImpl?: typeof fetch }) {
  const list = ROOM_MODE_LIST.filter((m) => m !== mode).map((m) => roomOf(g, m)).filter((r): r is NonNullable<ReturnType<typeof roomOf>> => r != null);
  if (!list.length) return null;
  return (
    <PanelSection title={<>Room in the other modes <Hint text="Each trading mode has its own room (src/room-tuning.mjs). The owner may pin any mode (Gating phase 2, PR-G2.3); each pin is previewed with the learner's replay first." /></>}>
      <div className="flex flex-col gap-2">
        {list.map((r) => r.ownerWrite && !r.frozen
          ? <ControlBox key={r.mode} s={{ k: `room ATR · ${r.mode}`, v: roomText(r.value), control: { kind: "room_pin", mode: r.mode } }} g={g} canControl={canControl && !unread} initial={initial} onSaved={onSaved} fetchImpl={fetchImpl} />
          : <div key={r.mode} className="rounded-lg border border-white/5 bg-black/20 px-3 py-2"><span className="mono text-[12px] text-fg">room ATR · {r.mode}</span> <span className="mono text-[12px] text-fg-2">{roomText(r.value)} · {ROOM_SOURCE_WORD[r.source]}</span></div>)}
      </div>
    </PanelSection>
  );
}

/** PR-G2.2: the council node's knobs, all six (each also sits on its own node: quorum, reward, confidence). */
/**
 * Gating phase 2, item 7: the Decision Engine's witness weights on the Quorum node, from GET /api/weighting/engine: the
 * active set beside B-11 (or, while pinned, beside the set before the pin), who set it and since when, the tuner's replay,
 * the arms, the reverse shadow and the last changes. The owner (owner_pin.can_pin, viewer.can_control) may set the weights
 * by hand (#837): sliders that rescale the unlocked others so the set sums to 1 inside the bounds, an impact preview (the
 * read-only replay route) beside the pin's own preview, then a confirm with WEIGHTS typed. The pin is the tuner's seed
 * (2026-12-04): the tuner keeps running from it and a better set replaces it, so there is no resume. Each write is the
 * Omega Worker's route; the server checks everything again.
 */
type WeightsStart = NonNullable<Initial["weights"]>;
const TabPanel = ({ id, tab, children }: { id: QuorumTab; tab: QuorumTab; children: ReactNode }) => <div role="tabpanel" id={`qpanel-${id}`} aria-labelledby={`qtab-${id}`} hidden={id !== tab}>{children}</div>;
const WEIGHTS_HINT = "The weight each signal source carries in the weighted vote (src/witness-tuning.mjs). Each tuned signal source stays inside 1% to 28% (a composite card's parts summed; a part from 0.5%) and the set sums to 1. The tuner replays the sets one step away (one signal source × or ÷ 1.5) over the last 21 days and moves only when one is better on discovery (Holm) and no worse on the holdout; after a move, the reverse shadow can win the set before it back. The owner may set a set by hand: it is active at once and the tuner keeps running from it, replacing it only with a set better on discovery and holdout.";
/** A group's share of a set (its keys summed), null when none of them is in the set. */
const groupShare = (keys: string[], w: Record<string, number> | null): number | null => {
  if (!w) return null;
  const vs = keys.map((k) => w[k]).filter((x): x is number => num(x));
  return vs.length ? Math.round(vs.reduce((t, x) => t + x, 0) * 1e4) / 1e4 : null;
};
const deltaTone = (d: string) => (d.startsWith("+") ? "text-ok" : d ? "text-late" : "text-muted");

function WeightsSection({ weights, error, canControl, unread, modeInForce, onSaved, fetchImpl, start, tab }: { weights: any; error: string | null; canControl: boolean; unread: boolean; modeInForce: string; onSaved?: () => void; fetchImpl?: typeof fetch; start?: WeightsStart | null; tab: QuorumTab }) {
  const v = weightsOf(weights);
  const pin = ownerPinOf(weights);
  const activeWeights: Record<string, number> = obj(obj(weights)?.active?.weights) ?? {};
  const [draft, setDraft] = useState<WeightsDraft | null>(start?.draft ?? (start?.edit && pin ? draftOf(activeWeights, pin.bounds) : null));
  const [locked, setLocked] = useState<string[]>(start?.locked ?? []);
  const [days, setDays] = useState<number>(start?.days ?? 21);
  const [preview, setPreview] = useState<any>(obj(start?.preview) ?? null);
  const [impact, setImpact] = useState<any>(obj(start?.impact) ?? null);
  const [confirming, setConfirming] = useState<boolean>(start?.confirm === true);
  const [perr, setPerr] = useState<string | null>(start?.error ?? null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(start?.status ?? null);
  const [open, setOpen] = useState<Record<string, boolean>>({ rooms: true });
  const [allArms, setAllArms] = useState(false);
  // Focus goes back to "Set weights manually" when the editor closes (it moved into the editor when it opened).
  const editBtn = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => { if (draft) wasOpen.current = true; else if (wasOpen.current) { wasOpen.current = false; editBtn.current?.focus(); } }, [draft]);
  const title = <>Signal source weights <Hint text={WEIGHTS_HINT} /></>;
  if (!v) {
    const msg = <div className="text-[12px] text-fg-2">{weights === undefined && !error ? "Reading the signal source weights…" : `The signal source weights could not be read${error ? ` (${error})` : ""}.`}</div>;
    return <><TabPanel id="weights" tab={tab}><PanelSection title={title}>{msg}</PanelSection></TabPanel><TabPanel id="arms" tab={tab}><PanelSection title="Tuner arms">{msg}</PanelSection></TabPanel><TabPanel id="history" tab={tab}><PanelSection title="History">{msg}</PanelSection></TabPanel></>;
  }
  const owner = canControl && !unread;
  const pinned = pin?.pinned === true;
  const cmp = pinned && pin?.autoBefore ? pin.autoBefore.weights : null;
  const cmpWord = cmp ? "before pin" : "B-11";
  const max = Math.max(WEIGHTS_BOUNDS.max, ...v.rows.map((r) => r.active ?? 0), ...v.rows.map((r) => r.def ?? 0));
  const iv = impactOf(impact);
  const pv = obj(preview);
  const saving = status?.phase === "saving";
  const strip = weightStripOf(activeWeights, { groups: pin?.bounds.groups, pinned });
  const rowBy = Object.fromEntries(v.rows.map((r) => [r.key, r]));
  const baseOf = (k: string) => (cmp ? (num(cmp[k]) ? cmp[k] : null) : rowBy[k]?.def ?? null);
  const baseMap: Record<string, number> | null = cmp ?? Object.fromEntries(v.rows.filter((r) => r.def != null).map((r) => [r.key, r.def as number]));
  const groups = weightGroupsOf(v.rows.map((r) => r.key), pin?.bounds.groups);
  const edit = () => { if (!pin) return; setDraft(draftOf(activeWeights, pin.bounds)); setLocked([]); setPreview(null); setImpact(null); setConfirming(false); setPerr(null); setStatus(null); };
  const cancel = () => { setDraft(null); setLocked([]); setPreview(null); setImpact(null); setConfirming(false); setPerr(null); };
  const ask = async () => {
    if (!draft) return;
    setBusy(true); setPerr(null); setStatus(null);
    const [p, i] = await Promise.all([previewPin(draft, fetchImpl ?? fetch), previewImpact(draft, days, fetchImpl ?? fetch)]);
    setBusy(false);
    if (!p.ok) { setPerr(p.error); return; }
    if (p.data?.changed === false) { setPerr("unchanged"); return; }
    if (!obj(p.data?.preview)) { setPerr("no_preview"); return; }
    setPreview(p.data.preview);
    if (i.ok) setImpact(i.data); else { setImpact(null); setPerr(i.error); }
  };
  const pinIt = async () => {
    if (!draft || !pv) return;
    setStatus({ phase: "saving" });
    const r: OwnerResult = await pinWeights(draft, String(pv.from), fetchImpl ?? fetch);
    if (r.ok) { setStatus({ phase: "saved", at: Date.now() }); cancel(); onSaved?.(); return; }
    setStatus({ phase: "failed", error: r.error });
    if (r.error === "stale" && obj(r.preview)) setPreview(r.preview);
  };
  // SW1: the quorum counts the TF rooms with the STRATEGY weight spread over them; the table keeps the stored values.
  const eff = activeWeights ? effectiveWeightsOf(activeWeights) : null;
  const counts = (k: string) => (eff && eff.factor !== 1 && num(eff.weights[k]) && num(activeWeights?.[k]) && eff.weights[k] !== activeWeights[k] ? eff.weights[k] : null);
  const groupCounts = (keys: string[]) => { const xs = keys.map(counts); return xs.some((x) => x != null) && eff ? groupShare(keys, eff.weights) : null; };
  const row = (r: WeightRow, child = false) => {
    const base = baseOf(r.key);
    const d = weightDelta(r.active, base);
    const c = counts(r.key);
    return (
      <div role="row" key={r.key} className="grid grid-cols-[minmax(0,1fr)_3.6rem_3.6rem_4.4rem] items-center gap-x-2 py-[3px]">
        <span role="cell" className={clsx("min-w-0", child && "pl-4")}>
          <span className={clsx("block truncate", child ? "text-fg-2" : "text-fg")}>{r.label}{r.fixed ? <span className="ml-1 text-[10.5px] text-muted">fixed</span> : null}</span>
          {r.key === "STRATEGY" && eff && eff.strategy > 0 ? <span className="block text-[10.5px] text-muted">{STRATEGY_NOT_COUNTED}</span> : null}
          <span className="mt-0.5 block h-1 rounded-full bg-white/5" aria-hidden="true"><span className={clsx("block h-1 rounded-full", pinned ? "bg-ghost-fill/70" : "bg-ok-fill/60")} style={{ width: `${Math.round(((r.active ?? 0) / max) * 100)}%` }} /></span>
        </span>
        <span role="cell" className={clsx("mono text-right", r.key === "STRATEGY" && eff && eff.strategy > 0 ? "text-muted" : "text-fg")} title={c != null ? `counts ${weightPct(c)} incl. Strategy` : undefined}>{r.active == null ? "not counted" : weightPct(r.active)}{c != null ? <span className="text-[10px] text-muted">*</span> : null}</span>
        <span role="cell" className="mono text-right">{weightPct(base)}</span>
        <span role="cell" className={clsx("mono text-right text-[11px]", deltaTone(d))}>{d || "·"}</span>
      </div>
    );
  };
  const tested = v.arms.filter((x) => x.verdict !== "collecting"), collecting = v.arms.filter((x) => x.verdict === "collecting");
  const armItem = (x: (typeof v.arms)[number]) => (
    <li key={x.id} className="rounded-md border border-white/5 bg-black/20 px-2.5 py-1.5">
      <span className="text-fg">{x.change}</span> <span className={clsx("ml-1 text-[11px]", x.verdict === "collecting" ? "text-muted" : x.verdict === "not_better" ? "text-fg-2" : "text-late")}>{ARM_VERDICT_WORD[x.verdict] ?? x.verdict}</span>
      {x.verdict !== "collecting" ? <div className="mt-0.5 text-[11px]">{armAccuracyText(x)}{x.pHolm != null ? ` · Holm p ${x.pHolm.toFixed(2)}` : ""}</div> : null}
    </li>
  );
  const lockNote = (text: string) => <div className="flex items-center gap-1.5 text-[11.5px]"><Lock className="h-3.5 w-3.5 text-muted" aria-hidden="true" /><span>{text}</span></div>;
  const drawerAfter = (
    <>
      {perr ? <div className="text-[12px]"><span className="text-fault">refused </span><span className="mono text-fg-2">{perr}: {weightsErrorWords(perr)}</span></div> : null}
      {pv && draft && confirming ? (
        <ConfirmBox title="Pin the signal source weights to your set?" tone="late" confirmLabel="Pin weights" typed={WEIGHTS_CONFIRM_WORD} typedLabel={`Type ${WEIGHTS_CONFIRM_WORD} to confirm`} busy={saving}
          lines={[
            <span key="ids" className="mono">{String(pv.from)} ({WEIGHTS_SOURCE_WORD[String(pv.from_source)] ?? String(pv.from_source)}) → {String(pv.to)} (owner) · {draftChanges(draft, obj(pv.from_weights) ?? activeWeights).length} signal sources change</span>,
            <>what changes: {String(pv.change ?? "—")}</>,
            ...(iv ? [<>the replay estimate over {iv.windowDays} days: {iv.modes.reduce((t, m) => t + m.long.pass + m.long.fail + m.short.pass + m.short.fail, 0)} majority-rule checks flip and {iv.differing} stances change; your set {accPct(iv.tuner.accuracy)} right against {accPct(iv.tuner.activeAccuracy)} for the active set{impactWorse(iv) ? " (worse on the tuner's own replay)" : ""}</>] : []),
            "every mode's weighted vote uses your set from the next 15m decision (scalp, intraday, swing and range)",
            <>the tuner keeps running from your set: its arms are drawn around it, an hourly sweep replaces it only with a set better on discovery and holdout (Holm), and the reverse shadow may roll it back to the set before the pin{pinned ? "" : <> (the set in force now, <span className="mono">{String(pv.from)}</span>)</>}</>,
            str(pv.cooldown_until)
              ? <>cooldown: the tuner&apos;s next automatic activation no earlier than {dayClockPair(pv.cooldown_until)} (7 days after its own last change; your pin starts none; a rollback may still come earlier)</>
              : "no cooldown: the tuner may replace your set from its next sweep, only with a set better on discovery and holdout",
            "not an era switch and no rule_version token: each decision records the set's id (witness_weights_id) with source owner",
            "an Omega event (witness_weights_pinned) and one Telegram line"
          ]}
          onCancel={() => setConfirming(false)} onConfirm={() => void pinIt()} />
      ) : null}
      <StatusLine status={status} words={weightsErrorWords} />
    </>
  );
  return (
    <>
      <TabPanel id="weights" tab={tab}>
        <PanelSection title={title}>
          <div className="flex flex-col gap-2 text-[12px] text-fg-2">
            {strip ? <WeightStripBar s={strip} h={12} legend /> : null}
            {pinned ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-ghost-fill/35 bg-ghost-fill/8 px-2.5 py-2">
                <Pin className="h-3.5 w-3.5 text-ghost" aria-hidden="true" />
                <span className="min-w-0 flex-1 text-fg">The owner&apos;s set, active since {pin?.pinnedAt ? dayClockPair(pin.pinnedAt) : "—"}; the tuner keeps running from it and replaces it only with a set better on discovery and holdout{pin?.autoBefore ? <> · the set before the pin <span className="mono">{pin.autoBefore.id}</span></> : null}</span>
              </div>
            ) : null}
            <div role="table" aria-label={`Signal source weights: active against ${cmpWord}`} className="rounded-lg border border-white/5 bg-black/20 px-2.5 py-2">
              <div role="row" className="grid grid-cols-[minmax(0,1fr)_3.6rem_3.6rem_4.4rem] gap-x-2 pb-1 text-[10.5px] text-muted">
                <span role="columnheader">signal source</span><span role="columnheader" className="text-right">active</span><span role="columnheader" className="text-right">{cmpWord}</span><span role="columnheader" className="text-right">change</span>
              </div>
              {groups.map((g) => {
                if (g.keys.length === 1) return rowBy[g.keys[0]] ? row(rowBy[g.keys[0]]) : null;
                const isOpen = open[g.id] === true;
                const a = groupShare(g.keys, activeWeights), b = groupShare(g.keys, baseMap);
                const d = weightDelta(a, b);
                return (
                  <div role="rowgroup" key={g.id}>
                    <div role="row" className="grid grid-cols-[minmax(0,1fr)_3.6rem_3.6rem_4.4rem] items-center gap-x-2 py-[3px]">
                      <span role="cell" className="min-w-0">
                        <button type="button" aria-expanded={isOpen} onClick={() => setOpen((o) => ({ ...o, [g.id]: !isOpen }))} className="-ml-1 inline-flex min-h-8 items-center gap-1 rounded px-1 text-left font-medium text-fg hover:bg-white/5">
                          {isOpen ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />}
                          {g.label}<span className="text-[10.5px] font-normal text-muted">{g.keys.length} parts</span>
                        </button>
                      </span>
                      <span role="cell" className="mono text-right text-fg" title={groupCounts(g.keys) != null ? `counts ${weightPct(groupCounts(g.keys))} incl. Strategy` : undefined}>{weightPct(a)}</span>
                      <span role="cell" className="mono text-right">{weightPct(b)}</span>
                      <span role="cell" className={clsx("mono text-right text-[11px]", deltaTone(d))}>{d || "·"}</span>
                    </div>
                    {isOpen ? g.keys.map((k) => (rowBy[k] ? row(rowBy[k], true) : null)) : null}
                  </div>
                );
              })}
              <div className="mt-1 border-t border-white/5 pt-1 text-[11px] text-muted">sum {v.sum ?? "—"} · {boundsText(pin?.bounds ?? { min: WEIGHTS_BOUNDS.min, max: WEIGHTS_BOUNDS.max })}</div>
              {eff && eff.strategy > 0 ? <div className="text-[11px] text-muted">* the stored set; the weighted vote counts each TF room with Strategy&apos;s {weightPct(eff.strategy)} spread over them in proportion (the strip above shows what counts)</div> : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>set <span className="mono text-fg">{v.id ?? "—"}</span></span>
              <span>· set by {v.sourceWord}{v.activatedAt ? ` since ${clockPair(v.activatedAt)}` : ""}</span>
              {pinned ? <Chip tone="shadow" className={SMALL_CHIP}>owner pin</Chip> : null}
            </div>
            <div>tuner {v.modeWord}</div>
            {v.change && v.source !== "default" ? <div>against B-11: {v.change}</div> : null}
            {!pinned && pin?.ownerSeed ? <div>seeded by the owner&apos;s set <span className="mono">{pin.ownerSeed.id}</span>{pin.ownerSeed.pinnedAt ? <> (set {dayClockPair(pin.ownerSeed.pinnedAt)})</> : null}; the tuner replaced it{pin.ownerSeed.replacedAt ? <> at {dayClockPair(pin.ownerSeed.replacedAt)}</> : null}</div> : null}
            {pin?.cooldownUntil ? <div>cooldown: the tuner&apos;s next automatic activation no earlier than {dayClockPair(pin.cooldownUntil)} (7 days after its own last change; your pin starts none; a rollback may still come earlier)</div> : null}
            {!draft ? <StatusLine status={status} words={weightsErrorWords} /> : null}
            {!pin ? lockNote(WEIGHTS_READ_ONLY_NOTE)
              : !owner ? lockNote("Owner only: viewer.can_control is false, so the pin is not shown.")
              : !pin.canPin ? lockNote(PIN_REFUSED_WORD[pin.tuner] ?? "The owner's pin is not offered in this tuner state.")
              : (
                <div className="flex flex-wrap items-center gap-2">
                  {!pin.pinned ? <p className="w-full text-[11.5px] text-fg-2">{WEIGHTS_UNPINNED_NOTE}</p> : null}
                  <button ref={editBtn} type="button" disabled={saving || draft != null} className={clsx(BTN, "border-ok-fill/40 bg-ok-fill/10 text-ok")} onClick={edit}>Set weights manually</button>
                  <span className="mono text-[10.5px] text-muted">writes POST {WEIGHTS_ROUTES.pin} after a preview and the confirm</span>
                </div>
              )}
          </div>
        </PanelSection>
      </TabPanel>
      <TabPanel id="arms" tab={tab}>
        <PanelSection title={<>Tuner arms <Hint text="The sets one step away from the active set (one signal source × or ÷ 1.5), each replayed over the last 21 days. An arm moves the set only when it is better on discovery (Holm) and no worse on the holdout." /></>}>
          <div className="flex flex-col gap-2 text-[12px] text-fg-2">
            <div>replay over {v.windowDays ?? "—"} days: {v.rooms ?? "—"} decisions, {v.scored ?? "—"} scored · the active set {accPct(v.accuracy)} right, {v.entries ?? "—"} entries · fidelity {v.fidelity == null ? "—" : accPct(v.fidelity)}</div>
            {v.arms.length ? (
              <div>
                <div className="text-fg">{pinned ? "Arms around the owner's set" : "Arms one step away"}: {v.arms.length}, {v.armsTested} with a sample</div>
                {tested.length ? <ul className="mt-1 flex flex-col gap-1">{tested.map(armItem)}</ul> : <div className="mt-1">None has a sample yet.</div>}
                {collecting.length ? (
                  <>
                    <button type="button" aria-expanded={allArms} onClick={() => setAllArms((x) => !x)} className={clsx(BTN, "mt-2 border-white/10 bg-white/4 text-fg-2")}>{allArms ? "Hide the collecting arms" : `Show the ${collecting.length} collecting`}</button>
                    <ul className="mt-1 flex flex-col gap-1" hidden={!allArms}>{collecting.map(armItem)}</ul>
                  </>
                ) : null}
              </div>
            ) : <div>No arms: the tuner does not replay while it is {v.mode === "default" ? "frozen" : "off"}.</div>}
          </div>
        </PanelSection>
      </TabPanel>
      <TabPanel id="history" tab={tab}>
        <PanelSection title="History">
          <div className="flex flex-col gap-2 text-[12px] text-fg-2">
            {v.reverse ? <div>reverse shadow since the last move: {v.reverse.rooms} decisions, the set before {accPct(v.reverse.previousAccuracy)} right against {accPct(v.reverse.activeAccuracy)} for the active set{v.reverse.pValue != null ? ` (p ${v.reverse.pValue.toFixed(2)})` : ""}</div> : <div>No reverse shadow: the set has not moved since the tuner started, or it is frozen.</div>}
            {v.history.length ? (
              <div>
                <div className="text-fg">Last changes</div>
                <ul className="mt-1 flex flex-col gap-0.5">{v.history.map((h, i) => <li key={i}><span className="mono">{h.at ? clockPair(h.at) : "—"}</span> · {h.word}{h.id ? <> · <span className="mono">{h.from ? `${h.from} → ` : ""}{h.id}</span></> : null}</li>)}</ul>
              </div>
            ) : <div>No changes yet.</div>}
          </div>
        </PanelSection>
      </TabPanel>
      {draft && pin ? (
        <WeightsDrawer draft={draft} now={activeWeights} nowId={v.id} locked={locked} b={pin.bounds} days={days} busy={busy || saving} frozen={!!pv} confirming={confirming}
          onDraft={(d) => { setDraft(d); setPreview(null); setImpact(null); setConfirming(false); setPerr(null); }}
          onLock={(k) => setLocked((l) => (l.includes(k) ? l.filter((x) => x !== k) : [...l, k]))}
          onDays={(d) => { setDays(d); setPreview(null); setImpact(null); setConfirming(false); }}
          onReset={() => { setDraft(draftOf(activeWeights, pin.bounds)); setLocked([]); setPreview(null); setImpact(null); setConfirming(false); setPerr(null); }}
          onCancel={cancel} onPreview={() => void ask()} onBack={() => { setPreview(null); setImpact(null); setConfirming(false); }} onPin={() => setConfirming(true)}
          impact={iv ? <ImpactPanel v={iv} modeInForce={modeInForce} /> : null} after={drawerAfter} />
      ) : null}
    </>
  );
}

/**
 * The owner's draft in a drawer (Gating polish): a right-hand overlay on a wide screen, a full-height sheet on a phone. At
 * the top the draft's strip against the active set (ticks at the active set's boundaries, the moved witness outlined), then
 * a slider, a typed share and a lock per tuned witness in the strip's groups (Technical's parts collapsed), the impact beside
 * them, and the actions in a sticky footer. Esc or the backdrop cancels; focus moves in on open.
 */
function WeightsDrawer({ draft, now, nowId, locked, b, days, busy, frozen, confirming, onDraft, onLock, onDays, onReset, onCancel, onPreview, onBack, onPin, impact, after }: {
  draft: WeightsDraft; now: Record<string, number>; nowId: string | null; locked: string[]; b: WeightsBounds; days: number; busy: boolean; frozen: boolean; confirming: boolean;
  onDraft: (d: WeightsDraft) => void; onLock: (k: string) => void; onDays: (d: number) => void; onReset: () => void; onCancel: () => void; onPreview: () => void; onBack: () => void; onPin: () => void;
  impact: ReactNode; after: ReactNode;
}) {
  const problems = draftProblems(draft, b);
  const changes = draftChanges(draft, now);
  const sum = draftSum(draft);
  const top = changes[0];
  const [open, setOpen] = useState<Record<string, boolean>>({ technical: false });
  const box = useRef<HTMLDivElement>(null);
  const confirmAt = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  useEffect(() => { if (confirming) confirmAt.current?.scrollIntoView?.({ block: "nearest" }); }, [confirming]);
  const parts = new Set(Object.values(b.groups ?? {}).flat());
  const floor = (k: string) => (parts.has(k) && num(b.partMin) ? b.partMin! : b.min);
  const draftStrip = weightStripOf(draft, { groups: b.groups });
  const nowStrip = weightStripOf(now, { groups: b.groups });
  // The active set's boundaries in the draft's order (the same keys and groups), each a share of the whole. Both strips show
  // the effective shares (STRATEGY spread over the TF rooms, as the quorum counts them); the sliders stay on the stored set.
  const ticks: number[] = [];
  if (nowStrip) { let acc = 0; for (const g of nowStrip.groups) if (g.counted) for (const s of g.segs) { acc += s.share / nowStrip.total; if (acc < 0.999) ticks.push(acc); } }
  const groups = weightGroupsOf(b.keys, b.groups);
  const slider = (k: string) => {
    const label = WITNESS_WORD[k] ?? k;
    if (k in b.fixed) return <div key={k} className="flex items-center justify-between border-t border-white/5 py-1.5"><span className="text-fg">{label}</span><span className="mono text-[10.5px] text-muted">fixed {weightPct(b.fixed[k])} · context only</span></div>;
    const isLocked = locked.includes(k);
    const d = weightDelta(draft[k], num(now[k]) ? now[k] : null);
    const lo = floor(k);
    return (
      <div key={k} className="border-t border-white/5 py-1.5">
        <div className="flex items-center justify-between"><span className="text-fg">{label}</span><span className="mono text-[10.5px] text-muted">now {weightPct(num(now[k]) ? now[k] : null)}</span></div>
        {k === "STRATEGY" ? <div className="text-[10.5px] text-muted">{STRATEGY_NOT_COUNTED}</div> : null}
        <div className="mt-1 grid grid-cols-[minmax(0,1fr)_4.4rem_4rem_auto] items-center gap-2">
          <input type="range" min={Math.round(lo * 1000)} max={Math.round(b.max * 1000)} step={1} value={Math.round(draft[k] * 1000)} disabled={isLocked || busy || frozen}
            aria-label={`${label} weight`} style={{ accentColor: isLocked ? T.dim : T.okFill }} className="h-6 w-full min-w-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            onChange={(e) => onDraft(setDraftWeight(draft, k, Number(e.target.value) / 1000, locked, b))} />
          <PctInput value={draft[k]} label={label} disabled={isLocked || busy || frozen} min={lo} max={b.max} onCommit={(x) => onDraft(setDraftWeight(draft, k, x, locked, b))} />
          <span className={clsx("mono text-right text-[11px]", deltaTone(d))}>{d || "·"}</span>
          <button type="button" aria-pressed={isLocked} aria-label={`Lock ${label}`} title={isLocked ? "Locked: held while the others rescale" : "Lock: hold this signal source while the others rescale"} disabled={busy || frozen} onClick={() => onLock(k)}
            className={clsx("inline-flex h-11 w-11 items-center justify-center rounded-md border sm:h-8 sm:w-8", isLocked ? "border-ok-fill/40 bg-ok-fill/10 text-ok" : "border-white/10 bg-white/4 text-muted")}>{isLocked ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />}</button>
        </div>
      </div>
    );
  };
  const block = (g: WeightGroup) => {
    if (g.keys.length === 1) return <div key={g.id}>{slider(g.keys[0])}</div>;
    const isOpen = open[g.id] !== false;
    const a = groupShare(g.keys, draft), n = groupShare(g.keys, now);
    const d = weightDelta(a, n);
    return (
      <section key={g.id}>
        <button type="button" aria-expanded={isOpen} onClick={() => setOpen((o) => ({ ...o, [g.id]: !isOpen }))} className="flex min-h-9 w-full items-center gap-1.5 rounded text-left text-[12.5px] font-semibold text-fg hover:bg-white/4">
          {isOpen ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />}
          {g.label}
          <span className="mono ml-auto text-[11px] font-normal text-muted">{weightPct(a)} · {g.keys.length} parts{d ? `, ${d}` : ""}</span>
        </button>
        <div hidden={!isOpen}>{g.keys.map(slider)}</div>
      </section>
    );
  };
  const left = groups.slice(0, 3), right = groups.slice(3);
  return (
    <div className="fixed inset-0 z-[60]">
      <div className="absolute inset-0 bg-black/60" onClick={busy ? undefined : onCancel} aria-hidden="true" />
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="weights-drawer-title" tabIndex={-1}
        onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); onCancel(); } }}
        className="absolute inset-0 flex flex-col bg-panel text-[12px] text-fg-2 outline-none motion-safe:animate-slide-up lg:left-auto lg:w-[780px] lg:max-w-[calc(100vw-2rem)] lg:border-l lg:border-white/12 lg:shadow-[-16px_0_40px_rgba(0,0,0,0.5)]">
        <div className="border-b border-white/10 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2">
            <h2 id="weights-drawer-title" className="text-[16px] font-semibold text-fg">Set weights manually</h2>
            <Chip tone="plain" className={SMALL_CHIP}>draft · not saved</Chip>
            <button type="button" onClick={onCancel} disabled={busy} aria-label="Close the editor" className="ml-auto inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 bg-white/4 text-fg sm:h-8 sm:w-8"><X className="h-4 w-4" /></button>
          </div>
          <div className="mt-1 text-[12px] text-fg-2">Weighted vote · signal source weights · {boundsText(b)}</div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-semibold text-fg">Draft against the active set</span>
            <Chip tone={problems.length ? "fault" : "ok"} className={SMALL_CHIP}>sum {sum.toFixed(4)} · {problems.length ? "outside the bounds" : "inside the bounds"}</Chip>
          </div>
          <div className="mono mt-1 text-[10.5px] text-muted">now {nowId ?? "—"}</div>
          {draftStrip ? <WeightStripBar s={draftStrip} h={18} legend ticks={ticks} outline={top ? [top.key] : []} className="mt-1" /> : null}
          <div className="mt-1.5 text-[11.5px]">{changes.length} changed{top ? `, most ${WITNESS_WORD[top.key] ?? top.key} ${weightDelta(top.to, top.from)}` : ""} · {locked.length} locked</div>
          {problems.length ? <ul className="mt-1 list-disc pl-5 text-[11.5px] text-fault">{problems.map((c) => <li key={c}>{draftProblemText(c, b)}</li>)}</ul> : <div className="mt-1 text-[11px] text-muted">inside the bounds and summing to 1: the server checks it again</div>}
          <p className="mt-1.5 text-[11.5px] text-fg-2">Moving one signal source rescales the unlocked others so the set sums to 1. A lock holds a signal source where it is.{"STRATEGY" in draft ? " The strip shows what the weighted vote counts (Strategy's weight spread over the TF rooms); the sliders set the stored values the server checks." : ""}</p>
          <div className="mt-3 grid gap-x-6 gap-y-3 lg:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-3">{left.map(block)}</div>
            <div className="flex min-w-0 flex-col gap-3">
              {right.map(block)}
              {impact}
              <div ref={confirmAt} className="flex flex-col gap-2">{after}</div>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-white/10 bg-bar px-4 py-3 sm:px-5">
          <span className="text-[11.5px]">replay over</span>
          <div role="group" aria-label="Impact preview window" className="inline-flex gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
            {IMPACT_DAYS.map((d) => <button key={d} type="button" aria-pressed={d === days} disabled={busy} onClick={() => onDays(d)} className={clsx(SEG, d === days ? "bg-white/10 text-fg" : "text-fg-2")}>{d} days</button>)}
          </div>
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            {!frozen ? (
              <>
                <button type="button" disabled={busy} className={clsx(BTN, "border-white/10 bg-white/4 text-fg")} onClick={onCancel}>Cancel</button>
                <button type="button" disabled={busy} className={clsx(BTN, "border-white/10 bg-white/4 text-fg-2")} onClick={onReset}>Reset to current</button>
                <button type="button" disabled={busy || problems.length > 0 || changes.length === 0} className={clsx(BTN, "border-ok-fill/40 bg-ok-fill/10 text-ok")} onClick={onPreview}>{busy ? "Reading…" : "Preview impact"}</button>
              </>
            ) : !confirming ? (
              <>
                <button type="button" disabled={busy} className={clsx(BTN, "border-white/10 bg-white/4 text-fg")} onClick={onBack}>Back to edit</button>
                <button type="button" disabled={busy} className={clsx(BTN, "border-ok-fill/40 bg-ok-fill/10 text-ok")} onClick={onPin}>Pin this set…</button>
              </>
            ) : <span className="text-[11.5px] text-fg-2">Type {WEIGHTS_CONFIRM_WORD} in the confirm above to pin.</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A share typed in percent, committed on Enter or blur (a half-typed value is never rescaled). */
function PctInput({ value, label, disabled, min, max, onCommit }: { value: number; label: string; disabled: boolean; min: number; max: number; onCommit: (x: number) => void }) {
  const shown = (Math.round(value * 1000) / 10).toFixed(1);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => { const x = Number(text); if (Number.isFinite(x) && text.trim() !== "" && x.toFixed(1) !== shown) onCommit(x / 100); else setText(shown); };
  return (
    <label className="relative block">
      <input type="text" inputMode="decimal" value={text} disabled={disabled} aria-label={`${label} weight, percent (${(min * 100).toFixed(0)} to ${(max * 100).toFixed(0)})`}
        onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
        className="mono h-11 w-full rounded-md border border-white/10 bg-black/30 pl-2 pr-5 text-right text-[12px] text-fg disabled:opacity-50 sm:h-8" />
      <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] text-muted">%</span>
    </label>
  );
}

/** The impact preview: the quorum checks that flip per mode and side, the stance changes, the tuner's own comparison. */
function ImpactPanel({ v, modeInForce }: { v: ImpactView; modeInForce: string }) {
  const t = v.tuner;
  return (
    <div className="rounded-lg border border-late-fill/30 bg-late-fill/5 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-2"><span className="text-[13px] font-semibold text-fg">Impact preview</span><Chip tone="late" className={SMALL_CHIP}>replay from stored decisions, an estimate</Chip></div>
      <p className="mt-1">{v.replayed} stored decisions over the last {v.windowDays ?? "—"} days, each replayed with your set (<span className="mono">{v.proposedId ?? "—"}</span>) in place of <span className="mono">{v.activeId ?? "—"}</span>; only the majority-rule check is recomputed.</p>
      <div role="table" aria-label="Majority-rule checks that flip per mode" className="mt-1.5">
        <div role="row" className="grid grid-cols-[minmax(0,1fr)_3.8rem_5.2rem_5.2rem] gap-x-2 pb-1 text-[10.5px] text-muted">
          <span role="columnheader">mode</span><span role="columnheader" className="text-right">decisions</span><span role="columnheader" className="text-right">▲ long</span><span role="columnheader" className="text-right">▼ short</span>
        </div>
        {v.modes.map((m) => (
          <div role="row" key={m.mode} className={clsx("grid grid-cols-[minmax(0,1fr)_3.8rem_5.2rem_5.2rem] items-center gap-x-2 py-[3px]", m.mode === modeInForce && "rounded-sm bg-white/4")}>
            <span role="cell" className="text-fg">{m.mode}{m.mode === modeInForce ? <span className="ml-1 text-[10px] text-ok">in force</span> : null}</span>
            <span role="cell" className="mono text-right">{m.decisions}</span>
            <span role="cell" className="mono text-right"><span className="text-ok">+{m.long.pass}</span> <span className="text-fault">−{m.long.fail}</span></span>
            <span role="cell" className="mono text-right"><span className="text-ok">+{m.short.pass}</span> <span className="text-fault">−{m.short.fail}</span></span>
          </div>
        ))}
        <div className="mt-0.5 text-[10.5px] text-muted">+ now passes the majority rule · − now fails it</div>
      </div>
      <p className="mt-1.5">The stance changes on {v.differing} of {v.replayed}{v.transitions.length ? `: ${v.transitions.slice(0, 4).map(transitionText).join(" · ")}` : ""}.</p>
      <div role="table" aria-label="The tuner's replay of both sets" className="mt-1.5">
        <div role="row" className="grid grid-cols-[minmax(0,1fr)_3.6rem_3.6rem_3.6rem] gap-x-2 pb-1 text-[10.5px] text-muted">
          <span role="columnheader">set</span><span role="columnheader" className="text-right">scored</span><span role="columnheader" className="text-right">right</span><span role="columnheader" className="text-right">entries</span>
        </div>
        <div role="row" className="grid grid-cols-[minmax(0,1fr)_3.6rem_3.6rem_3.6rem] gap-x-2 py-[2px]"><span role="cell" className="truncate">active <span className="mono">{v.activeId}</span></span><span role="cell" className="mono text-right">{t.scored}</span><span role="cell" className="mono text-right">{accPct(t.activeAccuracy)}</span><span role="cell" className="mono text-right">{t.activeEntries ?? "—"}</span></div>
        <div role="row" className="grid grid-cols-[minmax(0,1fr)_3.6rem_3.6rem_3.6rem] gap-x-2 py-[2px] text-fg"><span role="cell" className="truncate">your set <span className="mono">{v.proposedId}</span></span><span role="cell" className="mono text-right">{t.scored}</span><span role="cell" className="mono text-right">{accPct(t.accuracy)}</span><span role="cell" className="mono text-right">{t.entries ?? "—"}</span></div>
      </div>
      <p className="mt-1.5">{impactVerdict(v)}</p>
      {impactWorse(v) ? <div className="mt-1.5 flex items-start gap-1.5 rounded-md border border-late-fill/35 bg-late-fill/8 px-2 py-1.5 text-late"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>Your set reads worse than the active set on the tuner&apos;s own replay. Nothing stops you; the confirm repeats it.</span></div> : null}
      <div className="mt-1.5 text-[11px] text-muted">replay fidelity {v.fidelity == null ? "—" : accPct(v.fidelity)}{t.arms != null ? ` · after a pin the tuner replays ${t.arms} arms around your set` : ""}</div>
      {v.caveats.length ? <ul className="mt-1 list-disc pl-5 text-[11px] text-muted">{v.caveats.map((c, i) => <li key={i}>{c}</li>)}</ul> : null}
    </div>
  );
}

function KnobsSection({ g, canControl, unread, initial, onSaved, fetchImpl }: { g: any; canControl: boolean; unread: boolean; initial?: Initial; onSaved?: () => void; fetchImpl?: typeof fetch }) {
  const list = KNOB_IDS.map((id) => knobOf(g, id)).filter((k): k is Knob => k != null);
  if (!list.length) return null;
  return (
    <PanelSection title={<>Council knobs <Hint text="The six knobs the owner may set directly (Gating phase 2, PR-G2.2): the confidence floor, the reward minimum for intraday and swing, the vote share threshold for scalp, intraday and swing. Each change is previewed with its shadow evidence first." /></>}>
      <div className="flex flex-col gap-2">
        {list.map((k) => k.ownerWrite
          ? <ControlBox key={k.id} s={{ k: k.id, v: knobText(k.value, k), control: { kind: "knob", id: k.id } }} g={g} canControl={canControl && !unread} initial={initial} onSaved={onSaved} fetchImpl={fetchImpl} />
          : <div key={k.id} className="rounded-lg border border-white/5 bg-black/20 px-3 py-2"><span className="mono text-[12px] text-fg">{k.id}</span> <span className="mono text-[12px] text-fg-2">{knobText(k.value, k)}</span></div>)}
      </div>
    </PanelSection>
  );
}

function WitnessPanel({ w, g, unread }: { w: Witness; g: any; unread: boolean }) {
  const lt = leanTone(unread ? null : w.lean);
  const d = obj(g?.decision);
  const rows: [string, ReactNode][] = [
    ["decision", unread || !w.decision ? "—" : <StanceWord s={w.decision} />],
    ["directional score (−1 to +1)", <span className={TEXT[lt.tone === "off" ? "plain" : lt.tone]}>{lt.glyph} {unread ? "—" : signedText(w.lean)}</span>],
    ["confidence", unread || w.confidence == null ? "—" : pct(w.confidence)],
    ["counts in the weighted vote", w.liquidity ? "no · council only, not counted" : !w.counts ? "no · context only" : unread ? "—" : !w.available ? "no · unavailable" : w.stale ? "no · stale" : directional(w) ? "yes" : "yes · neutral (left out of the shares)"],
    ["weight", unread ? "—" : w.weight == null ? "—" : w.weight.toFixed(4)]
  ];
  return (
    <>
      <PanelSection title="Live stance and directional score" right={!unread && d ? <span className="mono text-[11px] text-fg-2">{clockPair(d.bar_close)}</span> : null}>
        <table className="w-full border-collapse text-[12px]"><tbody>{rows.map(([k, v]) => <tr key={k}><td className="border-b border-white/5 py-1.5 pr-3 text-muted">{k}</td><td className="mono border-b border-white/5 py-1.5 text-fg">{v}</td></tr>)}</tbody></table>
        {w.liquidity && !unread && w.leanReason ? <div className="mt-1.5 text-[12px] text-fg-2">score reason <span className="mono text-fg">{w.leanReason}</span></div> : null}
      </PanelSection>
      <PanelSection title="Weight">
        <div className="flex flex-wrap items-center gap-1.5"><Chip tone="plain" className={SMALL_CHIP}>{WHERE_TEXT.auto}</Chip><Hint text={WHERE_HINT.auto} /></div>
        <p className="mt-1.5 text-[12px] leading-relaxed text-fg-2">{w.liquidity ? "Lens B's own weight (its lens policy); the card never counts in the weighted vote." : `Auto-tuned per signal source (active set ${str(d?.weights_id) ?? str(d?.weights_source) ?? "—"}). No owner write path today: a manual override is a phase 2 proposal.`}</p>
      </PanelSection>
      <PanelSection title="Source"><div className="mono rounded-lg border border-white/5 bg-black/20 px-3 py-2 text-[12px] text-fg-2">decision-engine.mjs · witnessCards, quorumOf</div></PanelSection>
    </>
  );
}

const QUORUM_TABS: QuorumTab[] = ["rule", "weights", "arms", "history"];
const QUORUM_TAB_WORD: Record<QuorumTab, string> = { rule: "Rule", weights: "Weights", arms: "Tuner arms", history: "History" };
/**
 * The Quorum node's panel in tabs (Gating polish): the rule (its thresholds, the latest results and its settings), the
 * witness weights (the strip, the grouped table and the owner's pin), the tuner's arms and the history. Every tab is in
 * the page, the others hidden, so a tab switch keeps the editor's state. The arrow keys, Home and End move between tabs.
 */
function QuorumPanel({ def, g, mode, canControl, unread, initial, onSaved, fetchImpl, weights, weightsError }: { def: NodeDef; g: any; mode: string; canControl: boolean; unread: boolean; initial?: Initial; onSaved?: () => void; fetchImpl?: typeof fetch; weights?: any; weightsError: string | null }) {
  const [tab, setTab] = useState<QuorumTab>(initial?.tab ?? (initial?.weights ? "weights" : "rule"));
  const refs = useRef<Partial<Record<QuorumTab, HTMLButtonElement | null>>>({});
  const v = weightsOf(weights);
  const count: Partial<Record<QuorumTab, number>> = v ? { arms: v.arms.length, history: v.history.length } : {};
  const onKey = (e: { key: string; preventDefault: () => void }) => {
    const i = QUORUM_TABS.indexOf(tab);
    const n = e.key === "ArrowRight" ? (i + 1) % 4 : e.key === "ArrowLeft" ? (i + 3) % 4 : e.key === "Home" ? 0 : e.key === "End" ? 3 : -1;
    if (n < 0) return;
    e.preventDefault(); setTab(QUORUM_TABS[n]); refs.current[QUORUM_TABS[n]]?.focus();
  };
  const modeInForce = str(obj(g?.thresholds)?.mode_in_force) ?? str(obj(g?.decision)?.trading_mode) ?? "intraday";
  return (
    <>
      <div role="tablist" aria-label="Weighted majority rule" onKeyDown={onKey} className="no-scrollbar sticky top-0 z-10 flex gap-1 overflow-x-auto border-b border-white/10 bg-panel px-2.5">
        {QUORUM_TABS.map((t) => (
          <button key={t} ref={(el) => { refs.current[t] = el; }} type="button" role="tab" id={`qtab-${t}`} aria-controls={`qpanel-${t}`} aria-selected={t === tab} tabIndex={t === tab ? 0 : -1} onClick={() => setTab(t)}
            className={clsx("relative h-11 shrink-0 px-2.5 text-[12.5px] sm:h-10", t === tab ? "text-fg after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-ok-fill" : "text-fg-2 hover:text-fg")}>
            {QUORUM_TAB_WORD[t]}{count[t] != null ? <span className="mono ml-1.5 text-[10.5px] text-muted">{count[t]}</span> : null}
          </button>
        ))}
      </div>
      <TabPanel id="rule" tab={tab}>
        <PanelSection title="Rule"><p className="text-[13px] leading-relaxed text-fg">{def.full}</p></PanelSection>
        {def.modes ? <ModesTable def={def} g={g} mode={mode} /> : null}
        <LatestSection def={def} g={g} unread={unread} />
        <SettingsSection def={def} g={g} canControl={canControl} unread={unread} initial={initial} onSaved={onSaved} fetchImpl={fetchImpl} />
      </TabPanel>
      <WeightsSection weights={weights} error={weightsError} canControl={canControl} unread={unread} modeInForce={modeInForce} onSaved={onSaved} fetchImpl={fetchImpl} start={initial?.weights ?? null} tab={tab} />
      <PanelSection title="Source"><div className="mono rounded-lg border border-white/5 bg-black/20 px-3 py-2 text-[12px] text-fg-2">{def.source}</div></PanelSection>
    </>
  );
}

function SidePanel({ sel, g, mode, canControl, unread, initial, onClose, onSaved, fetchImpl, ws, weights, weightsError }: { sel: string; g: any; mode: string; canControl: boolean; unread: boolean; initial?: Initial; onClose: () => void; onSaved?: () => void; fetchImpl?: typeof fetch; ws: Witness[]; weights?: any; weightsError?: string | null }) {
  const w = ws.find((x) => witnessNodeId(x.key) === sel) ?? null;
  const def = NODE_BY_ID[sel] ?? null;
  // On a wide screen the panel sits under the page header (the mockup), its top the header's bottom; a phone's is a sheet.
  const [top, setTop] = useState<number | null>(null);
  useEffect(() => {
    const at = () => { const h = document.querySelector("header"); setTop(window.matchMedia("(min-width: 768px)").matches && h ? Math.max(0, Math.round(h.getBoundingClientRect().bottom)) : null); };
    at(); window.addEventListener("resize", at); window.addEventListener("scroll", at, { passive: true });
    return () => { window.removeEventListener("resize", at); window.removeEventListener("scroll", at); };
  }, []);
  if (!w && !def) return null;
  const title = w ? w.label : def!.title;
  const code = w ? w.key : def!.code;
  const stage = w ? STAGE_TITLE.witnesses : STAGE_TITLE[def!.stage];
  const state = def ? (def.id === "stance" || def.id === "final" || def.id === "omega" ? "read" : overallOf(resultOf(g, def.id))) : "read";
  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/55 md:hidden" onClick={onClose} aria-hidden="true" />
      <aside aria-label="Node details" style={top != null ? { top } : undefined} className="fixed inset-x-0 bottom-0 z-50 flex max-h-[76vh] flex-col rounded-t-[18px] border-t border-white/12 bg-panel shadow-[0_-12px_30px_rgba(0,0,0,0.55)] md:inset-x-auto md:bottom-0 md:right-0 md:top-0 md:max-h-none md:w-[440px] md:rounded-none md:border-l md:border-t-0 md:shadow-[-12px_0_30px_rgba(0,0,0,0.45)]">
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-white/20 md:hidden" aria-hidden="true" />
        <div className="border-b border-white/10 px-4 py-3">
          <div className="flex items-center gap-2">
            {def ? <StateIcon state={state} unread={unread} /> : null}
            <span className="min-w-0 truncate text-[16px] font-semibold text-fg">{title}</span>
            <span className="mono text-[11px] text-muted">{code}</span>
            <button type="button" onClick={onClose} aria-label="Close" className="ml-auto inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/10 bg-white/4 text-fg sm:h-8 sm:w-8"><X className="h-4 w-4" /></button>
          </div>
          <div className="mt-1 text-[12px] text-fg-2">{stage} · {canControl ? "owner" : "viewer"}</div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {w ? <WitnessPanel w={w} g={g} unread={unread} /> : def!.id === "quorum" ? (
            <QuorumPanel def={def!} g={g} mode={mode} canControl={canControl} unread={unread} initial={initial} onSaved={onSaved} fetchImpl={fetchImpl} weights={weights} weightsError={weightsError ?? null} />
          ) : (
            <>
              <PanelSection title="Rule"><p className="text-[13px] leading-relaxed text-fg">{def!.full}</p></PanelSection>
              {def!.modes ? <ModesTable def={def!} g={g} mode={mode} /> : null}
              <LatestSection def={def!} g={g} unread={unread} />
              {def!.id === "smc_zone_ahead" ? <SmcRecordSection g={g} unread={unread} /> : null}
              {def!.id === "mss_witness" ? <MssSection g={g} unread={unread} /> : null}
              <SettingsSection def={def!} g={g} canControl={canControl} unread={unread} initial={initial} onSaved={onSaved} fetchImpl={fetchImpl} />
              {def!.id === "room" ? <RoomModesSection g={g} mode={str(obj(g?.thresholds)?.mode_in_force) ?? str(obj(g?.decision)?.trading_mode) ?? "intraday"} canControl={canControl} unread={unread} initial={initial} onSaved={onSaved} fetchImpl={fetchImpl} /> : null}
              {def!.id === "council" ? <KnobsSection g={g} canControl={canControl} unread={unread} initial={initial} onSaved={onSaved} fetchImpl={fetchImpl} /> : null}
              <PanelSection title="Source"><div className="mono rounded-lg border border-white/5 bg-black/20 px-3 py-2 text-[12px] text-fg-2">{def!.source}</div></PanelSection>
            </>
          )}
        </div>
      </aside>
    </>
  );
}

// ---------------------------------------------------------------- the canvas

function Canvas({ g, mode, unread, sel, onSelect, ws, panelOpen, weights }: { g: any; mode: string; unread: boolean; sel: string | null; onSelect: (id: string | null) => void; ws: Witness[]; panelOpen: boolean; weights?: any }) {
  const ids = useMemo(() => graphIds(ws), [ws]);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const lay = useMemo(() => layoutOf(ids, heights), [ids, heights]);
  const pinned = Boolean(weightsOf(weights) && ownerPinOf(weights)?.pinned);
  const edges = useMemo(() => edgesOf(g, lay.pos, ws, unread, pinned), [g, lay, ws, unread, pinned]);
  const world = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [t, setT] = useState({ x: 24, y: 48, s: 0.55 });
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  // Measure the cards once drawn (and after a mode or data change), so the columns stack without overlap.
  useEffect(() => {
    const el = world.current;
    if (!el) return;
    const next: Record<string, number> = {};
    el.querySelectorAll<HTMLElement>(":scope > [data-node]").forEach((n) => { if (n.dataset.node) next[n.dataset.node] = n.offsetHeight; });
    if (Object.keys(next).some((k) => Math.abs((heights[k] ?? -1) - next[k]) > 1)) setHeights(next);
  });
  const fit = useCallback(() => {
    const c = box.current;
    if (!c) return;
    const avail = c.clientWidth - (panelOpen && c.clientWidth > 900 ? 440 : 0);
    const s = Math.max(0.2, Math.min(1.2, Math.min((avail - 48) / lay.w, (c.clientHeight - 88) / lay.h)));
    setT({ s, x: 24 + Math.max(0, (avail - 48 - lay.w * s) / 2), y: 72 });
  }, [lay.w, lay.h, panelOpen]);
  const readable = useCallback(() => {
    const c = box.current;
    if (!c) return;
    const avail = c.clientWidth - (panelOpen && c.clientWidth > 900 ? 440 : 0);
    const s = Math.max(0.62, Math.min(0.85, (avail - 48) / lay.w));
    setT({ s, x: 24 + Math.max(0, (avail - 48 - lay.w * s) / 2), y: 56 });
  }, [lay.w, panelOpen]);
  // A node opened in the side panel comes into view at a readable zoom, beside the panel; closed, open at a legible zoom.
  const focus = useCallback((id: string) => {
    const c = box.current, q = lay.pos[id === "flag_control" || id === "flag_blackout" ? "omega" : id];
    if (!c || !q) return;
    const avail = c.clientWidth - (c.clientWidth > 900 ? 440 : 0);
    const s = 0.78;
    setT({ s, x: avail / 2 - (q.x + q.w / 2) * s, y: Math.min(72, c.clientHeight / 2 - (q.y + q.h / 2) * s) });
  }, [lay.pos]);
  useEffect(() => { if (sel) focus(sel); else readable(); }, [sel, readable, focus]);
  useEffect(() => { const on = () => readable(); window.addEventListener("resize", on); return () => window.removeEventListener("resize", on); }, [readable]);
  const zoom = (f: number, cx?: number, cy?: number) => setT((p) => {
    const c = box.current; const x0 = cx ?? (c ? c.clientWidth / 2 : 0), y0 = cy ?? (c ? c.clientHeight / 2 : 0);
    const s = Math.max(0.2, Math.min(2, p.s * f));
    return { s, x: x0 - (x0 - p.x) * (s / p.s), y: y0 - (y0 - p.y) * (s / p.s) };
  });
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-node]")) return;
    drag.current = { x: e.clientX, y: e.clientY, tx: t.x, ty: t.y };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => { const d = drag.current; if (d) setT((p) => ({ ...p, x: d.tx + e.clientX - d.x, y: d.ty + e.clientY - d.y })); };
  const onUp = () => { drag.current = null; };
  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) { const r = e.currentTarget.getBoundingClientRect(); zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top); }
    else setT((p) => ({ ...p, x: p.x - e.deltaX, y: p.y - e.deltaY }));
  };
  const select = (id: string) => onSelect(id);
  const stageX: Record<StageId, number> = { witnesses: COLS.W.x, guardrails: COLS.G1.x, council: COLS.D.x, gates: COLS.X.x, result: COLS.F.x };
  return (
    <div className="relative">
      <div className="absolute top-3 right-3 z-10 flex items-center gap-1.5 rounded-xl border border-white/10 bg-panel/90 p-1">
        <button type="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.2)} className={clsx(BTN, "w-11 shrink-0 border-white/10 bg-white/4 px-0 text-fg sm:w-8")}><Minus className="h-3.5 w-3.5 shrink-0" /></button>
        <span className="mono w-11 text-center text-[11px] text-fg-2">{Math.round(t.s * 100)}%</span>
        <button type="button" aria-label="Zoom in" onClick={() => zoom(1.2)} className={clsx(BTN, "w-11 shrink-0 border-white/10 bg-white/4 px-0 text-fg sm:w-8")}><Plus className="h-3.5 w-3.5 shrink-0" /></button>
        <button type="button" onClick={fit} className={clsx(BTN, "gap-1.5 border-white/10 bg-white/4 text-fg")}><Maximize2 className="h-3.5 w-3.5 shrink-0" />Fit</button>
      </div>
      <div ref={box} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onWheel={onWheel} onClick={() => onSelect(null)}
        className="relative h-[560px] cursor-grab touch-none overflow-hidden rounded-b-2xl bg-[radial-gradient(rgba(255,255,255,0.05)_1px,transparent_1px)] [background-size:22px_22px] md:h-[calc(100vh-330px)] md:min-h-[620px]">
        <div ref={world} className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.s})`, width: lay.w, height: lay.h }}>
          <svg width={lay.w} height={lay.h} className="pointer-events-none absolute left-0 top-0" aria-hidden="true">
            {edges.map((e, i) => <path key={i} d={e.d} fill="none" stroke={e.ghost ? T.shadowFill : EDGE_STROKE[e.s].c} strokeWidth={e.w} strokeOpacity={e.o} strokeDasharray={EDGE_STROKE[e.s].dash} />)}
            {edges.filter((e) => e.label).map((e, i) => <text key={`l${i}`} x={e.lx} y={e.ly} fill={T.muted} fontSize={10} textAnchor="middle" fontFamily="ui-monospace, monospace">{e.label}</text>)}
          </svg>
          {STAGES.map((s) => <div key={s.id} className="absolute top-[-30px] text-[11px] text-muted" style={{ left: stageX[s.id] }}><span className="mono mr-1.5 text-fg-2">{s.n}</span>{s.title}</div>)}
          {ws.map((w) => <WitnessCard key={w.key} w={w} box={lay.pos[witnessNodeId(w.key)]} unread={unread} selected={sel === witnessNodeId(w.key)} onSelect={select} />)}
          {ids.filter((x) => x.col !== "W").map(({ id }) => <CardFor key={id} def={NODE_BY_ID[id]} box={lay.pos[id]} g={g} mode={mode} unread={unread} selected={sel === id || (id === "omega" && (sel === "flag_control" || sel === "flag_blackout"))} onSelect={select} weights={weights} />)}
        </div>
      </div>
    </div>
  );
}
// ---------------------------------------------------------------- the list (a phone)

function ListView({ g, mode, unread, sel, onSelect, ws, weights }: { g: any; mode: string; unread: boolean; sel: string | null; onSelect: (id: string) => void; ws: Witness[]; weights?: any }) {
  const sec = (id: StageId, body: ReactNode) => { const s = STAGES.find((x) => x.id === id)!; return (
    <div key={id} className="mb-4">
      <h2 className="mb-2 flex items-center gap-2 text-[13px] font-semibold text-fg"><span className="mono inline-flex h-5 w-5 items-center justify-center rounded-md border border-white/10 text-[11px] text-fg-2">{s.n}</span>{s.title}<Hint text={s.hint} /></h2>{body}
    </div>); };
  const cards = (ids: readonly string[]) => ids.map((id) => <CardFor key={id} def={NODE_BY_ID[id]} g={g} mode={mode} unread={unread} inList selected={sel === id} onSelect={onSelect} weights={weights} />);
  return (
    <div className="px-3 py-3">
      {sec("witnesses", ws.map((w) => <WitnessCard key={w.key} w={w} unread={unread} inList selected={sel === witnessNodeId(w.key)} onSelect={onSelect} />))}
      {sec("guardrails", cards([...GUARD_IDS, ...PRE_IDS, ...AMD_IDS, ...ICT_IDS]))}
      {sec("council", cards(["allowed", "council", "confidence", "stance", "smc_confirm", "harmonic_prz", "harmonic_nav"]))}
      {sec("gates", cards(GATE_IDS))}
      {sec("result", cards(["final", "omega"]))}
    </div>
  );
}

// ---------------------------------------------------------------- the page

function Heading({ g, canControl, unread }: { g: any; canControl: boolean; unread: boolean }) {
  const d = obj(g?.decision);
  const f = freshOf(g);
  return (
    <div className="flex flex-col gap-1">
      <div className="text-[12px] text-muted">Execution › Risk Gates</div>
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="flex items-center gap-2.5 text-[20px] font-semibold text-fg"><Network className="h-[18px] w-[18px] text-cyan-300" aria-hidden="true" />Risk Gates</h1>
        <Hint text="Every rule between the signal sources and the EA, in the order the code applies it, with the latest decision's results. Read from GET /api/gating; nothing is recomputed here. The owner changes a rule only through its existing write path." />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span className="mono text-[11.5px] text-fg-2">decision {unread || !d ? "—" : clockPair(d.bar_close)}</span>
          {unread ? <Chip tone="fault"><Dot tone="fault" />error</Chip> : f ? <Chip tone={f.tone} title={f.title}><Dot tone={f.tone} />{f.text}</Chip> : <Chip tone="off">no decision yet</Chip>}
          {canControl ? <Chip tone="ok">owner</Chip> : <Chip tone="off" title="viewer.can_control is false: the owner alone changes a rule.">viewer · read only</Chip>}
          {(unread || !d) ? <a href="/#/status" className="text-[11px] text-cyan-300 hover:underline">System Health →</a> : null}
        </div>
      </div>
    </div>
  );
}

function Summary({ g, unread }: { g: any; unread: boolean }) {
  const d = obj(g?.decision);
  const u = unread || !d;
  const ff = (s: "long" | "short") => str(arr(obj(obj(g?.guardrails)?.[s])?.checks).find((c: any) => c?.pass === false)?.id);
  const sideCell = (s: "long" | "short") => { const f = ff(s); const al = obj(obj(g?.guardrails)?.[s])?.allowed === true; return u ? <ResultChip state="unread" unread /> : <ResultChip state={al ? "pass" : f ? "fail" : "unread"} label={al ? "allowed" : f ?? undefined} />; };
  const over = overruledText(g);
  return (
    <section className="glass flex flex-wrap items-center gap-x-5 gap-y-2.5 px-4 py-3">
      <Cell k="Stance">{u ? "—" : <StanceWord s={str(d?.stance)} />}</Cell>
      <Cell k="Bias">{u ? "—" : <BiasText bias={str(d?.bias)} />}</Cell>
      <Cell k="Confidence"><span className="mono">{u ? "—" : pct(d?.confidence)}</span></Cell>
      <Cell k="Overruled">{u ? "—" : over ? <Chip tone="fault">{over}</Chip> : "no"}</Cell>
      <Cell k={<><span className="text-bull">▲</span> long</>}>{sideCell("long")}</Cell>
      <Cell k={<><span className="text-bear">▼</span> short</>}>{sideCell("short")}</Cell>
      <Cell k="EA receives"><span className="mono font-semibold">{u ? "—" : eaSide(g)}</span>{!u && obj(obj(g?.execution)?.signal)?.awaiting_reason ? <Hint text={eaLine(g)} className="ml-1.5" /> : null}</Cell>
    </section>
  );
}
const Cell = ({ k, children }: { k: ReactNode; children: ReactNode }) => <div className="flex items-center gap-2 text-[13px]"><span className="text-fg-2">{k}</span><span className="text-fg">{children}</span></div>;

function Page({ children }: { children: ReactNode }) {
  return <div className="mx-auto flex max-w-[1680px] flex-col gap-3 px-3 py-3.5 sm:gap-4 sm:px-6 sm:py-5">{children}</div>;
}

/** The page over one GET /api/gating body (pure; the render check's view). `unread`: the read failed (with `poll`). */
export function GatingView({ d, canControl = false, poll, unread: unreadIn = false, initial, onSaved, fetchImpl, weights, weightsError }: ViewProps) {
  const off = obj(d)?.status === "not_found";
  const g = obj(d)?.schema ? d : null;
  const unread = unreadIn || !g;
  const [mode, setMode] = useState<string>(initial?.mode ?? str(obj(g?.thresholds)?.mode_in_force) ?? "intraday");
  const [view, setView] = useState<"list" | "graph">(initial?.view ?? "list");
  const [sel, setSel] = useState<string | null>(initial?.sel ?? null);
  const [page, setPage] = useState<GatingTab>(initial?.page ?? (typeof window === "undefined" ? "pipeline" : gatingTabOfHash(window.location.hash)));
  useEffect(() => {
    const on = () => setPage(gatingTabOfHash(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  // The tab writes its own hash without a hashchange, so the next "changes on Setup" link opens it again.
  const pick = (t: GatingTab) => { setPage(t); if (typeof window !== "undefined") window.history.replaceState(null, "", t === "setup" ? "#/gating/setup" : "#/gating"); };
  const ws = useMemo(() => witnessesOf(g), [g]);
  const live = str(obj(g?.thresholds)?.mode_in_force);
  const owner = canControl && !unread;
  if (off) {
    return (
      <Page>
        <Heading g={null} canControl={canControl} unread />
        <section className="glass p-4"><div className="glass-inner flex flex-col gap-1.5 p-3.5"><span className="mono text-[13px] text-fg">intel_views_off</span><span className="text-[12px] text-fg-2">The Intelligence views are off on the AI Worker, so GET /api/gating answers 404.</span></div></section>
      </Page>
    );
  }
  return (
    <Page>
      <Heading g={g} canControl={owner} unread={unread} />
      <div role="tablist" aria-label="Risk Gates" className="inline-flex w-fit gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
        {(["pipeline", "setup"] as const).map((t) => <button key={t} type="button" role="tab" id={`gating-tab-${t}`} aria-selected={t === page} onClick={() => pick(t)}
          className={clsx("h-11 rounded-md px-3.5 text-[12.5px] font-semibold sm:h-8", t === page ? "bg-white/10 text-fg ring-1 ring-white/20" : "text-fg-2 hover:text-fg")}>{t === "pipeline" ? "Pipeline" : "Setup"}</button>)}
      </div>
      {page === "setup" ? (
        // Risk Gates' switches (owner 2026-12-11: a tab of their own on a large page; 17 rows): the shared SwitchCard, so the
        // same rows, confirm and single write as System › Master Switch. The node panels still show each rule's switch.
        <SwitchCard page="gating" id="gating-switches" title="Gate switches" fs={initial?.fs} />
      ) : (<>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] text-fg-2">Thresholds for</span>
        <div role="tablist" aria-label="Thresholds for" className="inline-flex flex-wrap gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
          {MODE_LIST.map((m) => <button key={m} type="button" role="tab" aria-selected={m === mode} onClick={() => setMode(m)}
            className={clsx("h-11 rounded-md px-3 text-[12px] sm:h-8", m === mode ? "bg-ok-fill/10 text-fg ring-1 ring-ok-fill/30" : "text-fg-2 hover:text-fg")}>{m[0].toUpperCase() + m.slice(1)}{m === live ? <span className="ml-1 text-[10px] text-ok">in force</span> : null}</button>)}
        </div>
        <div role="tablist" aria-label="View" className="ml-auto inline-flex gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5 md:hidden">
          {(["list", "graph"] as const).map((v) => <button key={v} type="button" role="tab" aria-selected={v === view} onClick={() => setView(v)} className={clsx("h-11 rounded-md px-3 text-[12px]", v === view ? "bg-white/10 text-fg" : "text-fg-2")}>{v === "list" ? "List" : "Graph"}</button>)}
        </div>
      </div>
      <Summary g={g} unread={unread} />
      <section className="glass">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/5 px-4 py-3">
          <h2 className="panel-title flex items-center gap-2">Pipeline<Hint text="Drag to pan; ctrl and the wheel, or the buttons, to zoom. Click a node for its rule, thresholds per mode, latest results and the switch behind it." /></h2>
          <span className="flex flex-wrap items-center gap-3 text-[11px] text-fg-2">
            <span className="inline-flex items-center gap-1.5"><span className="inline-block h-0 w-4 border-t-2 border-ok-fill" />pass</span>
            <span className="inline-flex items-center gap-1.5"><span className="inline-block h-0 w-4 border-t-2 border-fault-fill" />fail</span>
            <span className="inline-flex items-center gap-1.5"><span className="inline-block h-0 w-4 border-t-2 border-dashed border-dim" />not evaluated</span>
          </span>
        </div>
        {unreadIn && poll ? <div className="px-4 pt-3"><PollError poll={poll} /></div> : null}
        {!unread && poll && phaseOf(poll) === "stale" ? <div className="px-4 pt-3 text-[12px] text-late">stale: {poll.error ?? "no good read"} · the last good read is on screen</div> : null}
        <div className={clsx(view === "list" ? "hidden md:block" : "block")}>
          <div><Canvas g={g} mode={mode} unread={unread} sel={sel} onSelect={setSel} ws={ws} panelOpen={sel != null} weights={weights} /></div>
        </div>
        <div className={clsx(view === "list" ? "block md:hidden" : "hidden")}><ListView g={g} mode={mode} unread={unread} sel={sel} onSelect={setSel} ws={ws} weights={weights} /></div>
      </section>
      {sel ? <SidePanel sel={sel} g={g} mode={mode} canControl={owner} unread={unread} initial={initial} onClose={() => setSel(null)} onSaved={onSaved} fetchImpl={fetchImpl} ws={ws} weights={weights} weightsError={weightsError} /> : null}
      </>)}
    </Page>
  );
}

/** The first load: the heading and a skeleton. */
export function GatingLoading() {
  return <Page><Heading g={null} canControl={false} unread={false} /><div className="glass p-4"><Skeleton rows={5} /></div></Page>;
}

export default function Gating() {
  const R = GATING_READS;
  // Three polls (GET only, lib/intel.ts GATING_READS): the view, the owner gate (FS1's viewer.can_control) and the witness weights.
  const gating = usePoll(() => intelGet(R, "gating"), R.gating.everyMs);
  const viewer = usePoll(() => intelGet(R, "viewer"), R.viewer.everyMs);
  const weights = usePoll(() => intelGet(R, "weights"), R.weights.everyMs);
  const wErr = weights.data == null && phaseOf(weights) === "error" ? weights.error ?? "unread" : null;
  const canControl = obj(viewer.data)?.viewer?.can_control === true;
  const refresh = useCallback(() => { void gating.refresh(); void viewer.refresh(); void weights.refresh(); }, [gating, viewer, weights]);
  if (gating.data == null && phaseOf(gating) === "loading") return <GatingLoading />;
  if (gating.data == null && phaseOf(gating) === "error") return <GatingView d={null} canControl={false} poll={gating} unread />;
  return <GatingView d={gating.data} canControl={canControl} poll={gating} onSaved={refresh} weights={weights.data ?? undefined} weightsError={wErr} />;
}
