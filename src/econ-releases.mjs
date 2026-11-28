// Economic releases (owner 2026-11-10: "apakah economic calendar sudah punya agent yang bisa memprediksi
// horizon dan update analytic setelah news release beserta data releasenya?"). The ForexFactory export
// (src/econ-calendar.mjs) has the forecast and the previous value but never the actual. This module
// adds the released value and what it did to gold:
//   1. Releases: since TV-exit #5 (2026-11-28, CALENDAR_SOURCE "mt5") the broker terminal's MQL5 calendar (the
//      bridge's sync, D1 mt5_calendar) gives the released values; before it, and with "tradingview", TradingView's
//      economic calendar (through the news-ingestion Worker's TvGateway, the
//      same OAuth grant and quota cooldown) gives actual, forecast and previous for the high-importance
//      USD events. The sweep pulls the day of an event released in the last 3 hours that has no actual
//      yet, and back-fills about 400 days of history, one 14-day window an hour.
//   2. Surprise: actual - forecast, in units of the event's own past surprises (its standard deviation
//      once 6 are known; until then a tenth of the forecast or the forecast-previous gap), within +-3.
//      Its effect on gold follows the Calendar Agent's fixed rule of the event kind (src/calendar-agent.mjs).
//   3. Reaction and horizon: gold's move 1, 2, 4, 8 and 24 hours after each release, in 1H ATR, signed by
//      the rule's direction (positive = gold moved the way the rule says), from gold's 1-hour history
//      (stored, and grown from the pull adapter's 1H series; no TradingView pull since 2026-11-27). Per event kind: the mean signed move and the hit rate at each
//      horizon; the learned horizon is the longest one whose hit rate is at least 55 % with a positive
//      mean (null below 5 releases: the fixed 4 hours stand).
// Advisory context only: no price level, no order. The Decision Engine, the Calendar Agent and the
// Macro War Room read it.

import { ruleOf } from "./calendar-agent.mjs";
import { officialFor, officialValue, fetchOfficial, ffNumber, OFFICIAL_CHECK_SCHEMA } from "./official-releases.mjs";

export const ECON_RELEASES_VERSION = "cryptophys.econ-releases.v1";
export const REACTION_HOURS = Object.freeze([1, 2, 4, 8, 24]);
/** The hours before a release over which gold's drift toward the consensus is measured (owner 2026-11-12). */
export const PRE_HOURS = Object.freeze([1, 2, 4, 8]);
export const MIN_HORIZON_SAMPLES = 5;
export const HORIZON_HIT_RATE = 0.55;
/** A contrarian pre-release drift counts only below this one-sided binomial p (owner 2026-11-12). */
export const CONTRARIAN_P_MAX = 0.05;
export const BACKFILL_DAYS = 400;
const BACKFILL_WINDOW_DAYS = 14;
const HOUR = 3_600_000, DAY = 86_400_000;
const LIVE_LOOKBACK_MS = 3 * HOUR;
const HISTORY_KEY = "econ:gold-1h-history:v1";
const CURSOR_KEY = "econ:backfill:cursor";
const LIVE_MARKER = (day) => `econ:live-pull:${day}`;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const r3 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);
const clip3 = (v) => Math.max(-3, Math.min(3, v));
const goldOf = (usd) => (usd === "usd_up" ? -1 : usd === "usd_down" ? 1 : 0);
const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
/** A stable key per event: its currency, minute and title. */
export const releaseKey = (e) => `${e.currency || "USD"}:${new Date(Date.parse(e.time)).toISOString().slice(0, 16)}:${slug(e.title)}`;
/** The series an event belongs to (the same indicator across months): its title without the period words. */
export const seriesOf = (title) => slug(String(title || "").replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\b|\b(q[1-4]|20\d\d)\b|\(.*?\)/gi, ""));

export const ECON_SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS econ_releases (
    release_key TEXT PRIMARY KEY,
    series TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    currency TEXT NOT NULL,
    time TEXT NOT NULL,
    importance INTEGER,
    actual REAL, forecast REAL, previous REAL, unit TEXT,
    surprise REAL, surprise_z REAL, gold_direction INTEGER,
    reaction_json TEXT,
    fetched_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_econ_releases_time ON econ_releases(time)",
  "CREATE INDEX IF NOT EXISTS idx_econ_releases_series ON econ_releases(series, time)",
  // TV-exit #9: the official first prints checked against the stored values (src/official-releases.mjs).
  OFFICIAL_CHECK_SCHEMA
];
let schemaReady = false;
export function resetEconSchemaCacheForTests() { schemaReady = false; }
export async function ensureEconSchema(db) {
  if (schemaReady) return;
  for (const sql of ECON_SCHEMA_SQL) await db.prepare(sql).run();
  // The pre-release drift (owner 2026-11-12), added after the table. A failed ALTER is accepted only when
  // the column is there, so a transient error is retried at the next call instead of cached.
  try { await db.prepare("ALTER TABLE econ_releases ADD COLUMN pre_json TEXT").run(); }
  catch (error) {
    const cols = ((await db.prepare("PRAGMA table_info(econ_releases)").all()).results || []).map((c) => c.name);
    if (!cols.includes("pre_json")) throw error;
  }
  schemaReady = true;
}

/**
 * Pure: the surprise of a release against its forecast. `past` are the earlier surprises (actual -
 * forecast) of the same series. Null without an actual or a forecast.
 */
export function surpriseOf({ title, actual, forecast, previous }, past = []) {
  if (!isNum(actual) || !isNum(forecast)) return null;
  const s = actual - forecast;
  const p = (past || []).filter(isNum);
  let scale = null, basis;
  if (p.length >= 6) {
    const mean = p.reduce((a, b) => a + b, 0) / p.length;
    const sd = Math.sqrt(p.reduce((a, b) => a + (b - mean) ** 2, 0) / (p.length - 1));
    if (sd > 0) { scale = sd; basis = `${p.length} past surprises`; }
  }
  if (!scale) {
    scale = Math.max(Math.abs(forecast) * 0.1, isNum(previous) ? Math.abs(forecast - previous) : 0, 1e-9);
    basis = "a tenth of the forecast or the forecast-previous gap (fewer than 6 past surprises)";
  }
  const rule = ruleOf(title);
  const direction = s === 0 ? 0 : goldOf(rule.higher) * Math.sign(s);
  return { surprise: r3(s), surprise_z: r3(clip3(s / scale)), gold_direction: direction, kind: rule.kind, basis, why: rule.why };
}

