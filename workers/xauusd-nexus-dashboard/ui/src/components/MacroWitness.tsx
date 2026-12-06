import { Scale } from "lucide-react";
import { Panel, Skeleton, PollError, phaseOf } from "./ui";
import { DivergingBar } from "./charts";
import { leanLabel } from "../lib/market";
import { pct, ago } from "../lib/format";
import { macroEvidence, type MacroPart } from "../lib/macroWitness";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";

// WR2 (owner 2026-12-06, relayed: "kompromikan sebagai witness dan evidencenya di fundamental"): the Macro witness at the
// top of Fundamental › Macro Room. The combined lean and its share of the vote (and whether it counts), then its two parts
// with their own evidence: the Macro War Room's conclusion and the drivers' DXY and US 10Y summary. A stale part is greyed
// and left out. Read from the Decision Engine's record (GET /api/conclusion/global), which the War Room already reads.

const signed = (x: number | null) => (x == null ? "—" : `${Math.round(x * 100) > 0 ? "+" : ""}${Math.round(x * 100)}`);
const STATUS_WORD: Record<string, string> = { stale: "left out, stale", absent: "no data", voted_elsewhere: "voted via Strategy agents", context: "narrative, not counted" };

function Part({ p }: { p: MacroPart }) {
  const out = !p.counts;
  return (
    <div className={p.stale || p.status === "absent" ? "opacity-50" : ""} data-macro-part={p.name} data-counts={p.counts ? "yes" : "no"}>
      <div className="mb-1.5 flex items-baseline justify-between gap-2 text-[12px]">
        <span className="font-semibold text-fg">{p.name}</span>
        <span className="mono text-fg">{signed(p.lean)}<span className="ml-1.5 text-fg-2">{leanLabel(p.lean)}</span></span>
      </div>
      <DivergingBar value={p.lean} height={6} />
      <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-[11px] text-fg-2">
        <span className="min-w-0">
          {p.summary ?? (p.key === "room" ? "the room's conclusion" : p.key === "drivers" ? "the DXY 24h move and the US 10Y change in basis points" : "")}
          {p.confidence != null ? <>{p.summary ? "; " : ", "}confidence <span className="mono text-fg">{pct(p.confidence)}</span></> : null}
        </span>
        <span className="shrink-0">
          {out ? <span className={p.status === "context" ? "text-muted" : "text-late"}>{STATUS_WORD[p.status] ?? "not counted"}</span>
            : p.share != null ? <>share <span className="mono text-fg">{pct(p.share)}</span></> : null}
          {p.when && p.status !== "absent" ? <span className="ml-2">{ago(p.when)}</span> : null}
        </span>
      </div>
    </div>
  );
}

/**
 * Pure: the panel over a decision's witnesses (null-safe; nothing when the record has no Macro witness). It renders
 * whatever parts the record has, reading `counts` per part: the voting parts, then the context ones (owner "B", SW2: the
 * Macro War Room is the narrative, not a vote) set apart under "Narrative, not counted".
 */
export function MacroWitnessView({ witnesses, band, poll }: { witnesses: unknown; band?: number; poll?: Parameters<typeof Panel>[0]["poll"] }) {
  const m = macroEvidence(witnesses, band);
  if (!m) return null;
  const voting = m.parts.filter((p) => p.status !== "context");
  const context = m.parts.filter((p) => p.status === "context");
  return (
    <Panel title="Macro witness" icon={<Scale className="h-3.5 w-3.5 text-cyan-300" />} poll={poll}
      hint="What the Decision Engine counts from the macro side: one witness, blended from its parts by their weights.">
      <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" data-macro-witness={m.merged ? "merged" : "two-cards"}>
        <div>
          <div className="flex items-baseline gap-3">
            <span className="text-[30px] font-semibold leading-none mono text-fg">{signed(m.lean)}</span>
            <span className="text-[13px] text-fg-2">{leanLabel(m.lean)}</span>
          </div>
          <div className="mt-2"><DivergingBar value={m.lean} height={8} /></div>
          <p className="mt-2.5 text-[12px] text-fg-2">
            {m.counts ? <>Counts in the quorum, weight <span className="mono text-fg">{pct(m.weight)}</span>.</> : <span className="text-late">Not counted in this decision ({m.status === "stale" ? "stale" : "no direction or no data"}).</span>}
          </p>
        </div>
        <div className="space-y-4">
          {voting.map((p) => <Part key={p.key} p={p} />)}
          {context.length ? (
            <div className="space-y-3 rounded-md border border-dashed border-white/10 p-3" data-macro-context>
              <div className="text-[11px] font-medium text-muted">Narrative, not counted</div>
              {context.map((p) => <Part key={p.key} p={p} />)}
            </div>
          ) : null}
          <p className="border-t border-white/8 pt-2.5 text-[11px] text-muted">
            {m.merged ? "One witness: its weight is the counting parts' sum, its lean their weight-blended mean; a stale or absent part is left out." : "This decision predates the merge: the room and the drivers were two witnesses, each counted on its own; the lean above is their weight-blended mean."}
          </p>
        </div>
      </div>
    </Panel>
  );
}

/** Fundamental › Macro Room: the Macro witness of the latest decision. */
export default function MacroWitness() {
  const poll = usePoll(() => get("/api/conclusion/global"), 60_000);
  const ph = phaseOf(poll);
  const e = (poll.data as any)?.engine;
  if (ph === "error" && !poll.data) return <Panel title="Macro witness"><PollError poll={poll} /></Panel>;
  if (ph === "loading") return <Panel title="Macro witness"><Skeleton rows={3} /></Panel>;
  return <MacroWitnessView witnesses={e?.witnesses} band={e?.rules?.quorum_lean_band} poll={poll} />;
}
