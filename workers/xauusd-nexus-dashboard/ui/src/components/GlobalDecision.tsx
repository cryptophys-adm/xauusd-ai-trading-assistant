import { useState, useEffect } from "react";
import { Check, Minus, ShieldAlert, Target, X } from "lucide-react";
import { Badge, Hint, Panel, PollError, Skeleton, phaseOf } from "./ui";
import { Stance, stanceColor } from "./Stance";
import { DivergingBar, leanColor } from "./charts";
import { GLOBAL_PATH, useMarket, leanLabel } from "../lib/market";
import { useWarRoom } from "../lib/warroom";
import { candleWhen, pct, utc } from "../lib/format";
import SetupLifecycle from "./SetupLifecycle";
import { EntryZoneCell, OmegaLimitNote, PlanLadder, tradePlan } from "./PlanLadder";
import { bandSource, gmt7ClockOf } from "../lib/entryZone";
import { localNow, planMark } from "../lib/pollState";
import { TEXT, directionGlyph, edgeTone, type Tone } from "../lib/tokens";
import { CorrectionControl } from "./Correction";
import { QuorumMeter, WitnessBoard } from "./WitnessBoard";
import { DEFAULT_LEAN_BAND, biasSplit as biasSplitOf } from "../lib/witnesses";
import { engineTarget } from "../lib/corrections";

/** The strategy's state as a status: ok, late (needs attention), fault, off. */
const STATE_TEXT: Record<string, { label: string; tone: Tone }> = {
  TRIGGERED: { label: "triggered", tone: "ok" },
  SETUP_READY: { label: "setup ready", tone: "ok" },
  SETUP_FORMING: { label: "setup forming", tone: "plain" },
  LOW_REWARD: { label: "reward too small", tone: "late" },
  LOW_CONFIDENCE: { label: "weak alignment", tone: "late" },
  BLOCKED: { label: "blocked", tone: "fault" },
  NO_LEVELS: { label: "no levels", tone: "off" },
  NO_SETUP: { label: "no setup", tone: "off" }
};

function Pass({ v }: { v: boolean | null | undefined }) {
  if (v === true) return <Check className="h-3.5 w-3.5 shrink-0 text-ok" aria-label="passes" />;
  if (v === false) return <X className="h-3.5 w-3.5 shrink-0 text-fault" aria-label="fails" />;
  return <Minus className="h-3.5 w-3.5 shrink-0 text-muted" aria-label="not applicable" />;
}

const CHECK_TEXT: Record<string, string> = { market_open: "market open", fresh: "rooms current", quorum: "quorum", confirmation: "confirmation", no_veto: "no veto", levels: "key-level plan", reward: "reward", room: "room between zones", confidence: "confidence" };
/** The check's label with the decision's own thresholds (owner 2026-11-13: per trading mode, never a fixed 1.5R). */
function checkLabel(id: string, rules: any): string {
  if (id === "reward") return rules?.min_rrr == null ? "reward" : Number(rules.min_rrr) > 0 ? `reward ≥ ${rules.min_rrr}R` : "target at a key level";
  if (id === "quorum" && rules?.quorum_min != null) return `quorum > ${Math.round(Number(rules.quorum_min) * 100)}%`;
  if (id === "confidence" && rules?.min_confidence != null) return `confidence ≥ ${Math.round(Number(rules.min_confidence) * 100)}%`;
  return CHECK_TEXT[id] ?? id;
}