/** Average true range of the 14 bars before index i (columns of 1H bars), or null. */
function atrBefore(bars, i, n = 14) {
  if (i < n + 1) return null;
  let sum = 0;
  for (let k = i - n; k < i; k++) sum += Math.max(bars.h[k] - bars.l[k], Math.abs(bars.h[k] - bars.c[k - 1]), Math.abs(bars.l[k] - bars.c[k - 1]));
  return sum / n;
}

/**
 * Pure: gold's reaction to a release from 1H columns { t (open, seconds), o, h, l, c }: the move from the
 * open of the hour holding the release to the close h hours later, in the ATR of the 14 hours before,
 * signed by the rule's direction. Null when the bars do not cover the release and its first hour.
 */
/** Pure: the index of the 1H bar holding the release (the last opening at or before it), or -1. */
function releaseBarIndex(time, bars) {
  const t = Math.floor(Date.parse(time) / 1000);
  if (!bars?.t?.length || !Number.isFinite(t)) return -1;
  let lo = 0, hi = bars.t.length - 1, i = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (bars.t[mid] <= t) { i = mid; lo = mid + 1; } else hi = mid - 1; }
  return i >= 0 && t < bars.t[i] + 3600 ? i : -1;
}

export function reactionOf({ time, gold_direction }, bars) {
  const i = releaseBarIndex(time, bars);
  if (i < 0) return null;
  const atr = atrBefore(bars, i);
  if (!isNum(atr) || atr <= 0) return null;
  const base = bars.o[i];
  const out = { atr: r3(atr), moves: {}, signed: {} };
  for (const h of REACTION_HOURS) {
    const j = i + h - 1;
    if (j >= bars.t.length) break;
    // A market gap (the weekend) inside the window: the hour count no longer measures time.
    if (bars.t[j] - bars.t[i] > (h + 6) * 3600) break;
    const move = (bars.c[j] - base) / atr;
    out.moves[`${h}h`] = r3(move);
    out.signed[`${h}h`] = gold_direction ? r3(move * gold_direction) : null;
  }
  return Object.keys(out.moves).length ? out : null;
}

/**
 * Pure: the consensus of a release for gold before it comes out (the Calendar Agent's rule): a forecast
 * above the previous reading is "firmer expected", so the consensus leans the way a beat would move
 * gold; +1 gold up, -1 gold down, 0 without a forecast, a previous reading, a rule or a change.
 */
export function consensusOf({ title, forecast, previous }) {
  const beat = goldOf(ruleOf(title).higher);
  return beat && isNum(forecast) && isNum(previous) && forecast !== previous ? Math.sign(forecast - previous) * beat : 0;
}

/**
 * Pure: gold's drift before a release (owner 2026-11-12: "ada tendensi market bergerak sesuai proyeksi
 * horizon menjelang release economic calendar"): the move from the open of the bar h hours before the
 * release hour to the open of the release hour, in the ATR of the 14 hours before it, signed by the
 * consensus (positive = gold drifted the consensus way). Null when the bars do not hold the release.
 */
export function preDriftOf(release, bars) {
  const i = releaseBarIndex(release?.time, bars);
  if (i < 0) return null;
  const atr = atrBefore(bars, i);
  if (!isNum(atr) || atr <= 0) return null;
  const consensus = consensusOf(release);
  const base = bars.o[i];
  const out = { atr: r3(atr), consensus, moves: {}, signed: {} };
  for (const h of PRE_HOURS) {
    const j = i - h;
    if (j < 0) break;
    // A market gap (the weekend) inside the window: the hour count no longer measures time.
    if (bars.t[i] - bars.t[j] > (h + 6) * 3600) break;
    const move = (base - bars.o[j]) / atr;
    out.moves[`${h}h`] = r3(move);
    out.signed[`${h}h`] = consensus ? r3(move * consensus) : null;
  }
  return Object.keys(out.moves).length ? out : null;
}

/**
 * Pure: per event kind, the pre-release drift: at each of PRE_HOURS the mean signed move and how often
 * gold drifted the consensus way, over the releases that had a consensus; the learned pre-release
 * horizon is the longest one with a hit rate of at least HORIZON_HIT_RATE and a positive mean (0 when
 * none; null under MIN_HORIZON_SAMPLES releases).
 */
export function preDriftStats(rows) {
  const byKind = new Map();
  for (const r of rows || []) {
    const pre = typeof r.pre_json === "string" ? safeParse(r.pre_json) : r.pre ?? null;
    if (!pre?.signed || !pre.consensus) continue;
    if (!byKind.has(r.kind)) byKind.set(r.kind, []);
    byKind.get(r.kind).push(pre.signed);
  }
  const out = {};
  for (const [kind, list] of byKind) {
    const st = kindStats(list, PRE_HOURS);
    // The contrarian drift (owner 2026-11-12: "ya buatkan opsi kontrarian untuk survei"): a kind without a
    // learned horizon whose gold drifted against the consensus at least HORIZON_HIT_RATE of the time, with
    // a negative mean, and significantly (one-sided binomial p < CONTRARIAN_P_MAX): the longest such hour.
    const against = st.horizon_hours === 0 ? PRE_HOURS.map((h) => {
      const x = st.horizons[`${h}h`];
      if (!x || x.n < MIN_HORIZON_SAMPLES || !(x.mean_atr < 0)) return null;
      const k = x.n - Math.round(x.hit_rate * x.n);
      const p = binomialTail(k, x.n);
      return k / x.n >= HORIZON_HIT_RATE && p < CONTRARIAN_P_MAX ? { h, rate: r3(k / x.n), p: r3(p), mean_atr: x.mean_atr } : null;
    }).filter(Boolean) : [];
    const best = against.at(-1) ?? null;
    out[kind] = { ...st, contrarian_hours: st.horizon_hours === 0 ? best?.h ?? 0 : null, against_rate: best?.rate ?? null, against_p: best?.p ?? null, against_mean_atr: best?.mean_atr ?? null };
  }
  return out;
}

