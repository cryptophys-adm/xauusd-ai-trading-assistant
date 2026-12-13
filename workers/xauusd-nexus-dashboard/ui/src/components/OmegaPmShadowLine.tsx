// Execution › Omega › Trade: one line from Algo Labs' PM shadow (RFC #943 stage A; the owner-approved mockup "Omega PM
// shadow": "a section of Algo Labs, plus one line on Omega"; owner "setujui", 2026-12-10). It sits under the positions,
// beside the limit events strip, and links to the PM shadow section on the Algo Labs page. Read only (GET
// /api/algo-labs, its own poll: the page never waits for it), R only, record only: no price, no ticket, and the gate
// reads "not decided yet" while its thresholds are a draft. A failed read is said quietly; before the first answer the
// line is not shown. The pure view is lib/pmShadow.ts pmLineOf.
import clsx from "clsx";
import { Hint } from "./ui";
import { usePoll } from "../lib/usePoll";
import { CHIP } from "../lib/tokens";
import { ALGO_LABS_READS, intelGet } from "../lib/intel";
import { PM_LINE_HINT, PM_SHADOW_HREF, pmLineOf, type PmLinePart } from "../lib/pmShadow";

/** The line's poll: the shadow records at each 5m bar close, so every 2 minutes is enough here. */
export const PM_LINE_EVERY_MS = 120_000;

const TONE: Record<PmLinePart["tone"], string> = { plain: "text-slate-300", ok: "text-ok", fault: "text-fault", late: "text-late", muted: "text-fg-2" };

/** Pure and null-safe: the body of GET /api/algo-labs (or null) and the read's error. */
export function OmegaPmShadowLineView({ d, error = null }: { d: unknown; error?: string | null }) {
  const v = pmLineOf(d, error);
  if (v.state === "hidden") return null;
  return (
    <div id="omega-pm-shadow" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-white/10 bg-ground px-3.5 py-1.5 text-[11px] text-slate-400" aria-label="PM shadow">
      <span className="font-semibold text-slate-300">PM shadow</span>
      <Hint text={PM_LINE_HINT} />
      <span className={clsx("chip px-1.5 py-0 text-[10.5px]", CHIP.shadow)}>record only</span>
      {v.parts.map((p, i) => (
        <span key={i} className={clsx("mono", TONE[p.tone])}>{i ? <span className="mr-2 text-muted" aria-hidden="true">·</span> : null}{p.text}</span>
      ))}
      <a href={PM_SHADOW_HREF} className="ml-auto text-ok hover:underline">Open in Algo Labs</a>
    </div>
  );
}

export default function OmegaPmShadowLine() {
  const poll = usePoll(() => intelGet(ALGO_LABS_READS, "algo"), PM_LINE_EVERY_MS);
  return <OmegaPmShadowLineView d={poll.data} error={poll.error} />;
}
