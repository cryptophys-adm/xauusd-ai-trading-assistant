// Prophet R38's Hull MA as Pine's ta.hma: both lengths floored (owner 2026-12-16 via the orchestrator, "OK, fix both",
// item 10 (E); the orchestrator's TradingView probe matched ta.hma(close, 13) to wma(2 * wma(6) - wma(13), 3) on 11,035
// of 11,035 bars, and ta.hma(close, 9) to half 4, root 3). Synthetic values only.
import test from "node:test";
import assert from "node:assert/strict";
import { hmaLengths, hmaSeries } from "../local-engines/prophet-r38/src/core.mjs";

// An independent WMA (Pine ta.wma: weights 1..n, the newest heaviest), null until the window is full or holds a null.
const wma = (src, n) => src.map((_, end) => {
  if (end + 1 < n) return null;
  const w = src.slice(end - n + 1, end + 1);
  if (w.some((x) => typeof x !== "number")) return null;
  return w.reduce((s, x, i) => s + x * (i + 1), 0) / (n * (n + 1) / 2);
});

test("HF-1 the lengths: floor(n / 2) and floor(sqrt(n)), as the probe found; 13 is the length that changes", () => {
  assert.deepEqual(hmaLengths(13), { half: 6, root: 3 }, "round(sqrt(13)) was 4");
  assert.deepEqual(hmaLengths(9), { half: 4, root: 3 });
  // The oscillator's other lengths at smooth_len 6 (6, 12, 26, 9) have the same root either way.
  for (const n of [6, 12, 26, 9]) assert.equal(hmaLengths(n).root, Math.round(Math.sqrt(n)), String(n));
  assert.deepEqual(hmaLengths(1), { half: 1, root: 1 });
  assert.deepEqual(hmaLengths(2), { half: 1, root: 1 });
});

test("HF-2 hmaSeries(13) is wma(2 * wma(6) - wma(13), 3) on every bar", () => {
  let s = 11;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const src = Array.from({ length: 400 }, (_, i) => Math.sin(i / 9) * 3 + (rnd() - 0.5));
  const a = wma(src, 6), b = wma(src, 13);
  const expected = wma(src.map((_, i) => (a[i] === null || b[i] === null ? null : 2 * a[i] - b[i])), 3);
  const got = hmaSeries(src, 13);
  assert.equal(got.length, src.length);
  for (let i = 0; i < src.length; i++) {
    if (expected[i] === null) assert.equal(got[i], null, `${i}: warm-up`);
    else assert.ok(Math.abs(got[i] - expected[i]) < 1e-12, `${i}`);
  }
  assert.equal(got.findIndex((x) => x !== null), 12 + 2, "first value after 13 + 3 - 1 bars");
  // The previous root (4) gives a different series: the test would catch a return to round().
  const four = wma(src.map((_, i) => (a[i] === null || b[i] === null ? null : 2 * a[i] - b[i])), 4);
  assert.ok(got.some((x, i) => x !== null && four[i] !== null && Math.abs(x - four[i]) > 1e-9));
});

test("HF-3 a missing value: a null anywhere in a window gives null (Pine says na is ignored; kept, an open question)", () => {
  const src = Array.from({ length: 60 }, (_, i) => i % 7);
  src[30] = null;
  const got = hmaSeries(src, 13);
  assert.equal(got[30], null);
  assert.equal(got[44], null, "13 + 3 - 1 bars after the gap: still inside a window");
  assert.notEqual(got[45], null, "past the windows: back");
});