/** Pure: the one-sided binomial tail P(X >= k) for n fair trials. */
export function binomialTail(k, n) {
  let c = 1, p = 0;
  for (let i = 0; i <= n; i++) { if (i >= k) p += c; c = (c * (n - i)) / (i + 1); }
  return p / 2 ** n;
}

/**
 * Pure: per event kind, the mean signed move and the hit rate at each horizon, and the learned horizon
 * (the longest one with a hit rate of at least HORIZON_HIT_RATE and a positive mean; null under
 * MIN_HORIZON_SAMPLES releases).
 */
export function horizonStats(rows) {
  const byKind = new Map();
  for (const r of rows || []) {
    const rx = typeof r.reaction_json === "string" ? safeParse(r.reaction_json) : r.reaction ?? null;
    if (!rx?.signed || !r.gold_direction) continue;
    if (!byKind.has(r.kind)) byKind.set(r.kind, []);
    byKind.get(r.kind).push(rx.signed);
  }
  const out = {};
  for (const [kind, list] of byKind) {
    const st = kindStats(list, REACTION_HOURS, { pick: "peak" });
    const peak = Object.entries(st.horizons).filter(([, x]) => x.n >= MIN_HORIZON_SAMPLES).sort((a, b) => b[1].mean_atr - a[1].mean_atr)[0];
    out[kind] = { ...st, peak: st.horizon_hours != null && peak ? { at: peak[0], mean_atr: peak[1].mean_atr, hit_rate: peak[1].hit_rate } : null };
  }
  return out;
}

/**
 * Pure: one kind's signed moves (one object per release, keyed "<h>h") at each of `hours`: the count, the
 * mean and the hit rate; the learned horizon is, among the hours with a hit rate of at least
 * HORIZON_HIT_RATE and a positive mean, the longest (`pick` "longest") or the one with the largest mean
 * ("peak") (0 when none; null under MIN_HORIZON_SAMPLES releases), with its hit rate and mean. Shared by the reaction after a release and the drift before it.
 */
function kindStats(list, hours, { pick = "longest" } = {}) {
  const horizons = {};
  for (const h of hours) {
    const v = list.map((x) => x[`${h}h`]).filter(isNum);
    if (!v.length) continue;
    horizons[`${h}h`] = { n: v.length, mean_atr: r3(v.reduce((a, b) => a + b, 0) / v.length), hit_rate: r3(v.filter((x) => x > 0).length / v.length) };
  }
  const enough = list.length >= MIN_HORIZON_SAMPLES;
  const good = hours.filter((h) => { const x = horizons[`${h}h`]; return x && x.n >= MIN_HORIZON_SAMPLES && x.hit_rate >= HORIZON_HIT_RATE && x.mean_atr > 0; });
  // "longest" (the drift before a release): the longest qualifying hour. "peak" (the reaction after it; owner
  // 2026-11-12: "ya perbaiki horizon reaksi pakai peak 2 jam"): the qualifying hour with the largest mean
  // move, so a strong first hours' reaction is not diluted by a weak day (inflation: 2 h at 91 %, not 24 h at 56 %).
  const learned = !enough || !good.length ? null
    : pick === "peak" ? good.reduce((a, b) => (horizons[`${b}h`].mean_atr > horizons[`${a}h`].mean_atr ? b : a))
    : Math.max(...good);
  return {
    samples: list.length, horizons,
    horizon_hours: enough ? learned ?? 0 : null,
    hit_rate: learned ? horizons[`${learned}h`].hit_rate : null,
    mean_atr: learned ? horizons[`${learned}h`].mean_atr : null
  };
}
function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }

/** Upserts the events of a calendar answer (USD, with a title and a time). Returns the number written. */
export async function upsertReleases(db, events, { now = Date.now() } = {}) {
  await ensureEconSchema(db);
  let n = 0;
  for (const e of events || []) {
    if (!e?.title || !Number.isFinite(Date.parse(e.time)) || (e.currency && e.currency !== "USD")) continue;
    const key = releaseKey({ ...e, currency: "USD" }), series = seriesOf(e.title);
    const past = ((await db.prepare("SELECT surprise FROM econ_releases WHERE series = ? AND time < ? AND surprise IS NOT NULL ORDER BY time DESC LIMIT 24").bind(series, new Date(Date.parse(e.time)).toISOString()).all()).results || []).map((r) => r.surprise);
    const sp = surpriseOf(e, past);
    const kind = ruleOf(e.title).kind;
    const iso = new Date(now).toISOString();
    await db.prepare(`INSERT INTO econ_releases (release_key, series, kind, title, currency, time, importance, actual, forecast, previous, unit, surprise, surprise_z, gold_direction, fetched_at, updated_at)
      VALUES (?, ?, ?, ?, 'USD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(release_key) DO UPDATE SET kind = excluded.kind, actual = COALESCE(excluded.actual, actual), forecast = COALESCE(excluded.forecast, forecast), previous = COALESCE(excluded.previous, previous),
        surprise = COALESCE(excluded.surprise, surprise), surprise_z = COALESCE(excluded.surprise_z, surprise_z), gold_direction = COALESCE(excluded.gold_direction, gold_direction), updated_at = excluded.updated_at`)
      .bind(key, series, kind, e.title, new Date(Date.parse(e.time)).toISOString(), isNum(e.importance) ? e.importance : null, isNum(e.actual) ? e.actual : null, isNum(e.forecast) ? e.forecast : null, isNum(e.previous) ? e.previous : null, e.unit ?? null,
        sp?.surprise ?? null, sp?.surprise_z ?? null, sp ? sp.gold_direction : null, iso, iso).run();
    n += 1;
  }
  return n;
}

