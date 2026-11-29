// TV-exit #13 (the owner 2026-11-28, "lanjutkan migrasi semua, lepas dari tradingview"; the orchestrator's design):
// the US 10-year Treasury yield as a DAILY series, from official sources instead of TradingView's TVC:US10Y 4h bars.
//
//   - Primary: FRED `DGS10` (the H.15 10-year constant-maturity yield; the AI Worker's `FRED_API_KEY`). FRED takes it
//     from the Treasury and lags it by one or two business days.
//   - Secondary: the US Treasury's daily par yield curve (keyless, the "10 Yr" column of the year's CSV), the same
//     number on the same day. A date FRED does not have yet is kept from the Treasury (src "treasury") until FRED has
//     it; on a date both have, they must agree within US10Y_TOLERANCE_PP or the date is recorded as a mismatch (the
//     `us10y_source_mismatch` health alert).
//
// This module samples both, at most once an hour and only while a print is missing (the series' last date is older
// than the latest business day whose print is due) or a Treasury-only date waits for FRED, into KV `us10y:daily:v1`
// (the namespace the pull adapter shares as MARKET_DATA_CACHE). The pull adapter, the series' only writer, builds the
// series `US10Y|1D` from the samples under its `US10Y_SOURCE` "fred" (market-data-ingestion/src/us10y-series.mjs) and
// stops asking TradingView for `TVC:US10Y|4h`, whose 500 bars stay as the frozen history.
//
// A daily value is not made into 4h bars: a forward-filled 4h bar would read as a zero return and distort the
// correlations. The readers (src/correlations.mjs, the Decision Engine's macro drivers, the macro room) read the daily
// level and its 1- and 5-day change, and count the value fresh by its own rule (us10yFresh), not the 8-hour rule of the
// 4h series. Logs carry status codes and counts: never the key, never a value.

export const US10Y_SAMPLES_KEY = "us10y:daily:v1";
export const US10Y_DAILY_KEY = "US10Y|1D";
export const FRED_DGS10 = "DGS10";
export const US10Y_TOLERANCE_PP = 0.02;
/** About three years of business days: the seed on the first run, and what the samples keep. */
export const US10Y_KEEP = 800;
export const US10Y_TIMEOUT_MS = 8_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * US bond-market full closes (SIFMA's recommendation, checked against FRED's DGS10 blanks for 2025 and 2026; 2026-04-03,
 * Good Friday, traded). A year not listed counts weekdays only: a holiday then reads stale until the next print, which is
 * the safe side. Extend the list each year.
 */
export const US_BOND_HOLIDAYS = Object.freeze(new Set([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-10-12", "2026-11-11", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-10-11", "2027-11-11", "2027-11-25", "2027-12-24"
]));
/** The nominal close of a day's print (the Treasury's curve is read at about 15:30 New York time). */
export const US10Y_CLOSE_UTC = "T21:00:00.000Z";
/** By this UTC hour of its day a print is due (the Treasury posts the curve in the late New York afternoon). */
export const US10Y_DUE_UTC_HOUR = 23;
/** A print stays fresh this long after the next one is due (a late posting): at most about 30 hours after its close. */
export const US10Y_LATE_GRACE_MS = 4 * HOUR_MS;

const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
/** Pure: a US bond-market business day (a weekday, not a full close). */
export function usBondBusinessDay(date) {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return d >= 1 && d <= 5 && !US_BOND_HOLIDAYS.has(date);
}
/** Pure: the latest business day whose print is due by `now` (its US10Y_DUE_UTC_HOUR has passed). */
export function us10yExpectedDate(now = Date.now()) {
  for (let i = 0; i < 14; i += 1) {
    const date = isoDate(now - i * DAY_MS);
    if (usBondBusinessDay(date) && Date.parse(`${date}T${String(US10Y_DUE_UTC_HOUR).padStart(2, "0")}:00:00.000Z`) <= now) return date;
  }
  return null;
}
/**
 * Pure: the daily yield's own freshness rule (the orchestrator, TV-exit #13): fresh while its date is the latest business
 * day whose print is due, allowing US10Y_LATE_GRACE_MS for a late posting (so a print is never stale less than about 30
 * hours after its close on a business day). Over a weekend or a bond holiday the last business day's print stays fresh; a
 * date in the future or unknown is stale.
 */
