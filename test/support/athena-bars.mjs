// Athena (Nexus Local, RFC #1064): a deterministic synthetic market for the parity fixtures. No real price: an integer
// LCG drives 1m bars with a daily break (21:00 to 22:00 UTC), a weekend (Friday 21:00 to Sunday 22:00 UTC) and trend
// regimes of a few days each, so that all four trend readings (daily, 4H, 1H, 15m) line up now and then. The same bars
// feed the local engine (the fixture export) and the port (the parity test); `athenaBarsHash` pins the input.
import { createHash } from "node:crypto";

const MIN = 60_000, H = 3_600_000;
export const ATHENA_FIXTURE_GEN = Object.freeze({ seed: 2026, days: 84, start: Date.UTC(2026, 8, 6, 22, 0, 0), base: 3000 });

/** The market is open at minute `t` (ms, UTC): not in the daily break, not over the weekend. */
export function marketOpen(t) {
  const d = new Date(t), dow = d.getUTCDay(), h = d.getUTCHours();
  if (h === 21) return false; // the daily break
  if (dow === 6) return false; // Saturday
  if (dow === 5 && h >= 22) return false; // Friday after the close
  if (dow === 0 && h < 22) return false; // Sunday before the open
  return true;
}

/** Pure: the 1m bars { open_ms, close_ms, open, high, low, close } of the synthetic market. `open`: the calendar (the
 * fixture's fixed 21:00 UTC break by default; the gap tests pass gold's own, src/market-hours.mjs). */
export function athenaMinuteBars({ seed = ATHENA_FIXTURE_GEN.seed, days = ATHENA_FIXTURE_GEN.days, start = ATHENA_FIXTURE_GEN.start, base = ATHENA_FIXTURE_GEN.base, open = marketOpen } = {}) {
  let s = seed >>> 0;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; // [0, 1)
  const c2 = (v) => Math.round(v * 100) / 100;
  const out = [];
  let px = base, drift = 0, regimeLeft = 0;
  const end = start + days * 24 * H;
  for (let t = start; t < end; t += MIN) {
    if (!open(t)) continue;
    if (regimeLeft <= 0) {
      // a new regime: up, down or flat, for half a day to 4 trading days of minutes
      const k = rnd();
      drift = k < 0.3 ? 0.006 + rnd() * 0.022 : k < 0.6 ? -(0.006 + rnd() * 0.022) : (rnd() - 0.5) * 0.008;
      regimeLeft = Math.floor((0.5 + rnd() * 3.5) * 1380);
    }
    regimeLeft -= 1;
    const o = px;
    const c = c2(o + drift + (rnd() - 0.5) * 1.6);
    const hi = c2(Math.max(o, c) + rnd() * 0.6), lo = c2(Math.min(o, c) - rnd() * 0.6);
    out.push({ open_ms: t, close_ms: t + MIN, open: o, high: hi, low: lo, close: c });
    px = c;
  }
  return out;
}

/** Pure: bars of `ms` grouped from 1m bars on UTC multiples of `ms` (a group is closed at open + ms). */
export function groupBars(m1, ms) {
  const out = [];
  for (const b of m1) {
    const k = Math.floor(b.open_ms / ms) * ms, g = out.at(-1);
    if (g && g.open_ms === k) { g.high = Math.max(g.high, b.high); g.low = Math.min(g.low, b.low); g.close = b.close; }
    else out.push({ open_ms: k, close_ms: k + ms, open: b.open, high: b.high, low: b.low, close: b.close });
  }
  return out;
}

/** Pure: the fixture's series: 1m, 5m, 15m, 1H, 4H. */
export function athenaFixtureSeries(gen = ATHENA_FIXTURE_GEN) {
  const m1 = athenaMinuteBars(gen);
  return { m1, m5: groupBars(m1, 5 * MIN), m15: groupBars(m1, 15 * MIN), h1: groupBars(m1, H), h4: groupBars(m1, 4 * H) };
}

/** sha256 of the 1m bars (open_ms, open, high, low, close), so a fixture names the exact input it was made from. */
export function athenaBarsHash(m1) {
  const h = createHash("sha256");
  for (const b of m1) h.update(`${b.open_ms},${b.open},${b.high},${b.low},${b.close};`);
  return h.digest("hex");
}
