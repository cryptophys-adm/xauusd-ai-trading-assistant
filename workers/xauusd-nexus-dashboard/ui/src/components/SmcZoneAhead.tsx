// PR-RFC2b-SMC: the Decision audit's "SMC order block ahead" panel. It reads the Gating page's own read-only payload
// (GET /api/gating, src/gating-view.mjs: readOnlyEnv, every string price-masked) and shows the latest decision's
// decision.smc_zone_ahead (what the check decided under SMC_ZONE_AHEAD_MODE "on", or would have decided under "record":
// block or pass per side's plan and for the trade, which OB in words, the room in ATR and R) and the 7-day tally of its
// outcomes. No price: words, counts, scores, ATR and R only. Read-only.
import { Crosshair } from "lucide-react";
import { Badge, Empty, Panel } from "./ui";
import { usePoll } from "../lib/usePoll";
import { GATING_READS, intelGet, obj, str } from "../lib/intel";
import { SMC_OUTCOME_WORDS, smcRecordLines, smcVerdictText } from "../lib/gating";

const modeTone = (m: string | null) => (m === "on" ? "ok" : m === "record" ? "shadow" : "off");

/** Pure: the panel's body over one GET /api/gating body. */
export function SmcZoneAheadAuditView({ d }: { d: unknown }) {
  const g = d as any;
  const l = obj(obj(g?.smc_zone_ahead)?.latest);
  const r = smcRecordLines(g);
  // No latest record and no recorded decision in the tally's window (or no tally): nothing to show.
  const recorded = Number(obj(obj(g?.smc_zone_ahead)?.recent)?.decisions) > 0;
  if (!l && !recorded) return <Empty when="SMC_ZONE_AHEAD_MODE is off on the AI Worker, or the latest decision predates it: nothing is computed.">No SMC order-block record</Empty>;
  const sideLine = (k: "long" | "short", word: string) => {
    const v = obj(l?.[k]);
    return v ? <p key={k}>{word} side's plan: <span className={v.block === true ? "text-fault" : "text-fg"}>{smcVerdictText(v)}</span></p> : null;
  };
  return (
    <div className="flex flex-col gap-2 text-[12px] text-fg-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={modeTone(r.mode)}>SMC_ZONE_AHEAD_MODE · {r.mode ?? "—"}</Badge>
        {l ? <Badge tone={l.outcome === "would_block" || l.outcome === "blocked" ? "late" : "plain"}>{SMC_OUTCOME_WORDS[str(l.outcome) ?? ""] ?? "—"}</Badge> : null}
        {r.mode === "record" ? <Badge tone="plain">record only · stance, trade, EA and Omega as off</Badge> : null}
      </div>
      {r.latest ? <p>Latest decision: <span className="text-fg">{r.latest}</span></p> : null}
      {r.trade ? <p>Its trade: <span className="text-fg">{r.trade}</span></p> : null}
      {sideLine("long", "Long")}
      {sideLine("short", "Short")}
      {r.tally ? <p className="mono text-[11px] text-slate-400">{r.tally}</p> : null}
      <p className="text-[11px] text-slate-500">A strong opposing order block (score ≥ 1) inside max(1R, 0.75 ATR 1H) of the entry blocks; no trend exemption. Order blocks are never an entry level.</p>
    </div>
  );
}

/** The panel: one read of the Gating payload every minute. */
export default function SmcZoneAheadPanel() {
  const poll = usePoll(() => intelGet(GATING_READS, "gating"), GATING_READS.gating.everyMs);
  return (
    <Panel title="SMC order block ahead" icon={<Crosshair className="h-3.5 w-3.5 text-cyan-300" />} poll={poll} hint="PR-RFC2b-SMC: what the order-block zone_ahead check decided, or would have under record. No price.">
      {poll.data ? <SmcZoneAheadAuditView d={poll.data} /> : <Empty>Loading the record.</Empty>}
    </Panel>
  );
}