/** The Decision Engine's guardrails for one side: one chip per check. */
function Guardrails({ side, g, rules }: { side: string; g: any; rules?: any }) {
  if (!g) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
      <span className={`mono w-10 shrink-0 font-bold ${side === "BUY" ? "text-bull" : "text-bear"}`}>{side}</span>
      {(g.checks ?? []).map((c: any) => (
        <span key={c.id} title={c.detail} className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 ${c.pass ? "border-ok-fill/30 text-ok" : "border-fault-fill/30 text-fault"}`}>
          {c.pass ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}{checkLabel(c.id, rules)}
        </span>
      ))}
    </div>
  );
}

/** A witness's lean as its row shows it: "slightly bullish +22". The row cuts it to w-32; the title holds it whole. */
const leanText = (lean: number | null | undefined) => `${leanLabel(lean)}${lean != null ? ` ${lean > 0 ? "+" : ""}${Math.round(lean * 100)}` : ""}`;

/**
 * What the self-trained model told the council on this decision (owner 2026-11-13: "pastikan semua ada
 * visualisasi"): its long and short chance of reaching the target first against the base rates, and its
 * record. Without advice the model is still in shadow; the line says so and links to Model & Learning.
 */
function ModelAdvice({ m }: { m: any }) {
  const pctOf = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? `${Math.round(x * 100)}%` : "—");
  const edge = (p: unknown, base: unknown) => (typeof p === "number" && typeof base === "number" ? p - base : null);
  // Whole points, signed by the rounded value (as edgeTone): +14, -3, 0 (never "+0" or "-0").
  const pts = (d: number) => { const n = Math.round(d * 100); return n > 0 ? `+${n}` : n < 0 ? `${n}` : "0"; };
  if (!m) {
    return (
      <div className="glass-inner mt-3 flex items-center gap-2 px-3 py-1.5 text-[11px] text-fg-2">
        <span className="w-16 shrink-0 text-[11px] font-medium text-muted">Model</span>
        <span className="min-w-0 flex-1">Not connected (shadow) · <a href="/#/model" className="text-cyan-300 hover:underline">Model &amp; Learning</a></span>
      </div>
    );
  }
  const sides = [
    { k: "Long", p: m.long_target_first, base: m.long_base_rate, rec: m.record?.long },
    { k: "Short", p: m.short_target_first, base: m.short_base_rate, rec: m.record?.short }
  ];
  return (
    <div className="glass-inner mt-3 px-3 py-2 text-[10.5px]" aria-label="The model's advice to the council">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-medium text-muted">Model advice</span>
        <Hint text={`${m.question ? `Chance ${m.question}. ` : ""}Advisory only; guardrails decide.`} />
        <Badge tone="ok">{m.label_set}</Badge>
        <span className="text-muted">{m.model_id}{m.connected_since ? ` · since ${utc(m.connected_since)}` : ""}</span>
      </div>
      {sides.map((x) => {
        const d = edge(x.p, x.base);
        return (
          <div key={x.k} className="flex items-center gap-2 py-0.5">
            <span className="w-10 shrink-0 font-semibold text-fg">{x.k}</span>
            <span className={`mono w-12 shrink-0 ${TEXT[edgeTone(x.k === "Short" ? "short" : "long", d)]}`}>{pctOf(x.p)}</span>
            <span className="min-w-0 flex-1 text-fg-2">vs base {pctOf(x.base)}{d != null ? ` (${pts(d)} pts)` : ""}{x.rec?.decisions != null ? ` · n ${x.rec.decisions} · skill ${x.rec.skill ?? "—"} · AUC ${x.rec.auc ?? "—"}` : ""}</span>
          </div>
        );
      })}
    </div>
  );
}

/** The right panel's cards as the council read them: sentiment, regime, macro drivers, session. */
function MarketContext({ c, calendar }: { c: any; calendar?: any }) {
  if (!c) return null;
  const sig = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v}%`);
  const s = c.sentiment, r = c.regime, m = c.macro_drivers, se = c.session, cal = c.calendar;
  const rel = cal?.released?.find((x: any) => x.release);
  const nxt = cal?.next?.[0];
  // The CALENDAR witness's phase (owner 2026-11-13): "before" a release it leans the consensus way for the
  // learned pre-release window; "after" it leans with the surprise for the learned reaction window.
  const pre = nxt?.pre_release;
  const phase = calendar?.available && calendar?.phase ? ` · witness ${calendar.phase}${calendar.lean != null ? ` ${calendar.lean > 0 ? "+" : ""}${Math.round(calendar.lean * 100)}` : ""}` : "";
  const preText = pre && nxt ? ` · pre ${pre.horizon_hours ?? nxt.horizon_hours_before}h: consensus drift ${Math.round((pre.hit_rate ?? 0) * 100)}% (n ${pre.samples})` : "";
  const rows = [
    cal && (rel || nxt) && { k: "Calendar", v: rel ? `${rel.title}: actual ${rel.release.actual} vs ${rel.release.forecast ?? "—"} (${rel.release.surprise_z > 0 ? "+" : ""}${rel.release.surprise_z}σ) → gold ${rel.release.gold_direction > 0 ? "up" : rel.release.gold_direction < 0 ? "down" : "neutral"} · horizon ${rel.horizon_hours_after}h${rel.horizon_learned ? " (learned)" : ""}${phase}` : `next: ${nxt.title} ${String(nxt.time).slice(11, 16)} UTC${nxt.status ? ` (${nxt.status})` : ""}${preText}${phase}` },
    s && { k: "Sentiment", v: `${String(s.bias ?? "neutral").toLowerCase()}${s.weighted_lean != null ? ` ${s.weighted_lean > 0 ? "+" : ""}${Math.round(s.weighted_lean * 100)}` : ""} · headlines ▲${s.headlines?.bullish ?? 0} ▼${s.headlines?.bearish ?? 0} ·${s.headlines?.neutral ?? 0}${s.news_tldr ? ` · news ${String(s.news_tldr.stance).toLowerCase()}` : ""}` },
    r && { k: "Regime", v: `1H ${r.h1?.label ?? r.h1?.character ?? "—"}${r.h1?.chaos ? " (chaos)" : ""}${r.h1?.stretch_z != null ? ` · z ${r.h1.stretch_z}` : ""} · 15m ${r.m15?.character ?? "—"}${r.m15?.chaos ? " (chaos)" : ""}` },
    m && { k: "Macro 24h", v: `gold ${sig(m.change_24h_percent?.gold)} · DXY ${sig(m.change_24h_percent?.dollar)} · oil ${sig(m.change_24h_percent?.oil)}${m.gold_dollar_link ? ` · link ${m.gold_dollar_link}` : ""}` },
    se && { k: "Session", v: `${se.day} ${se.date} ${se.time_utc} UTC · ${se.market_open ? `open · ${se.active?.length ? se.active.join(" + ") : "between sessions"} (${se.liquidity} liquidity)` : "market closed"}` }
  ].filter(Boolean) as { k: string; v: string }[];
  if (!rows.length) return null;
  return (
    <div className="glass-inner mt-3 divide-y divide-white/5" aria-label="Market context the council read">
      {rows.map((x) => (
        <div key={x.k} className="flex gap-2 px-3 py-1.5 text-[10.5px]">
          <span className="w-16 shrink-0 text-[11px] font-medium text-muted">{x.k}</span>
          <span className="min-w-0 flex-1 text-fg">{x.v}</span>
        </div>
      ))}
    </div>
  );
}

const signed = (x: number) => `${x > 0 ? "+" : ""}${Math.round(x * 100)}`;

/** Seconds to `ms` (re-rendered every second while mounted). */
function useCountdown(ms: number | null) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  return ms == null ? null : Math.max(0, Math.round((ms - now) / 1000));
}
const mmss = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;

const TREND_TONE: Record<string, string> = { up: "text-bull", down: "text-bear", expanding: "text-neutral", contracting: "text-fg-2" };

/** WR2: the lead side's guardrails, distilled: the checks that hold it back as chips, the passing ones counted (all on hover). */
function GuardrailSummary({ side, g, rules }: { side: string; g: any; rules?: any }) {
  if (!g) return null;
  const checks: any[] = g.checks ?? [];
  const fail = checks.filter((c) => !c.pass), pass = checks.filter((c) => c.pass);
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
      <span className="font-semibold text-fg">{side} guardrails</span>
      {fail.map((c) => <span key={c.id} title={c.detail} className="inline-flex items-center gap-1 rounded-full border border-fault-fill/30 px-1.5 py-0.5 text-fault"><X className="h-3 w-3" aria-hidden="true" />{checkLabel(c.id, rules)}</span>)}
      <span className="text-fg-2" title={pass.map((c) => checkLabel(c.id, rules)).join(", ")}>{pass.length} of {checks.length} pass</span>
    </div>
  );
}

