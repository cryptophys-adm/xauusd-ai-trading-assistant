import type { ISeriesPrimitive, ISeriesPrimitivePaneRenderer, ISeriesPrimitivePaneView, SeriesAttachedParameter, Time, ISeriesApi, SeriesType } from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";

/**
 * One horizontal band on the chart: a Key Level Agent zone. The optional fields are the Intelligence pages' (Track C2,
 * components/IntelChart.tsx); a zone without them draws as before.
 * - `outline`: the edges only, no fill (a key zone); `dash`: dashed edges (a management candidate, a whale zone);
 * - `from`: the band starts at this bar's time instead of the left edge (a whale zone since it formed);
 * - `text`: the label's colour (a text token; default the zone's colour), drawn with a dark halo above the candles.
 */
export type ChartZone = { low: number; high: number; color: string; alpha: number; label: string; outline?: boolean; dash?: number[]; from?: Time; to?: Time; text?: string; vol?: ZoneVol };

/**
 * An order block's volume on the Market structure chart (owner 2026-12-02, "anchored" mode only; lib/smc.ts obZoneVol):
 * - `text`: the compact label drawn inside the box ("12.4K · 26% · B 61% / S 39%", or the reason in words); a box too
 *   thin for it gets it after its own label instead (wide charts only), else only its own label;
 * - `buy`: the buy share (0..1) of the thin two-tone bar inside the box, buy in `buyColor`, sell in `sellColor`; null: no bar;
 * - `share`, `shareText`: the box's share of every box drawn, one bar in the distribution column at the right edge (wide
 *   charts only), at the box's height, its length proportional to the share; `partial`: some boxes have no volume;
 * - `text2`: the quiet text colour of the labels and the column;
 * - `fullZone` (opt-in, Algo Labs): enlarge the Buy%/Sell% split bar to fill the entire OB zone height (`top..bottom`)
 *   instead of a 3px stripe, and render `highText` / `lowText` price tags on the upper and lower zone boundaries.
 */
export type ZoneVol = { text: string; buy: number | null; share: number | null; shareText: string; partial: boolean; buyColor: string; sellColor: string; text2: string; fullZone?: boolean; highText?: string; lowText?: string };
/** The distribution column's width (CSS pixels): IntelChart's line labels keep clear of it (its `gutterPx`). */
export const OB_COLUMN_W = 64;
/** Narrower charts (a phone) draw no distribution column and no merged label: the page's table carries the numbers. */
export const OB_COLUMN_MIN_WIDTH = 520;

/** How a primitive places its labels: "first" (as before: top left, zones close together share one) or "anchored". */
export type LabelMode = "first" | "anchored";

