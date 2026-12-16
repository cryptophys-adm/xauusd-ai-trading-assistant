// Economic calendar and the event-risk gate (backlog 11.1, owner decision 2026-11-08):
// the ForexFactory weekly JSON export, fetched by the sweep at most once an hour and cached in
// SIGNAL_CACHE. The gate: a High-impact USD event from 2 hours before to 30 minutes after it is a
// CAUTION for the strategy engine (confidence -0.1, like the other cautions) and is shown to the
// Risk Desk of the timeframe rooms. It never forces WAIT and never places anything.

import { calendarOutlook, projectEvent, matchRelease, ruleOf } from "./calendar-agent.mjs";
import { calendarIntel, calendarSource, titlesAgree, periodOf } from "./econ-releases.mjs";
import { readMt5Calendar, readMt5CalendarStatus } from "./corpus-oracle.mjs";
import { knownGap } from "./official-releases.mjs";

export const CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
export const CALENDAR_KEY = "calendar:ff:thisweek:v1";
export const CALENDAR_VERSION = "cryptophys.econ-calendar.v1";
const REFRESH_MS = 60 * 60_000;
/** Owner decision 2026-11-08: USD only, High impact, a caution from 2 hours before to 30 minutes after. */
export const EVENT_GATE = Object.freeze({ currencies: Object.freeze(["USD"]), impacts: Object.freeze(["High"]), before_ms: 2 * 3_600_000, after_ms: 30 * 60_000, effect: "caution" });

const str = (v, max = 120) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Pure: the export's rows as events with a UTC time; rows without a valid time are dropped. */
export function parseCalendar(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    const t = Date.parse(r?.date);
    if (!Number.isFinite(t) || !str(r?.title)) continue;
    out.push({ title: str(r.title), currency: str(r.country, 8).toUpperCase(), time: new Date(t).toISOString(), impact: str(r.impact, 12), forecast: str(r.forecast, 24) || null, previous: str(r.previous, 24) || null });
  }
  return out.sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title));
}

const gated = (e, gate = EVENT_GATE) => gate.currencies.includes(e.currency) && gate.impacts.includes(e.impact);

/** Pure: the gate at `now`: events in their window (active) and the next gated events within 24 hours. */
export function eventRisk(events, now = Date.now(), gate = EVENT_GATE) {
  const list = (events || []).filter((e) => gated(e, gate));
  const active = list.filter((e) => { const t = Date.parse(e.time); return now >= t - gate.before_ms && now <= t + gate.after_ms; });
  const next = list.filter((e) => { const t = Date.parse(e.time); return t > now && t - now <= 86_400_000; }).slice(0, 5);
  return { gate: { currencies: gate.currencies, impacts: gate.impacts, before_minutes: gate.before_ms / 60_000, after_minutes: gate.after_ms / 60_000, effect: gate.effect }, active, next };
}

/** The strategy engine's caution text for the active events, or null. */
export function eventCaution(risk) {
  if (!risk?.active?.length) return null;
  const e = risk.active[0];
  const more = risk.active.length > 1 ? ` and ${risk.active.length - 1} more` : "";
  return `a high-impact ${e.currency} event (${e.title})${more} is due within ${risk.gate.before_minutes / 60} hours or has just been released`;
}

/**
 * FB2 (f), 2026-12-01: the export refuses most fetches from the Workers egress (HTTP 429: 81 of 85 in the 24 hours read,
 * the copy up to ~10.5 hours old), and a stale copy made every 15-minute sweep fetch again. A failed fetch now waits:
 * the export's Retry-After when it gives one (at most CALENDAR_BACKOFF_MAX_RETRY_AFTER_MS), else 15 minutes doubling per
 * failure up to REFRESH_MS. KV `calendar:ff:backoff:v1` keeps { until, failures, since, last_error }; a success deletes it.
 * The health sweep reads it for calendar_stale (src/health-alerts.mjs).
 */
