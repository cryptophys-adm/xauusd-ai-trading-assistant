// TV-exit #9 (owner 2026-11-28, "lanjutkan migrasi semua, lepas dari tradingview" and "kalau bisa jangan semua tergantung
// MT5"; the orchestrator moved it ahead of #7): the official first prints, BLS v2 and FRED, as the calendar's second source
// beside the executor terminal's MQL5 calendar (TV-exit #5), and as its cross-check.
//
// Each entry maps a ForexFactory event (by title) to the stored series it belongs to (TradingView's names and units, so
// the series stays one) and to the official series and transform that produce the released value. A value is taken only
// when it is the first print of the expected reference period (FRED: the series updated at or after the release, and the
// newest observation is that period; BLS: the newest observation is that period).

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const round = (v, dp) => (isNum(v) ? Math.round(v * 10 ** dp) / 10 ** dp : null);

/**
 * The map. `ff` matches the ForexFactory title, `title` is the stored series, `src` bls or fred, `id` the official series,
 * `tf` the transform (level, diff, mom, yoy), `scale` to the stored units, `dp` the decimals the stored series keeps,
 * `lag` the reference period in months before the release month (q: quarterly, the quarter before the release's), `tol`
 * the cross-check tolerance in the stored units (orchestrator 2026-11-28): a percentage this module derives from index
 * levels (mom, yoy) agrees within 0.1 pp, since the agency rounds from unrounded indexes; a value the agency publishes
 * directly keeps a tolerance below its own step after scaling (the rates 0.05, counts 1000, the Fed target 0.001), so any
 * real difference is a mismatch. Inclusive, with a float epsilon. A change is a reviewed PR.
 */
export const OFFICIAL_SERIES = Object.freeze([
  { key: "nfp", ff: /^non-?farm (employment change|payrolls)$/i, title: "Non Farm Payrolls", src: "bls", id: "CES0000000001", tf: "diff", scale: 1000, dp: 0, lag: 1, tol: 1000 },
  { key: "unemployment", ff: /^unemployment rate$/i, title: "Unemployment Rate", src: "bls", id: "LNS14000000", tf: "level", scale: 1, dp: 1, lag: 1, tol: 0.05 },
  { key: "cpi_mm", ff: /^cpi m\/m$/i, title: "Inflation Rate MoM", src: "bls", id: "CUSR0000SA0", tf: "mom", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "cpi_yy", ff: /^cpi y\/y$/i, title: "Inflation Rate YoY", src: "bls", id: "CUUR0000SA0", tf: "yoy", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "core_cpi_mm", ff: /^core cpi m\/m$/i, title: "Core Inflation Rate MoM", src: "bls", id: "CUSR0000SA0L1E", tf: "mom", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "core_cpi_yy", ff: /^core cpi y\/y$/i, title: "Core Inflation Rate YoY", src: "bls", id: "CUUR0000SA0L1E", tf: "yoy", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "ppi_mm", ff: /^ppi m\/m$/i, title: "PPI MoM", src: "bls", id: "WPSFD4", tf: "mom", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "ahe_mm", ff: /^average hourly earnings m\/m$/i, title: "Average Hourly Earnings MoM", src: "bls", id: "CES0500000003", tf: "mom", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "jolts", ff: /^jolts job openings$/i, title: "JOLTs Job Openings", src: "bls", id: "JTS000000000000000JOL", tf: "level", scale: 1000, dp: 0, lag: 2, tol: 1000 },
  { key: "retail_mm", ff: /^retail sales m\/m$/i, title: "Retail Sales MoM", src: "fred", id: "RSAFS", tf: "mom", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "core_pce_mm", ff: /^core pce price index m\/m$/i, title: "Core PCE Price Index MoM", src: "fred", id: "PCEPILFE", tf: "mom", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "personal_income", ff: /^personal income m\/m$/i, title: "Personal Income MoM", src: "fred", id: "PI", tf: "mom", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "personal_spending", ff: /^personal spending m\/m$/i, title: "Personal Spending MoM", src: "fred", id: "PCE", tf: "mom", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "gdp", ff: /^(advance |prelim |final )?gdp q\/q$/i, title: null, src: "fred", id: "A191RL1Q225SBEA", tf: "level", scale: 1, dp: 1, lag: "q", tol: 0.05 },
  { key: "durables", ff: /^durable goods orders m\/m$/i, title: "Durable Goods Orders MoM", src: "fred", id: "DGORDER", tf: "mom", scale: 1, dp: 1, lag: 1, tol: 0.1 },
  { key: "housing_starts", ff: /^housing starts$/i, title: "Housing Starts", src: "fred", id: "HOUST", tf: "level", scale: 1000, dp: 0, lag: 1, tol: 1000 },
  { key: "building_permits", ff: /^building permits$/i, title: "Building Permits Prel", src: "fred", id: "PERMIT", tf: "level", scale: 1000, dp: 0, lag: 1, tol: 1000 },
  { key: "fed_rate", ff: /^federal funds rate$/i, title: "Interest Rate", src: "fred", id: "DFEDTARU", tf: "level", scale: 1, dp: 2, lag: 0, tol: 0.001 }
]);

