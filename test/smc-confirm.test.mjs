import test from "node:test";
import assert from "node:assert/strict";
import { smcConfirm5m, smcConfirmMode, SMC_CONFIRM_RULE, SMC_CONFIRM_VERSION } from "../src/smc-confirm.mjs";

const M5 = 300_000;
const T0 = Date.parse("2026-12-01T00:00:00.000Z");
/** A seeded zigzag of closed 5m bars (a swing every 6 bars, amplitude 2), then the given closes appended. */
function series(count = 120, tail = []) {
  const bars = [];
  let price = 100;
  for (let i = 0; i < count + tail.length; i += 1) {
    const open = price;
    const close = i < count ? 100 + 2 * Math.sin((i * Math.PI) / 6) : tail[i - count];
    bars.push({ open_time: new Date(T0 + i * M5).toISOString(), close_time: new Date(T0 + (i + 1) * M5).toISOString(), open, high: Math.max(open, close) + 0.1, low: Math.min(open, close) - 0.1, close });
    price = close;
  }
  return bars;
}
const closeOf = (bars, i) => Date.parse(bars[i].close_time);

test("SMC-CF-1 the mode reads off unless record or on", () => {
  assert.equal(smcConfirmMode({}), "off");
  assert.equal(smcConfirmMode({ SMC_CONFIRM_MODE: " ON " }), "on");
  assert.equal(smcConfirmMode({ SMC_CONFIRM_MODE: "record" }), "record");
  assert.equal(smcConfirmMode({ SMC_CONFIRM_MODE: "yes" }), "off");
});

test("SMC-CF-2 a break in the side's direction within 3 closed bars confirms; the other side does not", () => {
  const base = series(120);
  const T = closeOf(base, 119);
  // A strong rally after T: closes far above every recent swing high.
  const bars = series(120, [103, 106, 108]);
  const buy = smcConfirm5m(bars, { closeMs: T, side: "BUY", now: closeOf(bars, 122) + 1000 });
  assert.equal(buy.schema, SMC_CONFIRM_VERSION);
  assert.equal(buy.status, "confirmed");
  assert.ok(["BOS", "CHoCH", "CHoCH+"].includes(buy.kind));
  assert.ok(buy.at_ms > T && buy.at_ms <= T + 3 * M5);
  const sell = smcConfirm5m(bars, { closeMs: T, side: "SELL", now: closeOf(bars, 122) + 1000 });
  assert.equal(sell.status, "missing", "3 bars closed and no bearish break");
});

test("SMC-CF-3 waiting while the window is open, unread when the feed stops or is short; only closed bars count", () => {
  const bars = series(120, [100.2]);
  const T = closeOf(bars, 119);
  const w = smcConfirm5m(bars, { closeMs: T, side: "BUY", now: closeOf(bars, 120) + 1000 });
  assert.equal(w.status, "waiting");
  assert.equal(w.bars_after, 1);
  // The same bars read 20 minutes later with nothing new: the feed stopped, never "waiting".
  assert.equal(smcConfirm5m(bars, { closeMs: T, side: "BUY", now: closeOf(bars, 120) + 20 * 60_000 }).status, "unread");
  assert.equal(smcConfirm5m(bars.slice(0, 30), { closeMs: closeOf(bars, 29), side: "BUY", now: closeOf(bars, 29) }).status, "unread", "fewer than minBars");
  assert.equal(smcConfirm5m(bars, { closeMs: T, side: "WAIT" }).status, "unread", "no side");
  // A bar not yet closed at `now` is not read: a rally in a forming bar cannot confirm.
  const forming = series(120, [108]);
  assert.notEqual(smcConfirm5m(forming, { closeMs: T, side: "BUY", now: closeOf(forming, 120) - 1000 }).status, "confirmed");
});

test("SMC-CF-4 point-in-time: the reading at a time never changes when later bars are added", () => {
  const bars = series(120, [103, 106, 108, 104, 99, 95]);
  const T = closeOf(bars, 119);
  for (const k of [120, 121, 122]) {
    const now = closeOf(bars, k) + 1000;
    assert.deepEqual(smcConfirm5m(bars.slice(0, k + 1), { closeMs: T, side: "BUY", now }), smcConfirm5m(bars, { closeMs: T, side: "BUY", now }));
  }
  assert.equal(SMC_CONFIRM_RULE.n, 3);
  assert.equal(SMC_CONFIRM_RULE.tier, "internal");
});

test("SMC-CF-PIN the tiers' k is pinned by value to SMC_V1 (internal 2, swing 5), not read from the live defaults", async () => {
  const { SMC_CONFIRM_TIER_K } = await import("../src/smc-confirm.mjs");
  assert.deepEqual({ ...SMC_CONFIRM_TIER_K }, { internal: 2, swing: 5 });
  assert.equal(SMC_CONFIRM_RULE.tier, "internal");
});

test("SMC-CF-PARTIAL a partial 5m bar in the window is no evidence: unread, never confirmed or missing (Codex on #794)", () => {
  const bars = series(120, [103, 106, 108]);
  const T = closeOf(bars, 119), now = closeOf(bars, 122) + 1000;
  assert.equal(smcConfirm5m(bars, { closeMs: T, side: "BUY", now }).status, "confirmed");
  const thin = bars.map((b, i) => (i === 121 ? { ...b, partial: true, coverage: 0.4 } : b));
  assert.equal(smcConfirm5m(thin, { closeMs: T, side: "BUY", now }).status, "unread");
  assert.equal(smcConfirm5m(thin, { closeMs: T, side: "SELL", now }).status, "unread", "nor missing");
  const before = bars.map((b, i) => (i === 100 ? { ...b, partial: true } : b));
  assert.equal(smcConfirm5m(before, { closeMs: T, side: "BUY", now }).status, "confirmed", "a partial bar before the close is not in the window");
  assert.equal(smcConfirm5m(thin, { closeMs: T, side: "SELL", now: closeOf(bars, 120) + 1000 }).status, "waiting", "the partial bar not yet closed at now: not read");
});

test("SMC-CF-GAP a gap in the window is unread, never missing; full coverage without a break stays missing (Codex on #794)", () => {
  const flat = series(120, [100.1, 100.2, 100.1, 100.15]);
  const T = closeOf(flat, 119), now = closeOf(flat, 123) + 1000;
  assert.equal(smcConfirm5m(flat, { closeMs: T, side: "SELL", now }).status, "missing");
  const gap = flat.filter((_, i) => i !== 120 && i !== 121);
  const r = smcConfirm5m(gap, { closeMs: T, side: "SELL", now });
  assert.deepEqual([r.status, r.bars_after], ["unread", 1]);
});
