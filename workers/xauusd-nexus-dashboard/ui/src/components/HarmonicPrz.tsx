// PR-RFC2b (xauusd#798 Addendum): the Decision audit's "Harmonic PRZ key levels" panel. It shows the latest decision's
// harmonic_prz telemetry (lib/harmonicPrz.ts): under HARMONIC_PRZ_LEVEL_MODE "record" what the 1H, 4H and daily PRZ
// would change (levels, waypoints, Cautions, the zones near price), under "on" what it changed. No price: counts, words,
// scores and ATR multiples only, and every server text masked as the decision cards mask agent text. Read-only.
import { Triangle } from "lucide-react";
import { Badge, Empty, Panel, PollError, Skeleton, phaseOf } from "./ui";
import { get } from "../lib/api";
import { usePoll } from "../lib/usePoll";
import { HARMONIC_PRZ_READ, ROLE_WORDS, harmonicPrzOf, type PrzCandidate } from "../lib/harmonicPrz";

const sideTone = (s: string | null) => (s === "bullish" ? "text-bull" : s === "bearish" ? "text-bear" : "text-fg-2");
const when = (t: string | null) => (t ? `${t.slice(5, 16).replace("T", " ")} UTC` : "");

function Candidates({ title, list }: { title: string; list: PrzCandidate[] }) {
  if (!list.length) return null;
  return (
    <p className="text-[11px] text-slate-400">
      {title}: {list.map((c, i) => <span key={i} className="mr-2">{c.role} {c.distance != null ? `${c.distance} ATR` : ""}{c.strength ? ` · ${c.strength}` : ""}{c.families ? ` · ${c.families}` : ""}{c.harmonic ? " · PRZ member" : ""}</span>)}
    </p>
  );
}

/** Pure: the panel's body over one GET /api/engine/decision body. */
export function HarmonicPrzView({ d }: { d: unknown }) {
  const m = harmonicPrzOf(d);
  if (!m) return <Empty when="HARMONIC_PRZ_LEVEL_MODE is off on the AI Worker, or the latest decision predates it: nothing is computed.">No harmonic PRZ record</Empty>;
  const e = m.effect;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={m.applied ? "ok" : "shadow"}>HARMONIC_PRZ_LEVEL_MODE · {m.mode}</Badge>
        {m.applied ? <Badge tone="ok">applied to the key levels</Badge> : <Badge tone="late">record only · key levels unchanged</Badge>}
        <Badge tone="plain">{m.timeframes}</Badge>
        {m.barClose ? <Badge tone="plain">decision {when(m.barClose)}</Badge> : null}
      </div>
      <p className="text-[12px] text-fg-2">
        {m.counts.scanned} scanned · <b className="text-fg">{m.counts.key_level}</b> key level · <b className="text-fg">{m.counts.waypoint}</b> waypoint · {m.counts.held} held · {m.counts.capped} capped · {m.counts.removed} removed · {m.counts.rejected} rejected
      </p>
      <p className="text-[12px] text-fg-2">
        Microstructure: {m.micro.map((x) => <span key={x.key} className="mr-3">{x.label} <span className={sideTone(x.side)}>{x.side}</span></span>)}
      </p>
      <p className="text-[12px] text-fg-2">
        {m.applied ? "Zones near price" : "Zones near price if applied"}: {e.without ?? "—"} without, {e.with ?? "—"} with · {e.added} added · {e.removed} removed · {e.withPrz} with a PRZ member
      </p>
      <Candidates title={m.applied ? "Candidates added" : "Candidates it would add"} list={e.candidatesAdded} />
      <Candidates title={m.applied ? "Candidates removed" : "Candidates it would remove"} list={e.candidatesRemoved} />
      {m.cautions.length ? (
        <ul className="list-disc pl-5 text-[11px] text-late">
          {m.cautions.map((c, i) => <li key={i}><span className="mono">{c.side}</span> · {m.applied ? "" : "would add: "}{c.text}</li>)}
        </ul>
      ) : <p className="text-[11px] text-muted">No PRZ Caution.</p>}
      {m.rows.length ? (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>TF</th><th>Pattern</th><th>Side</th><th>State</th><th>Role</th><th>Geometry</th><th>Width ATR</th><th>Distance ATR</th><th>Why</th></tr></thead>
            <tbody>
              {m.rows.map((r, i) => (
                <tr key={i}>
                  <td className="mono">{r.tf}</td><td>{r.pattern}</td><td><span className={sideTone(r.direction)}>{r.direction ?? "—"}</span></td>
                  <td className="mono">{r.state}</td><td>{ROLE_WORDS[r.role]}</td>
                  <td className="mono">{r.geometry ?? "—"}</td><td className="mono">{r.width ?? "—"}</td><td className="mono">{r.distance ?? "—"}</td>
                  <td className="max-w-[360px] text-[11px] text-slate-400">{r.why}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>No 1H, 4H or daily harmonic pattern on this decision.</Empty>}
    </div>
  );
}

/** The panel: polls the latest decision (HARMONIC_PRZ_READ) and renders HarmonicPrzView. */
export default function HarmonicPrzPanel() {
  const poll = usePoll(() => get(HARMONIC_PRZ_READ.path), HARMONIC_PRZ_READ.everyMs);
  const phase = phaseOf(poll);
  return (
    <Panel title="Harmonic PRZ key levels" icon={<Triangle className="h-3.5 w-3.5 text-cyan-300" />} poll={poll}
      hint="xauusd#798 PR-RFC2b: the 1H, 4H and daily harmonic PRZ in the Key Level Agent (geometry >= 0.70, no disjoint projections, width <= 1.2 ATR, weight 0.6). record shows what it would change; on what it changed. No price is shown.">
      {phase === "error" ? <PollError poll={poll} /> : phase === "loading" ? <Skeleton rows={4} /> : <HarmonicPrzView d={poll.data} />}
    </Panel>
  );
}
