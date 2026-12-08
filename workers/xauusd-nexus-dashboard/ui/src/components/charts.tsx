import { useId } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { T } from "../lib/tokens";

/**
 * The chart palette, read from the Nexus tokens (lib/tokens.ts): bull, bear and neutral are the text values (for
 * labels and numbers), the *Fill values are for bars, arcs and swatches. NEUTRAL is amber, never grey; grey
 * (muted) means no data.
 */
export const C = {
  bull: T.bull, bear: T.bear, wait: T.neutral, neutral: T.neutral,
  bullFill: T.bullFill, bearFill: T.bearFill, neutralFill: T.neutralFill,
  cyan: T.okFill, violet: T.shadowFill, muted: T.muted, text: T.fg, track: T.track,
};
/** Stance fills for bars and swatches. CLOSE is an action, not a direction: the text colour. */
export const STANCE_COLOR: Record<string, string> = { BUY: C.bullFill, BULLISH: C.bullFill, SELL: C.bearFill, BEARISH: C.bearFill, WAIT: C.neutralFill, HOLD: C.neutralFill, CLOSE: C.text, NEUTRAL: C.neutralFill };
/** A lean's text colour: no data muted, |lean| < 0.15 neutral amber (where leanLabel says "neutral"), else bull or bear. */
export const leanColor = (v: number | null | undefined) => (v == null ? C.muted : Math.abs(v) < 0.15 ? C.neutral : v > 0 ? C.bull : C.bear);
/** A lean's fill colour, for bars. */
export const leanFill = (v: number | null | undefined) => (v == null ? C.muted : Math.abs(v) < 0.15 ? C.neutralFill : v > 0 ? C.bullFill : C.bearFill);

const polar = (cx: number, cy: number, r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
};
function arc(cx: number, cy: number, r: number, from: number, to: number) {
  const [x0, y0] = polar(cx, cy, r, from), [x1, y1] = polar(cx, cy, r, to);
  return `M ${x0} ${y0} A ${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}

/**
 * Semicircle gauge for a value in [-1, 1]: bearish on the left, bullish on the right, with a
 * red-amber-green track and a needle. `label` is printed under the value.
 */
export function SentimentGauge({ value, label }: { value: number | null; label: string }) {
  const v = value == null ? 0 : Math.max(-1, Math.min(1, value));
  const deg = -90 + (v + 1) * 90;
  const [nx, ny] = polar(100, 100, 62, deg);
  // Unique per instance: the panel is rendered twice (phone and desktop), and a duplicate id
  // would bind the gradient of the hidden copy.
  const gid = `gauge-${useId().replace(/:/g, "")}`;
  return (
    <svg viewBox="0 0 200 122" className="w-full" role="img" aria-label={`Sentiment ${label}`}>
      <defs>
        <linearGradient id={gid} gradientUnits="userSpaceOnUse" x1="20" y1="0" x2="180" y2="0">
          <stop offset="0%" stopColor={C.bearFill} /><stop offset="50%" stopColor={C.neutralFill} /><stop offset="100%" stopColor={C.bullFill} />
        </linearGradient>
      </defs>
      <path d={arc(100, 100, 80, -90, 90)} stroke={C.track} strokeWidth="14" fill="none" strokeLinecap="round" />
      <path d={arc(100, 100, 80, -90, 90)} stroke={`url(#${gid})`} strokeWidth="14" fill="none" strokeLinecap="round" opacity={value == null ? 0.25 : 0.9} />
      {[-90, -45, 0, 45, 90].map((t) => { const [a, b] = polar(100, 100, 92, t), [c, d] = polar(100, 100, 97, t); return <line key={t} x1={a} y1={b} x2={c} y2={d} stroke={C.muted} strokeWidth="1.5" />; })}
      {value != null && (
        <motion.line x1="100" y1="100" initial={{ x2: 100, y2: 34 }} animate={{ x2: nx, y2: ny }} transition={{ type: "spring", stiffness: 60, damping: 12 }}
          stroke={C.text} strokeWidth="3" strokeLinecap="round" />
      )}
      <circle cx="100" cy="100" r="6" fill={C.text} />
      <text x="22" y="118" textAnchor="middle" fontSize="8" fill={C.bear}>BEAR</text>
      <text x="178" y="118" textAnchor="middle" fontSize="8" fill={C.bull}>BULL</text>
      <text x="100" y="119" textAnchor="middle" fontSize="11" fill={T.fg2}><tspan className="mono" fontWeight="800" fill={leanColor(value)}>{value == null ? "—" : `${v > 0 ? "+" : ""}${Math.round(v * 100)}`}</tspan>{` · ${label}`}</text>
    </svg>
  );
}