export const CALENDAR_BACKOFF_KEY = "calendar:ff:backoff:v1";
const BACKOFF_BASE_MS = 15 * 60_000;
export const CALENDAR_BACKOFF_MAX_RETRY_AFTER_MS = 6 * 60 * 60_000;
/** Pure: the wait after the n-th failure in a row (n >= 1), from the export's Retry-After header when it gives one. */
export function calendarBackoffMs(failures, retryAfter = null, now = Date.now()) {
  const n = Math.max(1, Math.floor(Number(failures) || 1));
  const own = Math.min(REFRESH_MS, BACKOFF_BASE_MS * 2 ** Math.min(n - 1, 8));
  const raw = String(retryAfter ?? "").trim();
  let asked = null;
  if (/^\d+$/.test(raw)) asked = Number(raw) * 1000;
  else if (raw && Number.isFinite(Date.parse(raw))) asked = Date.parse(raw) - now;
  if (!(asked > 0)) return own;
  return Math.max(own, Math.min(asked, CALENDAR_BACKOFF_MAX_RETRY_AFTER_MS));
}
/** The backoff marker, or null. */
export async function calendarBackoff(env) {
  try { return JSON.parse((await env?.SIGNAL_CACHE?.get?.(CALENDAR_BACKOFF_KEY)) || "null"); } catch { return null; }
}

/**
 * Sweep step: refreshes the cached calendar at most once an hour. Never throws; a failure keeps the cache and waits.
 * CALENDAR_PRIMARY_MODE record or on: then the MQL5 / ForexFactory comparison, at most once an hour (recordCalendarComparison),
 * its outcome in `comparison`; off leaves the result as it was.
 */
export async function refreshCalendar(env, { now = Date.now(), fetchImpl = globalThis.fetch, readMt5, readStatus } = {}) {
  const out = await refreshForexFactory(env, { now, fetchImpl });
  if (calendarPrimaryMode(env) === "off") return out;
  let comparison = null;
  try { comparison = (await recordCalendarComparison(env, { now, ...(readMt5 ? { readMt5 } : {}), ...(readStatus ? { readStatus } : {}) })).status; } catch { comparison = "failed"; }
  return { ...out, comparison };
}