const rgba = (hex: string, a: number) => {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

/** A label's box in the pane (CSS pixels). */
export type Box = { x0: number; y0: number; x1: number; y1: number };
const hit = (a: Box, b: Box) => !(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0);

/**
 * Pure: where a band's label goes ("anchored" mode, mockup review round 2): next to its own band, above its top edge
 * or below its bottom edge, at the left, the right or a third of the way in, the first spot clear of the labels
 * already placed; each spot clamped inside the plot. With no clear spot, the first spot that fits. Returns the
 * baseline-left point, or null when the band is out of view.
 */
export function placeLabel(band: { top: number; bottom: number; left?: number }, w: number, fs: number, width: number, height: number, placed: Box[]): { x: number; y: number; box: Box } | null {
  // A band that began before the first bar in view (its left edge off the plot) does not take the left-edge spot, where
  // every such band's label would stack: a third of the way in, then the right.
  const xs = (band.left ?? 0) < 0
    ? [width * 0.35, width - 6 - w]
    : [Math.max(6, (band.left ?? 0) + 4), width - 6 - w, Math.max(width * 0.35, (band.left ?? 0) + 4)];
  const ys = [band.top - 3, band.bottom + fs + 1];
  let first: { x: number; y: number; box: Box } | null = null;
  for (const y of ys) {
    for (const x0 of xs) {
      const x = Math.max(3, Math.min(x0, width - 3 - w));
      const box = { x0: x - 1, y0: y - fs - 1, x1: x + w + 1, y1: y + 0.3 * fs + 1 };
      if (box.y0 < 0 || box.y1 > height) continue;
      const spot = { x, y, box };
      if (!first) first = spot;
      if (!placed.some((p) => hit(p, box))) return spot;
    }
  }
  return first;
}

/**
 * The distribution column (owner 2026-12-02, after OpenMarket's volumetric order blocks): a quiet strip at the right edge
 * of the plot (inside it: never over the price scale), one horizontal bar per drawn box with volume at the box's height,
 * its length proportional to the box's share of every box drawn (the largest share is the full length), in the box's
 * side colour, with its share in words where rows do not crowd. "Vol share" heads it ("partial" under it when some boxes
 * have no volume). The strip is added to `placed`, so no label lands on it.
 */
function drawColumn(ctx: CanvasRenderingContext2D, rows: { z: ChartZone & { vol: ZoneVol }; top: number; bottom: number }[], W: number, H: number, placed: Box[]): void {
  const x0 = W - OB_COLUMN_W, v0 = rows[0].z.vol;
  ctx.fillStyle = "rgba(5, 7, 12, 0.45)";
  ctx.fillRect(x0, 0, OB_COLUMN_W, H);
  ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
  ctx.fillRect(x0, 0, 1, H);
  ctx.font = "9px ui-monospace, JetBrains Mono, monospace";
  ctx.fillStyle = v0.text2;
  ctx.fillText("Vol share", x0 + 5, 11);
  const head = v0.partial ? 23 : 14;
  if (v0.partial) ctx.fillText("partial", x0 + 5, 21);
  const max = Math.max(...rows.map((r) => r.z.vol.share ?? 0));
  const room = OB_COLUMN_W - 30;
  const said: number[] = [];
  for (const r of [...rows].sort((a, b) => (b.z.vol.share ?? 0) - (a.z.vol.share ?? 0))) {
    const share = r.z.vol.share ?? 0;
    const th = Math.max(3, Math.min(8, r.bottom - r.top));
    const yc = Math.max(th / 2, Math.min(H - th / 2, (r.top + r.bottom) / 2));
    const len = Math.max(2, (share / max) * room);
    ctx.fillStyle = rgba(r.z.text ?? r.z.color, 0.75);
    ctx.fillRect(W - 3 - len, yc - th / 2, len, th);
    if (yc - 4 > head && yc + 4 < H && !said.some((y) => Math.abs(y - yc) < 10)) {
      ctx.fillStyle = r.z.vol.text2;
      ctx.fillText(r.z.vol.shareText, x0 + 4, yc + 3);
      said.push(yc);
    }
  }
  placed.push({ x0, y0: 0, x1: W, y1: H });
}

class ZonesRenderer implements ISeriesPrimitivePaneRenderer {
  private readonly widths = new Map<string, number>();
  constructor(private readonly owner: ZonesPrimitive) {}
  private measure(ctx: CanvasRenderingContext2D, text: string): number {
    const key = `${ctx.font}\0${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      if (this.widths.size > 256) this.widths.clear();
      w = ctx.measureText(text).width;
      this.widths.set(key, w);
    }
    return w;
  }
  /**
   * The anchored labels, above the candles (the "first" mode draws its labels with the bands, behind them). With order
   * block volume (`vol`, the Market structure page): first the distribution column at the right edge, then each box's
   * split bar and its volume label inside the box, then the boxes' own labels, which avoid all of these.
   */
  draw(target: CanvasRenderingTarget2D): void {
    const series = this.owner.series;
    if (!series || this.owner.mode !== "anchored" || !this.owner.zones.length) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      const W = mediaSize.width, H = mediaSize.height;
      const fs = W < 480 ? 9 : 10;
      ctx.font = `${fs}px ui-monospace, JetBrains Mono, monospace`;
      ctx.textBaseline = "alphabetic";
      const placed: Box[] = [];
      const ts = this.owner.chart?.timeScale();
      const geo = this.owner.zones.map((z) => {
        const yHigh = series.priceToCoordinate(z.high), yLow = series.priceToCoordinate(z.low);
        if (yHigh == null || yLow == null) return null;
        const top = Math.min(yHigh, yLow), bottom = Math.max(yHigh, yLow);
        if (bottom < 0 || top > H) return null;
        const left = z.from != null ? ts?.timeToCoordinate(z.from) ?? 0 : 0;
        const rightEdge = z.to != null ? ts?.timeToCoordinate(z.to) ?? W : W;
        return { z, top, bottom, left, rightEdge };
      });
      const halo = (text: string, x: number, y: number, color: string) => {
        const metrics = ctx.measureText(text);
        const padX = 4, padY = 2;
        ctx.fillStyle = "rgba(5, 7, 12, 0.80)";
        ctx.fillRect(x - padX, y - fs - padY + 1, metrics.width + padX * 2, fs + padY * 2);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = "#05070c";
        ctx.strokeText(text, x, y);
        ctx.fillStyle = color;
        ctx.fillText(text, x, y);
      };
      const wide = W >= OB_COLUMN_MIN_WIDTH;
      const vols = geo.filter((g): g is NonNullable<typeof g> & { z: ChartZone & { vol: ZoneVol } } => g != null && g.z.vol != null);
      const shared = vols.filter((g) => typeof g.z.vol.share === "number" && g.z.vol.share > 0);
      const column = wide && shared.length > 0;
      const right = column ? W - OB_COLUMN_W : W;
      if (column) {
        drawColumn(ctx, shared, W, H, placed);
        ctx.font = `${fs}px ui-monospace, JetBrains Mono, monospace`;
      }
      const inside = new Set<ChartZone>();
      for (const g of vols) {
        const v = g.z.vol, h = g.bottom - g.top;
        const zRight = Math.min(right, g.rightEdge);
        if (v.fullZone) {
          // Compact right-anchored meter geometry (mirrors drawBackground so labels sit cleanly beside the meter, clear of candles).
          const zLeft = Math.max(0, g.left);
          const zw = Math.max(0, zRight - zLeft);
          const meterW = Math.min(136, Math.max(48, Math.round(zw * 0.28)));
          const meterRight = zRight - 6;
          const meterLeft = Math.max(zLeft + 4, meterRight - meterW);
          const edgeFs = Math.max(8, fs - 1);
          const rangeTxt = v.highText && v.lowText ? `${v.lowText}–${v.highText}` : (v.highText ?? v.lowText ?? "");

          // Reserve the meter rectangle so other labels never draw over it.
          const meterH = Math.min(h, Math.max(6, Math.min(18, Math.round(h * 0.72))));
          const meterTop = g.top + (h - meterH) / 2;
          placed.push({ x0: meterLeft - 2, y0: meterTop - 1, x1: meterRight + 2, y1: meterTop + meterH + 1 });

          // Boundary prices: high on top edge & low on bottom edge when tall enough, else compact range above meter.
          ctx.font = `${edgeFs}px ui-monospace, JetBrains Mono, monospace`;
          const tryEdge = (txt: string, xPos: number, yPos: number) => {
            if (!txt) return false;
            const bw = this.measure(ctx, txt);
            const bx = Math.max(3, Math.min(xPos, zRight - bw - 4));
            if (yPos - edgeFs < 1 || yPos > H - 2) return false;
            const box = { x0: bx - 1, y0: yPos - edgeFs - 1, x1: bx + bw + 1, y1: yPos + 0.3 * edgeFs + 1 };
            if (placed.some((p) => hit(p, box))) return false;
            halo(txt, bx, yPos, v.text2);
            placed.push(box);
            return true;
          };
          if (h >= 24 && v.highText && v.lowText) {
            const hw = this.measure(ctx, v.highText);
            const lw = this.measure(ctx, v.lowText);
            tryEdge(v.highText, meterRight - hw, g.top - 2);
            tryEdge(v.lowText, meterRight - lw, g.bottom + edgeFs + 1);
          } else if (rangeTxt) {
            const rw = this.measure(ctx, rangeTxt);
            if (!tryEdge(rangeTxt, meterRight - rw, g.top - 2)) {
              tryEdge(rangeTxt, meterRight - rw, g.bottom + edgeFs + 1);
            }
          }

          // Single clean combined OB tag + Buy%/Sell% label sitting just left of the meter (in open space, clear of candles).
          const combined = g.z.label ? `${g.z.label} · ${v.text}` : v.text;
          ctx.font = `600 ${fs}px ui-monospace, JetBrains Mono, monospace`;
          const cw = this.measure(ctx, combined);
          const yMid = Math.round((g.top + g.bottom) / 2 + fs * 0.35);
          const spots = [
            { x: meterLeft - cw - 8, y: yMid },
            { x: meterLeft - cw - 8, y: g.top - 2 },
            { x: meterLeft - cw - 8, y: g.bottom + fs + 1 },
            { x: meterLeft, y: g.top - 3 },
            { x: meterLeft, y: g.bottom + fs + 2 },
          ];
          for (const s of spots) {
            const sx = Math.max(4, Math.min(s.x, zRight - cw - 4));
            if (s.y - fs < 1 || s.y > H - 2) continue;
            const box = { x0: sx - 1, y0: s.y - fs - 1, x1: sx + cw + 1, y1: s.y + 0.3 * fs + 1 };
            if (!placed.some((p) => hit(p, box))) {
              halo(combined, sx, s.y, g.z.text ?? v.text2);
              placed.push(box);
              break;
            }
          }
          // Always mark handled so the second label loop does not draw a duplicate tag on top of the candles.
          inside.add(g.z);
          ctx.font = `${fs}px ui-monospace, JetBrains Mono, monospace`;
          continue;
        }
        const barH = h >= 8 ? 3 : 2;
        const x0 = Math.max(0, g.left) + 6;
        const w = this.measure(ctx, v.text);
        let span: [number, number] | null = null, yBar = Math.max(0, Math.min(H - barH, (g.top + g.bottom) / 2 - barH / 2));
        // The volume label inside the box, just above its split bar, when the box is tall and wide enough and in view.
        if (h >= fs + barH + 5 && g.top >= 0 && g.bottom <= H && x0 + w <= right - 4) {
          const x = x0, y = g.bottom - barH - 3;
          const box = { x0: x - 1, y0: y - fs - 1, x1: x + w + 1, y1: y + 0.3 * fs + 1 };
          if (x >= 3 && !placed.some((p) => hit(p, box))) {
            halo(v.text, x, y, v.text2);
            placed.push(box);
            inside.add(g.z);
            span = [x, x + w];
            yBar = g.bottom - barH - 1;
          }
        }
        // The thin two-tone split bar: under the label, or a short one at the box's middle.
        if (typeof v.buy === "number") {
          const [a, b] = span ?? [x0, Math.min(x0 + 72, right - 4)];
          if (b - a >= 12) {
            const split = a + (b - a) * Math.max(0, Math.min(1, v.buy));
            ctx.fillStyle = rgba(v.buyColor, 0.85);
            ctx.fillRect(a, yBar, split - a, barH);
            ctx.fillStyle = rgba(v.sellColor, 0.85);
            ctx.fillRect(split, yBar, b - split, barH);
          }
        }
      }
      for (const g of geo) {
        if (!g || !g.z.label || (g.z.vol?.fullZone && inside.has(g.z))) continue;
        const { z, top, bottom, left } = g;
        // A box too thin for its volume label carries it after its own label, on a wide chart, where it fits clear.
        let text = z.label;
        let spot: ReturnType<typeof placeLabel> = null;
        if (z.vol && !inside.has(z) && wide) {
          const merged = `${z.label} · ${z.vol.text}`;
          const s2 = placeLabel({ top, bottom, left }, this.measure(ctx, merged), fs, right, H, placed);
          if (s2 && !placed.some((p) => hit(p, s2.box))) { text = merged; spot = s2; }
        }
        spot ??= placeLabel({ top, bottom, left }, this.measure(ctx, text), fs, right, H, placed);
        if (!spot) continue;
        placed.push(spot.box);
        halo(text, spot.x, spot.y, z.text ?? z.color);
      }
      ctx.restore();
    });
  }
  drawBackground(target: CanvasRenderingTarget2D): void {
    const series = this.owner.series;
    if (!series || !this.owner.zones.length) return;
    const anchored = this.owner.mode === "anchored";
    const timeScale = this.owner.chart?.timeScale();
    target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      ctx.save();
      ctx.font = `${Math.round(10 * vr)}px ui-monospace, JetBrains Mono, monospace`;
      ctx.textBaseline = "bottom";
      // Labels only where there is room: zones close together share the first label.
      let lastLabel = -Infinity;
      const zones = anchored ? this.owner.zones : [...this.owner.zones].sort((a, b) => b.high - a.high);
      for (const z of zones) {
        const yHigh = series.priceToCoordinate(z.high), yLow = series.priceToCoordinate(z.low);
        if (yHigh == null || yLow == null) continue;
        const top = Math.round(Math.min(yHigh, yLow) * vr);
        const height = Math.max(Math.round(2 * vr), Math.round(Math.abs(yLow - yHigh) * vr));
        if (top + height < 0 || top > bitmapSize.height) continue;
        const fromX = z.from != null && timeScale ? timeScale.timeToCoordinate(z.from) : null;
        const toX = z.to != null && timeScale ? timeScale.timeToCoordinate(z.to) : null;
        const x0 = fromX != null ? Math.max(0, Math.round(fromX * hr)) : 0;
        const x1 = toX != null ? Math.max(x0 + Math.round(4 * hr), Math.min(bitmapSize.width, Math.round(toX * hr))) : bitmapSize.width;
        const w = Math.max(0, x1 - x0);
        const edge = Math.max(1, Math.round(vr));
        if (z.vol?.fullZone) {
          // Subtle zone tint across the OB band (never obscuring candles) + compact right-anchored Buy%/Sell% meter bar.
          ctx.fillStyle = rgba(z.color, z.outline ? 0.03 : 0.055);
          ctx.fillRect(x0, top, w, height);
          if (typeof z.vol.buy === "number" && w >= Math.round(24 * hr)) {
            const meterW = Math.min(Math.round(136 * hr), Math.max(Math.round(48 * hr), Math.round(w * 0.28)));
            const meterRight = x1 - Math.round(6 * hr);
            const meterX = Math.max(x0 + Math.round(4 * hr), meterRight - meterW);
            const actualW = Math.max(0, meterRight - meterX);
            const meterH = Math.min(height, Math.max(Math.round(6 * vr), Math.min(Math.round(18 * vr), Math.round(height * 0.72))));
            const meterY = top + Math.round((height - meterH) / 2);
            const buyShare = Math.max(0, Math.min(1, z.vol.buy));
            const splitW = Math.round(actualW * buyShare);
            if (splitW > 0) {
              ctx.fillStyle = rgba(z.vol.buyColor, 0.52);
              ctx.fillRect(meterX, meterY, splitW, meterH);
            }
            if (actualW - splitW > 0) {
              ctx.fillStyle = rgba(z.vol.sellColor, 0.52);
              ctx.fillRect(meterX + splitW, meterY, actualW - splitW, meterH);
            }
            if (splitW > 0 && splitW < actualW) {
              ctx.fillStyle = "rgba(255, 255, 255, 0.65)";
              ctx.fillRect(meterX + splitW, meterY, Math.max(1, Math.round(hr)), meterH);
            }
            ctx.strokeStyle = "rgba(255, 255, 255, 0.26)";
            ctx.lineWidth = Math.max(1, Math.round(hr));
            ctx.strokeRect(meterX + 0.5, meterY + 0.5, Math.max(0, actualW - 1), Math.max(0, meterH - 1));
          }
        } else if (!z.outline) {
          ctx.fillStyle = rgba(z.color, z.alpha);
          ctx.fillRect(x0, top, w, height);
        }
        ctx.fillStyle = rgba(z.color, z.vol?.fullZone ? 0.42 : Math.min(1, z.alpha * (z.outline ? 1 : 2.2)));
        if (z.dash?.length) {
          ctx.strokeStyle = ctx.fillStyle;
          ctx.lineWidth = edge;
          ctx.setLineDash(z.dash.map((d) => d * hr));
          for (const y of [top + edge / 2, top + height - edge / 2]) { ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke(); }
          ctx.setLineDash([]);
        } else {
          ctx.fillRect(x0, top, w, edge);
          ctx.fillRect(x0, top + height - edge, w, edge);
          if (z.outline) { ctx.fillRect(x0, top, edge, height); ctx.fillRect(x1 - edge, top, edge, height); }
        }
        if (!anchored && top - lastLabel >= Math.round(13 * vr)) {
          ctx.fillStyle = rgba(z.color, 0.95);
          ctx.fillText(z.label, Math.round(6 * hr), top - Math.round(2 * vr));
          lastLabel = top;
        }
      }
      ctx.restore();
    });
  }
}

class ZonesPaneView implements ISeriesPrimitivePaneView {
  private readonly r: ZonesRenderer;
  constructor(owner: ZonesPrimitive) { this.r = new ZonesRenderer(owner); }
  zOrder() { return "bottom" as const; }
  renderer() { return this.r; }
}

/**
 * Key Level Agent zones as horizontal bands behind the candles (owner request 2026-11-06:
 * "can the zones be drawn on the chart"). A lightweight-charts series primitive. With `mode` "anchored" (the
 * Intelligence charts) each label sits next to its own band, inside the plot, clear of the labels before it in the
 * list (placeLabel): the caller lists the zones in the order their labels have the first pick.
 */
export class ZonesPrimitive implements ISeriesPrimitive<Time> {
  zones: ChartZone[] = [];
  series: ISeriesApi<SeriesType> | null = null;
  chart: SeriesAttachedParameter<Time>["chart"] | null = null;
  private requestUpdate: (() => void) | null = null;
  private readonly views = [new ZonesPaneView(this)];
  constructor(readonly mode: LabelMode = "first") {}
  attached(p: SeriesAttachedParameter<Time>): void { this.series = p.series; this.chart = p.chart; this.requestUpdate = p.requestUpdate; }
  detached(): void { this.series = null; this.chart = null; this.requestUpdate = null; }
  paneViews() { return this.views; }
  updateAllViews(): void { /* coordinates are read at draw time */ }
  setZones(zones: ChartZone[]): void { this.zones = zones; this.requestUpdate?.(); }
}
