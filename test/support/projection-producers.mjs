// F4 (#932): the real producers' output for the price projection's target sources, each producer called on fixture bars
// (the same paths its own tests use), never a hand-made object. Synthetic prices only.
import { analyzeAmd } from "../../src/amd-analyzer.mjs";
import { detectHarmonicPatterns } from "../../src/harmonic-patterns.mjs";
import { detectPatterns } from "../../src/chart-patterns.mjs";
import { buildChartPlane } from "../../local-engines/producer/src/chart-plane.mjs";
import { path } from "./pattern-fixtures.mjs";

const M15_MS = 15 * 60_000, H1_MS = 3_600_000;
const barAt = (t0, ms) => (idx, o, h, l, c) => ({ open_time: new Date(t0 + idx * ms).toISOString(), open: o, high: h, low: l, close: c });

/** analyzeAmd on test/amd-analyzer.test.mjs's bullish distribution (accumulation box, down sweep + reclaim, MSS + FVG). */
export function amdBullishDistribution() {
  const bar = barAt(Date.parse("2026-11-16T00:00:00Z"), M15_MS);
  const base = 2650;
  const box = Array.from({ length: 40 }, (_, i) => {
    if (i === 36) return bar(i, base - 0.5, base + 2.3, base - 1.2, base + 0.5);
    if (i === 37) return bar(i, base + 0.5, base + 1.2, base - 2.3, base - 0.5);
    return i % 2 === 0 ? bar(i, base - 0.5, base + 2.0, base - 1.5, base + 0.5) : bar(i, base + 0.5, base + 1.5, base - 2.0, base - 0.5);
  });
  const bars = [...box, bar(40, 2649.0, 2649.2, 2645.5, 2648.8), bar(41, 2649.0, 2653.0, 2649.0, 2652.8), bar(42, 2652.8, 2654.0, 2650.5, 2653.6)];
  return { bars, amd: analyzeAmd(bars, { atr15: 4.0, atr1h: 8.0, htfBias: "BULLISH", corroboration: { gmi_absorption: 1 } }) };
}
/** analyzeAmd on a tight box alone (ACCUMULATION: no draw, no bias). */
export function amdAccumulation() {
  return analyzeAmd(amdBullishDistribution().bars.slice(0, 40), { atr15: 4.0, atr1h: 8.0 });
}

/** detectHarmonicPatterns on test/harmonic-patterns.test.mjs's bullish Gartley: PRZ_PROJECTED, REVERSAL_CONFIRMED, or INVALIDATED. */
export function harmonicGartley({ confirmed = false, invalidated = false } = {}) {
  const bar = barAt(Date.parse("2026-11-10T00:00:00Z"), H1_MS);
  const anchors = [[0, 2640], [6, 2600], [14, 2700], [21, 2638.2], [28, 2680], [32, 2655]];
  const out = [];
  for (let s = 0; s < anchors.length - 1; s += 1) {
    const [i0, p0] = anchors[s], [i1, p1] = anchors[s + 1];
    for (let k = 0; k < i1 - i0; k += 1) {
      const idx = i0 + k, cur = p0 + ((p1 - p0) * k) / (i1 - i0), nxt = p0 + ((p1 - p0) * (k + 1)) / (i1 - i0);
      out.push(bar(idx, cur, Math.max(cur, nxt) + (k ? 0.2 : 0), Math.min(cur, nxt) - (k ? 0.2 : 0), nxt));
    }
  }
  out.push(bar(32, 2654.9, 2655.1, 2654.9, 2655));
  out[6] = bar(6, 2602, 2603, 2600, 2601); out[14] = bar(14, 2697, 2700, 2696, 2699);
  out[21] = bar(21, 2640, 2641, 2638.2, 2639); out[28] = bar(28, 2678, 2680, 2677, 2679);
  const approach = [...out, ...Array.from({ length: 8 }, (_, k) => bar(33 + k, 2652 - k * 2, 2653 - k * 2, 2650 - k * 2, 2651 - k * 2))];
  const touched = [...approach, bar(41, 2632, 2633, 2621.0, 2622.0)];
  // invalidated: closes below X (2600) after the PRZ touch, the Gartley's invalidation.
  const bars = invalidated ? [...touched, bar(42, 2620, 2621, 2590, 2592), bar(43, 2592, 2594, 2585, 2588)]
    : confirmed ? [...touched, bar(42, 2622.0, 2638.0, 2620.5, 2636.0)] : approach;
  return detectHarmonicPatterns(bars, { timeframe: "H1", atr: 8, scales: [2] });
}

/** detectPatterns on test/chart-patterns.test.mjs C3's double top: forming, then broken down (confirmed, target 75.1). */
export function doubleTop({ broken = true } = {}) {
  const base = [[0, 70], [8, 86], [11, 100], [14, 88], [17, 100]];
  return detectPatterns(path([...base, ...(broken ? [[20, 88], [22, 84]] : [[20, 90], [21, 90]])]), { max: 12 });
}

/** buildChartPlane on a steadily rising 15m series (its TVA channel slopes up). */
export function risingPlane({ n = 400, step = 0.3 } = {}) {
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const bars = Array.from({ length: n }, (_, i) => {
    const c = 2600 + i * step + Math.sin(i / 7) * 3;
    return { open_time: new Date(t0 + i * M15_MS).toISOString(), close_time: new Date(t0 + (i + 1) * M15_MS).toISOString(), open: c - 0.2, high: c + 1, low: c - 1, close: c, volume: 100 + (i % 10) };
  });
  return { bars, plane: buildChartPlane({ timeframes: {} }, { chart: "M15", chartBars: bars }) };
}