/** CG1 (2026-11-27): the period a release title names: "mm" (m/m, MoM), "yy" (y/y, YoY), "qq" (q/q, QoQ), or null. */
export function periodOf(title) {
  const t = String(title || "");
  if (/\bm\/m\b|\bmom\b/i.test(t)) return "mm";
  if (/\by\/y\b|\byoy\b/i.test(t)) return "yy";
  if (/\bq\/q\b|\bqoq\b/i.test(t)) return "qq";
  return null;
}
/** CG1: the MQL5 values are on the row's scale (Housing Starts 1.309 for 1309000 is not): within 10x, or both small. */
export const MT5_SCALE_MAX_RATIO = 10;
export function sameScale(a, b) {
  if (!isNum(a) || !isNum(b)) return null;
  const x = Math.abs(a), y = Math.abs(b);
  if (x < 1 && y < 1) return true;
  const lo = Math.min(x, y), hi = Math.max(x, y);
  return lo > 0 && hi / lo <= MT5_SCALE_MAX_RATIO;
}
/**
 * CG1: a release title as comparable words. Synonyms first ("non farm" is "nonfarm", "inflation rate" and "consumer price
 * index" are "cpi"), then the period and edition words and filler are dropped. QUALIFIERS make another series of the
 * same indicator (Core CPI is not CPI, U6 is not the unemployment rate, private payrolls are not payrolls).
 */
const TITLE_FILLER = new Set(["m", "mom", "y", "yoy", "q", "qoq", "prel", "preliminary", "final", "flash", "advance", "adv", "1st", "2nd", "3rd", "est", "growth", "rate", "index", "change", "the", "of", "s", "a", "sa", "us", "usd"]);
export const TITLE_QUALIFIERS = Object.freeze(["core", "private", "u6", "real", "excl", "ex", "control", "nsa", "import", "export"]);
export function titleWords(title) {
  const t = String(title || "").toLowerCase().replace(/non[\s-]*farm/g, "nonfarm").replace(/n\.s\.a\.?/g, "nsa").replace(/inflation rate|consumer price index/g, "cpi").replace(/[^a-z0-9]+/g, " ");
  return t.split(" ").filter((w) => w && !TITLE_FILLER.has(w));
}
/** CG1: two titles name the same series: the same qualifiers and at least TITLE_MIN_JACCARD of their words shared. */
export const TITLE_MIN_JACCARD = 0.6;
export function titlesAgree(a, b) {
  const x = new Set(titleWords(a)), y = new Set(titleWords(b));
  if (!x.size || !y.size) return false;
  if (TITLE_QUALIFIERS.some((q) => x.has(q) !== y.has(q))) return false;
  const inter = [...x].filter((w) => y.has(w)).length;
  return inter / new Set([...x, ...y]).size >= TITLE_MIN_JACCARD;
}

/**
 * Pure (CG1): may an MQL5 event's values go to this stored row? The same series by name (titlesAgree), the same
 * period words, and the same scale (the MQL5 forecast against the row's forecast, else its previous, else the MQL5
 * actual against them). A row with nothing to compare is refused: a wrong value is worse than a second title.
 */
export function mt5RowMatches(e, row) {
  // The same series by name (the event kind alone matched CPI to Core CPI and U6 to the unemployment rate: replay 2026-11-27).
  if (!titlesAgree(e?.title, row?.title)) return false;
  if (periodOf(e?.title) !== periodOf(row?.title)) return false;
  const ref = isNum(row?.forecast) ? row.forecast : isNum(row?.previous) ? row.previous : null;
  const mine = isNum(e?.forecast) ? e.forecast : isNum(e?.previous) ? e.previous : e?.actual;
  return sameScale(mine, ref) === true;
}
/** CG1: the title an unmatched MQL5 event is stored under, its own series (seriesOf strips "(...)", so no brackets). */
export const MT5_TITLE_SUFFIX = " MQL5";

/**
 * The MT5 fallback, stage 2 (2026-11-11): released values from the MQL5 calendar (src/corpus-oracle.mjs
 * readMt5Calendar) while TradingView's calendar is down. MQL5 names the events its own way ("Nonfarm
 * Payrolls" for "Non Farm Payrolls"), so a value goes to the row of the same minute and kind when one
 * waits for its actual (the series' history stays one), else it is stored under its own title.
 * CG1 (2026-11-27): MQL5 gives some series in other units (Housing Starts 1.309 for 1309000) and gives m/m and y/y
 * of one indicator at the same minute, so a value goes to a row only when its name, period and scale agree (mt5RowMatches);
 * otherwise it is stored under its own title with the MQL5 suffix, its own forecast and its own series history.
 */
export async function applyMt5Actuals(db, events, { now = Date.now(), schedule = [] } = {}) {
  await ensureEconSchema(db);
  let n = 0;
  for (const e of events || []) {
    if (!isNum(e?.actual) || !e?.title || !Number.isFinite(Date.parse(e.time))) continue;
    const t = snapToSchedule(Date.parse(e.time), schedule);
    // TV-exit #6 (orchestrator 2026-11-28): every snap logged, auditable (title and both times, no value).
    if (t !== Date.parse(e.time)) console.log("econ_mt5_snapped", JSON.stringify({ title: String(e.title).slice(0, 80), from: new Date(Date.parse(e.time)).toISOString(), to: new Date(t).toISOString() }));
    const rows = ((await db.prepare("SELECT title, forecast, previous, actual FROM econ_releases WHERE time >= ? AND time <= ?").bind(new Date(t - 60_000).toISOString(), new Date(t + 60_000).toISOString()).all()).results || []);
    // TV-exit #5 (2026-11-28): a value already stored for this series at this minute is never replaced (the catch-up
    // reads a week of the MQL5 calendar every hour, and TradingView's values stay as they are).
    if (rows.some((r) => isNum(r.actual) && (mt5RowMatches(e, r) || r.title === e.title || r.title === `${e.title}${MT5_TITLE_SUFFIX}`))) continue;
    const match = rows.find((r) => !isNum(r.actual) && mt5RowMatches(e, r)) || null;
    // No row waits at this minute (with the calendar off TradingView nobody stores the day's events beforehand): the
    // series' own name and scale from its history, so its surprises keep counting against its past ones.
    const hist = match ? null : await seriesFor(db, e, t);
    if (hist && rows.some((r) => isNum(r.actual) && r.title === hist.title)) continue;
    const title = match ? match.title : hist ? hist.title : /mql5$/i.test(e.title) ? e.title : `${e.title}${MT5_TITLE_SUFFIX}`;
    const scaled = hist && hist.factor !== 1 ? scaleEvent(e, hist.factor) : e;
    if (!match && !hist) console.log("econ_mt5_unmapped", JSON.stringify({ title: String(e.title).slice(0, 80), time: new Date(t).toISOString() }));
    n += await upsertReleases(db, [{ ...scaled, title, time: new Date(t).toISOString() }], { now });
  }
  return n;
}

