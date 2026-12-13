// Activity clock (tau), record-only (owner 2026-12-12, relayed by the Orchestrator: its own menu under Intelligence
// with Visualisation, Setup and Record; no behaviour change). The offline study is scripts/studies/tau-clock.
//
// tau is activity time: the feed's tick volume, counted in "activity minutes" (a bar's tick volume divided by the mean
// tick volume per clock minute over the baseline days), so 60 tau minutes are one hour of average activity. The clock
// rate of a 15m bar is its tick volume over the seasonal expectation for its UTC slot.
//
// TAU_CLOCK_MODE "off" (the code default): nothing is computed, read or stamped. "record": each 15m decision carries
// one stamp, `tau_clock` (the bar's slot, clock rate, tau and cumulative tau since the 22:00 UTC day roll, and each
// witness's age in minutes and in tau), and GET /api/tau-clock shows the clock, the setup and the stamps. There is no
// "on": no decision, guardrail, council, Omega, EA or mode-selector path reads the stamp or this module's readings
// (test TAUC-7 holds the readers to this file, the stamp line and the view route).
//
// Price-free: tick volume enters, only rates, shares and minutes leave. Volume counts only from the feed's venue
// (TAU_FEED_SRC, equal to MT5_FEED_SRC of src/smc-structure.mjs): a bar from another source has no rate ("mixed_source"). The view makes zero
// writes and no DDL; its one D1 statement is a SELECT on engine_decisions.


export const TAU_CLOCK_VIEW_SCHEMA = "cryptophys.tau-clock-view.v1";
export const TAU_CLOCK_MODES = Object.freeze(["off", "record"]);
export const TAU_SLOT_MINUTES = 15;
export const TAU_BAR_SIZES = Object.freeze([15, 60]);
export const TAU_BASELINE_DAYS_MIN = 5;
export const TAU_BASELINE_DAYS_MAX = 20;
export const TAU_LEDGER_LIMIT = 96;
export const TAU_FEED_VENUE = "mt5";
/** The feed venue's bar sources: the same set as MT5_FEED_SRC (src/smc-structure.mjs); test TAUC-2 holds the two equal. */
export const TAU_FEED_SRC = Object.freeze(new Set(["mt5", "mt5-feed"]));

