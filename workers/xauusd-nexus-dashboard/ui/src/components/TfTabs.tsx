// The chart tabs (15m, 1H, 4H, 1D) of the Intelligence pages that read more than one timeframe: first the Market structure
// page (issue 780 PR-SMC3), then the AMD page (AMD per timeframe, owner 2026-12-02). One look for both.
import { CHART_TF_KEYS, CHART_TF_LABEL, type ChartTf } from "../lib/intel";

/** The tabs; `count` adds a number after a label (the Market structure page's structure events per chart). */
export default function TfTabs({ active, onPick, count }: { active: ChartTf; onPick: (k: ChartTf) => void; count?: (k: ChartTf) => number }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {CHART_TF_KEYS.map((k) => {
        const on = k === active;
        return (
          <button key={k} type="button" data-tf={k} onClick={() => onPick(k)}
            className={`mono rounded-md border px-2.5 py-1 text-[11px] transition ${on ? "border-cyan-400/50 bg-cyan-400/15 text-cyan-200" : "border-white/10 bg-white/5 text-slate-400 hover:border-white/25 hover:text-slate-200"}`}>
            {count ? <>{CHART_TF_LABEL[k]} ({count(k)})</> : CHART_TF_LABEL[k]}
          </button>
        );
      })}
    </div>
  );
}