/** High USD events no free official source carries (ISM and the Conference Board are proprietary, NAR left FRED). */
// Michigan's sentiment is not a gap: the MQL5 calendar carries it (TV-exit #5's preliminary rule; orchestrator 2026-11-28).
export const CALENDAR_KNOWN_GAPS = Object.freeze([/^ism (manufacturing|services) pmi$/i, /^cb consumer confidence$/i, /^existing home sales$/i]);
export const knownGap = (title) => CALENDAR_KNOWN_GAPS.some((re) => re.test(String(title ?? "").trim()));

/** Pure: the map entry of a ForexFactory event title, or null. */
export function officialFor(title) {
  const t = String(title ?? "").trim();
  return OFFICIAL_SERIES.find((s) => s.ff.test(t)) || null;
}

/** Pure: the reference period an entry expects for a release at `releaseMs`: "YYYY-MM" (monthly), "YYYY-Qn", or null (daily). */
export function expectedPeriod(entry, releaseMs) {
  const d = new Date(releaseMs);
  if (entry.lag === "q") {
    const q = Math.floor(d.getUTCMonth() / 3); // the release's quarter, 0..3
    const y = q === 0 ? d.getUTCFullYear() - 1 : d.getUTCFullYear();
    return `${y}-Q${q === 0 ? 4 : q}`;
  }
  if (!Number.isFinite(Number(entry.lag)) || Number(entry.lag) === 0) return null;
  const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - Number(entry.lag), 1));
  return `${m.getUTCFullYear()}-${String(m.getUTCMonth() + 1).padStart(2, "0")}`;
}
const periodOfDate = (date, quarterly) => {
  const [y, m] = String(date).split("-").map(Number);
  return quarterly ? `${y}-Q${Math.floor((m - 1) / 3) + 1}` : `${y}-${String(m).padStart(2, "0")}`;
};

/**
 * Pure: the released value from observations, oldest first ([{ date: "YYYY-MM-DD", value }]): { value, period } or null when
 * the newest observation is not the expected period (not released yet) or the transform lacks its inputs.
 */
export function officialValue(entry, observations, releaseMs) {
  const obs = (observations || []).filter((o) => isNum(o?.value) && /^\d{4}-\d{2}-\d{2}$/.test(String(o?.date)));
  if (!obs.length) return null;
  const last = obs.at(-1);
  const quarterly = entry.lag === "q";
  const period = periodOfDate(last.date, quarterly);
  const want = expectedPeriod(entry, releaseMs);
  if (want && period !== want) return null;
  if (!want && Date.parse(last.date) + 86_400_000 < Date.parse(new Date(releaseMs).toISOString().slice(0, 10))) return null;
  let v = null;
  if (entry.tf === "level") v = last.value * entry.scale;
  else if (entry.tf === "diff") v = obs.length >= 2 ? (last.value - obs.at(-2).value) * entry.scale : null;
  else if (entry.tf === "mom") v = obs.length >= 2 && obs.at(-2).value ? (last.value / obs.at(-2).value - 1) * 100 : null;
  else if (entry.tf === "yoy") {
    const back = obs.find((o) => o.date === `${Number(last.date.slice(0, 4)) - 1}${last.date.slice(4)}`);
    v = back?.value ? (last.value / back.value - 1) * 100 : null;
  }
  return isNum(v) ? { value: round(v, entry.dp), period } : null;
}