/**
 * TV-exit #5: the MQL5 calendar dates a few releases whole hours off (production 2026-11-06 and 11-10: Nonfarm Payrolls,
 * CPI and Core CPI n.s.a. at 11:30 UTC, their release at 13:30 beside them). A time with no scheduled High USD event
 * (ForexFactory, `schedule`) at its minute moves to the one scheduled event 1 or 2 hours away on the same day at the same
 * minute of the hour; otherwise it stays.
 */
export function snapToSchedule(t, schedule = []) {
  const times = [...new Set((schedule || []).filter((x) => x?.currency === "USD" && x?.impact === "High").map((x) => Date.parse(x.time)).filter(Number.isFinite))];
  if (!times.length || times.some((x) => Math.abs(x - t) <= 60_000)) return t;
  const day = new Date(t).toISOString().slice(0, 10);
  const near = times.filter((x) => new Date(x).toISOString().slice(0, 10) === day && [1, 2].includes(Math.abs(x - t) / HOUR));
  return near.length === 1 ? near[0] : t;
}

/**
 * TV-exit #5: MQL5 gives some series in thousands or millions where the stored series (TradingView's) has units
 * (Nonfarm Payrolls 165 for 165000, Housing Starts 1.309 for 1309000, JOLTs 7.5 for 7523000). The factor, 1, 1e3 or 1e6,
 * that puts the MQL5 value on the series' scale: the power of a thousand nearest the ratio of the series' last actual to
 * the MQL5 previous (else forecast), when that ratio is within 3x of it; else null.
 */
export const MT5_SCALE_FACTORS = Object.freeze([1, 1e3, 1e6]);
export function mt5ScaleFactor(e, row) {
  const ref = isNum(row?.actual) ? row.actual : isNum(row?.forecast) ? row.forecast : row?.previous;
  const mine = isNum(e?.previous) ? e.previous : isNum(e?.forecast) ? e.forecast : e?.actual;
  if (!isNum(ref) || !isNum(mine) || ref === 0 || mine === 0) return null;
  const x = Math.abs(ref), y = Math.abs(mine);
  if (x < 1 && y < 1) return 1;
  const ratio = x / y;
  for (const f of MT5_SCALE_FACTORS) if (ratio >= f / 3 && ratio <= f * 3) return f;
  return null;
}
const scaleEvent = (e, f) => ({ ...e, actual: isNum(e.actual) ? Math.round(e.actual * f * 1e6) / 1e6 : e.actual, forecast: isNum(e.forecast) ? Math.round(e.forecast * f * 1e6) / 1e6 : e.forecast, previous: isNum(e.previous) ? Math.round(e.previous * f * 1e6) / 1e6 : e.previous });
/** TV-exit #5: GDP's editions are separate series (Adv, 2nd Est, Final): a release goes to the edition after the latest stored one. */
const EDITION_CYCLE = Object.freeze(["adv", "2nd est", "final"]);
const editionOf = (title) => { const t = String(title).toLowerCase(); return EDITION_CYCLE.findIndex((x) => t.endsWith(x)); };

/**
 * TV-exit #5 (orchestrator 2026-11-28: one series, one name): the stored series (not an MQL5 one) an MQL5 event belongs to,
 * from the series' releases before `t`: { title, factor } or null. The same rules as a waiting row (CG1 titlesAgree and
 * periodOf), the scale through mt5ScaleFactor; Michigan's "Prel" series takes only a release in the first half of the month
 * (the final reading is a later release under the same MQL5 name); of GDP's editions the one after the latest stored.
 */
export async function seriesFor(db, e, t) {
  const kind = ruleOf(e.title).kind;
  const rows = ((await db.prepare("SELECT title, time, actual, forecast, previous FROM econ_releases WHERE time < ? AND title NOT LIKE '% MQL5' AND actual IS NOT NULL" + (kind === "other" ? "" : " AND kind = ?") + " ORDER BY time DESC LIMIT 400").bind(...[new Date(t - 60_000).toISOString(), ...(kind === "other" ? [] : [kind])]).all()).results || []);
  const latest = new Map();
  for (const r of rows) if (!latest.has(r.title)) latest.set(r.title, r);
  const day = new Date(t).getUTCDate();
  // Michigan's sentiment comes twice a month under one MQL5 name; the stored series is the preliminary one.
  const candidates = [...latest.values()].filter((r) => titlesAgree(e.title, r.title) && periodOf(e.title) === periodOf(r.title) && !(/michigan/i.test(r.title) && /\bprel\b/i.test(r.title) && day > 15));
  if (!candidates.length) return null;
  let pick = candidates[0];
  const editions = candidates.filter((r) => editionOf(r.title) >= 0);
  if (editions.length > 1) {
    const newest = editions.reduce((a, b) => (Date.parse(b.time) > Date.parse(a.time) ? b : a));
    const next = EDITION_CYCLE[(editionOf(newest.title) + 1) % EDITION_CYCLE.length];
    pick = editions.find((r) => editionOf(r.title) === EDITION_CYCLE.indexOf(next)) || newest;
  }
  const factor = mt5ScaleFactor(e, pick);
  return factor == null ? null : { title: pick.title, factor };
}

/**
 * TV-exit #5 (owner 2026-11-28, "lanjutkan migrasi semua, lepas dari tradingview"): where the released values come from.
 * "mt5" (shipped): the broker terminal's MQL5 calendar (the bridge's sync, D1 mt5_calendar), no TradingView call;
 * "tradingview": TradingView's calendar through the news Worker's gateway, the MQL5 values when it fails.
 */