export function us10yFresh(date, now = Date.now()) {
  const d = String(date ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const close = Date.parse(d + US10Y_CLOSE_UTC);
  if (!Number.isFinite(close) || close > now + 60_000) return false;
  const expected = us10yExpectedDate(now - US10Y_LATE_GRACE_MS);
  return expected != null && d >= expected;
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** Pure: FRED's observations (any order, "." on a holiday) as { date, value }, oldest first. */
export function fredDailyObservations(list) {
  return (Array.isArray(list) ? list : [])
    .map((o) => ({ date: String(o?.date ?? ""), value: o?.value === "." ? null : num(o?.value) }))
    .filter((o) => /^\d{4}-\d{2}-\d{2}$/.test(o.date) && o.value != null)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Pure: the Treasury's par yield curve CSV (header "Date", "10 Yr"; dates MM/DD/YYYY) as { date, value }, oldest first. */
export function treasuryTenYear(csv) {
  const lines = String(csv ?? "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const cells = (line) => line.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
  const head = cells(lines[0]);
  const di = head.indexOf("Date"), ti = head.indexOf("10 Yr");
  if (di < 0 || ti < 0) return [];
  const out = [];
  for (const line of lines.slice(1)) {
    const c = cells(line);
    const m = String(c[di] ?? "").match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    const value = num(c[ti]);
    if (m && value != null) out.push({ date: `${m[3]}-${m[1]}-${m[2]}`, value });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function fredUrl(key, { limit }) {
  return `https://api.stlouisfed.org/fred/series/observations?series_id=${FRED_DGS10}&api_key=${encodeURIComponent(key)}&file_type=json&sort_order=desc&limit=${limit}`;
}
export function treasuryUrl(year) {
  return `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
}

/**
 * Pure: the samples after a pull. FRED's value wins on its dates; a Treasury date FRED does not have is kept with src
 * "treasury"; a date both give that differ by more than the tolerance is a mismatch (kept 30 days). Oldest first, at
 * most US10Y_KEEP observations.
 */
export function mergeUs10y(prev, { fred = [], treasury = [], now = Date.now() } = {}) {
  const byDate = new Map((Array.isArray(prev?.observations) ? prev.observations : []).map((o) => [o.date, o]));
  const tsy = new Map(treasury.map((o) => [o.date, o.value]));
  for (const o of treasury) {
    const had = byDate.get(o.date);
    if (!had || had.src === "treasury") byDate.set(o.date, { date: o.date, value: o.value, src: "treasury" });
  }
  const mismatches = new Map((Array.isArray(prev?.mismatches) ? prev.mismatches : []).map((m) => [m.date, m]));
  for (const o of fred) {
    byDate.set(o.date, { date: o.date, value: o.value, src: "fred" });
    const t = tsy.get(o.date);
    if (t != null && Math.abs(t - o.value) > US10Y_TOLERANCE_PP + 1e-9) mismatches.set(o.date, { date: o.date, fred: o.value, treasury: t, found_at: new Date(now).toISOString() });
  }
  const keepFrom = isoDate(now - 30 * DAY_MS);
  return {
    observations: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-US10Y_KEEP),
    mismatches: [...mismatches.values()].filter((m) => m.date >= keepFrom).sort((a, b) => a.date.localeCompare(b.date))
  };
}

/** Pure: whether a pull is needed at `now`: no samples, the due print missing, or a Treasury-only date of the last 10 days. */
export function us10yDue(state, now = Date.now()) {
  const obs = Array.isArray(state?.observations) ? state.observations : [];
  if (!obs.length) return "seed";
  const expected = us10yExpectedDate(now);
  if (expected && obs.at(-1).date < expected) return "print_due";
  const from = isoDate(now - 10 * DAY_MS);
  if (obs.some((o) => o.src === "treasury" && o.date >= from)) return "fred_pending";
  return null;
}

async function fredPull(env, fetchImpl, limit) {
  const key = typeof env?.FRED_API_KEY === "string" ? env.FRED_API_KEY.trim() : "";
  if (!key) return { error: "no_key", observations: [] };
  try {
    const res = await fetchImpl(fredUrl(key, { limit }), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(US10Y_TIMEOUT_MS) });
    if (!res.ok) return { error: `http_${res.status}`, observations: [] };
    return { error: null, observations: fredDailyObservations((await res.json())?.observations) };
  } catch (error) {
    return { error: error?.name === "TimeoutError" ? "timeout" : "fetch_failed", observations: [] };
  }
}
async function treasuryPull(fetchImpl, years) {
  const out = [];
  for (const year of years) {
    try {
      const res = await fetchImpl(treasuryUrl(year), { headers: { accept: "text/csv" }, signal: AbortSignal.timeout(US10Y_TIMEOUT_MS) });
      if (!res.ok) return { error: `http_${res.status}`, observations: out };
      out.push(...treasuryTenYear(await res.text()));
    } catch (error) {
      return { error: error?.name === "TimeoutError" ? "timeout" : "fetch_failed", observations: out };
    }
  }
  return { error: null, observations: out };
}

/**
 * Cron step (the hourly sweep and the closed-market heartbeat): pulls FRED and the Treasury when a print is due, at most
 * once an hour, and stores the merged samples. Never throws. Status: no_key | not_due | already_pulled | stored | unchanged |
 * failed | unavailable.
 */
export async function runUs10yStep(env, { now = Date.now(), fetchImpl = globalThis.fetch } = {}) {
  const kv = env?.SIGNAL_CACHE;
  if (!kv) return { status: "unavailable" };
  // Dormant without FRED's key (previews, tests): FRED is the primary, the Treasury only its second source.
  if (!(typeof env?.FRED_API_KEY === "string" && env.FRED_API_KEY.trim())) return { status: "no_key" };
  let state = null;
  try { state = JSON.parse((await kv.get(US10Y_SAMPLES_KEY)) || "null"); } catch { state = null; }
  const due = us10yDue(state, now);
  if (!due) return { status: "not_due" };
  const hour = new Date(now).toISOString().slice(0, 13);
  if (state?.last_pull_hour === hour) return { status: "already_pulled", due };
  const year = new Date(now).getUTCFullYear();
  // The seed reads FRED's last US10Y_KEEP prints; after it, the last 15 (FRED's revisions and a missed day).
  const fred = await fredPull(env, fetchImpl, due === "seed" ? US10Y_KEEP : 15);
  // January: the year's CSV holds a few days only, so the previous year's is read as well.
  const tsy = await treasuryPull(fetchImpl, new Date(now).getUTCMonth() === 0 ? [year - 1, year] : [year]);
  const merged = mergeUs10y(state, { fred: fred.observations, treasury: tsy.observations, now });
  const before = JSON.stringify(state?.observations ?? []);
  const changed = JSON.stringify(merged.observations) !== before;
  const next = { ...merged, last_pull_hour: hour, pulled_at: new Date(now).toISOString(), fred_error: fred.error, treasury_error: tsy.error };
  try { await kv.put(US10Y_SAMPLES_KEY, JSON.stringify(next)); } catch { return { status: "failed", due, error: "kv_put_failed" }; }
  const last = merged.observations.at(-1) ?? null;
  return {
    status: fred.error && tsy.error ? "failed" : changed ? "stored" : "unchanged", due,
    fred: fred.error ?? "ok", treasury: tsy.error ?? "ok", fred_count: fred.observations.length, treasury_count: tsy.observations.length,
    observations: merged.observations.length, last_date: last?.date ?? null, last_src: last?.src ?? null, mismatches: merged.mismatches.length
  };
}