/** Pure: BLS v2's data ([{ year, period: "M10", value }], newest first) as observations, oldest first. */
export function blsObservations(data) {
  return (Array.isArray(data) ? data : [])
    .filter((d) => /^M(0[1-9]|1[0-2])$/.test(String(d?.period)))
    .map((d) => ({ date: `${d.year}-${String(d.period).slice(1)}-01`, value: Number(d.value) }))
    .filter((o) => Number.isFinite(o.value))
    .sort((a, b) => a.date.localeCompare(b.date));
}
/** Pure: FRED's observations (newest first with sort_order desc; "." for none) as observations, oldest first. */
export function fredObservations(list) {
  return (Array.isArray(list) ? list : [])
    .map((o) => ({ date: String(o?.date ?? ""), value: o?.value === "." ? NaN : Number(o?.value) }))
    .filter((o) => Number.isFinite(o.value))
    .sort((a, b) => a.date.localeCompare(b.date));
}

const TIMEOUT_MS = 8000;
/**
 * The official observations of an entry, or { error }. Never throws. FRED also gives `last_updated`: a series not updated
 * since before the release has no new print yet. The keys are the AI Worker's secrets (FRED_API_KEY, BLS_API_KEY), never logged.
 */
export async function fetchOfficial(env, entry, releaseMs, { fetcher = (...a) => fetch(...a) } = {}) {
  try {
    if (entry.src === "bls") {
      const key = String(env?.BLS_API_KEY ?? "");
      if (!key) return { error: "no_key" };
      const y = new Date(releaseMs).getUTCFullYear();
      const res = await fetcher("https://api.bls.gov/publicAPI/v2/timeseries/data/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ seriesid: [entry.id], startyear: String(y - 1), endyear: String(y), registrationkey: key }), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) return { error: `http_${res.status}` };
      const j = await res.json();
      if (j?.status !== "REQUEST_SUCCEEDED") return { error: "bls_not_succeeded" };
      return { observations: blsObservations(j?.Results?.series?.[0]?.data) };
    }
    const key = String(env?.FRED_API_KEY ?? "");
    if (!key) return { error: "no_key" };
    const base = "https://api.stlouisfed.org/fred";
    const q = (path, extra) => `${base}/${path}?series_id=${encodeURIComponent(entry.id)}&api_key=${encodeURIComponent(key)}&file_type=json${extra}`;
    const meta = await fetcher(q("series", ""), { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!meta.ok) return { error: `http_${meta.status}` };
    const updated = Date.parse(String((await meta.json())?.seriess?.[0]?.last_updated ?? "").replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
    if (!Number.isFinite(updated) || updated < releaseMs - 30 * 60_000) return { error: "not_updated" };
    const res = await fetcher(q("series/observations", "&sort_order=desc&limit=15"), { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { error: `http_${res.status}` };
    return { observations: fredObservations((await res.json())?.observations) };
  } catch (error) {
    return { error: error?.name === "TimeoutError" ? "timeout" : "fetch_failed" };
  }
}

/** Pure: a ForexFactory number ("55K", "1.31M", "0.3%", "-0.2%") in the stored units, or null. */
export function ffNumber(text) {
  const m = String(text ?? "").trim().match(/^(-?\d+(?:\.\d+)?)\s*([KMBT%])?$/i);
  if (!m) return null;
  const mult = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[String(m[2] ?? "").toUpperCase()] ?? 1;
  return round(Number(m[1]) * mult, 6);
}

/** The cross-check record: one row per release the official value was checked against a stored value. */
export const OFFICIAL_CHECK_SCHEMA = `CREATE TABLE IF NOT EXISTS econ_official_checks (
  release_time TEXT NOT NULL, series_key TEXT NOT NULL, title TEXT NOT NULL, stored REAL, official REAL, period TEXT,
  agrees INTEGER NOT NULL, checked_at TEXT NOT NULL, PRIMARY KEY (release_time, series_key))`;