async function refreshForexFactory(env, { now, fetchImpl }) {
  const kv = env?.SIGNAL_CACHE;
  if (!kv?.get || !kv?.put) return { status: "unavailable" };
  let cached = null;
  try { cached = JSON.parse((await kv.get(CALENDAR_KEY)) || "null"); } catch { cached = null; }
  if (cached && now - Date.parse(cached.fetched_at || "") < REFRESH_MS) return { status: "fresh", events: cached.events?.length ?? 0 };
  const backoff = await calendarBackoff(env);
  if (backoff && Date.parse(backoff.until || "") > now) return { status: "backoff", until: backoff.until, failures: backoff.failures ?? null };
  const failed = async (lastError, retryAfter = null) => {
    const failures = (Number(backoff?.failures) || 0) + 1;
    const until = new Date(now + calendarBackoffMs(failures, retryAfter, now)).toISOString();
    try {
      await kv.put(CALENDAR_BACKOFF_KEY, JSON.stringify({ until, failures, since: backoff?.since || new Date(now).toISOString(), last_error: lastError }), { expirationTtl: 8 * 86_400 });
    } catch { /* the next sweep tries again */ }
    return { failures, until };
  };
  try {
    const res = await fetchImpl(CALENDAR_URL, { headers: { accept: "application/json", "user-agent": "cryptophys-nexus/1.0" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { status: "fetch_failed", http: res.status, ...(await failed(`http_${res.status}`, res.headers?.get?.("retry-after"))) };
    const events = parseCalendar(await res.json());
    if (!events.length) return { status: "empty", ...(await failed("empty")) };
    await kv.put(CALENDAR_KEY, JSON.stringify({ version: CALENDAR_VERSION, source: CALENDAR_URL, fetched_at: new Date(now).toISOString(), events }), { expirationTtl: 8 * 86_400 });
    if (backoff) { try { await kv.delete?.(CALENDAR_BACKOFF_KEY); } catch { /* expires by itself */ } }
    return { status: "ok", events: events.length, ...(backoff ? { after_failures: backoff.failures ?? null } : {}) };
  } catch (error) {
    const name = String(error?.name || error).slice(0, 80);
    return { status: "fetch_failed", error: name, ...(await failed(name === "TimeoutError" ? "timeout" : "fetch_failed")) };
  }
}

/**
 * Pure (FB2 f): whether the cached copy covers the week of `now` (an event at or after the Sunday 00:00 UTC that starts
 * it). ForexFactory's export is "this week": last week's copy ends before that Sunday.
 */
export function calendarCoversWeek(cal, now = Date.now()) {
  const d = new Date(now);
  const sunday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - d.getUTCDay());
  return (cal?.events || []).some((e) => Date.parse(e?.time) >= sunday);
}

/** The cached calendar, or null. */
export async function cachedCalendar(env) {
  try { return JSON.parse((await env?.SIGNAL_CACHE?.get?.(CALENDAR_KEY)) || "null"); } catch { return null; }
}

/**
 * MQL5 fallback for the gate (owner 2026-12-02, "my decision sesuai rekomendasimu", #753/#756): while the ForexFactory
 * copy holds no event of the current week (calendarCoversWeek false: the weekly rollover failed, or no copy), the gate
 * reads the broker terminal's MQL5 calendar (D1 mt5_calendar, the bridge's sync; the EA sends USD events of moderate and
 * high importance, 7 days back and 2 ahead, times in UTC). MQL5 importance 3 is High, 2 Medium. ForexFactory stays primary
 * otherwise, and only while the MQL5 calendar is fresh (MT5_CALENDAR_FRESH_MS). The CG1 title rules (titlesAgree and periodOf, the calendar guard's 10 matched / 0 wrong) give an MQL5 event
 * the ForexFactory title of the same series when the held copy has one, so the Calendar Agent's rules read it alike; no
 * value is carried over (the MQL5 scale differs: Housing Starts 1.309 for 1309000), so forecast and previous stay null.
 * `CALENDAR_MT5_FALLBACK` "off" turns it off (unset: on).
 * `{ carry: true }` (CALENDAR_PRIMARY_MODE on only): the twin's own forecast and previous ride along (ForexFactory's strings,
 * on ForexFactory's scale, never an MQL5 value), so the Calendar Agent's consensus lean reads them as before; an event with
 * no twin keeps both null, so it has no consensus (consensus_lean 0, consensus_direction 0).
 */
export const MT5_IMPACT = Object.freeze({ 3: "High", 2: "Medium" });
const DAY_MS = 86_400_000;
export function mt5GateEvents(rows, held = [], { carry = false } = {}) {
  const ff = (held || []).filter((e) => e?.currency === "USD" && typeof e.title === "string");
  const out = [];
  for (const r of rows || []) {
    const t = Date.parse(r?.time), impact = MT5_IMPACT[Number(r?.importance)];
    if (!Number.isFinite(t) || !impact || String(r?.currency || "USD").toUpperCase() !== "USD" || !str(r?.title)) continue;
    const title = str(r.title);
    const twin = ff.find((e) => titlesAgree(title, e.title) && periodOf(title) === periodOf(e.title));
    const values = carry && twin ? { forecast: twin.forecast ?? null, previous: twin.previous ?? null } : { forecast: null, previous: null };
    out.push({ title: twin ? twin.title : title, currency: "USD", time: new Date(t).toISOString(), impact, ...values, source: "mt5", ...(twin && twin.title !== title ? { mt5_title: title } : {}) });
  }
  return out.sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title));
}
const mt5FallbackOn = (env) => String(env?.CALENDAR_MT5_FALLBACK ?? "on").trim().toLowerCase() !== "off";

/**
 * Freshness guard (the orchestrator 2026-12-02, after mt5_calendar stopped at 2026-12-01 15:03Z): the MQL5 calendar is used
 * only while its last payload taken (mt5_calendar_status.last_ok_ms) is at most MT5_CALENDAR_FRESH_MS old. The EA sends
 * 7 days back to 2 ahead of its writing, so a fresh payload covers the gate's window (two days either side) up to two days
 * after its arrival; events past that are left out. Never a silent "MQL5 covers it" on old data.
 */
export const MT5_CALENDAR_FRESH_MS = 30 * 60_000;
const MT5_AHEAD_MS = 2 * DAY_MS;

