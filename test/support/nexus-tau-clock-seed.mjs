// Intelligence › Activity Clock (owner 2026-12-12): the page's fixtures (test/fixtures/nexus-tau-clock/*.json) are this
// seed's bodies of GET /api/tau-clock, written to the tau session's contract cryptophys.tau-clock-view.v1 (relayed
// 2026-12-12) before the AI Worker's view exists. Deterministic: a fixed clock, a fixed seasonal profile and a seeded
// generator, so the files never drift from the seed:
//   tau-clock.json               TAU_CLOCK_MODE "record", baseline sufficient (18 days): the trading day from the
//                                22:00 UTC roll to 14:00 UTC (64 closed 15m bars, one without volume), the last 24 h of
//                                15- and 60-minute tau bars with their spread, a 24-row ledger (the oldest witness of
//                                the oldest rows older than the series) and the study's evidence;
//   tau-clock-off.json           "off": setup and evidence only (day, tau_bars and unequal null, no ledger row; the
//                                setup's venue_ok, baseline and baseline_days null: off reads nothing);
//   tau-clock-baseline.json      "record" with 3 baseline days (insufficient): rates null, reason no_baseline;
//   tau-clock-mixed.json         "record" with the latest closed bar not from the feed venue: venue_ok false, the
//                                newest bars' rates null, reason mixed_source; the newest stamp has no bar of its own
//                                (reason no_bar) and no witness;
//   tau-clock-intel-off.json, tau-clock-error.json  the contract's 404 (INTEL_VIEWS off) and 500 bodies.
// test/nexus-tau-clock-page.test.mjs checks each file against this seed, byte for byte. Regenerate them with
//   node test/support/nexus-tau-clock-seed.mjs --write
// No price anywhere: rates, shares, minutes and counts only.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SCHEMA = "cryptophys.tau-clock-view.v1";
/** The view's clock: just after the 14:00 UTC bar closed. */
export const NOW = Date.parse("2026-12-11T14:00:03.000Z");
/** The day roll: the trading day 2026-12-11 opened at 22:00 UTC the day before. */
export const ROLL = Date.parse("2026-12-10T22:00:00.000Z");
export const INTEL_OFF_BODY = { status: "not_found", reason: "intel_views_off" };
export const ERROR_BODY = { status: "error", error: "tau_clock_unavailable" };
export const FILES = {
  "tau-clock.json": "record",
  "tau-clock-off.json": "off",
  "tau-clock-baseline.json": "baseline",
  "tau-clock-mixed.json": "mixed",
  "tau-clock-intel-off.json": "intelOff",
  "tau-clock-error.json": "error"
};
const SLOT_MS = 15 * 60_000;
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const iso = (ms) => new Date(ms).toISOString();

/** mulberry32: the same sequence on every run. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 96 shares, slot 0 = 00:00-00:15 UTC: a quiet Asian night, the London open (07:00) and the New York open (13:30). */
export function profileOf() {
  const bump = (slot, at, width, h) => h * Math.exp(-(((slot - at) / width) ** 2));
  const raw = Array.from({ length: 96 }, (_, s) => 0.45 + bump(s, 28, 6, 0.9) + bump(s, 54, 5, 1.4) + bump(s, 62, 8, 0.6) - bump(s, 86, 4, 0.3));
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((x) => Math.round((x / sum) * 1e6) / 1e6);
}

const SETUP = (mode, over = {}) => ({
  switch: "TAU_CLOCK_MODE", mode, venue: "mt5", venue_ok: true, slot_minutes: 15, day_roll_utc: "22:00", tau_bar_sizes: [15, 60],
  baseline: "sufficient", baseline_days: 18, baseline_days_min: 5, baseline_days_max: 20, ...over
});

const EVIDENCE = {
  source: "scripts/studies/tau-clock",
  note: "Offline study on MT5 M1 bars of the feed venue. Record-only: no decision reads the clock.",
  runs: [
    { id: "v3", label: "52 trading days", trading_days: 52, verdict: "not_shown", pre_registered: true },
    { id: "v4-before", label: "before 2026-11-30", trading_days: 42, verdict: "tau_better+live_info", pre_registered: false },
    { id: "v4-after", label: "from 2026-11-30", trading_days: 10, verdict: "not_shown", pre_registered: false }
  ],
  scales: [
    { scale: 5, kurtosis: { clock: 11.06, tau: 11.21 }, abs_r_lag1: { clock: 0.257, tau: 0.103 }, rv_cv: { clock: 2.94, tau: 2.77 } },
    { scale: 15, kurtosis: { clock: 7.99, tau: 5.92 }, abs_r_lag1: { clock: 0.253, tau: 0.135 }, rv_cv: { clock: 2.15, tau: 1.77 } },
    { scale: 60, kurtosis: { clock: 4.86, tau: 2.46 }, abs_r_lag1: { clock: 0.156, tau: 0.058 }, rv_cv: { clock: 1.46, tau: 1.12 } }
  ],
  clock_rate_partial_spearman: { value: 0.167, pairs: 4659 },
  directional_change_length_cv: { minutes: [1.04, 1.13], tau: [0.87, 0.89] },
  hour_takes_minutes: { p5: 25, p50: 53, p95: 111, min: 19, max: 176 }
};