/** WR2: a decision's confidence against its floor, as a thin meter with the floor marked. */
function ConfidenceMeter({ value, floor }: { value: number | null | undefined; floor?: number | null }) {
  const v = typeof value === "number" ? Math.max(0, Math.min(1, value)) : null;
  const ok = v != null && (floor == null || v >= floor);
  return (
    <div className="w-full" title={floor != null ? `confidence ${pct(v)}; the decision needs ${pct(floor)}` : `confidence ${pct(v)}`}>
      <div className="mb-1 flex items-baseline justify-between text-[10.5px]"><span className="eyebrow">Confidence</span><span className={`mono ${ok ? "text-fg" : "text-late"}`}>{pct(v)}{floor != null ? <span className="text-muted"> / {pct(floor)}</span> : null}</span></div>
      <div className="relative h-1.5 rounded-full bg-white/5">
        {v != null ? <span className={`absolute inset-y-0 left-0 rounded-full ${ok ? "bg-cyan-400/80" : "bg-late-fill/80"}`} style={{ width: `${v * 100}%` }} /> : null}
        {floor != null ? <span className="absolute -top-0.5 h-2.5 w-px bg-white/70" style={{ left: `${floor * 100}%` }} aria-hidden="true" /> : null}
      </div>
    </div>
  );
}