/** Donut of named parts; the center shows `center` (for example the total). */
export function Donut({ parts, center, sub, size = 96 }: { parts: { label: string; value: number; color: string }[]; center?: string; sub?: string; size?: number }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  let start = 0;
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(", ")}>
      <circle cx="50" cy="50" r="38" stroke={C.track} strokeWidth="12" fill="none" />
      {total > 0 && parts.filter((p) => p.value > 0).map((p) => {
        const sweep = (p.value / total) * 360;
        const d = sweep >= 359.99 ? null : arc(50, 50, 38, start, start + sweep);
        const el = d ? <path key={p.label} d={d} stroke={p.color} strokeWidth="12" fill="none" /> : <circle key={p.label} cx="50" cy="50" r="38" stroke={p.color} strokeWidth="12" fill="none" />;
        start += sweep;
        return el;
      })}
      {center && <text x="50" y={sub ? 50 : 55} textAnchor="middle" className="mono" fontSize="17" fontWeight="800" fill={C.text}>{center}</text>}
      {sub && <text x="50" y="64" textAnchor="middle" fontSize="8" fill={T.fg2}>{sub}</text>}
    </svg>
  );
}

/**
 * Horizontal bar centered on zero for a value in [-1, 1] (or scaled by `max`). WR2 (Hallmark floor 2: never animate
 * width): the mark has its final width and grows in by `transform: scaleX` from the zero line; still for reduced motion.
 */
export function DivergingBar({ value, max = 1, height = 8 }: { value: number | null; max?: number; height?: number }) {
  const v = value == null ? 0 : Math.max(-max, Math.min(max, value)) / max;
  const w = Math.abs(v) * 50;
  const still = useReducedMotion();
  return (
    <div className="relative w-full overflow-hidden rounded-full" style={{ height, background: C.track }}>
      <div className="absolute inset-y-0 left-1/2 w-px bg-white/25" />
      {value != null && (
        <motion.div className="absolute inset-y-0 rounded-full" initial={still ? false : { scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.6, ease: "easeOut" }}
          style={{ [v >= 0 ? "left" : "right"]: "50%", width: `${w}%`, transformOrigin: v >= 0 ? "left" : "right", background: leanFill(v) }} />
      )}
    </div>
  );
}

/** One stacked bar of stance counts, in a fixed stance order. */
export function StackedBar({ mix, height = 10 }: { mix: Record<string, number>; height?: number }) {
  const order = ["BUY", "HOLD", "WAIT", "CLOSE", "SELL"];
  const total = order.reduce((s, k) => s + (mix[k] ?? 0), 0);
  const still = useReducedMotion();
  return (
    <div className="flex w-full overflow-hidden rounded-full" style={{ height, background: C.track }} role="img" aria-label={order.filter((k) => mix[k]).map((k) => `${k} ${mix[k]}`).join(", ")}>
      {total > 0 && order.filter((k) => mix[k]).map((k) => (
        <motion.div key={k} title={`${k} ${mix[k]}`} initial={still ? false : { scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.5 }}
          style={{ background: STANCE_COLOR[k], width: `${(mix[k] / total) * 100}%`, transformOrigin: "left" }} className="h-full border-r border-black/30 last:border-r-0" />
      ))}
    </div>
  );
}

/** Radar of axes in [0, 1] (a hexagon for six). A missing value is drawn at the centre, dashed. */
export function RegimeRadar({ axes, size = 220, color = C.cyan }: { axes: { key: string; label: string; value: number | null }[]; size?: number; color?: string }) {
  const n = axes.length, cx = 110, cy = 104, R = 72;
  const at = (i: number, r: number) => { const a = (-90 + (360 / n) * i) * (Math.PI / 180); return [cx + R * r * Math.cos(a), cy + R * r * Math.sin(a)] as const; };
  const ring = (r: number) => axes.map((_, i) => at(i, r).join(",")).join(" ");
  const shape = axes.map((a, i) => at(i, a.value ?? 0).join(",")).join(" ");
  return (
    <svg viewBox="-34 0 288 214" width="100%" style={{ maxWidth: size + 60 }} role="img" aria-label={axes.map((a) => `${a.label} ${a.value ?? "n/a"}`).join(", ")}>
      {[0.25, 0.5, 0.75, 1].map((r) => <polygon key={r} points={ring(r)} fill="none" stroke={C.track} strokeWidth={r === 1 ? 1.4 : 1} />)}
      {axes.map((_, i) => { const [x, y] = at(i, 1); return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke={C.track} />; })}
      <motion.polygon initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.5 }} style={{ transformOrigin: `${cx}px ${cy}px` }}
        points={shape} fill={color} fillOpacity={0.2} stroke={color} strokeWidth={1.8} />
      {axes.map((a, i) => { const [x, y] = at(i, a.value ?? 0); return <circle key={a.key} cx={x} cy={y} r={2.6} fill={a.value == null ? "transparent" : color} stroke={color} strokeDasharray={a.value == null ? "1.5 1.5" : undefined} />; })}
      {axes.map((a, i) => {
        const [x, y] = at(i, 1.2);
        const anchor = Math.abs(x - cx) < 6 ? "middle" : x > cx ? "start" : "end";
        return (
          <text key={a.key} x={x} y={y + 3} textAnchor={anchor} fontSize="8.5" fill={T.fg2}>
            {a.label}<tspan className="mono" fill={a.value == null ? C.muted : C.text}>{a.value == null ? " –" : ` ${Math.round(a.value * 100)}`}</tspan>
          </text>
        );
      })}
    </svg>
  );
}