/**
 * CALENDAR_PRIMARY_MODE (owner 2026-12-16, brief 2 item B): which calendar the gate reads first.
 *   off (the code default): ForexFactory first, the MQL5 fallback as above; nothing else runs.
 *   record (wrangler): the gate as off; each sweep's calendar step stores the MQL5 / ForexFactory comparison at most once an
 *     hour (recordCalendarComparison, KV CALENDAR_COMPARE_KEY), read back on GET /api/calendar (`primary.comparison`).
 *   on: the MQL5 calendar first while it is fresh (MT5_CALENDAR_FRESH_MS) and has events in the window, the CG1 twin's title,
 *     forecast and previous carried (mt5GateEvents { carry }); ForexFactory's events past the MQL5 reach (two days after its
 *     last payload) appended while the copy covers the week. Stale, empty or unread MQL5: ForexFactory while it covers the
 *     week, else "none" as before. CALENDAR_MT5_FALLBACK governs only the fallback under off and record.
 * Price-free: titles, times and impacts only; no value of either calendar is stored by the comparison.
 */
export function calendarPrimaryMode(env) {
  const v = String(env?.CALENDAR_PRIMARY_MODE ?? "off").trim().toLowerCase();
  return v === "on" || v === "record" ? v : "off";
}

/**
 * The calendar the gate reads: { source, events, fetched_at, mt5 } ("primary": "mt5" added under CALENDAR_PRIMARY_MODE on).
 * `source` names the calendar that served: "forexfactory" while the copy covers the week; "mt5" when it does not and the
 * MQL5 calendar is fresh with events around now (two days back to two ahead of its last payload); otherwise "none" (the old
 * copy's events, as before, or nothing). Under on, "mt5" first and "forexfactory" when MQL5 is not usable. `mt5` says why
 * MQL5 was not used: "off", "stale", "empty" or "unread"; when used, `covered_until_ms` (two days after its last payload:
 * never the whole week, so calendar_stale stays open and says so). Never throws.
 */
export async function gateCalendar(env, { now = Date.now(), readMt5 = readMt5Calendar, readStatus = readMt5CalendarStatus } = {}) {
  const cal = await cachedCalendar(env);
  const fetched_at = cal?.fetched_at ?? null;
  const covers = calendarCoversWeek(cal, now);
  const primary = calendarPrimaryMode(env) === "on";
  const tag = primary ? { primary: "mt5" } : {};
  if (covers && !primary) return { source: "forexfactory", events: cal.events || [], fetched_at, mt5: null };
  let mt5 = { used: false, reason: "off", last_ok_ms: null };
  if (primary || mt5FallbackOn(env)) {
    let status = null;
    try { status = await readStatus(env); } catch { status = null; }
    const lastOk = status?.last_ok_ms != null && Number(status.last_ok_ms) > 0 ? Number(status.last_ok_ms) : null;
    mt5 = { used: false, reason: "stale", last_ok_ms: lastOk };
    if (lastOk !== null && now - lastOk <= MT5_CALENDAR_FRESH_MS) {
      let rows = null;
      try { rows = await readMt5(env, { fromMs: now - 2 * DAY_MS, toMs: Math.min(now + 3 * DAY_MS, lastOk + MT5_AHEAD_MS) }); } catch { rows = null; }
      const events = rows ? mt5GateEvents(rows, cal?.events, { carry: primary }) : [];
      if (events.length) {
        const coveredUntil = lastOk + MT5_AHEAD_MS;
        // Under on, ForexFactory's events beyond the MQL5 reach (at most the 30 minutes of freshness at the 48-hour edge).
        const beyond = primary && covers ? (cal.events || []).filter((e) => Date.parse(e?.time) > coveredUntil) : [];
        return { source: "mt5", ...tag, events: [...events, ...beyond], fetched_at, mt5: { used: true, reason: null, last_ok_ms: lastOk, covered_until_ms: coveredUntil } };
      }
      mt5 = { used: false, reason: rows ? "empty" : "unread", last_ok_ms: lastOk };
    }
  }
  if (covers) return { source: "forexfactory", ...tag, events: cal.events || [], fetched_at, mt5 };
  return { source: "none", ...tag, events: cal?.events || [], fetched_at, mt5 };
}

/**
 * Pure (CALENDAR_PRIMARY_MODE record): the MQL5 calendar against the ForexFactory copy over [fromMs, toMs], USD High and
 * Medium only (what the EA sends). Each MQL5 event is matched to the nearest unused ForexFactory event of the same series
 * (CG1: titlesAgree and periodOf); `time_mismatches` lists the matched pairs more than a minute apart and
 * `impact_mismatches` those rated differently. Titles, times, impacts and counts only: never a value. Lists hold at most
 * COMPARE_LIST_MAX titles (the counts are whole).
 */
