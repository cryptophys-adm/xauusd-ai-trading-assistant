import { leanFill } from "./charts";

// N3: a card's weight split across its parts, one stacked bar. Each counting part is a segment as wide as its share (the record's share, printed as it is), in
// its lean's colour; a part that does not count has no width (it is in the list under the bar, greyed). Static: nothing
// animates (no width animation, Hallmark floor 2).

export type ShareItem = { key: string; name: string; share: number | null; lean: number | null; counts: boolean };

export function ShareBar({ items, height = 10 }: { items: ShareItem[]; height?: number }) {
  // A record without shares (before SW2) splits the counting parts evenly.
  const on = items.filter((i) => i.counts && (i.share == null || i.share > 0));
  const w = (i: ShareItem) => i.share ?? 1;
  const total = on.reduce((s, i) => s + w(i), 0);
  return (
    <div data-share-bar>
      <div className="flex w-full overflow-hidden rounded-full bg-white/5" style={{ height }} role="img"
        aria-label={on.length ? on.map((i) => `${i.name} ${Math.round((w(i) / (total || 1)) * 100)}%`).join(", ") : "no part counts"}>
        {on.map((i) => (
          <span key={i.key} className="h-full border-r border-black/40 last:border-r-0" title={`${i.name}: ${Math.round((w(i) / (total || 1)) * 100)}% of the counted weight`}
            style={{ flexGrow: (w(i) / (total || 1)) * 100, flexBasis: 0, background: leanFill(i.lean) }} />
        ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-fg-2">
        {items.map((i) => (
          <li key={i.key} className={i.counts ? "" : "text-muted"}>
            <i className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: i.counts ? leanFill(i.lean) : "transparent", border: i.counts ? undefined : "1px dashed currentColor" }} aria-hidden="true" />
            {i.name} <span className="mono">{!i.counts ? "not counted" : i.share != null ? `${Math.round(i.share * 100)}%` : "counts"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
