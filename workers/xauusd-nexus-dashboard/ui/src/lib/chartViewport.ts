// Where every Nexus chart opens (owner 2026-12-02: "tampilan chart di semua nexus, dibuat adaptive dengan default di
// 61.8% dari sisi kiri"): the newest bar sits at 61.8% of the plot's width from the left, and the 38.2% to its right is
// room for the zones, boxes, labels and lines drawn past the last bar.
//
// Adaptive: the range is a logical range (bar indexes, not pixels), so the anchor holds at any width and through a
// resize (the charts use autoSize). The bars left of the anchor keep a readable width: a chart's own bar count is cut
// so each bar is at least MIN_BAR_PX wide on a narrow screen. The viewer can still scroll and zoom; the anchor is only
// where a chart opens (and where the Intelligence charts return when their bars reload, as they did before).

/** The newest bar's place on the plot, as a share of its width from the left (the golden ratio's 0.618). */
export const LAST_BAR_ANCHOR = 0.618;
/** The narrowest bar the opening view draws, in px: fewer bars are shown before they get thinner than this. */
export const MIN_BAR_PX = 4;

/**
 * Pure: the logical range that opens a chart of `barCount` bars with its newest bar at `anchor` of `widthPx`.
 * `wantBars` is how many bars the chart would like left of the anchor (its own density); it is cut to the bars there
 * are and to what fits at MIN_BAR_PX. The newest bar's centre is at index barCount - 1; the plot spans `shown / anchor`
 * bars and starts `shown` bars before that centre, so the centre lands exactly on the anchor. Null with no bars.
 */
export function anchoredRange(barCount: number, wantBars: number, widthPx: number, anchor: number = LAST_BAR_ANCHOR): { from: number; to: number } | null {
  if (!(barCount > 0)) return null;
  const a = anchor > 0 && anchor < 1 ? anchor : LAST_BAR_ANCHOR;
  const fit = widthPx > 0 ? Math.max(1, Math.floor((widthPx * a) / MIN_BAR_PX)) : Infinity;
  const shown = Math.max(1, Math.min(barCount, Math.round(wantBars) || 1, fit));
  const from = barCount - 1 - shown;
  return { from, to: from + shown / a };
}

/** Pure: where the newest bar's centre lands on a range, as a share of its width (for the tests). */
export function lastBarShare(barCount: number, range: { from: number; to: number }): number {
  return (barCount - 1 - range.from) / (range.to - range.from);
}