export const COMPARE_LIST_MAX = 25;
export function compareCalendars(rows, held, { fromMs, toMs }) {
  const inWindow = (t) => Number.isFinite(t) && t >= fromMs && t <= toMs;
  const mt5 = [];
  for (const r of rows || []) {
    const t = Date.parse(r?.time), impact = MT5_IMPACT[Number(r?.importance)];
    if (!inWindow(t) || !impact || String(r?.currency || "USD").toUpperCase() !== "USD" || !str(r?.title)) continue;
    mt5.push({ title: str(r.title), t, impact });
  }
  const ff = (held || []).filter((e) => e?.currency === "USD" && (e.impact === "High" || e.impact === "Medium") && typeof e.title === "string" && inWindow(Date.parse(e.time)))
    .map((e) => ({ title: e.title, t: Date.parse(e.time), impact: e.impact }));
  mt5.sort((a, b) => a.t - b.t || a.title.localeCompare(b.title));
  ff.sort((a, b) => a.t - b.t || a.title.localeCompare(b.title));
  const used = new Set();
  const time_mismatches = [], impact_mismatches = [], mt5_only = [];
  let matched = 0;
  for (const m of mt5) {
    let best = -1;
    ff.forEach((f, i) => {
      if (used.has(i) || !titlesAgree(m.title, f.title) || periodOf(m.title) !== periodOf(f.title)) return;
      if (best < 0 || Math.abs(f.t - m.t) < Math.abs(ff[best].t - m.t)) best = i;
    });
    if (best < 0) { mt5_only.push(m.title); continue; }
    used.add(best);
    matched += 1;
    const f = ff[best];
    if (Math.abs(f.t - m.t) > 60_000) time_mismatches.push({ title: f.title, mt5_time: new Date(m.t).toISOString(), forexfactory_time: new Date(f.t).toISOString(), minutes: Math.round((m.t - f.t) / 60_000) });
    if (f.impact !== m.impact) impact_mismatches.push({ title: f.title, mt5: m.impact, forexfactory: f.impact });
  }
  const ff_only = ff.filter((_, i) => !used.has(i)).map((f) => f.title);
  const counts = (list) => ({ High: list.filter((e) => e.impact === "High").length, Medium: list.filter((e) => e.impact === "Medium").length, total: list.length });
  const cap = (list) => list.slice(0, COMPARE_LIST_MAX);
  return {
    window: { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() },
    counts: { mt5: counts(mt5), forexfactory: counts(ff) }, matched,
    mt5_only_count: mt5_only.length, ff_only_count: ff_only.length, time_mismatch_count: time_mismatches.length, impact_mismatch_count: impact_mismatches.length,
    mt5_only: cap(mt5_only), ff_only: cap(ff_only), time_mismatches: cap(time_mismatches), impact_mismatches: cap(impact_mismatches)
  };
}

export const CALENDAR_COMPARE_KEY = "calendar:primary:compare:v1";
/** The stored comparison, or null. */
export async function calendarComparison(env) {
  try { return JSON.parse((await env?.SIGNAL_CACHE?.get?.(CALENDAR_COMPARE_KEY)) || "null"); } catch { return null; }
}

/**
 * Sweep step (CALENDAR_PRIMARY_MODE record or on): compares the MQL5 calendar with the held ForexFactory copy at most once
 * an hour, over the gate's window (two days back to two ahead of now, cut at the MQL5 reach), and stores the outcome in KV
 * CALENDAR_COMPARE_KEY (8 days). A stale or unread MQL5 calendar stores the reason with no comparison. Changes no gate.
 * Never throws. { status: "off" | "unavailable" | "fresh" | "stale" | "unread" | "ok" }.
 */
