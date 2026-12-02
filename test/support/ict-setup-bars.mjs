// Test support (ICT setup layer, src/ict-setup.mjs): a timestamped 15m series with one textbook ICT setup, scaled to a
// price and a unit (the AMD tests' MANIP shape: the capture's price and ATR(1H) / 8), ending at a given 15m close. A range
// whose wave lows are equal (an EQL pool), a sell-side sweep of them that closes back, a displacement candle that breaks
// the range's internal high (the MSS) and leaves a fair value gap, a continuation, then the retrace into the gap.
// `stage` cuts the series: "swept", "displaced" (a displacement below the range high: no MSS yet), "mss", "continued", "retrace" (the full series), or extends it: "invalidated" (a
// close below the sweep low), "expired" (no retrace for 17 bars). `dir` -1 mirrors it (a bearish setup).
const M15 = 15 * 60_000;
const r = (x) => Math.round(x * 1000) / 1000;

export function ictSetupBars({ price, unit, close, dir = 1, stage = "retrace", anchor = "last" } = {}) {
  const raw = [];
  const p = (i) => 3 * Math.sin((2 * Math.PI * i) / 8);
  for (let i = 1; i <= 48; i += 1) {
    const o = p(i - 1), c = p(i);
    raw.push([o, Math.max(o, c) + 0.3, Math.min(o, c) - 0.3, c]);
  }
  raw.push([-1, -0.5, -5, -1.5]); // the sweep of the equal lows, closed back above them
  const swept = raw.length;
  raw.push([-1.5, 5.2, -1.7, 5]); // the displacement candle: the MSS
  const mss = raw.length;
  raw.push([5, 6, 4.2, 5.8]); // the bar that leaves the fair value gap
  raw.push([5.8, 7, 5.5, 6.5]); // the continuation
  const continued = raw.length;
  raw.push([6.5, 6.6, 3.8, 4.2]); // the retrace into the gap
  let rows = stage === "swept" ? raw.slice(0, swept) : stage === "mss" ? raw.slice(0, mss) : stage === "continued" ? raw.slice(0, continued) : raw;
  if (stage === "displaced") rows = [...raw.slice(0, swept), [-1.5, 2.6, -1.7, 2.5]]; // a displacement that breaks no structure yet
  if (stage === "invalidated") rows = [...raw, [4.2, 4.3, -6.5, -6]];
  if (stage === "expired") rows = [...raw.slice(0, continued), ...Array.from({ length: 17 }, () => [6.5, 7.2, 6.2, 6.8])];
  const mirrored = dir < 0 ? rows.map(([o, h, l, c]) => [-o, -l, -h, -c]) : rows;
  const lastC = mirrored.at(-1)[3];
  const shift = anchor === "last" ? -lastC : 0;
  const end = Date.parse(close);
  const n = mirrored.length;
  return mirrored.map(([o, h, l, c], i) => {
    const ct = end - (n - 1 - i) * M15;
    return { open_time: new Date(ct - M15).toISOString(), close_time: new Date(ct).toISOString(), open: r(price + (o + shift) * unit), high: r(price + (h + shift) * unit), low: r(price + (l + shift) * unit), close: r(price + (c + shift) * unit), volume: 1000 };
  });
}