/** WR2: one section of the decision card, under a hairline with its own heading. */
function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="mt-4 border-t border-white/8 pt-3.5">
      <div className="mb-2.5 flex items-center justify-between gap-2"><h3 className="text-[13px] font-semibold text-fg">{title}</h3>{right}</div>
      {children}
    </section>
  );
}

/**
 * WR2 (owner 2026-12-06, relayed: "Clean up juga di war room dan beautify nexus > war room"): the Decision Engine card in
 * the order a trader reads it. The decision (stance, bias, confidence against its floor, when the next one comes), the
 * council's words; why (the quorum meter, the technical and fundamental split, the lead side's guardrails, the witnesses
 * that vote, context set apart, the 5m trigger); the plan (entry zone, structure, the setup, the ladder, cautions); then
 * the market context the council read, folded. The owner's mode controls and Rate / correct close the card.
 */
function EngineView({ e, decision, left, leanBand, lead, band, zoneSuffix, shown, planIsNew, m5Text, modeRow }: any) {
  const split = biasSplitOf(e.witnesses, leanBand);
  const g = lead === "short" ? e.guardrails?.short : e.guardrails?.long;
  const failing = (g?.checks ?? []).filter((c: any) => !c.pass);
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-5 gap-y-3" data-decision-hero="">
        <div>
          <span className="eyebrow">Decision</span>
          <div className={`mono whitespace-nowrap text-[34px] font-bold leading-none ${stanceColor(decision)}`}>{directionGlyph(decision) && <span aria-hidden="true">{directionGlyph(decision)} </span>}{decision}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-fg-2">
            <span>bias</span><Stance value={e.bias} />
          </div>
        </div>
        <div className="min-w-[150px] flex-1 space-y-2 sm:max-w-[190px]">
          <ConfidenceMeter value={e.confidence} floor={e.rules?.min_confidence ?? null} />
          <div className="text-right text-[11px] tabular-nums text-fg-2">
            15m close {e.bar_close ? String(e.bar_close).slice(11, 16) : "—"} UTC{e.bar_close && Number.isFinite(Date.parse(e.bar_close)) ? ` · ${gmt7ClockOf(Date.parse(e.bar_close))} GMT+7` : ""}
            {left != null ? <div className={left > 0 ? "text-fg" : "text-muted"}>next decision {left > 0 ? mmss(left) : "due"}</div> : null}
          </div>
        </div>
      </div>
      <p className="mt-3.5 max-w-[62ch] text-[13px] leading-relaxed text-fg">{e.summary}</p>
      {e.summary_plan_note?.text ? <p className="mt-1.5 px-1 text-[11px] leading-relaxed text-late" aria-label="Plan traded">{e.summary_plan_note.text}</p> : null}
      {!!(e.reasons?.length || e.risks?.length) && (
        <div className="mt-2.5 grid grid-cols-1 gap-2 text-[11.5px] sm:grid-cols-2 lg:grid-cols-1">
          {e.reasons?.length ? <ul className="space-y-1">{e.reasons.map((r: string, i: number) => <li key={"r" + i} className="flex gap-1.5 text-fg"><Check className="mt-0.5 h-3 w-3 shrink-0 text-ok" aria-label="reason" />{r}</li>)}</ul> : null}
          {e.risks?.length ? <ul className="space-y-1">{e.risks.map((r: string, i: number) => <li key={"k" + i} className="flex gap-1.5 text-fg"><ShieldAlert className="mt-0.5 h-3 w-3 shrink-0 text-late" aria-label="risk" />{r}</li>)}</ul> : null}
        </div>
      )}
      {e.overruled && (
        <p className="mt-2 rounded-md border border-late-fill/30 bg-late-fill/5 px-2.5 py-1.5 text-[11px] text-late">Guardrail held back {e.overruled.wanted}: {(e.overruled.failed ?? []).map((f: any) => f.detail).join("; ")}</p>
      )}

      <Section title="Why" right={<span className="text-[10.5px] text-muted">{failing.length ? `${failing.length} guardrail${failing.length > 1 ? "s" : ""} hold ${lead === "short" ? "SELL" : "BUY"}` : g ? `${lead === "short" ? "SELL" : "BUY"} guardrails pass` : ""}</span>}>
        <QuorumMeter q={e.quorum} need={e.quorum?.share_needed_above ?? null} />
        {split && (split.tech || split.fund) ? (
          <div className="mt-2.5 grid grid-cols-2 gap-3" title="The weighted lean of the voting technical witnesses and of the voting fundamental ones, with their share of the vote">
            {([["Technical", split.tech], ["Fundamental", split.fund]] as const).map(([name, x]) => (
              <div key={name}>
                <div className="mb-1 flex items-baseline justify-between text-[10.5px]"><span className="eyebrow">{name}</span><span className="tabular-nums text-fg">{x ? signed(x.lean) : "—"}<span className="ml-1 text-muted">{x ? pct(x.share) : ""}</span></span></div>
                <DivergingBar value={x?.lean ?? null} height={5} />
              </div>
            ))}
          </div>
        ) : null}
        <div className="mt-3" aria-label="Guardrails"><GuardrailSummary side={lead === "short" ? "SELL" : "BUY"} g={g} rules={e.rules} /></div>
        <div className="mt-3.5"><WitnessBoard witnesses={e.witnesses} band={leanBand} /></div>
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/8 pt-2.5 text-[11.5px]" title="The Prophet R38 confirmation of the latest closed 5m bar: the entry trigger, not a vote">
          <span className="text-fg-2">5m entry trigger</span><span className={/confirmed/.test(m5Text ?? "") ? "text-ok" : "text-fg-2"}>{m5Text}</span>
        </div>
      </Section>

      <Section title="Plan">
        <div className="flex flex-wrap items-end gap-x-5 gap-y-2">
          <EntryZoneCell zone={band.zone} suffix={zoneSuffix} />
          {e.structure && (e.structure.h4 || e.structure.h1 || e.structure.m15) ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]" aria-label="Swing structure" title="The last two confirmed swing highs (HH higher / LH lower) and lows (HL higher / LL lower) of each chart: display only, not a witness">
              {([["4H", e.structure.h4], ["1H", e.structure.h1], ["15m", e.structure.m15]] as const).map(([k, v]: any) => (
                <span key={k} className="mono rounded-full border border-white/10 px-1.5 py-0.5"><span className="text-fg-2">{k}</span> <span className={v ? TREND_TONE[v.trend] ?? "text-fg" : "text-muted"}>{v?.label ?? "—"}</span></span>
              ))}
            </div>
          ) : null}
        </div>
        {shown.map((x: any) => <SetupLifecycle key={x.id} setup={x} levels={e.key_levels} />)}
        {e.trade ? (planIsNew ? <PlanLadder plan={tradePlan(e.trade, e.key_levels)} long={e.trade.side === "BUY"} minRrr={e.rules?.min_rrr ?? null} zone={band.zone} suffix={zoneSuffix} /> : <p className="mt-3 text-[11px] text-muted">{e.trade.side} confirms the live setup; levels unchanged.</p>) : <p className="mt-2.5 text-[11px] text-muted">No trade on this decision: no plan to place.</p>}
        {e.trade && planIsNew ? <OmegaLimitNote zone={band.zone} side={band.side} edge={band.edge} /> : null}
        {!!e.cautions?.length && (
          <ul className="mt-3 space-y-1 rounded-lg border border-late-fill/25 bg-late-fill/5 px-2.5 py-2 text-[11px]">
            {e.cautions.map((c: string, i: number) => <li key={"c" + i} className="flex gap-1.5 text-late"><ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />{c}</li>)}
          </ul>
        )}
      </Section>

      <details className="group mt-4 border-t border-white/8 pt-3">
        <summary className="flex cursor-pointer list-none items-center justify-between rounded-sm text-[13px] font-semibold text-fg hover:text-cyan-200 focus-visible:outline-2 focus-visible:outline-cyan-300"><span>What the council read</span><span className="text-[11px] font-normal text-muted group-open:hidden">market and model</span></summary>
        <ModelAdvice m={e.context?.model ?? null} />
        <MarketContext c={e.context?.market} calendar={(e.witnesses ?? []).find((w: any) => w.key === "CALENDAR")} />
      </details>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/8 pt-3">
        {modeRow}
        <CorrectionControl target={engineTarget(e)} />
      </div>
    </>
  );
}