const SYMBOL = "OANDA:XAUUSD";
const SERIES_15M = `market-data:v2:series:${SYMBOL}|15m`;
const SERIES_1M = `market-data:v2:series:${SYMBOL}|1m`;
const MIN = 60_000, SLOT_MS = TAU_SLOT_MINUTES * MIN, DAY_MS = 86_400_000;
const ROLL_SHIFT_MS = 2 * 3_600_000; // the trading day rolls at 22:00 UTC
const SLOTS = DAY_MS / SLOT_MS;
const DAY_MIN_BARS = 48; // a baseline day needs at least half its slots
const M1_MAX_GAP = 5;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const round = (v, d) => (finite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const iso = (ms) => new Date(ms).toISOString();

/** The switch: "record" or "off" (anything else, and unset, is "off"). The switch's one reader. */
export function tauClockMode(env) {
  return String(env?.TAU_CLOCK_MODE ?? "off").trim().toLowerCase() === "record" ? "record" : "off";
}

/** The trading day's index (days since the epoch, rolled at 22:00 UTC) of a time. */
export const tauDayIndex = (ms) => Math.floor((ms + ROLL_SHIFT_MS) / DAY_MS);
/** The UTC 15-minute slot (0..95) of a time. */
export const tauSlot = (ms) => Math.floor((((ms % DAY_MS) + DAY_MS) % DAY_MS) / SLOT_MS);

/**
 * Pure: the series' closed bars as { t (open, ms), v (tick volume or null), ok (from the feed venue, with volume) },
 * oldest first, one per open time. A bar still forming at `now`, or marked partial, is left out.
 */
export function tauBars(candles, intervalMs, now) {
  const out = new Map();
  for (const c of Array.isArray(candles) ? candles : []) {
    const t = finite(c?.time) ? c.time * 1000 : NaN;
    if (!finite(t) || c.partial || t + intervalMs > now) continue;
    const v = finite(c.volume) && c.volume > 0 ? c.volume : null;
    out.set(t, { t, v, ok: v !== null && TAU_FEED_SRC.has(c.src), src: c.src ?? null });
  }
  return [...out.values()].sort((a, b) => a.t - b.t);
}

/**
 * Pure: the seasonal baseline from the 15m bars before trading day `dayIndex`: the last TAU_BASELINE_DAYS_MAX trading
 * days with at least DAY_MIN_BARS feed bars. expected[slot] is the mean tick volume of the slot (null: never seen),
 * perMinute the mean tick volume per clock minute, share[slot] the slot's part of a day's volume.
 */
export function tauBaseline(bars, dayIndex) {
  const days = new Map();
  for (const b of bars) {
    if (!b.ok) continue;
    const d = tauDayIndex(b.t);
    if (d >= dayIndex) continue;
    if (!days.has(d)) days.set(d, []);
    days.get(d).push(b);
  }
  const used = [...days.entries()].filter(([, list]) => list.length >= DAY_MIN_BARS).sort((a, b) => a[0] - b[0]).slice(-TAU_BASELINE_DAYS_MAX);
  const sum = new Array(SLOTS).fill(0), n = new Array(SLOTS).fill(0);
  for (const [, list] of used) for (const b of list) { const s = tauSlot(b.t); sum[s] += b.v; n[s] += 1; }
  const expected = sum.map((x, i) => (n[i] ? x / n[i] : null));
  const seen = expected.filter((x) => x !== null), total = seen.reduce((a, x) => a + x, 0);
  const sufficient = used.length >= TAU_BASELINE_DAYS_MIN && total > 0;
  return {
    days: used.length, sufficient, expected,
    perMinute: sufficient ? total / (seen.length * TAU_SLOT_MINUTES) : null,
    share: expected.map((x) => (sufficient && x !== null ? x / total : 0))
  };
}

/** Pure: one 15m bar's reading against the baseline: { slot, rate, tau_min, reason }. */
export function tauBarReading(bar, baseline) {
  const slot = tauSlot(bar.t);
  if (!bar.ok) return { slot, rate: null, tau_min: null, reason: bar.v === null ? "no_volume" : "mixed_source" };
  const e = baseline.expected[slot];
  if (!baseline.sufficient || e === null || !(e > 0)) return { slot, rate: null, tau_min: null, reason: "no_baseline" };
  return { slot, rate: bar.v / e, tau_min: bar.v / baseline.perMinute, reason: null };
}

/** Pure: the trading day's closed 15m bars up to and including the bar that opens at `lastOpenMs`, with cumulative tau. */
export function tauDay(bars, baseline, lastOpenMs) {
  const day = tauDayIndex(lastOpenMs);
  let cumTau = 0, cumClock = 0, broken = false;
  const rows = [];
  for (const b of bars) {
    if (tauDayIndex(b.t) !== day || b.t > lastOpenMs) continue;
    const r = tauBarReading(b, baseline);
    cumClock += TAU_SLOT_MINUTES;
    if (r.tau_min === null) broken = true; else cumTau += r.tau_min;
    rows.push({ t: b.t + SLOT_MS, ...r, cum_tau_min: broken ? null : cumTau, cum_clock_min: cumClock });
  }
  return rows;
}

/**
 * Pure: tau elapsed from `fromMs` to the close of the bar that opens at `lastOpenMs` (the feed bars that open in
 * between). null when the series does not reach back to `fromMs`, when a bar in between is not the feed's, or
 * without a baseline. A closed market adds nothing: no bars, no tau.
 */
export function tauBetween(bars, baseline, fromMs, lastOpenMs) {
  if (!baseline.sufficient || !bars.length || fromMs < bars[0].t) return null;
  let tau = 0;
  for (const b of bars) {
    if (b.t < fromMs || b.t > lastOpenMs) continue;
    if (!b.ok) return null;
    tau += b.v / baseline.perMinute;
  }
  return tau;
}

/**
 * Pure: the decision's stamp. `barCloseMs` is the decided 15m bar's close; `cards` the witness cards (each with `key`
 * and, where it has one, a time `at`). Price-free: slot, rate, minutes and tau only.
 */
export function tauClockStamp(candles15, { barCloseMs, cards = [], now = barCloseMs } = {}) {
  const bars = tauBars(candles15, SLOT_MS, Math.max(now, barCloseMs));
  const lastOpen = barCloseMs - SLOT_MS;
  const baseline = tauBaseline(bars, tauDayIndex(lastOpen));
  const head = { v: 1, mode: "record", venue: TAU_FEED_VENUE, baseline: baseline.sufficient ? "sufficient" : "insufficient", baseline_days: baseline.days };
  const bar = bars.find((b) => b.t === lastOpen);
  const witnesses = [];
  for (const c of Array.isArray(cards) ? cards : []) {
    const at = typeof c?.at === "string" ? Date.parse(c.at) : NaN;
    if (!c?.key || !finite(at)) continue;
    const from = Math.min(at, barCloseMs);
    witnesses.push({ key: String(c.key), age_min: Math.round((barCloseMs - from) / MIN), age_tau_min: round(bar ? tauBetween(bars, baseline, from, lastOpen) : null, 1) });
  }
  if (!bar) return { ...head, slot: tauSlot(lastOpen), rate: null, tau_min: null, cum_tau_min: null, reason: "no_bar", witnesses };
  const today = tauDay(bars, baseline, lastOpen).at(-1);
  return { ...head, slot: today.slot, rate: round(today.rate, 3), tau_min: round(today.tau_min, 1), cum_tau_min: round(today.cum_tau_min, 1), reason: today.reason, witnesses };
}

async function kvJson(kv, key) {
  try { return (await kv?.get?.(key, "json")) ?? null; } catch { return null; }
}

/** The decision path's stamp ("record" only; the caller checks the mode): one KV read of the 15m series. */
export async function tauClockDecisionStamp(env, { barCloseMs, cards = [], now = Date.now() } = {}) {
  const rec = await kvJson(env?.SIGNAL_CACHE, SERIES_15M);
  return tauClockStamp(rec?.candles, { barCloseMs, cards, now });
}

/**
 * Pure: tau bars of `size` activity minutes cut from closed 1m bars (oldest first): each { end (ms), minutes }.
 * A gap above M1_MAX_GAP minutes, or a bar that is not the feed's, drops the bar being built.
 */
export function tauBarsOf(m1, perMinute, size) {
  const out = [];
  let acc = 0, minutes = 0, prev = null;
  for (const b of m1) {
    if (!b.ok) { acc = 0; minutes = 0; prev = null; continue; }
    if (prev !== null && b.t - prev > M1_MAX_GAP * MIN) { acc = 0; minutes = 0; }
    prev = b.t;
    acc += b.v / perMinute; minutes += 1;
    if (acc >= size) { out.push({ end: b.t + MIN, minutes }); acc = 0; minutes = 0; }
  }
  return out;
}

function spread(list) {
  if (!list.length) return { count: 0, min: null, p5: null, p50: null, p95: null, max: null };
  const s = [...list].sort((a, b) => a - b), q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { count: s.length, min: s[0], p5: q(0.05), p50: q(0.5), p95: q(0.95), max: s.at(-1) };
}

/** The merged study's numbers (scripts/studies/tau-clock: report-v3.md, report-v4-before.md, report-v4-after.md). */
export const TAU_CLOCK_EVIDENCE = Object.freeze({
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
});

function setupOf(mode, extra = {}) {
  return {
    switch: "TAU_CLOCK_MODE", mode, venue: TAU_FEED_VENUE, venue_ok: null, slot_minutes: TAU_SLOT_MINUTES, day_roll_utc: "22:00",
    tau_bar_sizes: [...TAU_BAR_SIZES], baseline: null, baseline_days: null, baseline_days_min: TAU_BASELINE_DAYS_MIN, baseline_days_max: TAU_BASELINE_DAYS_MAX, ...extra
  };
}

function ledgerRow(row) {
  let tc = null;
  try { tc = typeof row?.tc === "string" ? JSON.parse(row.tc) : null; } catch { tc = null; }
  if (!tc || typeof tc !== "object") return null;
  const num = (v) => (finite(v) ? v : null);
  return {
    decision_key: String(row.decision_key), bar_close: String(row.bar_close), slot: num(tc.slot), rate: num(tc.rate), tau_min: num(tc.tau_min), cum_tau_min: num(tc.cum_tau_min),
    baseline: tc.baseline === "sufficient" ? "sufficient" : "insufficient", baseline_days: num(tc.baseline_days), reason: typeof tc.reason === "string" ? tc.reason : null,
    witnesses: (Array.isArray(tc.witnesses) ? tc.witnesses : []).map((w) => ({ key: String(w?.key ?? ""), age_min: num(w?.age_min), age_tau_min: num(w?.age_tau_min) })).filter((w) => w.key)
  };
}

/** The stamps of the newest TAU_LEDGER_LIMIT decisions, newest first (SELECT only; a decision without a stamp is left out). */
async function readLedger(db) {
  if (!db?.prepare) return [];
  try {
    const res = await db.prepare(
      "SELECT decision_key, bar_close, json_extract(decision_json, '$.tau_clock') AS tc FROM (SELECT decision_key, bar_close, decision_json FROM engine_decisions ORDER BY bar_close DESC LIMIT ?) ORDER BY bar_close DESC"
    ).bind(TAU_LEDGER_LIMIT).all();
    return (res?.results ?? []).map(ledgerRow).filter(Boolean);
  } catch { return []; }
}

/** GET /api/tau-clock: the clock, the setup and the record. "off": no KV or D1 read at all. */
export async function readTauClockView(env, { now = Date.now() } = {}) {
  const mode = tauClockMode(env);
  const head = { schema: TAU_CLOCK_VIEW_SCHEMA, mode, record_only: true, symbol: SYMBOL, generated_at: iso(now) };
  const empty = { day: null, tau_bars: null, unequal: null, ledger: { limit: TAU_LEDGER_LIMIT, rows: [] }, evidence: TAU_CLOCK_EVIDENCE };
  if (mode === "off") return { ...head, setup: setupOf(mode), ...empty };
  const kv = env?.SIGNAL_CACHE;
  const [rec15, rec1, rows] = await Promise.all([kvJson(kv, SERIES_15M), kvJson(kv, SERIES_1M), readLedger(env?.DB)]);
  const bars = tauBars(rec15?.candles, SLOT_MS, now);
  const last = bars.at(-1) ?? null;
  const baseline = tauBaseline(bars, last ? tauDayIndex(last.t) : tauDayIndex(now));
  const setup = setupOf(mode, { venue_ok: last ? last.ok : null, baseline: baseline.sufficient ? "sufficient" : "insufficient", baseline_days: baseline.days });
  const ledger = { limit: TAU_LEDGER_LIMIT, rows };
  if (!last) return { ...head, setup, ...empty, ledger };
  const day = {
    trading_day: iso((tauDayIndex(last.t) + 1) * DAY_MS - ROLL_SHIFT_MS).slice(0, 10),
    profile: baseline.share.map((x) => round(x, 5)),
    bars: tauDay(bars, baseline, last.t).map((r) => ({ t: iso(r.t), slot: r.slot, rate: round(r.rate, 3), tau_min: round(r.tau_min, 1), cum_tau_min: round(r.cum_tau_min, 1), cum_clock_min: r.cum_clock_min, reason: r.reason }))
  };
  let tau_bars = null, unequal = null;
  const m1 = tauBars(rec1?.candles, MIN, now).filter((b) => b.t >= now - DAY_MS);
  if (baseline.sufficient && m1.some((b) => b.ok)) {
    tau_bars = {}; unequal = {};
    for (const size of TAU_BAR_SIZES) {
      const cut = tauBarsOf(m1, baseline.perMinute, size);
      tau_bars[String(size)] = cut.map((b) => ({ end: iso(b.end), minutes: b.minutes }));
      unequal[String(size)] = spread(cut.map((b) => b.minutes));
    }
  }
  return { ...head, setup, day, tau_bars, unequal, ledger, evidence: TAU_CLOCK_EVIDENCE };
}
