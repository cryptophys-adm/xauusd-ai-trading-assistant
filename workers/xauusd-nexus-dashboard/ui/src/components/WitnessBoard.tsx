import { DivergingBar } from "./charts";
import { leanLabel } from "../lib/market";
import { pct } from "../lib/format";
import { STATUS_WORD, witnessBoard, type WitnessRow } from "../lib/witnesses";

// WR2: the Decision Engine's "why". The quorum as one meter (long, neither way, short, with the bar it must clear), then
// the witnesses that count, heaviest first, each with its share of the vote; then, set apart, the witnesses that are
// context only (the record's counts: false, the session, a calendar outside a release's horizon, stale or empty ones).

const signed = (x: number) => { const n = Math.round(x * 100); return n > 0 ? `+${n}` : `${n}`; };

/** Pure: the quorum meter. Shares are of the directional weight, scaled here by it (1 - the neutral share). */
/** N3 (owner 2026-12-06): a composite card's breakdown is its Analysis page. */
const ANALYSIS_PAGE: Record<string, { href: string; title: string }> = {
  MACRO: { href: "/#/fundamental-analysis", title: "The Macro signal source and its parts: Fundamental › Analysis" },
  TECHNICAL: { href: "/#/technical-analysis", title: "The Technical signal source and its parts: Technical › Analysis" }
};

export function QuorumMeter({ q, need }: { q: any; need?: number | null }) {
  const n = Number(q?.neutral_share ?? 0), dir = Math.max(0, 1 - n);
  const lo = Number(q?.long_share ?? 0) * dir, sh = Number(q?.short_share ?? 0) * dir;
  const score = typeof q?.score === "number" ? q.score : null;
  return (
    <div data-quorum="">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-[12px] font-semibold text-fg">Weighted vote</span>
        <span className="text-[12px] mono">
          <span className="font-semibold text-fg">{score == null ? "—" : signed(score)}</span>
          <span className="ml-2 text-bull">▲ {pct(q?.long_share)}</span>
          <span className="ml-2 text-bear">▼ {pct(q?.short_share)}</span>
        </span>
      </div>
      <div className="relative">
        <div className="flex h-2.5 gap-px overflow-hidden rounded-full bg-white/5" role="img" aria-label={`of all the signal sources' weight: ${pct(lo)} long, ${pct(n)} neither way, ${pct(sh)} short`}>
          <span className="bg-bull-fill" style={{ width: `${lo * 100}%` }} />
          <span className="bg-neutral-fill" style={{ width: `${n * 100}%` }} />
          <span className="bg-bear-fill" style={{ width: `${sh * 100}%` }} />
        </div>
        {typeof need === "number" && need > 0 && need < 1 ? (
          <span className="absolute -top-1 h-[18px] w-px bg-white/70" style={{ left: `${need * dir * 100}%` }} title={`a side needs more than ${pct(need)} of the directional weight`} aria-hidden="true" />
        ) : null}
      </div>
      <div className="mt-1 flex justify-between text-[10.5px] text-muted">
        <span>long</span>{typeof need === "number" ? <span>needs &gt; {pct(need)} a side</span> : <span />}<span>short</span>
      </div>
    </div>
  );
}

function Row({ r }: { r: WitnessRow }) {
  return (
    <li className="grid grid-cols-[5.5rem_2.6rem_minmax(0,1fr)_2.6rem] items-center gap-2 text-[11.5px]" title={r.note}>
      {ANALYSIS_PAGE[r.key] ? <a href={ANALYSIS_PAGE[r.key].href} className="truncate font-semibold text-fg underline decoration-white/25 underline-offset-2 hover:text-cyan-200" title={ANALYSIS_PAGE[r.key].title}>{r.name}</a> : <span className="truncate font-semibold text-fg">{r.name}</span>}
      <span className="text-right text-[10.5px] mono text-fg-2">{r.share != null ? pct(r.share) : "—"}</span>
      <DivergingBar value={r.lean} height={6} />
      <span className="text-right text-[11px] mono text-fg" title={leanLabel(r.lean)}>{r.lean == null ? "—" : signed(r.lean)}</span>
    </li>
  );
}

/** Pure: the board over a decision's `witnesses`. */
export function WitnessBoard({ witnesses, band }: { witnesses: unknown; band?: number }) {
  const b = witnessBoard(witnesses, band);
  if (!b.counting.length && !b.context.length) return null;
  return (
    <div className="space-y-3" data-witness-board="">
      <div>
        <div className="mb-1.5 flex items-baseline justify-between">
          <span className="text-[12px] font-semibold text-fg">Signal sources that vote ({b.counting.length})</span>
          <span className="flex gap-5 text-[10.5px] text-muted"><span>share</span><span>score</span></span>
        </div>
        <ul className="space-y-1.5" aria-label="Signal sources that count in the weighted vote">{b.counting.map((r) => <Row key={r.key} r={r} />)}</ul>
      </div>
      {b.context.length ? (
        <div className="border-t border-dashed border-white/12 pt-2.5" data-witness-context="">
          <div className="mb-1 text-[12px] font-semibold text-fg-2">Context, not counted ({b.context.length})</div>
          <ul className="flex flex-wrap gap-1.5" aria-label="Signal sources that are context only">
            {b.context.map((r) => (
              <li key={r.key} title={r.note} className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/3 px-2 py-0.5 text-[11px] text-fg-2">
                <span className="font-medium text-fg">{r.name}</span>
                {r.lean != null && r.status === "not_counted" ? <span className="mono text-[10.5px] text-muted">{signed(r.lean)}</span> : null}
                <span className="text-[10.5px] text-muted">{STATUS_WORD[r.status]}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