/** The day's closed 15m bars from the roll to NOW. `rateOf(i, slot)` gives each bar's rate, or [null, reason]. */
function dayOf(profile, rateOf) {
  const bars = [];
  let cumTau = 0;
  for (let close = ROLL + SLOT_MS, i = 0; close <= NOW; close += SLOT_MS, i++) {
    const slot = Math.floor(((close - SLOT_MS) % 86_400_000) / SLOT_MS);
    const got = rateOf(i, slot);
    const rate = Array.isArray(got) ? null : got;
    const reason = Array.isArray(got) ? got[1] : null;
    const tau = rate == null ? null : r1(15 * rate * profile[slot] * 96);
    if (tau != null) cumTau = r1(cumTau + tau);
    bars.push({ t: iso(close), slot, rate, tau_min: tau, cum_tau_min: cumTau, cum_clock_min: (i + 1) * 15, reason });
  }
  return { trading_day: "2026-12-11", profile, bars };
}

/** Tau bars of the last 24 h, newest last, ending at 13:41 UTC: clock minutes per bar that sum to about a day. */
function tauBarsOf(size, rand) {
  const out = [];
  let end = Date.parse("2026-12-11T13:41:00.000Z");
  let used = 0;
  while (used < 1440) {
    const m = Math.max(Math.round(size * 0.3), Math.round(size * (0.35 + rand() * 1.6) * (rand() < 0.08 ? 2.2 : 1)));
    out.push({ end: iso(end), minutes: m });
    used += m;
    end -= m * 60_000;
  }
  return out.reverse();
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
function unequalOf(bars) {
  const s = bars.map((b) => b.minutes).sort((a, b) => a - b);
  return { count: s.length, min: s[0], p5: pct(s, 0.05), p50: pct(s, 0.5), p95: pct(s, 0.95), max: s[s.length - 1] };
}

/** The ledger: one stamp per 15m decision, newest first, from the day's bars. */
function ledgerOf(day, rows, baseline) {
  const picked = day.bars.slice(-rows).reverse();
  const cum = (t) => day.bars.find((b) => b.t === t)?.cum_tau_min ?? 0;
  return {
    limit: 96,
    rows: picked.map((b, i) => {
      const at = Date.parse(b.t);
      const ageTau = (mins) => {
        const from = at - mins * 60_000;
        if (from < ROLL) return null;
        const prior = day.bars.filter((x) => Date.parse(x.t) <= from).pop();
        return r1(cum(b.t) - (prior?.cum_tau_min ?? 0));
      };
      const h1 = 15 + ((i * 7) % 45), h4 = 60 + ((i * 29) % 180), d1 = 300 + i * 15;
      return {
        decision_key: `d15:${at - SLOT_MS}`, bar_close: b.t, slot: b.slot, rate: b.rate, tau_min: b.tau_min, cum_tau_min: b.cum_tau_min,
        baseline: baseline.baseline, baseline_days: baseline.baseline_days, reason: b.reason,
        witnesses: [
          { key: "H1", age_min: h1, age_tau_min: ageTau(h1) },
          { key: "H4", age_min: h4, age_tau_min: ageTau(h4) },
          { key: "D1", age_min: d1, age_tau_min: ageTau(d1) }
        ]
      };
    })
  };
}

const head = (mode, setup) => ({ status: "ok", schema: SCHEMA, mode, record_only: true, symbol: "OANDA:XAUUSD", generated_at: iso(NOW), setup });

export function seedTauClock() {
  const profile = profileOf();
  const rand = rng(20261212);
  const rates = Array.from({ length: 64 }, () => r2(0.55 + rand() * 1.15));
  const recordSetup = SETUP("record");
  const day = dayOf(profile, (i) => (i === 21 ? [null, "no_volume"] : rates[i]));
  const tr = rng(7);
  const tauBars = { "15": tauBarsOf(15, tr), "60": tauBarsOf(60, tr) };
  const record = { ...head("record", recordSetup), day, tau_bars: tauBars, unequal: { "15": unequalOf(tauBars["15"]), "60": unequalOf(tauBars["60"]) }, ledger: ledgerOf(day, 24, recordSetup), evidence: EVIDENCE };

  // PR #1004: off reads nothing, so venue_ok, baseline and baseline_days are null.
  const offSetup = SETUP("off", { venue_ok: null, baseline: null, baseline_days: null });
  const off = { ...head("off", offSetup), day: null, tau_bars: null, unequal: null, ledger: { limit: 96, rows: [] }, evidence: EVIDENCE };

  const thinSetup = SETUP("record", { baseline: "insufficient", baseline_days: 3 });
  const thinDay = dayOf(profile, () => [null, "no_baseline"]);
  const baseline = { ...head("record", thinSetup), day: thinDay, tau_bars: tauBars, unequal: record.unequal, ledger: ledgerOf(thinDay, 6, thinSetup), evidence: EVIDENCE };

  const mixedSetup = SETUP("record", { venue_ok: false });
  const mixedDay = dayOf(profile, (i) => (i >= 60 ? [null, "mixed_source"] : rates[i]));
  const mixed = { ...head("record", mixedSetup), day: mixedDay, tau_bars: tauBars, unequal: record.unequal, ledger: ledgerOf(mixedDay, 8, mixedSetup), evidence: EVIDENCE };

  // PR #1004: a decision with no 15m bar of its own (reason no_bar) and no witness card carrying a time.
  mixed.ledger.rows[0] = { ...mixed.ledger.rows[0], rate: null, tau_min: null, cum_tau_min: null, reason: "no_bar", witnesses: [] };
  return { record, off, baseline, mixed, intelOff: INTEL_OFF_BODY, error: ERROR_BODY };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv.includes("--write")) {
  const dir = fileURLToPath(new URL("../fixtures/nexus-tau-clock/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  const seed = seedTauClock();
  for (const [name, key] of Object.entries(FILES)) writeFileSync(`${dir}${name}`, `${JSON.stringify(seed[key], null, 2)}\n`);
  console.log(`wrote ${Object.keys(FILES).length} files to ${dir}`);
}