export function calendarSource(env) {
  return String(env?.CALENDAR_SOURCE ?? "tradingview").trim().toLowerCase() === "mt5" ? "mt5" : "tradingview";
}
/** TV-exit #5: the MQL5 calendar's window the hourly catch-up reads (the EA writes 7 days back). */
export const MT5_CATCHUP_DAYS = 7;

const dayRange = (ms) => { const d = new Date(ms).toISOString().slice(0, 10); return { date_from: `${d}T00:00:00Z`, date_to: `${d}T23:59:59Z` }; };

async function callCalendar(env, request) {
  const svc = env?.NEWS_INGESTION;
  if (typeof svc?.economicCalendar !== "function") return { ok: false, error: "no_gateway" };
  try {
    const r = await svc.economicCalendar({ ...request, currencies: "USD", min_importance: 1 });
    return r?.status === 200 ? { ok: true, events: r.body?.events || [] } : { ok: false, error: r?.body?.error || `status_${r?.status}` };
  } catch (e) { return { ok: false, error: String(e?.message ?? e).slice(0, 120) }; }
}

/**
 * Gold's 1H history as columns, or null. TradingView cleanup, step 1 (2026-11-27): no TradingView call. The stored
 * history (KV, 6000 hours pulled from TradingView until 2026-11-26) is kept and grows from the pull adapter's 1H
 * series: the newest hours are merged in and the result is written back whenever it gained an hour, without an
 * expiry, so the reactions and drifts of old releases keep their hours.
 */
async function goldHistory(env) {
  const kv = env?.SIGNAL_CACHE;
  let cached = null;
  try { cached = safeParse((await kv?.get?.(HISTORY_KEY)) || "null"); } catch { cached = null; }
  try {
    const rec = safeParse((await kv?.get?.("market-data:v2:series:OANDA:XAUUSD|1h")) || "null");
    const recent = (rec?.candles || []).filter((b) => [b.open, b.high, b.low, b.close].every(isNum) && b.open_time);
    if (recent.length) {
      const map = new Map();
      if (cached?.t) cached.t.forEach((t, k) => map.set(t, [cached.o[k], cached.h[k], cached.l[k], cached.c[k]]));
      const before = map.size;
      for (const b of recent) map.set(Math.floor(Date.parse(b.open_time) / 1000), [b.open, b.high, b.low, b.close]);
      const ts = [...map.keys()].sort((a, b) => a - b);
      const merged = { t: ts, o: ts.map((t) => map.get(t)[0]), h: ts.map((t) => map.get(t)[1]), l: ts.map((t) => map.get(t)[2]), c: ts.map((t) => map.get(t)[3]) };
      if (map.size > before) { try { await kv?.put?.(HISTORY_KEY, JSON.stringify(merged)); } catch { /* the merged copy still serves this sweep */ } }
      cached = merged;
    }
  } catch { /* history only */ }
  return cached?.t?.length ? cached : null;
}
export const goldHistoryForTests = goldHistory;

/**
 * Sweep step. Never throws. (1) The day of a High-impact USD event released 2 minutes to 3 hours ago
 * whose actual is not stored, at most once per sweep and once every 10 minutes per day; (2) at the first
 * sweep of each hour, one 14-day window of history back to BACKFILL_DAYS; (3) the reactions of releases
 * whose 24 hours have passed, from gold's 1H history; (4) the pre-release drift of every release whose
 * hour has begun, history included.
 */
/**
 * TV-exit #9 (2026-11-28): the official first prints (BLS v2, FRED; src/official-releases.mjs) for the High USD events of the
 * last 3 hours from OFFICIAL_AFTER_MS after their release, at most every 10 minutes per event. No stored value at the
 * minute: the official one is stored under the series' title, with ForexFactory's forecast and previous (second source).
 * A stored value (the MQL5 calendar's): compared; beyond the entry's tolerance the official value replaces it (the source
 * of record) and the disagreement is kept in econ_official_checks (the calendar_value_mismatch alert reads it).
 * Never throws; OFFICIAL_RELEASES "off" stops it.
 */