/**
 * Decision Engine (owner decisions 2026-11-09): the ONE decision, the single SSOT for the EA, Telegram,
 * the ledger and this card. The AI council decides at every 15m close from every witness (the D1, 4H,
 * 1H and 15m rooms, News Daily, the Macro room, the strategy engine) within deterministic guardrails.
 * Below it, the witnesses with their weight and lean. Without an engine decision (DECISION_ENGINE
 * off), the card shows the strategy engine's view as before. From GET /api/conclusion/global.
 */
export default function GlobalDecision() {
  const { global: g, engine: e, setups, loading, pollOf } = useMarket();
  // Review of #520: the read of /api/conclusion/global as a poll. A later failure keeps the last decision on screen,
  // marked stale (the tag: its age, the last good read, the route and code, Retry now); a first-load failure is the
  // error box; "No decision yet." is only for a good read with no decision in it.
  const poll = pollOf(GLOBAL_PATH);
  const phase = phaseOf(poll);
  const none = !g && !e;
  // The live setups (levels locked at their decision); without one, the last that ended in the past 2 hours.
  const live = (setups ?? []).filter((x: any) => x.status === "pending" || x.status === "open");
  const shown = live.length ? live : (setups ?? []).slice(0, 1);
  // The decision's own plan is shown only when no live setup of its side holds locked levels already.
  const planIsNew = !!e?.trade && !live.some((x: any) => x.side === e.trade.side);
  const nextClose = e?.bar_close ? Date.parse(e.bar_close) + 15 * 60_000 : null;
  const left = useCountdown(nextClose);
  const { room } = useWarRoom();
  const s = g?.strategy ?? null;
  const st = s ? STATE_TEXT[s.state] ?? { label: String(s.state).toLowerCase(), tone: "slate" as const } : null;
  const news = g?.timeframes?.find((t: any) => t.key === "NEWS");
  const macro = g?.timeframes?.find((t: any) => t.key === "MACRO");
  const cf = room?.confirmations;
  const strategyRows = [
    ...(s?.layers ?? []).map((l: any) => ({ key: l.key, label: l.label, role: l.role, lean: l.lean, pass: l.pass, note: l.note, stale: l.stale, weight: null, trigger: l.key === "M5" ? (l.note ?? "") : null })),
    ...(news ? [{ key: "NEWS", label: "News", role: "24h", lean: news.lean, pass: null, note: news.summary ?? "no TLDR yet", stale: news.stale, weight: null }] : []),
    ...(macro?.available ? [{ key: "MACRO", label: "Macro", role: "context", lean: macro.lean, pass: null, note: macro.summary ?? "", stale: macro.stale, weight: null }] : [])
  ];
  const leanBand = typeof e?.rules?.quorum_lean_band === "number" ? e.rules.quorum_lean_band : DEFAULT_LEAN_BAND;
  // The 5m row is the entry trigger (a Prophet R38 confirmation), not a lean: it shows its state.
  const m5 = e?.context?.m5_trigger;
  const m5Text = !e ? null : !m5 ? "no fresh 5m bar" : m5.buy_confirmed || m5.sell_confirmed ? `${m5.buy_confirmed ? "buy" : "sell"} confirmed${m5.verified ? "" : " (unverified)"}` : "no confirmation";
  const decision = e?.stance ?? s?.decision ?? g?.action ?? "WAIT";
  // The active mode (the next decision uses it) is read from the AI Worker; this decision's own mode is
  // e.trading_mode. A change is a same-origin POST through the Omega Worker, as a signed-in person (owner
  // 2026-11-13: a GET never changes state).
  const [mode, setMode] = useState<string | null>(null);
  const [modePinned, setModePinned] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);
  // Phase 4 (owner 2026-11-18): Auto hands the mode to the selector and its council; a chosen mode pins it; Veto
  // reverts the last automatic switch. Owner only, checked again server-side.
  const [modeSel, setModeSel] = useState<{ auto?: boolean; owner_pinned?: boolean; last_switch?: { from?: string; to?: string; actor?: string; at_ms?: number } | null } | null>(null);
  const loadMode = () => fetch("/api/trading-mode", { credentials: "include" }).then((r) => r.json()).then((d) => { if (d?.mode) { setMode(d.mode); setModePinned(d.pinned === true); setModeSel({ auto: d.auto === true, owner_pinned: d.owner_pinned === true, last_switch: d.last_switch ?? null }); } else console.warn("trading-mode no data", d); }).catch((e) => console.warn("trading-mode fetch failed", e));
  useEffect(() => { void loadMode(); }, []);
  const postMode = async (body: Record<string, unknown>) => {
    setModeError(null);
    try {
      const r = await fetch("/omega/api/trading-mode", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d?.ok === false) throw new Error(d?.error === "pinned_by_server" ? "the server pins the mode" : d?.error === "owner_only" ? "owner only" : d?.error || `HTTP ${r.status}`);
      if (d.mode) setMode(d.mode);
      await loadMode();
    } catch (err) { setModeError(err instanceof Error ? err.message : String(err)); }
  };
  const changeMode = (next: string) => postMode({ mode: next });
  const lastAuto = modeSel?.last_switch && modeSel.last_switch.actor !== "owner" && modeSel.last_switch.to === mode && (Date.now() - Number(modeSel.last_switch.at_ms ?? 0)) < 86_400_000 ? modeSel.last_switch : null;
  // EZ1 (owner-approved mockup, 2026-11-23): the entry zone from the plan the chart's Entry band reads too (the engine's
  // trade when the engine is on, else the strategy plan); a stale decision marks it as the chart marks its plan.
  const band = bandSource({ engine: e, strategy: s });
  const zoneMark = planMark({ hasData: poll.data != null, error: poll.error, lastOk: poll.lastOk, replayed: poll.replayed, replayAt: poll.replayAt, checking: poll.checking, intervalMs: poll.intervalMs }, localNow());
  const zoneSuffix = /stale/.test(zoneMark.suffix) ? zoneMark.suffix : "";
  const lead = e ? (e.stance === "SELL" ? "short" : e.stance === "BUY" ? "long" : (e.quorum?.short_share ?? 0) > (e.quorum?.long_share ?? 0) ? "short" : "long") : null;
  return (
    <Panel title={e ? "Decision Engine" : "Global decision"} icon={<Target className="h-3.5 w-3.5 text-cyan-300" />} poll={poll} staleOpen
      hint={e ? "Decided at each 15m close within guardrails. Hover a row for details." : "Advisory only, from closed bars. Hover a row for details."}
      right={e ? <div className="flex items-center gap-1.5"><span title="The trading mode this decision was made in"><Badge tone="plain">{e.trading_mode ?? "mode unknown"}</Badge></span><Badge tone={e.source === "council" ? "ok" : "late"}>{e.source === "council" ? "AI council" : "fallback"}</Badge></div> : st && <Badge tone={st.tone}>{st.label}</Badge>}>
      {phase === "error" || (none && poll.error != null) ? <PollError poll={poll} /> : none && (loading || phase === "loading") ? <Skeleton rows={5} /> : none ? <p className="text-[12px] text-muted">No decision yet.</p> : e ? (
        <EngineView e={e} decision={decision} left={left} leanBand={leanBand} lead={lead} band={band} zoneSuffix={zoneSuffix} shown={shown} planIsNew={planIsNew}
          m5Text={m5Text} modeRow={
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
              <span className="eyebrow">Next mode</span>
              {mode == null ? <span className="text-muted">loading…</span> : (
                <select className="rounded-sm border border-white/10 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 disabled:opacity-50" value={mode} disabled={modePinned} onChange={(ev) => { void changeMode(ev.target.value); }} title={modePinned ? "Pinned by the server (TRADING_MODE)" : "Owner only: choosing a mode pins it (the selector stops) for the next 15m decision; Telegram says so"}>
                  <option value="scalp">scalp</option>
                  <option value="intraday">intraday</option>
                  <option value="swing">swing</option>
                  <option value="range" title="Only the range strategies trade, with the H4/D1 trend and only in cells whose evidence passes; it returns to the previous mode by itself on a breakout">range</option>
                </select>
              )}
              {modePinned && <span className="text-muted">pinned by the server</span>}
              {!modePinned && modeSel ? <span id="mode-selector-state" className={modeSel.auto ? "text-ok" : "text-fg-2"}>{modeSel.auto ? "Auto (council)" : "pinned by the owner"}</span> : null}
              {!modePinned && modeSel && !modeSel.auto ? <button id="mode-auto" className="btn" onClick={() => { if (window.confirm("Hand the trading mode to the selector and its council (Auto)?")) void postMode({ action: "auto" }); }}>Auto</button> : null}
              {lastAuto ? <button id="mode-veto" className="btn border-late-fill/40 text-late" title={`${lastAuto.actor}: ${lastAuto.from} → ${lastAuto.to}`} onClick={() => { if (window.confirm(`Veto the switch ${lastAuto.from} → ${lastAuto.to} and pin ${lastAuto.from}?`)) void postMode({ action: "veto" }); }}>Veto: back to {lastAuto.from}</button> : null}
              {e.trading_mode && mode && e.trading_mode !== mode && <span className="text-late">current: {e.trading_mode}</span>}
              {modeError && <span className="text-fault">not changed: {modeError}</span>}
            </div>
          } />
      ) : (
        <>
          {/* Without an engine decision (DECISION_ENGINE off): the strategy engine's view, advisory only. */}
          <div className="flex flex-wrap items-end gap-x-5 gap-y-2">
            <div>
              <span className="text-[11px] text-muted">Decision</span>
              <div className={`mono whitespace-nowrap text-[30px] font-bold leading-none ${stanceColor(decision)}`}>{directionGlyph(decision) && <span aria-hidden="true">{directionGlyph(decision)} </span>}{decision}</div>
            </div>
            {s ? <div className="pb-1 text-[11px] text-fg-2">direction <span className={`font-semibold ${stanceColor(s.direction)}`}>{s.direction}</span></div> : null}
            <div className="pb-1 text-[11px] text-fg-2" title="The weighted lean of every room and the news">bias <span className={`font-semibold ${stanceColor(g?.bias)}`}>{g?.bias ?? "—"}{g?.score != null ? ` ${g.score > 0 ? "+" : ""}${Math.round(g.score * 100)}` : ""}</span></div>
            <EntryZoneCell zone={band.zone} suffix={zoneSuffix} />
          </div>
          {s ? (
            <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-fg-2">
              <div><dt className="inline">confidence </dt><dd className="inline text-fg">{pct(s.confidence)}</dd></div>
              {s.atr_h1 != null ? <div><dt className="inline">1H ATR </dt><dd className="mono inline text-fg">{s.atr_h1}</dd></div> : null}
            </dl>
          ) : null}
          <p className="mt-3 text-[12.5px] leading-relaxed text-fg">{s?.headline ?? g?.summary}</p>
          <div className="mt-3 space-y-1.5" role="list" aria-label="Timeframes: lean and strategy check">
            {strategyRows.map((r: any) => (
              <div key={r.key} className="grid grid-cols-[1rem_2.4rem_5rem_minmax(0,1fr)_2.6rem] items-center gap-2 text-[11px]" role="listitem" title={r.note}>
                <Pass v={r.pass} />
                <span className="mono font-semibold text-fg">{r.label}</span>
                <span className="truncate text-[10.5px] text-muted">{r.role}</span>
                {r.trigger != null ? <span className="col-span-2 truncate text-right text-fg">{r.trigger}</span> : (
                  <>
                    <div className={r.stale ? "opacity-40" : ""}><DivergingBar value={r.lean} height={6} /></div>
                    <span className="mono text-right text-fg-2" title={leanText(r.lean)}>{r.lean == null ? "—" : `${r.lean > 0 ? "+" : ""}${Math.round(r.lean * 100)}`}</span>
                  </>
                )}
              </div>
            ))}
          </div>
          {s?.plan ? <PlanLadder plan={s.plan} long={s.direction === "LONG"} minRrr={s.min_rrr ?? 1.5} zone={band.zone} suffix={zoneSuffix} /> : null}
          {s?.plan ? <OmegaLimitNote zone={band.zone} side={band.side} edge={band.edge} /> : null}
          {!!(s?.vetoes?.length || s?.cautions?.length) && (
            <ul className="mt-3 space-y-1 text-[11px]">
              {s.vetoes.map((v: string, i: number) => <li key={"v" + i} className="flex gap-1.5 text-fault"><ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />{v}</li>)}
              {s.cautions.map((c: string, i: number) => <li key={"c" + i} className="flex gap-1.5 text-late"><ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />{c}</li>)}
            </ul>
          )}
          {g?.h1_decision ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-muted">
              <span>H1 chain</span><Stance value={g.h1_decision.decision} /><span className="mono">{pct(g.h1_decision.confidence)}</span>
              {g.h1_decision.candle_key ? <span>{candleWhen(g.h1_decision.candle_key)}</span> : null}
            </div>
          ) : null}
        </>
      )}
    </Panel>
  );
}