export async function recordCalendarComparison(env, { now = Date.now(), readMt5 = readMt5Calendar, readStatus = readMt5CalendarStatus } = {}) {
  const mode = calendarPrimaryMode(env);
  if (mode === "off") return { status: "off" };
  const kv = env?.SIGNAL_CACHE;
  if (!kv?.get || !kv?.put) return { status: "unavailable" };
  const prior = await calendarComparison(env);
  if (prior && now - Date.parse(prior.at || "") < REFRESH_MS) return { status: "fresh" };
  const cal = await cachedCalendar(env);
  let status = null;
  try { status = await readStatus(env); } catch { status = null; }
  const lastOk = status?.last_ok_ms != null && Number(status.last_ok_ms) > 0 ? Number(status.last_ok_ms) : null;
  const base = { version: CALENDAR_VERSION, mode, at: new Date(now).toISOString(), ff_fetched_at: cal?.fetched_at ?? null, ff_covers_week: calendarCoversWeek(cal, now), mt5_last_ok_ms: lastOk };
  let record;
  if (lastOk === null || now - lastOk > MT5_CALENDAR_FRESH_MS) record = { ...base, reason: "stale", comparison: null };
  else {
    const fromMs = now - 2 * DAY_MS, toMs = Math.min(now + 2 * DAY_MS, lastOk + MT5_AHEAD_MS);
    let rows = null;
    try { rows = await readMt5(env, { fromMs, toMs }); } catch { rows = null; }
    record = rows ? { ...base, reason: null, comparison: compareCalendars(rows, cal?.events, { fromMs, toMs }) } : { ...base, reason: "unread", comparison: null };
  }
  try { await kv.put(CALENDAR_COMPARE_KEY, JSON.stringify(record), { expirationTtl: 8 * 86_400 }); } catch { return { status: "unavailable" }; }
  return { status: record.reason ?? "ok" };
}

/**
 * The gated events around now (for the strategy inputs, Omega, the EA signal, the Position Manager and the Risk Desk): two
 * days back and ahead, from gateCalendar (the MQL5 fallback included). `{ fallback: false }` reads the ForexFactory copy
 * only (the official release checks and the calendar value alerts, keyed on ForexFactory's titles).
 */
export async function gatedEvents(env, { now = Date.now(), fallback = true, readMt5, readStatus } = {}) {
  const events = fallback ? (await gateCalendar(env, { now, ...(readMt5 ? { readMt5 } : {}), ...(readStatus ? { readStatus } : {}) })).events : ((await cachedCalendar(env))?.events || []);
  return events.filter((e) => gated(e) && Math.abs(Date.parse(e.time) - now) <= 2 * DAY_MS);
}

/** GET /api/calendar: the week's events, the gate and the risk now. */
export async function readCalendar(env, { now = Date.now() } = {}) {
  const cal = await cachedCalendar(env);
  const events = cal?.events || [];
  // The gate's own events (the MQL5 fallback while the ForexFactory copy does not cover the week).
  let gate = null;
  try { gate = await gateCalendar(env, { now }); } catch { gate = null; }
  // The released values, surprises and learned horizons (src/econ-releases.mjs, owner 2026-11-10).
  let intel = null;
  try { intel = await calendarIntel(env, { now }); } catch { intel = null; }
  // CALENDAR_PRIMARY_MODE: the mode, which calendar the gate prefers and the last MQL5 / ForexFactory comparison.
  const primaryMode = calendarPrimaryMode(env);
  const primary = { mode: primaryMode, prefers: primaryMode === "on" ? "mt5" : "forexfactory", served: gate?.source ?? "none", comparison: primaryMode === "off" ? null : await calendarComparison(env) };
  // Calendar Agent (owner decision 2026-11-08): each USD event carries its projected effect on gold.
  return {
    version: CALENDAR_VERSION, source: calendarSource(env) === "mt5" ? "ForexFactory weekly export; released values from the broker terminal's MQL5 calendar" : "ForexFactory weekly export; released values from TradingView's economic calendar", actual_source: calendarSource(env), fetched_at: cal?.fetched_at ?? null,
    events: events.map((e) => { const p = projectEvent(e, now, { release: matchRelease(e, intel?.releases), stat: intel?.stats?.[ruleOf(e.title).kind] ?? null }); return p ? { ...e, projection: p } : e; }),
    gate_source: gate?.source ?? "none", primary, risk: eventRisk(gate?.events ?? events, now), outlook: calendarOutlook(events, now, { intel }),
    // TV-exit #9: the week's high-impact USD events no free official source carries (their value may not come).
    no_free_source: [...new Set(events.filter((e) => e.currency === "USD" && e.impact === "High" && knownGap(e.title)).map((e) => e.title))],
    releases: intel ? { history: intel.history ?? null, horizons: intel.stats ?? {} } : null
  };
}