export const OFFICIAL_AFTER_MS = 15 * 60_000;
const OFFICIAL_MARKER = (iso, key) => `econ:official:${iso.slice(0, 16)}:${key}`;
export async function applyOfficialReleases(env, { now = Date.now(), gatedEvents = [], fetcher } = {}) {
  if (String(env?.OFFICIAL_RELEASES ?? "on").trim().toLowerCase() === "off") return { status: "off" };
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  if (!db) return { status: "unavailable" };
  await ensureEconSchema(db);
  const out = { status: "ok", checked: 0, stored: 0, agreed: 0, replaced: 0, waiting: 0 };
  const due = (gatedEvents || []).filter((e) => e?.currency === "USD" && e?.impact === "High" && officialFor(e.title)).filter((e) => { const t = Date.parse(e.time); return Number.isFinite(t) && now - t >= OFFICIAL_AFTER_MS && now - t <= LIVE_LOOKBACK_MS; });
  for (const e of due) {
    const entry = officialFor(e.title), t = Date.parse(e.time), iso = new Date(t).toISOString();
    const done = await db.prepare("SELECT agrees FROM econ_official_checks WHERE release_time = ? AND series_key = ?").bind(iso, entry.key).first();
    if (done) continue;
    const marker = OFFICIAL_MARKER(iso, entry.key);
    const last = Date.parse((await kv?.get?.(marker)) || "");
    if (Number.isFinite(last) && now - last < 10 * 60_000) continue;
    await kv?.put?.(marker, new Date(now).toISOString(), { expirationTtl: DAY });
    const got = await fetchOfficial(env, entry, t, fetcher ? { fetcher } : {});
    const val = got.observations ? officialValue(entry, got.observations, t) : null;
    if (!val) { out.waiting++; continue; }
    out.checked++;
    const title = entry.title ?? (await seriesFor(db, { title: "GDP q/q", previous: val.value, forecast: val.value, actual: val.value }, t))?.title ?? "GDP Growth Rate QoQ";
    const row = await db.prepare("SELECT actual, forecast, previous FROM econ_releases WHERE time >= ? AND time <= ? AND title = ?").bind(new Date(t - 60_000).toISOString(), new Date(t + 60_000).toISOString(), title).first();
    const forecast = isNum(row?.forecast) ? row.forecast : ffNumber(e.forecast), previous = isNum(row?.previous) ? row.previous : ffNumber(e.previous);
    // Derived percentages agree within 0.1 pp (the stored headline kept), direct values exactly (floating noise aside).
    const agrees = isNum(row?.actual) ? Math.abs(row.actual - val.value) <= entry.tol + 1e-9 : null;
    if (!isNum(row?.actual)) { await upsertReleases(db, [{ title, time: iso, currency: "USD", actual: val.value, forecast, previous }], { now }); out.stored++; }
    else if (agrees) out.agreed++;
    else { await upsertReleases(db, [{ title, time: iso, currency: "USD", actual: val.value, forecast, previous }], { now }); out.replaced++; }
    await db.prepare("INSERT OR REPLACE INTO econ_official_checks (release_time, series_key, title, stored, official, period, agrees, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(iso, entry.key, title, isNum(row?.actual) ? row.actual : null, val.value, val.period, agrees === false ? 0 : 1, new Date(now).toISOString()).run();
  }
  return out;
}

export async function refreshEconReleases(env, { now = Date.now(), gatedEvents = [], readMt5 = null, fetcher = undefined } = {}) {
  const db = env?.DB, kv = env?.SIGNAL_CACHE;
  if (!db) return { status: "unavailable" };
  const mt5Primary = calendarSource(env) === "mt5";
  const out = { status: "ok", source: calendarSource(env), live: null, backfill: null, reactions: 0 };
  try {
    await ensureEconSchema(db);
    // (1) Live: the released value of an event that has just come out.
    const due = (gatedEvents || []).filter((e) => e.currency === "USD" && e.impact === "High").map((e) => Date.parse(e.time)).filter((t) => Number.isFinite(t) && now - t >= 2 * 60_000 && now - t <= LIVE_LOOKBACK_MS);
    if (due.length) {
      const t = Math.max(...due);
      const day = new Date(t).toISOString().slice(0, 10);
      const have = await db.prepare("SELECT COUNT(*) AS n FROM econ_releases WHERE time >= ? AND time <= ? AND actual IS NOT NULL").bind(new Date(t - 60_000).toISOString(), new Date(t + 60_000).toISOString()).first();
      const last = Date.parse((await kv?.get?.(LIVE_MARKER(day))) || "");
      if (!Number(have?.n) && !(Number.isFinite(last) && now - last < 10 * 60_000)) {
        await kv?.put?.(LIVE_MARKER(day), new Date(now).toISOString(), { expirationTtl: 2 * DAY });
        const r = mt5Primary ? null : await callCalendar(env, dayRange(t));
        if (mt5Primary) {
          // TV-exit #5: the MQL5 calendar is the source; no TradingView call. Asked again 10 minutes later while empty.
          const range = dayRange(t);
          const mt5 = typeof readMt5 === "function" ? await readMt5(env, { fromMs: Date.parse(range.date_from), toMs: Date.parse(range.date_to) }) : [];
          out.live = mt5.length ? { day, source: "mt5", events: await applyMt5Actuals(db, mt5, { now, schedule: gatedEvents }) } : { day, source: "mt5", error: "no_mt5_values" };
        } else if (r.ok) out.live = { day, events: await upsertReleases(db, r.events, { now }) };
        else {
          // TradingView's calendar is down: the broker terminal's (MQL5) released values, when the bridge sent them.
          const range = dayRange(t);
          const mt5 = typeof readMt5 === "function" ? await readMt5(env, { fromMs: Date.parse(range.date_from), toMs: Date.parse(range.date_to) }) : [];
          out.live = mt5.length ? { day, source: "mt5", tradingview_error: r.error, events: await applyMt5Actuals(db, mt5, { now }) } : { day, error: r.error };
        }
      }
    }
    // (1b) TV-exit #9: the official first prints, second source and cross-check (applyOfficialReleases).
    try { out.official = await applyOfficialReleases(env, { now, gatedEvents, fetcher }); } catch (error) { out.official = { status: "failed", error: String(error?.message ?? error).slice(0, 80) }; }
    // Rows stored before a rule learned their title (production 2026-11-10: "Non Farm Payrolls" read as
    // "other"): re-classified, with the rule's effect on gold.
    for (const r of ((await db.prepare("SELECT release_key, title, surprise FROM econ_releases WHERE kind = 'other' LIMIT 50").all()).results || [])) {
      const rule = ruleOf(r.title);
      if (rule.kind === "other") continue;
      const dir = isNum(r.surprise) && r.surprise !== 0 ? goldOf(rule.higher) * Math.sign(r.surprise) : null;
      // pre_json cleared: its consensus was measured without the rule, so it is measured again (step 4).
      await db.prepare("UPDATE econ_releases SET kind = ?, gold_direction = COALESCE(?, gold_direction), pre_json = NULL, updated_at = ? WHERE release_key = ?").bind(rule.kind, dir, new Date(now).toISOString(), r.release_key).run();
    }
    // (2) TV-exit #5, mt5: once an hour the MQL5 calendar's last week, so a release the live step missed (a bridge
    // outage longer than its 3 hours) still gets its value; a stored value is never replaced (applyMt5Actuals).
    if (mt5Primary && new Date(now).getUTCMinutes() < 25 && typeof readMt5 === "function") {
      const mt5 = await readMt5(env, { fromMs: now - MT5_CATCHUP_DAYS * DAY, toMs: now });
      out.catchup = { read: mt5.length, events: mt5.length ? await applyMt5Actuals(db, mt5, { now, schedule: gatedEvents }) : 0 };
    }
    // (2) tradingview: back-fill, one window an hour (history from 2025-10-01 is stored; TV-exit #5 stops it under mt5).
    if (!mt5Primary && new Date(now).getUTCMinutes() < 25) {
      const cursor = Date.parse((await kv?.get?.(CURSOR_KEY)) || "") || now;
      if (cursor > now - BACKFILL_DAYS * DAY) {
        const from = cursor - BACKFILL_WINDOW_DAYS * DAY;
        const r = await callCalendar(env, { date_from: new Date(from).toISOString().slice(0, 19) + "Z", date_to: new Date(cursor).toISOString().slice(0, 19) + "Z" });
        if (r.ok) { await kv?.put?.(CURSOR_KEY, new Date(from).toISOString()); out.backfill = { from: new Date(from).toISOString(), events: await upsertReleases(db, r.events, { now }) }; }
        else out.backfill = { error: r.error };
      }
    }
    // (3) Reactions: releases with an actual whose 24 hours have passed and no reaction yet.
    const pending = ((await db.prepare("SELECT * FROM econ_releases WHERE actual IS NOT NULL AND reaction_json IS NULL AND time <= ? ORDER BY time DESC LIMIT 400").bind(new Date(now - 25 * HOUR).toISOString()).all()).results || []);
    let history;
    const historyOnce = async () => (history === undefined ? (history = await goldHistory(env)) : history);
    if (pending.length) {
      const bars = await historyOnce();
      if (bars) {
        const first = bars.t[0] * 1000;
        for (const r of pending) {
          const rx = reactionOf(r, bars);
          // Before the history's first bar it can never be measured: mark it, so it is not retried.
          const value = rx ? JSON.stringify(rx) : Date.parse(r.time) < first + 15 * HOUR ? JSON.stringify({ unavailable: "before the 1H history" }) : null;
          if (value) { await db.prepare("UPDATE econ_releases SET reaction_json = ?, updated_at = ? WHERE release_key = ?").bind(value, new Date(now).toISOString(), r.release_key).run(); out.reactions += 1; }
        }
      }
    }
    // (4) The pre-release drift (owner 2026-11-12) of every release whose hour has begun, history included,
    // at the first sweep of each hour (it feeds the statistics, not a live decision).
    const prePending = new Date(now).getUTCMinutes() < 25 ? ((await db.prepare("SELECT release_key, title, time, forecast, previous FROM econ_releases WHERE pre_json IS NULL AND time <= ? ORDER BY time DESC LIMIT 400").bind(new Date(now - 5 * 60_000).toISOString()).all()).results || []) : [];
    if (prePending.length) {
      const bars = await historyOnce();
      if (bars) {
        const first = bars.t[0] * 1000, last = bars.t.at(-1) * 1000;
        out.pre = 0;
        for (const r of prePending) {
          const pre = preDriftOf(r, bars);
          const t = Date.parse(r.time);
          // Before the history, or an hour the history has passed without a bar (market closed): never
          // measurable, so it is not retried.
          const value = pre ? JSON.stringify(pre) : t < first + 9 * HOUR || t + HOUR <= last ? JSON.stringify({ unavailable: "not in the 1H history" }) : null;
          if (value) { await db.prepare("UPDATE econ_releases SET pre_json = ?, updated_at = ? WHERE release_key = ?").bind(value, new Date(now).toISOString(), r.release_key).run(); out.pre += 1; }
        }
      }
    }
  } catch (e) {
    out.status = "failed"; out.error = String(e?.message ?? e).slice(0, 200);
  }
  return out;
}

/** CALENDAR_CONTRARIAN (owner 2026-11-12): "on" lets a significant contrarian pre-release drift lean the other way. */
/**
 * The released figures of the last `days` with a direction for gold, newest first: the events of the
 * Projection Agent's event patterns (src/chart-patterns.mjs). Never throws; [] without a database.
 */
export async function recentReleases(env, { now = Date.now(), days = 5, limit = 12 } = {}) {
  const db = env?.DB;
  if (!db) return [];
  try {
    await ensureEconSchema(db);
    const rows = ((await db.prepare("SELECT title, time, gold_direction FROM econ_releases WHERE time >= ? AND time <= ? AND actual IS NOT NULL AND gold_direction IS NOT NULL AND gold_direction <> 0 ORDER BY time DESC LIMIT ?")
      .bind(new Date(now - days * 86_400_000).toISOString(), new Date(now).toISOString(), limit).all()).results || []);
    return rows.map((r) => ({ title: String(r.title ?? "").slice(0, 80), time: r.time, gold_direction: Number(r.gold_direction) > 0 ? 1 : -1 }));
  } catch { return []; }
}

export function calendarContrarianMode(env) {
  return String(env?.CALENDAR_CONTRARIAN ?? "off").trim().toLowerCase() === "on" ? "on" : "off";
}

/**
 * The Calendar Agent's release intelligence at `now`: the releases of the last 24 hours and the next 48
 * with their surprise, and the horizon statistics per event kind. Never throws.
 */
export async function calendarIntel(env, { now = Date.now() } = {}) {
  const db = env?.DB;
  if (!db) return { version: ECON_RELEASES_VERSION, releases: [], stats: {}, pre_stats: {} };
  try {
    await ensureEconSchema(db);
    const releases = ((await db.prepare("SELECT release_key, series, kind, title, time, actual, forecast, previous, unit, surprise, surprise_z, gold_direction FROM econ_releases WHERE time >= ? AND time <= ? ORDER BY time").bind(new Date(now - 24 * HOUR).toISOString(), new Date(now + 48 * HOUR).toISOString()).all()).results || []);
    const rows = ((await db.prepare("SELECT kind, gold_direction, reaction_json FROM econ_releases WHERE reaction_json IS NOT NULL AND gold_direction IS NOT NULL AND gold_direction <> 0").all()).results || []);
    // Its own try: the pre-release statistics never take the releases and the reaction statistics down.
    let preRows = [];
    try { preRows = ((await db.prepare("SELECT kind, pre_json FROM econ_releases WHERE pre_json IS NOT NULL").all()).results || []); } catch { preRows = []; }
    const counts = await db.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN actual IS NOT NULL THEN 1 ELSE 0 END) AS released, MIN(time) AS since FROM econ_releases").first();
    return { version: ECON_RELEASES_VERSION, releases, stats: horizonStats(rows), pre_stats: preDriftStats(preRows), contrarian: calendarContrarianMode(env) === "on", history: { releases: Number(counts?.n) || 0, with_actual: Number(counts?.released) || 0, since: counts?.since ?? null } };
  } catch {
    return { version: ECON_RELEASES_VERSION, releases: [], stats: {}, pre_stats: {} };
  }
}
